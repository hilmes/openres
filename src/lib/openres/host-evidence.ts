import { createHash } from 'node:crypto';
import { z } from 'zod';
import { addDays, dateSchema, fixtureSchema, minutes, STATUSES, timeSchema, type MatchPreference, type Reservation } from './model';

const sourceId = z.string().trim().regex(/^[a-z0-9][a-z0-9_.:-]{0,199}$/i);
const timestamp = z.iso.datetime({ offset: true }).transform(value => new Date(value).toISOString());
const email = z.union([z.string().trim().email().max(254).toLowerCase(), z.literal('')]);
const phone = z.string().trim().max(32).regex(/^[+\d() .-]*$/).transform(value => value.replace(/\D/g, ''))
  .refine(value => !value || (value.length >= 7 && value.length <= 15));
const labels = z.array(z.string().trim().min(1).max(120)).max(100)
  .default([]).transform(values => [...new Set(values)].sort());
const hostProfileSchema = z.strictObject({
  id: sourceId,
  updatedAt: timestamp,
  visits: z.number().int().nonnegative().max(1000000).optional(),
  lastVisit: dateSchema.optional(),
  stayMinutes: z.number().int().min(0).max(1440).optional(),
  spend: z.strictObject({
    minorUnits: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    currency: z.string().regex(/^[A-Z]{3}$/),
  }).optional(),
  flags: labels,
  notes: z.array(z.string().max(2000)).max(50).default([]),
  tags: labels,
  membership: z.enum(['active', 'inactive', 'unknown']).optional(),
  newsletter: z.enum(['subscribed', 'unsubscribed', 'unknown']).optional(),
});

export const hostVisitSchema = z.strictObject({
  id: sourceId,
  intentId: sourceId.optional(),
  nativeReservationId: sourceId.optional(),
  booker: z.enum(['verified', 'proxy', 'unknown']).default('unknown'),
  name: z.string().trim().max(100).default(''),
  email: email.default(''),
  phone: phone.default(''),
  date: dateSchema,
  time: timeSchema,
  partySize: z.number().int().min(1).max(200),
  duration: z.number().int().min(0).max(1440).optional(),
  status: z.enum(STATUSES),
  notes: z.string().max(10000).default(''),
  createdAt: timestamp.optional(),
  updatedAt: timestamp,
  profile: hostProfileSchema.optional(),
});

export type HostVisit = z.infer<typeof hostVisitSchema>;
export type HostProfile = z.infer<typeof hostProfileSchema>;
export type Handoff = {
  id: string;
  /** Set only by a trusted source or operator confirming the exact external booking. */
  visitId?: string;
  match: Extract<MatchPreference, { kind: 'fixture' }>;
  partySize: number;
  email: string;
  phone: string;
  time: string;
  teamUpdates: boolean;
  createdAt: string;
};

export const historicalHandoffSchema = z.strictObject({
  id: sourceId,
  visitId: sourceId.optional(),
  match: z.strictObject({
    kind: z.literal('fixture'),
    fixture: fixtureSchema.pick({ id: true, date: true, time: true, home: true, away: true, competition: true }).strict(),
    side: z.enum(['home', 'away']).optional(),
  }),
  partySize: z.number().int().min(1).max(200),
  email: email.default(''),
  phone: phone.default(''),
  time: timeSchema,
  teamUpdates: z.literal(false).default(false),
  createdAt: timestamp,
}).refine(value => value.email || value.phone, { message: 'Supply a booking contact.' });

type VisitSlot = Pick<HostVisit, 'id' | 'date' | 'time' | 'updatedAt'>;
export type HostWork =
  | { id: string; visitId: string; intentId: string; kind: 'visit_note'; marker: string; note: string }
  | { id: string; visitId: string; intentId: string; kind: 'profile_tag'; profileId: string; tag: string };

export type HostReview = {
  reason: 'source_conflict' | 'visit_revision' | 'profile_revision' | 'ambiguous_visit' | 'contact_conflict'
    | 'fixture_conflict' | 'unverified_booker' | 'moved_visit' | 'unapproved_side';
  intentIds: string[];
  visitIds: string[];
};

