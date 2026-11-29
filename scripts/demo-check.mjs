import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cp, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const work = join(root, '.openres');
const next = join(root, 'node_modules', 'next', 'dist', 'bin', 'next');
const shutdown = new AbortController();
const interrupt = () => shutdown.abort(new Error('Interrupted'));
process.once('SIGINT', interrupt);
process.once('SIGTERM', interrupt);

async function useDemo(dir, action) {
  const server = spawn(process.execPath, [next, 'dev', '--hostname', '127.0.0.1', '--port', '0'], {
    cwd: dir,
    env: {
      PATH: process.env.PATH,
      NODE_ENV: 'development',
      NEXT_IGNORE_INCORRECT_LOCKFILE: '1',
      NEXT_TELEMETRY_DISABLED: '1',
      NO_COLOR: '1',
      OPENRES_DEMO: '1',
      OPENRES_SEED: '1',
      OPENRES_SQLITE_PATH: join(dir, 'demo.sqlite'),
    },
    stdio: ['ignore', 'pipe', 'ignore'],
  });

  let failure = '';
  const closed = new Promise(resolve => {
    server.once('error', error => { failure = error.code || 'spawn error'; });
    server.once('close', (code, signal) => {
      failure ||= signal || String(code);
      resolve();
    });
  });
  let output = '';
  let origin;
  server.stdout.setEncoding('utf8');
  server.stdout.on('data', chunk => {
    if (origin) return;
    output = (output + chunk).slice(-4096);
    const port = output.match(/Local:\s+http:\/\/127\.0\.0\.1:([1-9]\d*)\s/)?.[1];
    if (port) origin = `http://127.0.0.1:${port}`;
  });

  try {
    const deadline = Date.now() + 30_000;
    while (!origin && !failure && Date.now() < deadline) {
      await delay(50, undefined, { signal: shutdown.signal });
    }
    assert(origin && !failure, failure
      ? `Next demo exited during startup (${failure})`
      : 'Next demo did not announce its loopback port within 30 seconds');

    async function request(apiPath, options = {}) {
      const { body, token, method = 'GET' } = options;
      let response;
      try {
        response = await fetch(`${origin}/api/openres/${apiPath}`, {
          method,
          redirect: 'manual',
          signal: AbortSignal.any([shutdown.signal, AbortSignal.timeout(30_000)]),
          headers: {
            Origin: origin,
            ...(body ? { 'Content-Type': 'application/json' } : {}),
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: body && JSON.stringify(body),
        });
        return { status: response.status, data: await response.json() };
      } catch (error) {
        throw new Error(`${method} ${apiPath.split(/[?/]/)[0]} returned no JSON response (${error.name})`);
      }
    }

    await action(request);
  } finally {
    server.kill('SIGTERM');
    const stopped = await Promise.race([closed.then(() => true), delay(5_000, false, { ref: false })]);
    if (!stopped) {
      server.kill('SIGKILL');
      await closed;
    }
  }
}

const partySize = 12;
const time = '18:00';
async function availability(request, date) {
  const query = new URLSearchParams({ partySize: String(partySize), area: 'any' });
  if (date) query.set('date', date);
  const { status, data } = await request(`availability?${query}`);
  assert.equal(status, 200, 'Availability HTTP status');
  assert(data.local && data.enabled && Array.isArray(data.slots), 'Demo availability must be enabled');
  return data;
}

async function desk(request, date) {
  const { status, data } = await request(`desk?date=${date}`);
  assert.equal(status, 200, 'Staff desk HTTP status');
  assert(data.local && data.manager, 'Local staff desk must have demo manager access');
  return data.reservations;
}

async function verifyBooking(request, winner, token) {
  const records = await desk(request, winner.date);
  const bookings = records.filter(record => record.time === time && record.partySize === partySize && record.status !== 'cancelled');
  assert.equal(bookings.length, 1, 'The staff desk must show one current booking for the contested slot');
  const [staff] = bookings;
  assert(staff.id === winner.id && staff.name === winner.name && staff.email === winner.email,
    'The staff desk must show the winning guest and booking ID');
  assert.equal(staff.status, 'confirmed', 'Staff booking status');
  assert.equal(staff.source, 'online', 'Staff booking source');
  assert.equal(staff.tableId, '15+16', 'Staff booking table combination');

  const { status, data } = await request(`reservations/${winner.id}`, { token });
  assert.equal(status, 200, 'Guest management HTTP status');
  const guest = data.reservation;
  assert(guest.id === staff.id && guest.name === staff.name && guest.email === staff.email,
    'The private link must show the same winning guest and booking ID');
  assert(guest.date === staff.date && guest.time === staff.time && guest.partySize === staff.partySize
    && guest.status === 'confirmed', 'The private link must show the confirmed slot');
  assert(!Object.hasOwn(guest, 'tableId'), 'The guest view must keep the table assignment private');

  const { slots } = await availability(request, winner.date);
  assert(!slots.some(slot => slot.time === time), 'The confirmed booking must remove the slot from availability');
  return guest;
}

let dir;
try {
  await mkdir(work, { recursive: true });
  dir = await mkdtemp(join(work, 'demo-check-'));
  // Keep Next-generated files and environment file discovery inside the temporary project.
  await Promise.all(['src', 'public', 'package.json', 'package-lock.json', 'next.config.ts', 'tsconfig.json']
    .map(path => cp(join(root, path), join(dir, path), { recursive: true })));

  let seedDate;
  let seedIds;
  let winner;
  let otherGuest;
  let token;
  await useDemo(dir, async request => {
    ({ date: seedDate } = await availability(request));
    assert(/^\d{4}-\d{2}-\d{2}$/.test(seedDate), 'Availability must return the venue date');
    const tomorrow = new Date(`${seedDate}T00:00:00Z`);
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    const date = tomorrow.toISOString().slice(0, 10);
    seedIds = (await desk(request, seedDate)).map(record => record.id).sort();
    assert.equal(seedIds.length, 6, 'The fresh demo must contain six sample bookings');

    const { slots } = await availability(request, date);
    assert(slots.some(slot => slot.time === time && slot.areas.includes('tables')),
      'The demo must offer the chosen 12-person dining-room slot before booking');
    const guests = ['A', 'B'].map(label => ({
      id: randomUUID(), requestKey: randomUUID(), date, time, partySize, area: 'any',
      name: `Demo Booking ${label}`, email: `demo-booking-${label.toLowerCase()}@example.com`,
    }));
    const results = await Promise.all(guests.map(body => request('reservations', { method: 'POST', body })));
    assert.deepEqual(results.map(result => result.status).sort(), [201, 409], 'Concurrent booking HTTP statuses');
    const conflict = results.find(result => result.status === 409);
    assert(/table was just booked/i.test(conflict.data.error), 'The rejected request must report a booking conflict');
    const winnerIndex = results.findIndex(result => result.status === 201);
    const receipt = results[winnerIndex].data;
    winner = guests[winnerIndex];
    otherGuest = guests.find(guest => guest.id !== winner.id);
    assert(receipt.reservation.id === winner.id, 'The creation receipt must match the winning request');
    assert(receipt.emailed === false, 'Demo reservations must not send email');
    assert(typeof receipt.token === 'string' && receipt.token.length > 0, 'The confirmation must include a private link token');
    token = receipt.token;
    await verifyBooking(request, winner, token);
    console.log('PASS seeded demo, available slot, one booking and one conflict, staff and guest views');
  });

  await useDemo(dir, async request => {
    const guest = await verifyBooking(request, winner, token);
    const seeds = await desk(request, seedDate);
    assert.deepEqual(seeds.map(record => record.id).sort(), seedIds, 'The same sample bookings must survive a full restart');
    console.log('PASS winning booking, table combination, private link and seeded bookings survived restart');

    const cancellation = await request(`reservations/${winner.id}`, {
      method: 'PATCH', token, body: { version: guest.version, status: 'cancelled' },
    });
    assert.equal(cancellation.status, 200, 'Guest cancellation HTTP status');
    assert.equal(cancellation.data.reservation.status, 'cancelled', 'Guest cancellation status');
    const { slots } = await availability(request, winner.date);
    assert(slots.some(slot => slot.time === time), 'Cancelling must reopen the original 12-person slot');
    const replacement = await request('reservations', { method: 'POST', body: otherGuest });
    assert.equal(replacement.status, 201, 'The previously rejected guest can book the released tables');
    await verifyBooking(request, otherGuest, replacement.data.token);
    console.log('PASS guest cancellation released both tables and the other party booked the same slot');

    const seated = seeds.find(record => record.status === 'seated');
    assert(seated, 'The seeded service must have a seated party to finish');
    const completed = await request('desk', {
      method: 'PATCH', body: { id: seated.id, version: seated.version, status: 'completed' },
    });
    assert.equal(completed.status, 200, 'Finish visit HTTP status');
    assert.equal(completed.data.reservation.status, 'completed', 'Finished service status');
    const history = await request('desk?view=guests');
    assert.equal(history.status, 200, 'Manager guest history HTTP status');
    const visit = history.data.visits.find(row => row.id === seated.id);
    assert(visit?.status === 'completed' && visit.name === seated.name, 'Manager history must show the completed visit');
    console.log('PASS staff finished a seated visit and the manager guest book recorded it');
  });
} catch (error) {
  console.error(`FAIL demo check: ${error.message}`);
  process.exitCode = 1;
} finally {
  process.removeListener('SIGINT', interrupt);
  process.removeListener('SIGTERM', interrupt);
  if (dir) await rm(dir, { recursive: true, force: true });
}
