// @vitest-environment node
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { buildBook } from '@/lib/openres/program-book';
import { programDesk } from '@/lib/openres/program-desk';
import { removeMembers } from '@/lib/openres/program-members';
import { suppressionKeys } from '@/lib/openres/program-rules';
import { readSettings, withProgram } from '@/lib/openres/store';
import { POST } from './route';

const auth = vi.hoisted(() => ({ currentStaff: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/openres/auth', () => auth);
vi.mock('@/config/venue', async importOriginal => {
  const { venue } = await importOriginal<typeof import('@/config/venue')>();
  return { venue: {
    ...venue,
    program: { ...venue.program, enabled: true, enrollment: true, policyVersion: 'synthetic-v1' },
    supporters: { ...venue.supporters, teams: [
      { name: 'North', competition: 'Cup Women', tag: 'North Women' },
      { name: 'South', competition: 'Cup Women', tag: 'South Women' },
    ] },
  } };
});

const folder = mkdtempSync(join(tmpdir(), 'openres-migration-test-'));
const file = join(folder, 'synthetic.sqlite');
const endpoint = 'https://openres.example.test/api/openres/program/migration';
const manager = { actor: 'Test manager', manager: true };
let db: Database.Database;
const day = '2026-10-03';
const at = day + 'T22:00:00Z';
const later = '2026-10-04T19:30:00Z';
const fixture = (id: string) => ({ id, date: day, time: '18:00', home: 'North', away: 'South', competition: 'Cup Women' });
const proof = (kind: string, reference: string) => ({ kind, source: 'synthetic-adapter', reference });
const joinClub = (id: string, email: string, phone: string, tag = 'North Women') => ({
  kind: 'join', id, at, email, phone, tag, policy: 'synthetic-v1', source: 'handoff', proof: proof('verified_enrollment', id),
});
const checkin = (id: string, phone: string, fixtureId: string, side = 'home') => ({
  kind: 'checkin', id, at, phone, match: { kind: 'fixture', fixture: fixture(fixtureId), side }, proof: proof('verified_door', id),
});
const events = [
  joinClub('active-member', 'active@example.test', '2125550101'),
  joinClub('withdrawn-member', 'withdrawn@example.test', '2125550102'),
  checkin('valid-door', '2125550101', 'kept-match'),
  checkin('duplicate-door', '2125550101', 'kept-match'),
  checkin('reversed-door', '2125550101', 'reversed-match'),
  checkin('duplicate-reversed', '2125550101', 'reversed-match'),
  { kind: 'leave', id: 'withdrawal', memberId: 'withdrawn-member', at: later, proof: proof('withdrawal', 'withdrawal') },
  { kind: 'reverse_checkin', id: 'reverse', checkinId: 'reversed-door', at: later, proof: proof('staff_reversal', 'reverse') },
];
const state = () => withProgram(({ program }) => program, false);
const snapshot = () => db.prepare('SELECT payload FROM openres_program').get();
const post = (payload: unknown, origin?: string) => POST(new Request(endpoint, {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}) },
  body: JSON.stringify(payload),
}));