export type HostState = {
  intents: Handoff[];
  visits: HostVisit[];
  visitSlots: VisitSlot[];
  visitConflicts: string[];
  acknowledgments: Pick<HostWork, 'id' | 'visitId' | 'intentId' | 'kind'>[];
};

export function emptyHost(): HostState {
  return { intents: [], visits: [], visitSlots: [], visitConflicts: [], acknowledgments: [] };
}

// A JSONB round trip can change object key order without changing the evidence.
export function canonicalEvidence(value: unknown) {
  return JSON.stringify(value, (_, item) => item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]])) : item);
}
const idOrder = <T extends { id: string }>(a: T, b: T) => a.id.localeCompare(b.id);
const recentFirst = <T extends { updatedAt: string }>(a: T, b: T) => b.updatedAt.localeCompare(a.updatedAt);
const digest = (parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const kickoffWindowMinutes = 120;
const maxVisitSlots = 8;

export function upsertVisits(state: HostState, input: HostVisit[]): void {
  const imported = input.map(row => hostVisitSchema.parse(row));
  const visits = new Map(state.visits.map(row => [row.id, row]));
  const conflicts = new Set(state.visitConflicts);
  const slots = new Map<string, Map<string, VisitSlot>>();
  for (const { id, date, time, updatedAt } of [...state.visitSlots, ...state.visits, ...imported]) {
    const byTime = slots.get(id) ?? new Map();
    const key = date + time;
    if ((byTime.get(key)?.updatedAt ?? '') < updatedAt) byTime.set(key, { id, date, time, updatedAt });
    slots.set(id, byTime);
  }
  for (const row of imported) {
    const prior = visits.get(row.id);
    if (!prior || row.updatedAt > prior.updatedAt) {
      visits.set(row.id, row);
      conflicts.delete(row.id);
    } else if (row.updatedAt === prior.updatedAt) {
      const observed = canonicalEvidence(row);
      const saved = canonicalEvidence(prior);
      if (observed !== saved) {
        conflicts.add(row.id);
        if (observed < saved) visits.set(row.id, row);
      }
    }
  }
  state.visits = [...visits.values()].sort(idOrder);
  state.visitConflicts = [...conflicts].sort();
  state.visitSlots = [...slots.entries()].sort(([a], [b]) => a.localeCompare(b)).flatMap(([, byTime]) =>
    [...byTime.values()].sort((a, b) => recentFirst(a, b) || a.date.localeCompare(b.date) || a.time.localeCompare(b.time))
      .slice(0, maxVisitSlots));
}

const normalizedEmail = (value: string) => value.trim().toLowerCase();
const normalizedPhone = (value: string) => value.replace(/\D/g, '');
function contactEvidence(intent: Handoff, visit: HostVisit) {
  const contacts = [
    [normalizedEmail(intent.email), normalizedEmail(visit.email)],
    [normalizedPhone(intent.phone), normalizedPhone(visit.phone)],
  ];
  const supplied = contacts.filter(([, observed]) => observed);
  const matches = supplied.filter(([asked, observed]) => asked === observed).length;
  return {
    matches,
    contradiction: supplied.some(([asked, observed]) => asked && asked !== observed),
    complete: matches > 0 && matches === supplied.length,
  };
}

type Pair = { intent: Handoff; exact: boolean };
type ApprovedTag = (match: Handoff['match']) => string | null;
type ExternalReservation = Pick<HostVisit, 'id' | 'date' | 'time' | 'partySize' | 'name' | 'email' | 'phone' | 'status'>;

function reservationFromHost(visit: HostVisit, intent?: Handoff): Reservation {
  const match = intent?.match;
  const changed = visit.updatedAt;
  const contact = visit.booker === 'verified'
    ? { email: visit.email, phone: visit.phone }
    : { email: '', phone: '' };
  const record: ExternalReservation = { id: visit.id, date: visit.date, time: visit.time, partySize: visit.partySize,
    name: visit.name, ...contact, status: visit.status };
  return {
    ...record, area: 'any', tableId: null, duration: visit.duration ?? 0, notes: '', staffNotes: '', occasion: '',
    source: 'online', createdAt: visit.createdAt ?? intent?.createdAt ?? changed,
    updatedAt: changed, version: 1, history: [], match: match ?? { kind: 'none' },
    ...(match ? {
      provenance: {
        system: 'OpenRes', environment: 'live', createdBy: 'guest', actor: 'host adapter',
        recordedAt: changed, floorPlan: '', floorPlanRevision: '',
        match: { source: 'calendar_feed', sourceId: match.fixture.id, reference: 'Verified host booking',
          capturedAt: intent.createdAt, recordedAt: changed },
      },
    } : {}),
  };
}

function eligibleForWrite(visit: HostVisit, today: string): boolean {
  if (visit.status === 'completed') return visit.date >= addDays(today, -30);
  return visit.date >= today && ['confirmed', 'arrived', 'seated'].includes(visit.status);
}

export function reconcile(state: HostState, today: string, tag: ApprovedTag, includeReadBack = false) {
  const linked: Record<string, string> = Object.create(null);
  const review: HostReview[] = [];
  const reservations: Reservation[] = [];
  const work: HostWork[] = [];
  const candidatesForReview: { visitId: string; intentId: string; fixtureId: string }[] = [];
  const visits = new Map(state.visits.map(row => [row.id, row]));
  const visitConflicts = new Set(state.visitConflicts);
  const exactByIntent = new Map<string, HostVisit[]>();
  const slotsByDate = new Map<string, VisitSlot[]>();
  const pairsByVisit = new Map<string, Pair[]>();
  const profilesById = new Map<string, HostProfile>();
  const profileConflicts = new Set<string>();
  const acknowledgments = new Set(state.acknowledgments.map(row => row.id));
  const queuedTags = new Set<string>();

  for (const visit of state.visits) {
    if (visit.intentId) exactByIntent.set(visit.intentId, [...(exactByIntent.get(visit.intentId) ?? []), visit]);
    if (visitConflicts.has(visit.id)) {
      review.push({ reason: 'visit_revision', intentIds: visit.intentId ? [visit.intentId] : [], visitIds: [visit.id] });
      continue;
    }
    const profile = visit.profile;
    if (!profile) continue;
    const previous = profilesById.get(profile.id);
    if (!previous || profile.updatedAt > previous.updatedAt) {
      profilesById.set(profile.id, profile);
      profileConflicts.delete(profile.id);
    } else if (profile.updatedAt === previous.updatedAt && canonicalEvidence(profile) !== canonicalEvidence(previous)) {
      profileConflicts.add(profile.id);
    }
  }
  for (const profileId of profileConflicts) {
    profilesById.delete(profileId);
    review.push({ reason: 'profile_revision', intentIds: [], visitIds: state.visits
      .filter(visit => visit.profile?.id === profileId).map(visit => visit.id).sort() });
  }
  for (const slot of state.visitSlots.length ? state.visitSlots : state.visits) {
    slotsByDate.set(slot.date, [...(slotsByDate.get(slot.date) ?? []), slot]);
  }

  for (const intent of [...state.intents].sort(idOrder)) {
    const explicit = exactByIntent.get(intent.id) ?? [];
    const exactIds = [...new Set([...(intent.visitId ? [intent.visitId] : []), ...explicit.map(row => row.id)])].sort();
    const issue = (reason: HostReview['reason'], visitIds: string[]) => review.push({ reason, intentIds: [intent.id], visitIds });
    let chosen: HostVisit | undefined;
    if (exactIds.length) {
      if (exactIds.length > 1) {
        issue('source_conflict', exactIds);
        continue;
      }
      chosen = visits.get(exactIds[0]);
      if (!chosen || visitConflicts.has(chosen.id)) continue;
      if (contactEvidence(intent, chosen).contradiction) {
        issue('contact_conflict', [chosen.id]);
        continue;
      }
    } else {
      const fixture = intent.match.fixture;
      const candidates = new Map<string, { visit: HostVisit; gap: number; contradiction: boolean; matches: number }>();
      for (const slot of slotsByDate.get(fixture.date) ?? []) {
        const visit = visits.get(slot.id);
        const gap = Math.abs(minutes(fixture.time) - minutes(slot.time));
        if (!visit || gap > kickoffWindowMinutes || visitConflicts.has(visit.id) || visit.status === 'waitlisted') continue;
        const { matches, contradiction } = contactEvidence(intent, visit);
        if (matches && gap < (candidates.get(visit.id)?.gap ?? Infinity)) candidates.set(visit.id, { visit, gap, matches, contradiction });
      }
      const ranked = [...candidates.values()].sort((a, b) => b.matches - a.matches || a.gap - b.gap || idOrder(a.visit, b.visit));
      const best = ranked[0];
      if (!best) continue;
      const tied = ranked.filter(candidate => candidate.matches === best.matches && candidate.gap === best.gap);
      if (tied.some(candidate => candidate.contradiction)) {
        issue('contact_conflict', tied.map(candidate => candidate.visit.id));
        continue;
      }
      if (tied.length > 1) {
        issue('ambiguous_visit', tied.map(candidate => candidate.visit.id));
        continue;
      }
      chosen = best.visit;
    }
    const pairs = pairsByVisit.get(chosen.id) ?? [];
    pairs.push({ intent, exact: exactIds.length > 0 });
    pairsByVisit.set(chosen.id, pairs);
  }

  for (const visit of [...state.visits].sort(idOrder)) {
    if (visitConflicts.has(visit.id)) continue;
    const pairs = pairsByVisit.get(visit.id) ?? [];
    const exactPairs = pairs.filter(pair => pair.exact);
    const exactFixtures = new Set(exactPairs.map(pair => pair.intent.match.fixture.id));
    const favoredFixture = exactFixtures.size === 1 ? exactPairs[0].intent.match.fixture.id : undefined;
    const choices = favoredFixture ? pairs.filter(pair => pair.intent.match.fixture.id === favoredFixture) : pairs;
    const incompatible = pairs.filter(pair => !choices.includes(pair));
    if (incompatible.length) review.push({ reason: 'fixture_conflict', visitIds: [visit.id],
      intentIds: incompatible.map(pair => pair.intent.id) });
    choices.sort((a, b) => b.intent.createdAt.localeCompare(a.intent.createdAt) || idOrder(a.intent, b.intent));
    const latest = choices[0]?.intent;
    let verified: Handoff | undefined;
    let approved: string | null = null;
    let reason: HostReview['reason'] | undefined;
    if (latest) {
      const fixture = latest.match.fixture;
      const disagree = choices.some(({ intent }) => intent.match.fixture.id !== fixture.id ||
        (intent.createdAt === latest.createdAt && intent.match.side !== latest.match.side));
      const emails = new Set(choices.map(({ intent }) => normalizedEmail(intent.email)).filter(Boolean));
      const phones = new Set(choices.map(({ intent }) => normalizedPhone(intent.phone)).filter(Boolean));
      if (disagree) reason = 'fixture_conflict';
      else if (emails.size > 1 || phones.size > 1) reason = 'contact_conflict';
      else {
        for (const { intent } of choices) linked[intent.id] = visit.id;
        if (fixture.date !== visit.date || Math.abs(minutes(fixture.time) - minutes(visit.time)) > kickoffWindowMinutes) reason = 'moved_visit';
        else if (visit.booker !== 'verified' || !contactEvidence(latest, visit).complete) reason = 'unverified_booker';
        else {
          approved = latest.match.side ? tag(latest.match) : null;
          if (latest.match.side && !approved) reason = 'unapproved_side';
          else verified = latest;
        }
      }
    }
    if (reason) review.push({ reason, visitIds: [visit.id], intentIds: choices.map(({ intent }) => intent.id).sort() });
    if (visit.nativeReservationId) continue;
    reservations.push(reservationFromHost(visit, verified));
    if (!verified) continue;
    // A newer choice must be corroborated in its own right, even if an older choice had an exact ID.
    if (!exactPairs.some(pair => pair.intent === verified)) {
      candidatesForReview.push({ visitId: visit.id, intentId: verified.id, fixtureId: verified.match.fixture.id });
      continue;
    }
    if (!eligibleForWrite(visit, today)) continue;

    const marker = `[OpenRes ${digest([visit.id]).slice(0, 24)}]`;
    const { home, away } = verified.match.fixture;
    // The adapter replaces only its own line with this marker in the visit notes.
    const note = `${marker} ${approved ?? 'Neutral'} for ${home} vs ${away}`.replace(/\s+/g, ' ');
    const noteId = digest(['visit_note', visit.id, note]);
    if (includeReadBack || (!acknowledgments.has(noteId) && !hasNote(visit.notes, note))) {
      work.push({ id: noteId, kind: 'visit_note', visitId: visit.id, intentId: verified.id, marker, note });
    }
    const profile = visit.profile && profilesById.get(visit.profile.id);
    if (approved && profile) {
      const tagId = digest(['profile_tag', profile.id, approved]);
      if (includeReadBack || (!queuedTags.has(tagId) && !acknowledgments.has(tagId) && !profile.tags.includes(approved))) {
        work.push({ id: tagId, kind: 'profile_tag', visitId: visit.id, intentId: verified.id, profileId: profile.id, tag: approved });
        queuedTags.add(tagId);
      }
    }
  }

  return {
    reservations,
    linked,
    candidates: candidatesForReview,
    pending: state.intents.length - Object.keys(linked).length,
    work,
    review,
    profiles: [...profilesById.values()].sort(idOrder),
  };
}

const workId = z.string().regex(/^[a-f0-9]{64}$/);
export const hostAcknowledgmentSchema = z.discriminatedUnion('kind', [
  z.strictObject({ id: workId, visitId: sourceId, kind: z.literal('visit_note'), notes: z.string().max(10000) }),
  z.strictObject({ id: workId, visitId: sourceId, kind: z.literal('profile_tag'), profileId: sourceId,
    tags: z.array(z.string().min(1).max(120)).max(100) }),
]);

const hasNote = (notes: string, expected: string) => notes.split(/\r?\n/).some(line => line.trim() === expected);

export function acknowledge(state: HostState, readback: z.infer<typeof hostAcknowledgmentSchema>, today: string, tag: ApprovedTag): boolean {
  const result = hostAcknowledgmentSchema.safeParse(readback);
  if (!result.success) return false;
  const observed = result.data;
  const item = reconcile(state, today, tag, true).work.find(item => item.id === observed.id && item.visitId === observed.visitId);
  if (!item) return false;
  const verified = item.kind === 'visit_note' && observed.kind === 'visit_note'
    ? hasNote(observed.notes, item.note)
    : item.kind === 'profile_tag' && observed.kind === 'profile_tag' && observed.profileId === item.profileId && observed.tags.includes(item.tag);
  if (!verified) return false;
  if (state.acknowledgments.some(row => row.id === item.id)) return true;
  if (item.kind === 'visit_note') {
    state.acknowledgments = state.acknowledgments.filter(row => row.kind !== item.kind || row.visitId !== item.visitId);
  }
  state.acknowledgments.push({ id: item.id, visitId: item.visitId, intentId: item.intentId, kind: item.kind });
  return true;
}

export function eraseHost(state: HostState, intentIds: string[], visitIds: string[]): void {
  const intents = new Set(intentIds);
  const visits = new Set(visitIds);
  state.intents = state.intents.filter(row => !intents.has(row.id));
  state.visits = state.visits.filter(row => !visits.has(row.id));
  state.visitSlots = state.visitSlots.filter(row => !visits.has(row.id));
  state.visitConflicts = state.visitConflicts.filter(id => !visits.has(id));
  state.acknowledgments = state.acknowledgments.filter(row => !intents.has(row.intentId) && !visits.has(row.visitId));
}
