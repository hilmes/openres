import 'server-only';
import { z } from 'zod';
import { fixtures } from '@/config/fixtures';
import { venue } from '@/config/venue';
import { addDays, bookingSchema, fixtureSchema, venueNow, type BookingFixture } from './model';
import { choiceTag, digits, fingerprint, mobile, suppressed } from './program-rules';
import type { Checkin, Member } from './program-state';
import type { Inventory } from './store';

const id = z.string().trim().regex(/^[a-z0-9][a-z0-9_.:-]{0,119}$/i);
const time = z.iso.datetime({ offset: true }).transform(value => new Date(value).toISOString());
const base = { id, at: time };
const phone = bookingSchema.shape.phone.refine(mobile).transform(digits);
const proof = <Kind extends string>(kind: Kind) =>
  z.strictObject({ kind: z.literal(kind), source: id, reference: id });
const eventSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('join'), ...base, phone, email: bookingSchema.shape.email,
    tag: z.string().trim().min(1).max(120), policy: z.string().trim().min(1).max(60),
    source: z.enum(['booking', 'handoff', 'import']), proof: proof('verified_enrollment') }),
  z.strictObject({ kind: z.literal('leave'), ...base, memberId: id, proof: proof('withdrawal') }),
  z.strictObject({ kind: z.literal('checkin'), ...base, phone, proof: proof('verified_door'),
    match: z.strictObject({ kind: z.literal('fixture'), side: z.enum(['home', 'away']),
      fixture: fixtureSchema.pick({ id: true, date: true, time: true, home: true, away: true, competition: true }).strict(),
    }) }),
  z.strictObject({ kind: z.literal('reverse_checkin'), ...base, checkinId: id, proof: proof('staff_reversal') }),
]);
const events = z.array(eventSchema).min(1).max(100);
const revision = z.number().int().nonnegative();
export const migrationCommand = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('preview'), events }),
  z.strictObject({ action: z.literal('commit'), revision, events }),
  z.strictObject({ action: z.literal('rollback'), revision, events }),
]);

type Event = z.infer<typeof eventSchema>;
type Join = Extract<Event, { kind: 'join' }>;
type Door = Extract<Event, { kind: 'checkin' }>;
type Conflict = 'source_id' | 'future_event' | 'missing_origin' | 'event_order' | 'tag_or_policy' | 'fixture' | 'contact' | 'side';
const fixtureKey = (f: BookingFixture) => JSON.stringify([f.id, f.date, f.time, f.home, f.away, f.competition]);
const joinKey = (e: Join) => JSON.stringify([e.email, e.tag]);
const doorKey = (e: Door) => JSON.stringify([e.phone, e.match.fixture.date, e.match.fixture.id]);
const doorSideKey = (e: Door) => JSON.stringify([doorKey(e), e.match.side]);
const approved = (tag: string | null) => !!tag && venue.supporters?.teams.some(rule => rule.tag === tag);
const ordered = (rows: Event[]) => [...rows].sort((a, b) => a.id.localeCompare(b.id) || JSON.stringify(a).localeCompare(JSON.stringify(b)));
export const migrationDigest = (rows: Event[]) => fingerprint('migration-batch', JSON.stringify(ordered(rows)));

