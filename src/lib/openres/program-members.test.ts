// @vitest-environment node
import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as joinPath } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { venue } from '@/config/venue';
import { POST as guestProgram } from '@/app/api/openres/program/route';
import { addDays, venueNow, type Reservation } from './model';
import { standingMail } from './program-mail';
import { join, redeem, requestChallenge, tokenFor } from './program-members';
import { programFixtures } from './program-rules';
import type { Choice, Member } from './program-state';
import { attestFixture } from './service';
import { readSettings, withProgram } from './store';

vi.mock('server-only', () => ({}));
vi.mock('next/server', async importOriginal => ({
  ...await importOriginal<typeof import('next/server')>(), after: vi.fn(),
}));

const folder = mkdtempSync(joinPath(tmpdir(), 'openres-program-members-test-'));
const file = joinPath(folder, 'synthetic.sqlite');
const programDefaults = { ...venue.program };
const originalSupporters = venue.supporters;
const now = new Date('2027-03-14T17:00:00.000Z');
const day = venueNow(now).date;
const example = { email: 'one@example.test', phone: '2125550100' };
const minute = 60000;
const at = (offset: number) => new Date(now.getTime() + offset * minute);
let db: Database.Database;

beforeAll(async () => {
  vi.stubEnv('OPENRES_DEMO', '1');
  vi.stubEnv('OPENRES_SQLITE_PATH', file);
  vi.stubEnv('OPENRES_SEED', '0');
  vi.stubEnv('VERCEL', '');
  await readSettings();
  db = new Database(file);
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(now);
  Object.assign(venue.program, { enabled: true, enrollment: true, policyVersion: 'synthetic-v1', windowDays: 14 });
  venue.supporters = { seasonStartMonth: 7, levels: [1, 2, 5], teams: [] };
  db.exec('DELETE FROM openres_program; DELETE FROM openres_reservations; DELETE FROM openres_limits; DELETE FROM openres_access_audit;');
});
afterEach(() => {
  Object.assign(venue.program, programDefaults);
  venue.supporters = originalSupporters;
  vi.useRealTimers();
});
afterAll(() => {
  db.close();
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

const state = () => withProgram(({ program }) => program, false);
const demoChoice = (side: 'home' | 'away' = 'home'): Choice => ({
  kind: 'fixture', side,
  fixture: programFixtures(day, []).find(f => f.date === addDays(day, 1))!,
});
const enroll = (id: string, standingEmails: boolean, match = demoChoice(), when = now) =>
  withProgram(({ program }) => join(program, 'handoff', { id, ...example, match, join: true, standingEmails }, when), false);
const act = (action: 'confirm' | 'leave' | 'stop', token: string, when = now) =>
  withProgram(inventory => redeem(inventory, action, token, when));
const memberFor = (index: number, standingEmails = true): Member => ({
  id: 'member-' + index, tag: 'North team', email: `supporter-${index}@example.test`,
  phone: String(2125550200 + index), joinedAt: now.toISOString(),
  policy: venue.program.policyVersion, source: 'import', standingEmails,
});
function completed(member: Member, daysAgo: number): Reservation {
  const date = addDays(day, -daysAgo);
  const fixture = { id: 'fixture-' + date, date, time: '18:00', home: 'North team', away: 'South team', competition: 'Synthetic' };
  return {
    id: randomUUID(), date, time: fixture.time, partySize: 2, area: 'any', tableId: null, duration: 90,
    name: 'Synthetic Supporter', email: member.email, phone: member.phone, notes: '', staffNotes: '', occasion: '',
    status: 'completed', source: 'online', match: { kind: 'fixture', fixture, side: 'home' },
    createdAt: now.toISOString(), updatedAt: now.toISOString(), version: 1, history: [],
    provenance: {
      system: 'OpenRes', environment: 'live', createdBy: 'guest', actor: 'Synthetic host', recordedAt: now.toISOString(),
      floorPlan: '', floorPlanRevision: '', match: { source: 'calendar_feed', sourceId: fixture.id, recordedAt: now.toISOString() },
    },
  };
}

describe('supporter enrollment', () => {
  it('requires confirmation and keeps team consent independent from standing mail and per-club membership', async () => {
    const first = demoChoice();
    await withProgram(({ program }) => {
      program.host.intents.push({
        id: 'first', ...example, match: first, partySize: 2, time: first.fixture.time, teamUpdates: true, createdAt: now.toISOString(),
      });
    });
    const north = (await enroll('first', false, first))!;
    expect(await enroll('first', false, first)).toBeUndefined();
    expect((await state()).members).toEqual([]);
    const northToken = tokenFor('confirm', north.id);
    const northConfirmed = await act('confirm', northToken);
    expect(northConfirmed).toMatchObject({ ok: true, kind: 'join' });
    await expect(act('confirm', northToken)).rejects.toMatchObject({ status: 409 });

    const south = (await enroll('south', true, demoChoice('away')))!;
    await act('confirm', tokenFor('confirm', south.id));
    let program = await state();
    expect(program.members).toMatchObject([
      { tag: 'North team', standingEmails: false }, { tag: 'South team', standingEmails: true },
    ]);
    expect(program.host.intents).toMatchObject([{ teamUpdates: true }]);

    const southId = program.members.find(m => m.tag === 'South team')!.id;
    await act('stop', tokenFor('stop', southId));
    expect((await state()).members).toMatchObject([
      { tag: 'North team', standingEmails: false }, { tag: 'South team', standingEmails: false },
    ]);
    const leave = 'leave' in northConfirmed ? northConfirmed.leave! : '';
    await act('leave', leave);
    expect((await state()).members).toMatchObject([{ tag: 'South team' }]);
    const rejoin = (await enroll('rejoin', true))!;
    await act('confirm', tokenFor('confirm', rejoin.id));
    await act('leave', leave);
    program = await state();
    expect(program.members).toMatchObject([
      { tag: 'South team', standingEmails: false }, { tag: 'North team', standingEmails: true },
    ]);
    expect(program.host.intents).toMatchObject([{ teamUpdates: true }]);
  });

  it('rejects expired, altered, and stale-policy challenges across transactions', async () => {
    const expired = (await enroll('expiring', true))!;
    await expect(act('confirm', tokenFor('confirm', expired.id), at(30))).rejects.toMatchObject({ status: 409 });
    expect((await state()).members).toHaveLength(0);

    const pending = (await enroll('new-policy', true, demoChoice(), at(31)))!;
    const valid = tokenFor('confirm', pending.id);
    await expect(act('confirm', valid + 'forged', at(32))).rejects.toMatchObject({ status: 409 });
    await expect(act('confirm', tokenFor('leave', pending.id), at(32))).rejects.toMatchObject({ status: 409 });
    venue.program.policyVersion = 'synthetic-v2';
    await expect(act('confirm', valid, at(32))).rejects.toMatchObject({ status: 409 });
    expect(await state()).toMatchObject({ members: [], challenges: [{ id: pending.id }] });
  });
});

describe('early-access requests', () => {
  it('uses a generic public response while requiring the selected club, exact contact, and minimum level', async () => {
    const member = memberFor(1);
    const match = demoChoice();
    await withProgram(({ program, reservations }) => {
      program.members.push(member);
      program.holds.push({ fixtureId: match.fixture.id, date: match.fixture.date, time: match.fixture.time, opensOn: match.fixture.date, minLevel: 2 });
      reservations.push(completed(member, 1));
    });
    const submit = (override: Partial<{ email: string; phone: string; match: Choice }> = {}) => {
      const selected = override.match ?? match;
      return guestProgram(new Request('http://127.0.0.1/api/openres/program', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'request', id: randomUUID(), name: 'Synthetic Guest', partySize: 2,
          email: override.email ?? member.email, phone: override.phone ?? member.phone,
          match: { ...selected, fixture: attestFixture(selected.fixture, now) },
        }),
      }));
    };
    expect(await (await submit()).json()).toEqual({ ok: true });
    expect((await state()).challenges).toHaveLength(0);
    await withProgram(({ reservations }) => { reservations.push(completed(member, 2)); });
    for (const input of [{ email: 'another@example.test' }, { phone: '2125550109' }, { match: demoChoice('away') }]) {
      const response = await submit(input);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ ok: true });
    }
    expect((await state()).challenges).toHaveLength(0);

    const accepted = await submit();
    expect(await accepted.json()).toEqual({ ok: true });
    const challenge = (await state()).challenges[0];
    expect(challenge).toMatchObject({ kind: 'request', memberId: member.id, partySize: 2 });
    expect((await state()).requests).toHaveLength(0);
    expect(await act('confirm', tokenFor('confirm', challenge.id))).toMatchObject({ ok: true, kind: 'request' });
    expect((await state()).requests).toMatchObject([{ memberId: member.id, partySize: 2 }]);
    expect(await withProgram(({ reservations }) => reservations)).toHaveLength(2);
  });

  it('rechecks eligibility before redeeming a previously issued request', async () => {
    const member = memberFor(1);
    const match = demoChoice();
    await withProgram(({ program, reservations }) => {
      program.members.push(member);
      program.holds.push({ fixtureId: match.fixture.id, date: match.fixture.date, time: match.fixture.time, opensOn: match.fixture.date, minLevel: 1 });
      reservations.push(completed(member, 1));
    });
    const challenge = (await withProgram(inventory => requestChallenge(inventory, {
      id: 'first-request', name: 'Synthetic Guest', match, email: member.email, phone: member.phone, partySize: 2,
    }, now)))!;
    await withProgram(({ program }) => { program.holds[0].minLevel = 2; }, false);
    await expect(act('confirm', tokenFor('confirm', challenge.id))).rejects.toMatchObject({ status: 409 });
    expect((await state()).requests).toHaveLength(0);
    await act('leave', tokenFor('leave', member.id));
    await expect(act('confirm', tokenFor('confirm', challenge.id))).rejects.toMatchObject({ status: 409 });
  });
});

