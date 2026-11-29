import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { access, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const next = join(root, 'node_modules', 'next', 'dist', 'bin', 'next');
const dir = await mkdtemp(join(tmpdir(), 'openres-public-demo-'));
const clock = join(dir, 'clock');
const preload = join(dir, 'clock.mjs');
const preview = join(dir, 'preview.sqlite');
const before = '2026-11-29T17:59:59.999Z';
const after = '2026-11-29T18:00:00.000Z';
const bookingDate = '2026-11-30';
const banner = 'Public demo · Synthetic reservations';
const sentinel = 'PRIVATE_DEMO_TEST';
const first = { id: randomUUID(), requestKey: randomUUID(), date: bookingDate, time: '18:00', partySize: 12 };
const second = { ...first, id: randomUUID(), requestKey: randomUUID() };
const privateFields = {
  name: sentinel, email: 'private-demo-test@example.com', phone: '+12125550100',
  notes: sentinel, staffNotes: sentinel, occasion: sentinel,
  match: { kind: 'fixture', fixture: { id: sentinel, date: bookingDate, time: '18:00', home: sentinel, away: 'Test club', competition: sentinel }, side: 'home' },
  teamUpdates: true,
};

async function setClock(iso) {
  await writeFile(clock + '.next', String(Date.parse(iso)));
  await rename(clock + '.next', clock);
}

async function withServer(publicDemo, run) {
  const server = spawn(process.execPath, ['--import', preload, next, 'start', '--hostname', '127.0.0.1', '--port', '0'], {
    cwd: root,
    env: {
      PATH: process.env.PATH,
      NODE_ENV: 'production',
      NEXT_BUILD_DIR: process.env.NEXT_BUILD_DIR || '.next',
      NEXT_TELEMETRY_DISABLED: '1',
      OPENRES_PUBLIC_DEMO: publicDemo ? '1' : '0',
      OPENRES_DEMO: '1',
      OPENRES_SEED: '0',
      OPENRES_SQLITE_PATH: preview,
      OPENRES_TOKEN_SECRET: 'test-only-unrelated-venue-management-secret',
      OPENRES_STAFF_USERS: '[]',
      OPENRES_BASE_URL: '',
      DATABASE_URL: 'postgres://127.0.0.1:1/demo_must_not_connect',
      RESEND_API_KEY: 'test-only-email-key',
      OPENRES_EMAIL_FROM: 'openres@example.invalid',
      OPENRES_DEMO_CHECK_CLOCK: clock,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  let exited = false;
  let error;
  const closed = new Promise(resolve => {
    server.once('error', (event) => { error = event; });
    server.once('close', () => { exited = true; resolve(); });
  });
  const read = (data) => { output += data.toString(); };
  server.stdout.on('data', read);
  server.stderr.on('data', read);
  try {
    let port;
    for (let attempt = 0; attempt < 300 && !exited; attempt++) {
      port = output.match(/Local:\s+http:\/\/127\.0\.0\.1:([1-9]\d*)/)?.[1];
      if (port && output.includes('Ready in')) break;
      await delay(100);
    }
    assert(port && !exited && output.includes('Ready in'), error?.message || output || 'Next did not start on loopback');
    const origin = `http://127.0.0.1:${port}`;
    await run(async (path, { method = 'GET', body, token } = {}) => {
      const response = await fetch(origin + path, {
        method,
        redirect: 'manual',
        signal: AbortSignal.timeout(10_000),
        headers: {
          Origin: origin,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: body && JSON.stringify(body),
      });
      const text = await response.text();
      for (const value of [sentinel, privateFields.email, privateFields.phone]) assert(!text.includes(value), `${path} echoed a submitted detail`);
      return {
        status: response.status,
        text,
        data: response.headers.get('Content-Type')?.startsWith('application/json') ? JSON.parse(text) : undefined,
      };
    });
  } catch (error) {
    console.error(output);
    throw error;
  } finally {
    server.kill('SIGTERM');
    await closed;
  }
  assert(!output.includes('OUTBOUND_DEMO_FETCH'), 'The app called an outbound integration');
}

try {
  await setClock(before);
  await writeFile(preload, `
    import { readFileSync } from 'node:fs';
    const RealDate = Date;
    function DemoDate(...args) {
      if (!new.target) return new RealDate(DemoDate.now()).toString();
      return Reflect.construct(RealDate, args.length ? args : [DemoDate.now()], new.target);
    }
    Object.setPrototypeOf(DemoDate, RealDate);
    DemoDate.prototype = RealDate.prototype;
    DemoDate.parse = RealDate.parse;
    DemoDate.UTC = RealDate.UTC;
    DemoDate.now = () => Number(readFileSync(process.env.OPENRES_DEMO_CHECK_CLOCK, 'utf8'));
    globalThis.Date = DemoDate;
    const realFetch = globalThis.fetch;
    globalThis.fetch = (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
        console.error('OUTBOUND_DEMO_FETCH');
        throw new Error('Outbound fetch is disabled for this check');
      }
      return realFetch(input, init);
    };
  `);

  const base = '/api/openres';
  await withServer(true, async request => {
    for (const path of ['/book', '/staff', '/manage', '/missing-demo-page']) {
      const page = await request(path);
      assert.equal(page.status, path === '/missing-demo-page' ? 404 : 200, path);
      assert(page.text.includes(banner), `Missing banner on ${path}`);
    }
    assert.equal((await request('/staff/login')).status, 307);
    assert.equal((await request(base + '/login', { method: 'POST', body: { username: sentinel, password: sentinel } })).status, 403);
    assert.deepEqual((await request(base + '/fixtures')).data.fixtures, []);
    const seeded = await request(base + '/desk');
    assert.equal(seeded.status, 200);
    assert.equal(seeded.data.manager, true);
    assert.equal(seeded.data.reservations.length, 6);
    await assert.rejects(access(preview), { code: 'ENOENT' });
    console.log('PASS production pages show the banner and open a seeded desk without a staff account or venue database');

    const create = (body) => request(base + '/reservations', { method: 'POST', body: { ...body, ...privateFields } });
    const results = await Promise.all([create(first), create(second)]);
    assert.deepEqual(results.map(result => result.status).sort(), [201, 409]);
    const winnerIndex = results.findIndex(result => result.status === 201);
    const winningInput = [first, second][winnerIndex];
    const { reservation, token, emailed, payment } = results[winnerIndex].data;
    assert.notEqual(reservation.id, winningInput.id);
    assert.equal(emailed, false);
    assert.equal(payment, undefined);
    const guest = base + '/reservations/' + reservation.id;
    const retry = await create(winningInput);
    assert.equal(retry.status, 200);
    assert.equal(retry.data.token, token);
    assert.equal((await request(guest, { token })).status, 200);
    const guestEdit = await request(guest, { method: 'PATCH', token, body: { ...privateFields, version: reservation.version, partySize: 11 } });
    assert.equal(guestEdit.status, 200);
    assert.equal(guestEdit.data.reservation.partySize, 11);
    assert.equal(guestEdit.data.emailed, false);
    const deskForBooking = base + '/desk?date=' + bookingDate;
    const desk = (await request(deskForBooking)).data;
    assert.equal(desk.reservations.length, 1);
    assert.equal(desk.reservations[0].id, reservation.id);
    assert.equal(desk.reservations[0].tableId, '15+16');
    assert.equal(desk.reservations[0].provenance.environment, 'public_demo');
    const staff = await request(base + '/desk', { method: 'POST', body: { ...privateFields, id: randomUUID(), date: bookingDate, time: '19:00', partySize: 2 } });
    assert.equal(staff.status, 201);
    assert.equal(staff.data.emailed, false);
    assert.match(staff.data.reservation.name, /^Demo Guest [0-9A-F]{6}$/);
    assert.match(staff.data.reservation.email, /@example\.invalid$/);
    const staffEdit = await request(base + '/desk', { method: 'PATCH', body: { ...privateFields, id: staff.data.reservation.id, version: 1, partySize: 3 } });
    assert.equal(staffEdit.status, 200);
    assert.equal(staffEdit.data.reservation.partySize, 3);
    assert.equal(staffEdit.data.reservation.staffNotes, '');
    assert.equal(staffEdit.data.reservation.phone, '');
    assert.equal(staffEdit.data.reservation.occasion, '');
    assert.deepEqual(staffEdit.data.reservation.match, { kind: 'none' });
    assert.equal(staffEdit.data.reservation.teamUpdates, undefined);
    const staffWaitlist = await request(base + '/desk', { method: 'POST', body: { ...privateFields, id: randomUUID(), date: bookingDate, time: '19:00', partySize: 2, waitlist: true } });
    assert.equal(staffWaitlist.status, 201);
    const patchWaitlist = (tableId) => request(base + '/desk', {
      method: 'PATCH',
      body: { id: staffWaitlist.data.reservation.id, version: staffWaitlist.data.reservation.version, tableId },
    });
    assert.equal((await patchWaitlist(sentinel)).status, 400);
    assert.equal((await patchWaitlist('11')).status, 200);
    assert.equal((await request(base + '/export?date=' + bookingDate)).status, 200);
    assert.equal((await request(base + '/desk?view=guests')).status, 200);
    console.log('PASS conflicting guest bookings serialize and guest and staff updates keep synthetic data only');

    const settings = desk.settings;
    const settingsPath = base + '/settings';
    const set = (body) => request(settingsPath, { method: 'PUT', body: { ...settings, ...body } });
    assert.equal((await set({ deposit: { ...settings.deposit, enabled: true } })).status, 409);
    assert.equal((await set({ waitlistOffers: true })).status, 409);
    assert.equal((await set({ leadMinutes: 45 })).status, 200);
    assert.equal((await request(deskForBooking)).data.settings.leadMinutes, 45);
    await setClock(after);
    const reset = await request(deskForBooking);
    assert.equal(reset.status, 200);
    assert.equal(reset.data.reservations.length, 0);
    assert.equal(reset.data.settings.leadMinutes, settings.leadMinutes);
    assert.equal((await request(base + '/desk')).data.reservations.length, 6);
    assert.equal((await request(guest, { token })).status, 401);
    const fresh = await create(winningInput);
    assert.equal(fresh.status, 201);
    assert.notEqual(fresh.data.reservation.id, reservation.id);
    assert.equal((await request(base + '/reservations/' + fresh.data.reservation.id, { token })).status, 401);
    console.log('PASS the UTC hour boundary restores seed inventory and settings and invalidates old private links');
  });

  await withServer(false, async request => {
    const page = await request('/book');
    assert.equal(page.status, 200);
    assert(!page.text.includes(banner));
    assert.equal((await request('/staff')).status, 307);
    assert.equal((await request('/staff/login')).status, 200);
    assert.equal((await request(base + '/desk')).status, 401);
    await assert.rejects(access(preview), { code: 'ENOENT' });
    console.log('PASS the same production build keeps staff access gated when the public demo is off');
  });
} catch (error) {
  console.error('FAIL', error);
  process.exitCode = 1;
} finally {
  await rm(dir, { recursive: true, force: true });
}