function localId(kind: string, id: string) {
  // UUID v8 keeps source IDs out of public tokens and matches the desk’s check-in ID format.
  const hash = fingerprint('migration-' + kind, id);
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

export const migrationIds = (rows: Event[]) => ({
  members: new Set(rows.filter(row => row.kind === 'join').map(row => localId('member', row.id))),
  checkins: new Set(rows.filter(row => row.kind === 'checkin').map(row => localId('checkin', row.id))),
});

export function planMigration({ program, settings }: Inventory, rows: Event[], now: Date) {
  const conflicts: Partial<Record<Conflict, number>> = {};
  const issue = (type: Conflict) => { conflicts[type] = (conflicts[type] ?? 0) + 1; };
  const sources = new Map<string, Event>();
  for (const row of ordered(rows)) {
    const prior = sources.get(row.id);
    if (prior && JSON.stringify(prior) !== JSON.stringify(row)) issue('source_id');
    else if (!prior) sources.set(row.id, row);
  }

  const joins = new Map<string, Join>();
  const doors = new Map<string, Door>();
  const withdrawn = new Set<string>();
  const reversed = new Set<string>();
  const valid = [...sources.values()].filter(row => {
    if (row.at <= now.toISOString()) return true;
    issue('future_event');
    return false;
  });
  for (const row of valid) {
    if (row.kind === 'join') joins.set(row.id, row);
    if (row.kind === 'checkin') doors.set(row.id, row);
  }
  for (const row of valid) {
    if (row.kind !== 'leave' && row.kind !== 'reverse_checkin') continue;
    const source = row.kind === 'leave' ? joins.get(row.memberId) : doors.get(row.checkinId);
    if (!source) issue('missing_origin');
    else if (source.at > row.at) issue('event_order');
    else if (source.kind === 'join') withdrawn.add(joinKey(source));
    else reversed.add(doorSideKey(source));
  }

  const members: Member[] = [];
  const checkins: Checkin[] = [];
  let suppressedCount = 0;
  let expiredCheckins = 0;
  let withdrawnMembers = 0;
  let reversedCheckins = 0;
  const memberKeys = new Set<string>();
  const contactEmails = new Map<string, string>();
  const contactPhones = new Map<string, string>();
  for (const row of joins.values()) {
    if (suppressed(program, row)) { suppressedCount++; continue; }
    if (!approved(row.tag) || row.policy !== venue.program.policyVersion) { issue('tag_or_policy'); continue; }
    const key = joinKey(row);
    if (withdrawn.has(key)) { withdrawnMembers++; continue; }
    if (memberKeys.has(key) || (contactEmails.has(row.phone) && contactEmails.get(row.phone) !== row.email) ||
        (contactPhones.has(row.email) && contactPhones.get(row.email) !== row.phone)) {
      issue('contact');
      continue;
    }
    memberKeys.add(key);
    contactEmails.set(row.phone, row.email);
    contactPhones.set(row.email, row.phone);
    members.push({ id: localId('member', row.id), email: row.email, phone: row.phone, tag: row.tag,
      policy: row.policy, source: row.source, joinedAt: row.at, standingEmails: false });
  }
  const today = venueNow(now).date;
  const cutoff = settings.retentionDays ? addDays(today, -settings.retentionDays) : null;
  const byDoor = new Map<string, Door>();
  const disputed = new Set<string>();
  const fixtureByKey = new Map<string, string>();
  for (const row of doors.values()) {
    if (suppressed(program, row)) { suppressedCount++; continue; }
    const { fixture } = row.match;
    if (cutoff && fixture.date < cutoff) { expiredCheckins++; continue; }
    if (!approved(choiceTag(row.match))) { issue('tag_or_policy'); continue; }
    const key = fixtureKey(fixture);
    const matchKey = JSON.stringify([fixture.id, fixture.date]);
    const catalog = fixtures.filter(f => f.id === fixture.id);
    if (venueNow(new Date(row.at)).date !== fixture.date ||
        (catalog.length && !catalog.some(f => fixtureKey(f) === key)) ||
        (fixtureByKey.has(matchKey) && fixtureByKey.get(matchKey) !== key)) {
      issue('fixture');
      continue;
    }
    fixtureByKey.set(matchKey, key);
    if (reversed.has(doorSideKey(row))) { reversedCheckins++; continue; }
    const keyForDoor = doorKey(row);
    const prior = byDoor.get(keyForDoor);
    if (prior) {
      if (prior.match.side !== row.match.side && !disputed.has(keyForDoor)) {
        issue('side');
        disputed.add(keyForDoor);
      }
      continue;
    }
    byDoor.set(keyForDoor, row);
    checkins.push({ id: localId('checkin', row.id), phone: row.phone, match: row.match,
      actor: 'Historical door evidence (' + row.proof.source + ')', at: row.at });
  }
  return { members, checkins, counts: {
    members: members.length, checkins: checkins.length, withdrawnMembers, reversedCheckins, expiredCheckins, suppressed: suppressedCount, conflicts,
  } };
}