describe('standing mail', () => {
  it('previews without sending, pauses delivery, and retries a failure with the same key', async () => {
    const optedIn = memberFor(1);
    const optedOut = memberFor(2, false);
    await withProgram(({ program, reservations }) => {
      program.members.push(optedIn, optedOut);
      reservations.push(completed(optedIn, 1), completed(optedOut, 1));
    });
    const fake = vi.fn().mockRejectedValueOnce(new Error('synthetic provider failure')).mockResolvedValue(true);
    expect(await standingMail(false, 'Manager', now, fake)).toEqual({ due: 1, sent: 0, failed: 0 });
    expect(fake).not.toHaveBeenCalled();
    expect((await state()).sends).toEqual([]);
    await expect(standingMail(true, 'Manager', now, fake)).rejects.toMatchObject({ status: 409, message: 'Standing mail is paused.' });
    await withProgram(({ program }) => { program.mailing = true; }, false);
    expect(await standingMail(true, 'Manager', now, fake)).toEqual({ due: 1, sent: 0, failed: 1 });
    expect((await state()).sends).toEqual([]);
    expect(await standingMail(true, 'Manager', at(1), fake)).toEqual({ due: 1, sent: 1, failed: 0 });
    expect(fake.mock.calls).toHaveLength(2);
    expect(fake.mock.calls[0][1]).toEqual(fake.mock.calls[1][1]);
    expect(fake.mock.calls[1][0]).toMatchObject({ to: optedIn.email,
      text: expect.stringMatching(/1 match this season[\s\S]*#stop\.[\s\S]*#leave\./),
    });
    expect(await standingMail(true, 'Manager', at(2), fake)).toEqual({ due: 0, sent: 0, failed: 0 });
    expect((await state()).sends).toMatchObject([{ memberId: optedIn.id, sent: true }]);
    await expect(standingMail(true, 'Manager', at(3))).rejects.toMatchObject({ status: 409, message: 'Standing delivery is unavailable.' });
  });

  it('checks consent again after claiming work and drops a later withdrawn send', async () => {
    const first = memberFor(1), second = memberFor(2);
    await withProgram(({ program, reservations }) => {
      program.mailing = true;
      program.members.push(first, second);
      reservations.push(completed(first, 1), completed(second, 1));
    });
    const fake = vi.fn(async () => {
      await act('stop', tokenFor('stop', second.id));
      return true;
    });
    expect(await standingMail(true, 'Manager', now, fake)).toEqual({ due: 2, sent: 1, failed: 1 });
    expect(fake).toHaveBeenCalledTimes(1);
    expect((await state()).sends).toMatchObject([{ memberId: first.id, sent: true }]);
  });

  it('sends one monthly summary for the leading club across multiple memberships', async () => {
    const first = memberFor(1);
    const second = { ...first, tag: 'South team', id: 'other-club' };
    const south = completed(second, 10);
    if (south.match.kind === 'fixture') south.match.side = 'away';
    await withProgram(({ program, reservations }) => {
      program.mailing = true;
      program.members.push(second, first);
      reservations.push(south, completed(first, 12), completed(first, 13));
    });
    const fake = vi.fn().mockResolvedValue(true);
    const run = new Date('2027-04-01T16:00:00Z');
    const results = await Promise.all([standingMail(true, 'Manager', run, fake), standingMail(true, 'Manager', run, fake)]);
    expect(results.reduce((n, r) => n + r.sent, 0)).toBe(1);
    expect(fake).toHaveBeenCalledOnce();
    expect(fake.mock.calls[0][0].subject).toContain('North team');
  });

  it('accounts for completed sends and outstanding claims within the daily cap', async () => {
    const candidates = Array.from({ length: 103 }, (_, index) => memberFor(index + 1));
    await withProgram(({ program, reservations }) => {
      program.members.push(...candidates);
      reservations.push(...candidates.map(member => completed(member, 1)));
      program.sends.push(
        { memberId: candidates[0].id, key: 'sent', day, claimedAt: at(-30).getTime(), sent: true },
        { memberId: candidates[1].id, key: 'pending', day, claimedAt: at(-1).getTime(), sent: false },
      );
    });
    const fake = vi.fn().mockResolvedValue(true);
    expect(await standingMail(false, 'Manager', now, fake)).toEqual({ due: 98, sent: 0, failed: 0 });
    expect(fake).not.toHaveBeenCalled();
    expect((await state()).sends).toHaveLength(2);
    expect(await standingMail(false, 'Manager', at(16), fake)).toEqual({ due: 99, sent: 0, failed: 0 });
  });
});