beforeAll(async () => {
  vi.stubEnv('OPENRES_DEMO', '1');
  vi.stubEnv('OPENRES_SQLITE_PATH', file);
  vi.stubEnv('OPENRES_SEED', '0');
  vi.stubEnv('VERCEL', '');
  await readSettings();
  db = new Database(file);
});
beforeEach(() => {
  auth.currentStaff.mockResolvedValue(manager);
  db.exec('DELETE FROM openres_program; DELETE FROM openres_access_audit; DELETE FROM openres_reservations;');
});
afterAll(() => {
  db.close();
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

it('authorizes managers only and checks the request origin before any writes', async () => {
  auth.currentStaff.mockResolvedValueOnce(null).mockResolvedValueOnce({ actor: 'Staff', manager: false });
  expect((await post({ action: 'preview', events })).status).toBe(401);
  expect((await post({ action: 'preview', events })).status).toBe(403);
  expect((await post({ action: 'commit', revision: 0, events }, 'https://elsewhere.example.test')).status).toBe(403);
  expect(snapshot()).toBeUndefined();
});

it('previews and imports verified events, deduplicates credit, and does not reactivate a local withdrawal', async () => {
  const preview = await post({ action: 'preview', events });
  expect(preview.headers.get('cache-control')).toBe('private, no-store');
  expect(await preview.json()).toMatchObject({
    status: 'preview', revision: 0, canCommit: true, members: 1, checkins: 1, withdrawnMembers: 1, reversedCheckins: 2, conflicts: {},
  });
  expect(snapshot()).toBeUndefined();
  expect(await (await post({ action: 'commit', revision: 0, events })).json()).toMatchObject({
    revision: 1, status: 'applied', changed: true, members: 1, checkins: 1,
  });
  const program = await state();
  expect(program.members).toMatchObject([{ email: 'active@example.test', tag: 'North Women', standingEmails: false, source: 'handoff' }]);
  expect(program.checkins).toMatchObject([{ match: { fixture: { id: 'kept-match' } } }]);
  expect(program.sends).toHaveLength(0);
  expect(program.checkins[0].id).toMatch(/^[\da-f-]{36}$/);
  const [person] = await withProgram(inventory => buildBook(inventory, '2026-10-04').people());
  expect(person.teams).toMatchObject([{ tag: 'North Women', attended: 1 }]);
  expect(person.teamEmails).toHaveLength(0);
  expect(db.prepare('SELECT count(*) AS count FROM openres_reservations').get()).toEqual({ count: 0 });
  const saved = snapshot();
  for (let replay = 0; replay < 2; replay++) {
    expect(await (await post({ action: 'commit', revision: 0, events: [...events].reverse() })).json()).toEqual({
      revision: 1, status: 'applied', changed: false,
    });
    expect(snapshot()).toEqual(saved);
  }
  await withProgram(({ program }) => {
    removeMembers(program, new Set([program.members[0].id]));
    program.checkins = [];
  }, false);
  await post({ action: 'commit', revision: 2, events });
  expect(await state()).toMatchObject({ revision: 2, members: [], checkins: [] });
});

it('rolls back with the original batch and keeps a non-identifying replay marker', async () => {
  await post({ action: 'commit', revision: 0, events });
  expect((await programDesk('Test manager', true)).manager?.revision).toBe(1);
  expect((await post({ action: 'rollback', revision: 0, events })).status).toBe(409);
  expect((await post({ action: 'rollback', revision: 1, events: events.slice(0, -1) })).status).toBe(409);
  expect(await (await post({ action: 'rollback', revision: 1, events })).json()).toEqual({ revision: 2, status: 'rolled_back', changed: true });
  const program = await state();
  expect(program).toMatchObject({ revision: 2, members: [], checkins: [], migration: { revision: 2, status: 'rolled_back' } });
  expect(JSON.stringify(program)).not.toMatch(/active@example|withdrawn@example|2125550101|synthetic-adapter|kept-match|withdrawal/);
  expect(await (await post({ action: 'commit', revision: 2, events })).json()).toEqual({ revision: 2, status: 'rolled_back', changed: false });
  expect(await (await post({ action: 'rollback', revision: 1, events })).json()).toEqual({ revision: 2, status: 'rolled_back', changed: false });
  const audit = JSON.stringify(db.prepare('SELECT scope FROM openres_access_audit').all());
  expect(audit).not.toMatch(/@|2125550101|active-member|kept-match/);
});

it('restores existing native observations exactly and removes provisional identity matches on rollback', async () => {
  const initial = await withProgram(inv => {
    for (const [id, email] of [['kept-match', 'active@example.test'], ['prior-match', '']]) {
      inv.reservations.push({
        id, name: 'Test Guest', email, phone: '2125550101', date: day, time: '18:00', partySize: 2, duration: 90,
        tableId: '11', area: 'any', source: 'online', status: 'completed', notes: '', staffNotes: '', occasion: '',
        version: 1, createdAt: at, updatedAt: at, history: [], match: { kind: 'fixture', fixture: fixture(id), side: 'home' },
        provenance: { system: 'OpenRes', actor: 'Guest', createdBy: 'guest', environment: 'live', recordedAt: at,
          floorPlan: '', floorPlanRevision: '', match: { source: 'calendar_feed', sourceId: id, recordedAt: at } },
      });
    }
    buildBook(inv, '2026-10-05').review.observe();
    return structuredClone(inv.program.creditReview);
  });
  expect(initial?.observed).toHaveLength(2);
  const revision = (await state()).revision;
  expect((await post({ action: 'commit', revision, events })).ok).toBe(true);
  expect((await state()).creditReview).not.toEqual(initial);
  expect((await post({ action: 'rollback', revision: revision + 1, events })).ok).toBe(true);
  const restored = await state();
  expect(restored.creditReview).toEqual(initial);
  expect(restored.migration?.priorObservations).toBeUndefined();
});

it('refuses rollback after a later edit and preserves an occupied target on commit', async () => {
  await post({ action: 'commit', revision: 0, events });
  await withProgram(({ program }) => { program.steps.entry = 1; }, false);
  const saved = snapshot();
  expect((await post({ action: 'rollback', revision: 2, events })).status).toBe(409);
  expect(snapshot()).toEqual(saved);
  db.exec('DELETE FROM openres_program');
  await withProgram(({ program }) => {
    program.checkins.push({ id: 'existing', phone: '2125550100', actor: 'Staff', at, match: { kind: 'fixture', fixture: fixture('existing'), side: 'away' } });
  });
  const existing = snapshot();
  expect((await post({ action: 'commit', revision: 1, events })).status).toBe(409);
  expect(snapshot()).toEqual(existing);
});

it('reports contradictory sides or contact policy evidence and skips erased records', async () => {
  const contradictory = [
    ...events, checkin('contradiction', '2125550101', 'kept-match', 'away'),
    { ...joinClub('stale-policy', 'stale@example.test', '2125550103'), policy: 'stale' },
  ];
  const preview = await post({ action: 'preview', events: contradictory });
  expect(await preview.json()).toMatchObject({ canCommit: false, conflicts: { side: 1, tag_or_policy: 1 } });
  expect((await post({ action: 'commit', revision: 0, events: contradictory })).status).toBe(409);
  expect(snapshot()).toBeUndefined();
  await withProgram(({ program }) => {
    program.suppressed = suppressionKeys({ email: 'active@example.test', phone: '2125550101' });
  }, false);
  expect(await (await post({ action: 'commit', revision: 1, events })).json()).toMatchObject({
    revision: 2, members: 0, checkins: 0, suppressed: 5,
  });
  expect(await state()).toMatchObject({ members: [], checkins: [] });
});
