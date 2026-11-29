// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  send: vi.fn(),
  payment: { currency: 'USD' },
}));
vi.mock('server-only', () => ({}));
vi.mock('resend', () => ({
  Resend: class {
    emails = { send: mocks.send };
  },
}));
vi.mock('@/config/payments', () => ({ paymentAdapter: mocks.payment }));

import { publicDemoMode, suppressOutboundIntegrations } from './demo-mode';
import { sendOfferEmail, sendReservationEmail } from './email';
import type { Reservation } from './model';
import { depositProvider } from './payment-provider';
import { readReservations } from './store';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe('public demo integration isolation', () => {
  it('suppresses both email paths and hides a configured deposit provider', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('OPENRES_PUBLIC_DEMO', '1');
    vi.stubEnv('RESEND_API_KEY', 'email-key-for-tests');
    vi.stubEnv('OPENRES_EMAIL_FROM', 'send@example.invalid');
    vi.stubEnv('OPENRES_BASE_URL', 'https://demo.example.invalid');

    const reservation = (await readReservations()).find((record) => record.status === 'confirmed')!;
    const offered: Reservation = {
      ...reservation,
      status: 'waitlisted',
      offer: { tableId: '11', offeredAt: reservation.createdAt, expiresAt: reservation.updatedAt },
    };
    expect(publicDemoMode()).toBe(true);
    expect(suppressOutboundIntegrations()).toBe(true);
    expect(depositProvider()).toBeNull();
    expect(await sendReservationEmail(reservation)).toBe(false);
    expect(await sendOfferEmail(offered)).toBe(false);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  it('keeps the local preview disconnected from a configured payment provider', () => {
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('OPENRES_PUBLIC_DEMO', '0');
    vi.stubEnv('OPENRES_DEMO', '1');
    vi.stubEnv('VERCEL', '');
    expect(depositProvider()).toBeNull();
  });

  it('leaves venue integration configuration accessible in ordinary production', () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('OPENRES_PUBLIC_DEMO', '0');
    vi.stubEnv('OPENRES_DEMO', '1');
    expect(publicDemoMode()).toBe(false);
    expect(suppressOutboundIntegrations()).toBe(false);
    expect(depositProvider()).toBe(mocks.payment);
  });
});
