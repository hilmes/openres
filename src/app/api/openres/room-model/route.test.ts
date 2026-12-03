// @vitest-environment node
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GET } from './route';
import { currentStaff } from '@/lib/openres/auth';

vi.mock('server-only', () => ({}));
vi.mock('@/lib/openres/auth', () => ({ currentStaff: vi.fn() }));

const model = Buffer.from('676c544602000000300000001c0000004a534f4e7b226173736574223a7b2276657273696f6e223a22322e30227d7d20', 'hex');
let directory: string;
let file: string;

function request(host = 'https://example.com', query = '') {
  return new Request(`${host}/api/openres/room-model${query}`);
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'openres-room-model-'));
  file = join(directory, 'staff-room.glb');
  await writeFile(file, model);
  vi.stubEnv('OPENRES_STAFF_ROOM_MODEL', file);
  vi.stubEnv('OPENRES_PUBLIC_DEMO', '0');
  vi.stubEnv('OPENRES_DEMO', '0');
  vi.mocked(currentStaff).mockReset().mockResolvedValue(null);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

it('serves the configured model to a staff member with private response headers', async () => {
  vi.mocked(currentStaff).mockResolvedValue({ actor: 'Host', manager: false });
  await writeFile(join(directory, 'another.glb'), 'different contents');
  const response = await GET(request(undefined, '?path=another.glb'));
  expect(response.status).toBe(200);
  expect(response.headers.get('Content-Type')).toBe('model/gltf-binary');
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
  expect(Buffer.from(await response.arrayBuffer())).toEqual(model);
});

it('requires sign-in outside loopback preview', async () => {
  expect((await GET(request())).status).toBe(401);
  vi.stubEnv('OPENRES_DEMO', '1');
  vi.stubEnv('VERCEL', '');
  expect((await GET(request())).status).toBe(401);
  expect((await GET(request('http://127.0.0.1:4020'))).status).toBe(200);
});

it('returns 404 in the public demo even with a model and staff access', async () => {
  vi.stubEnv('OPENRES_PUBLIC_DEMO', '1');
  vi.mocked(currentStaff).mockResolvedValue({ actor: 'Host', manager: false });
  const response = await GET(request());
  expect(response.status).toBe(404);
  expect(response.headers.get('Cache-Control')).toBe('private, no-store');
  expect(currentStaff).not.toHaveBeenCalled();
});

it('reports unavailable models without returning the configured path', async () => {
  vi.mocked(currentStaff).mockResolvedValue({ actor: 'Host', manager: false });
  await rm(file);
  const response = await GET(request());
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: 'Room model unavailable.' });
  vi.stubEnv('OPENRES_STAFF_ROOM_MODEL', 'staff-room.glb');
  expect((await GET(request())).status).toBe(404);
});
