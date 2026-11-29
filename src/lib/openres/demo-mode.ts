import 'server-only';
import { createHmac, randomBytes } from 'node:crypto';
import { exampleVenue } from '@/config/example-venue';
import { venue } from '@/config/venue';

const bundledVenue = JSON.stringify(venue) === JSON.stringify(exampleVenue);

declare global {
  var openresPublicDemoSecret: Buffer | undefined;
}

export function publicDemoMode() {
  if (process.env.OPENRES_PUBLIC_DEMO !== '1') return false;
  if (!bundledVenue) throw new Error('The public demo requires the bundled example venue.');
  return true;
}

export function localMode() {
  return process.env.OPENRES_PUBLIC_DEMO !== '1' &&
    process.env.OPENRES_DEMO === '1' &&
    process.env.NODE_ENV !== 'production' &&
    !process.env.VERCEL;
}

export function suppressOutboundIntegrations() {
  return publicDemoMode() || localMode();
}

export function publicDemoHour(timestamp = Date.now()) {
  return Math.floor(timestamp / 3_600_000);
}

export function publicDemoSecret(timestamp = Date.now()) {
  globalThis.openresPublicDemoSecret ??= randomBytes(32);
  return createHmac('sha256', globalThis.openresPublicDemoSecret)
    .update(String(publicDemoHour(timestamp)))
    .digest();
}

export function publicDemoReservationId(requestId: string, now: Date) {
  const id = createHmac('sha256', publicDemoSecret(now.getTime()))
    .update(`openres:demo-reservation:${requestId}`)
    .digest();
  id[6] = (id[6] & 0x0f) | 0x40;
  id[8] = (id[8] & 0x3f) | 0x80;
  const hex = id.subarray(0, 16).toString('hex');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}
