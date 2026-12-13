// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => ({ currentStaff: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/lib/openres/auth', () => auth);
vi.mock('@/config/venue', async importOriginal => {
  const { venue } = await importOriginal<typeof import('@/config/venue')>();
  return {
    venue: {
      ...venue,
      program: { ...venue.program, enabled: true },
      supporters: { ...venue.supporters, teams: [{ name: 'North', competition: 'Cup Women', tag: 'North Women' }] },
    },
  };
});

import { GET, PATCH, POST } from './route';
import { emptyProgram } from '@/lib/openres/program-state';
import { suppressionKeys } from '@/lib/openres/program-rules';
import { readSettings } from '@/lib/openres/store';
import { venueNow } from '@/lib/openres/model';

const folder = mkdtempSync(join(tmpdir(), 'openres-host-import-test-'));
const file = join(folder, 'synthetic.sqlite');
const endpoint = 'https://openres.example.test/api/openres/program/host';
const manager = { actor: 'Test manager', manager: true };
const guestEmail = 'synthetic@example.test';
let db: Database.Database;

const request = (method = 'GET', payload?: unknown, origin?: string) => new Request(endpoint, {
  method, headers: { 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}) },
  ...(payload ? { body: JSON.stringify(payload) } : {}),
});
const batch = () => {
  const now = new Date();
  const updatedAt = now.toISOString();
  const date = venueNow(now).date;
  const visit = {
    id: 'visit-1', intentId: 'intent-1', email: guestEmail, name: 'Private Synthetic Name', status: 'confirmed',
    date, time: '18:00', partySize: 2, booker: 'verified', updatedAt,
    profile: { id: 'profile-1', updatedAt, notes: ['Private synthetic note'] },
  };
  const intent = {
    id: 'intent-1', email: guestEmail, time: '18:00', partySize: 2, createdAt: updatedAt,
    match: { kind: 'fixture', side: 'home', fixture: { id: 'historical-fixture', date, time: '18:00', home: 'North', away: 'South', competition: 'Cup Women' } },
  };
  return { visits: [visit], intents: [intent] };
};
const snapshot = () => db.prepare('SELECT payload FROM openres_program').get();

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
  db.exec('DELETE FROM openres_program; DELETE FROM openres_access_audit;');
});
afterAll(() => {
  db.close();
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

it('requires manager access and same-origin mutations', async () => {
  auth.currentStaff.mockResolvedValueOnce(null).mockResolvedValueOnce({ actor: 'Staff', manager: false });
  expect((await GET(request())).status).toBe(401);
  expect((await POST(request('POST', { action: 'preview', ...batch() }))).status).toBe(403);
  expect((await POST(request('POST', { action: 'preview', ...batch() }, 'https://other.example.test'))).status).toBe(403);
  expect(snapshot()).toBeUndefined();
});

it('previews without writing, commits atomically once, and rejects a stale different import', async () => {
  const rows = batch();
  const preview = await POST(request('POST', { action: 'preview', ...rows }));
  expect(preview.headers.get('cache-control')).toBe('private, no-store');
  expect(await preview.json()).toMatchObject({ revision: 0, addedVisits: 1, addedIntents: 1, work: 2, linked: 1 });
  expect(snapshot()).toBeUndefined();

  const payload = { action: 'commit', revision: 0, ...rows };
  expect(await (await POST(request('POST', payload))).json()).toMatchObject({ revision: 1, changed: true, addedVisits: 1, addedIntents: 1 });
  const saved = snapshot();
  for (let replay = 0; replay < 2; replay++) {
    expect(await (await POST(request('POST', payload))).json()).toMatchObject({ revision: 1, changed: false, addedVisits: 0, addedIntents: 0 });
    expect(snapshot()).toEqual(saved);
  }
  const different = { ...payload, visits: [{ ...rows.visits[0], id: 'visit-2' }] };
  expect((await POST(request('POST', different))).status).toBe(409);
  expect(snapshot()).toEqual(saved);
  expect(db.prepare('SELECT count(*) AS count FROM openres_reservations').get()).toEqual({ count: 0 });

  const response = await GET(request());
  expect(response.headers.get('cache-control')).toBe('private, no-store');
  const text = await response.text();
  expect(text).not.toMatch(/Private Synthetic Name|Private synthetic note|synthetic@example/);
  expect(JSON.parse(text)).toMatchObject({ revision: 1, work: [{ kind: 'visit_note' }, { kind: 'profile_tag' }] });
  const auditRows = db.prepare('SELECT scope FROM openres_access_audit').all();
  expect(JSON.stringify(auditRows)).not.toMatch(/visit-1|profile-1|intent-1|Private Synthetic Name|synthetic@example/);
});

it('reports a conflicting historical choice and rolls back the entire rejected commit', async () => {
  const rows = batch();
  const duplicate = { ...rows.intents[0], partySize: 3 };
  const conflict = { ...rows, intents: [...rows.intents, duplicate] };
  expect(await (await POST(request('POST', { action: 'preview', ...conflict }))).json()).toMatchObject({ conflictingIntents: 1 });
  expect((await POST(request('POST', { action: 'commit', revision: 0, ...conflict }))).status).toBe(409);
  expect(snapshot()).toBeUndefined();
  const consent = { ...rows, intents: [{ ...rows.intents[0], teamUpdates: true }] };
  expect((await POST(request('POST', { action: 'commit', revision: 0, ...consent }))).status).toBe(400);
  expect(snapshot()).toBeUndefined();
});

it('suppresses erased guest evidence, including a profile under a different address', async () => {
  const state = emptyProgram();
  state.suppressed = suppressionKeys({ email: guestEmail }, { profile: 'profile-1' });
  db.prepare('INSERT INTO openres_program (id, payload) VALUES (1, ?)').run(JSON.stringify(state));
  const saved = snapshot();
  const rows = batch();
  rows.visits[0].email = 'different@example.test';
  const result = await POST(request('POST', { action: 'commit', revision: 0, ...rows }));
  expect(await result.json()).toMatchObject({ changed: false, skipped: 2, addedVisits: 0, addedIntents: 0 });
  expect(snapshot()).toEqual(saved);
});

it('accepts exact note readback without clearing the separate profile-tag work', async () => {
  await POST(request('POST', { action: 'commit', revision: 0, ...batch() }));
  const queue = await (await GET(request())).json();
  const note = queue.work.find((row: { kind: string }) => row.kind === 'visit_note');
  const readback = { id: note.id, kind: note.kind, visitId: note.visitId, notes: note.marker };
  const saved = snapshot();
  expect((await PATCH(request('PATCH', readback))).status).toBe(409);
  expect(snapshot()).toEqual(saved);
  expect(await (await PATCH(request('PATCH', { ...readback, notes: `Original note\n${note.note}` }))).json()).toEqual({ acknowledged: true });
  expect(await (await GET(request())).json()).toMatchObject({ revision: 2, work: [{ kind: 'profile_tag' }] });
});

it('returns only candidate identifiers until the adapter supplies independently verified linkage', async () => {
  const rows = batch();
  const visit = { ...rows.visits[0], intentId: undefined };
  const post = (revision: number, visits: object[]) => POST(request('POST', { action: 'commit', revision, visits, intents: rows.intents }));
  expect((await post(0, [visit])).status).toBe(200);
  expect(await (await GET(request())).json()).toMatchObject({
    candidates: [{ intentId: 'intent-1', visitId: 'visit-1', fixtureId: 'historical-fixture' }], work: [],
  });
  const corrected = { ...rows.visits[0], updatedAt: new Date(Date.parse(visit.updatedAt) + 1000).toISOString() };
  expect((await post(1, [corrected])).status).toBe(200);
  expect(await (await GET(request())).json()).toMatchObject({
    candidates: [], work: [{ kind: 'visit_note' }, { kind: 'profile_tag' }],
  });
});
