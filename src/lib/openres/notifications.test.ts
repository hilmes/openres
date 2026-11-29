// @vitest-environment node
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

const providers = vi.hoisted(() => ({
  send: vi.fn(),
  acceptedSmsKeys: new Set<string>(),
  replace: vi.fn(),
  currentStaff: vi.fn(),
  paid: false,
  smsInstalled: true,
  demo: false,
}));
vi.mock("server-only", () => ({}));
vi.mock("@/config/sms", () => ({
  get smsAdapter() { return providers.smsInstalled ? { send: providers.send } : null; },
  smsReminderHours: 24,
}));
vi.mock("@/config/supporter-audience", () => ({ supporterAudienceAdapter: { replace: providers.replace } }));
vi.mock("@/config/payments", () => ({
  paymentAdapter: {
    currency: "usd",
    resume: async () => ({ clientSecret: "test-secret" }),
    create: async () => ({ id: "fake", clientSecret: "test-secret" }),
    status: async () => ({ paid: providers.paid, amount: 4000 }),
  },
}));
vi.mock("./demo-mode", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./demo-mode")>();
  return { ...actual, suppressOutboundIntegrations: () => providers.demo && actual.suppressOutboundIntegrations() };
});
vi.mock("./store", async (importOriginal) => ({
  ...await importOriginal<typeof import("./store")>(),
  withSupporterSyncLock: <T>(run: () => Promise<T>) => run(),
}));
vi.mock("./auth", async (importOriginal) => ({
  ...await importOriginal<typeof import("./auth")>(),
  currentStaff: providers.currentStaff,
}));

import { GET as availability } from "@/app/api/openres/availability/route";
import { POST as scheduled } from "@/app/api/openres/notifications/route";
import { POST as book } from "@/app/api/openres/reservations/route";
import { PATCH as edit, POST as pay } from "@/app/api/openres/reservations/[id]/route";
import { POST as retain } from "@/app/api/openres/retention/route";
import { POST as sync } from "@/app/api/openres/supporters/route";
import { DEFAULT_SETTINGS, NO_DEPOSIT, type Settings } from "./model";
import { advanceWaitlist, createReservation, updateReservation } from "./service";
import { readReservation, readSettings } from "./store";

const folder = mkdtempSync(join(tmpdir(), "openres-notifications-test-"));
const file = join(folder, "notifications.sqlite");
const now = new Date("2026-11-12T21:00:00Z");
const date = "2026-11-13";
const phone = "+1 212 555 0100";
const schedulerSecret = "example-synthetic-scheduler-secret";
const fixture = { id: "synthetic-fixture", date, time: "18:00", home: "Home FC", away: "Away FC", competition: "Test Cup" };
let db: Database.Database;

function settings(patch: Partial<Settings> = {}) {
  db.prepare("UPDATE openres_settings SET payload = ? WHERE id = 1").run(JSON.stringify({
    ...structuredClone(DEFAULT_SETTINGS), enabled: true, ...patch,
  }));
}
function request(route: string, payload: unknown = {}, options: { method?: string; token?: string; origin?: string } = {}) {
  return new Request(`https://example.com/api/openres/${route}`, {
    method: options.method || "POST",
    headers: {
      "Content-Type": "application/json",
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      ...(options.origin ? { Origin: options.origin } : {}),
    },
    body: JSON.stringify(payload),
  });
}
function input(patch = {}) {
  return { id: randomUUID(), requestKey: randomUUID(), date, time: "18:00", partySize: 2, area: "any", name: "Synthetic Guest", email: `${randomUUID()}@example.com`, phone: "", ...patch };
}
async function guestBooking(patch = {}) {
  const response = await book(request("reservations", input(patch)));
  expect(response.status).toBe(201);
  return response.json();
}
function guestEdit(booking: { reservation: { id: string; version: number }; token: string }, changes: Record<string, unknown>) {
  const { id, version } = booking.reservation;
  return edit(request(`reservations/${id}`, { version, ...changes }, { method: "PATCH", token: booking.token }), { params: Promise.resolve({ id }) });
}
function scheduler() {
  return scheduled(request("notifications", {}, { token: schedulerSecret }));
}

beforeAll(async () => {
  vi.stubEnv("OPENRES_DEMO", "1");
  vi.stubEnv("OPENRES_SQLITE_PATH", file);
  vi.stubEnv("OPENRES_SEED", "0");
  vi.stubEnv("VERCEL", "");
  vi.stubEnv("OPENRES_NOTIFICATION_SECRET", schedulerSecret);
  await readSettings();
  db = new Database(file);
});
beforeEach(() => {
  vi.resetAllMocks();
  providers.acceptedSmsKeys.clear();
  providers.send.mockImplementation(async ({ idempotencyKey }: { idempotencyKey: string }) => {
    providers.acceptedSmsKeys.add(idempotencyKey);
  });
  providers.paid = false;
  providers.demo = false;
  providers.smsInstalled = true;
  vi.setSystemTime(now);
  db.exec("DELETE FROM openres_reservations; DELETE FROM openres_limits; DELETE FROM openres_access_audit;");
  settings();
});
afterAll(() => {
  db.close();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

it("requests an international number only for guest SMS opt-in and sends once through the normal booking route", async () => {
  const available = await availability(new Request(`https://example.com/api/openres/availability?date=${date}`));
  expect(await available.json()).toMatchObject({ smsEnabled: true });
  await guestBooking();
  expect(providers.send).not.toHaveBeenCalled();
  expect((await book(request("reservations", input({ smsConsent: true })))).status).toBe(400);
  const staff = await createReservation(input({ smsConsent: true, source: "phone" }), "Staff", undefined, now);
  expect(staff.reservation.smsConsent).toBeUndefined();

  const booking = input({ phone, smsConsent: true });
  const responses = await Promise.all(Array.from({ length: 2 }, () => book(request("reservations", booking))));
  expect(responses.map((response) => response.status).sort()).toEqual([200, 201]);
  const receipt = await responses[0].json();
  expect(receipt.reservation.smsConsent).toBe(true);
  const storedConsent = (await readReservation(booking.id))?.smsConsent;
  expect(storedConsent).toMatchObject({ at: now.toISOString(), confirmation: now.toISOString() });
  expect(providers.send.mock.calls.every(([message]) => (
    message.to === "+12125550100" && message.idempotencyKey === `openres/${booking.id}/sms/confirmation`
  ))).toBe(true);
  expect(providers.acceptedSmsKeys.size).toBe(1);
  providers.send.mockClear();
  expect((await book(request("reservations", booking))).status).toBe(200);
  expect(providers.send).not.toHaveBeenCalled();
});

it("does not expose SMS opt-in or send for uninstalled adapters or in demo mode", async () => {
  providers.smsInstalled = false;
  const booking = await guestBooking({ phone, smsConsent: true });
  expect(booking.reservation.smsConsent).toBeUndefined();
  providers.smsInstalled = true;
  providers.demo = true;
  const available = await availability(new Request(`https://example.com/api/openres/availability?date=${date}`));
  expect(await available.json()).not.toHaveProperty("smsEnabled");
  await guestBooking({ phone, smsConsent: true });
  expect((await scheduler()).status).toBe(200);
  expect(providers.send).not.toHaveBeenCalled();
  expect(providers.replace).not.toHaveBeenCalled();
});

it("retries an interrupted confirmation, delivers the 24-hour reminder once, and stops after withdrawal", async () => {
  providers.send.mockRejectedValueOnce(new Error("network unavailable"));
  const booking = await guestBooking({ phone, smsConsent: true });
  expect((await readReservation(booking.reservation.id))?.smsConsent).not.toHaveProperty("confirmation");
  expect((await scheduled(request("notifications"))).status).toBe(401);
  expect((await scheduled(request("notifications", {}, { token: "invalid" }))).status).toBe(401);
  expect((await scheduler()).status).toBe(200);
  expect(providers.send.mock.calls[0][0].idempotencyKey).toBe(providers.send.mock.calls[1][0].idempotencyKey);
  vi.setSystemTime(new Date("2026-11-12T22:59:59Z"));
  expect(await (await scheduler()).json()).toMatchObject({ sms: { accepted: 0, failed: 0 } });
  vi.setSystemTime(new Date("2026-11-12T23:00:00Z"));
  expect(await (await scheduler()).json()).toMatchObject({ sms: { accepted: 1, failed: 0 } });
  expect(providers.send.mock.lastCall?.[0].idempotencyKey).toMatch(/\/reminder$/);
  expect(await (await scheduler()).json()).toMatchObject({ sms: { accepted: 0, failed: 0 } });

  vi.setSystemTime(now);
  const withdrawn = await guestBooking({ phone, smsConsent: true });
  expect((await guestEdit(withdrawn, { smsConsent: false })).status).toBe(200);
  expect(await readReservation(withdrawn.reservation.id)).toMatchObject({
    history: expect.arrayContaining([expect.objectContaining({ actor: "Guest", action: "Stopped reservation texts" })]),
  });
  vi.setSystemTime(new Date("2026-11-12T23:00:00Z"));
  expect(await (await scheduler()).json()).toMatchObject({ sms: { accepted: 0, failed: 0 } });
});

it("waits for a waitlist offer to be accepted or a deposit to be paid", async () => {
  settings({ waitlistOffers: true });
  const waiting = await guestBooking({ phone, smsConsent: true, waitlist: true });
  expect(providers.send).not.toHaveBeenCalled();
  const [offered] = await advanceWaitlist(date, now);
  expect(offered?.id).toBe(waiting.reservation.id);
  waiting.reservation.version = offered.version;
  expect((await guestEdit(waiting, { status: "confirmed" })).status).toBe(200);
  expect(providers.send).toHaveBeenCalledTimes(1);

  settings({ deposit: { ...NO_DEPOSIT, enabled: true, perGuest: 2000 } });
  const pending = await guestBooking({ phone, smsConsent: true });
  expect(pending.payment.clientSecret).toBe("test-secret");
  expect((await scheduler()).status).toBe(200);
  expect(providers.send).toHaveBeenCalledTimes(1);
  providers.paid = true;
  const { id } = pending.reservation;
  expect((await pay(request(`reservations/${id}`, {}, { token: pending.token }), { params: Promise.resolve({ id }) })).status).toBe(200);
  expect(providers.send).toHaveBeenCalledTimes(2);
});

it("syncs only manager-approved audience requests, removes withdrawals and erasures, and keeps contacts out of response and audit", async () => {
  const optedIn = { match: { kind: "fixture", fixture, side: "home" }, teamUpdates: true };
  const older = await guestBooking({ ...optedIn, email: "withdraw@example.com" });
  vi.setSystemTime(new Date(now.getTime() + 60_000));
  const recent = await guestBooking({ ...optedIn, email: "withdraw@example.com", time: "19:00" });
  const erased = await guestBooking({ ...optedIn, email: "erasure@example.com" });
  await guestBooking({ ...optedIn, email: "other@example.com", teamUpdates: false });

  expect((await sync(request("supporters"))).status).toBe(401);
  providers.currentStaff.mockResolvedValue({ actor: "Host", manager: false });
  expect((await sync(request("supporters"))).status).toBe(403);
  providers.currentStaff.mockResolvedValue({ actor: "Manager", manager: true });
  expect((await sync(request("supporters", {}, { origin: "https://another.example" }))).status).toBe(403);
  expect(providers.replace).not.toHaveBeenCalled();

  const response = await sync(request("supporters"));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ status: "synced", count: 2 });
  expect(providers.replace).toHaveBeenLastCalledWith(expect.arrayContaining([
    { email: "erasure@example.com", team: "Home FC" },
    { email: "withdraw@example.com", team: "Home FC" },
  ]));
  expect(providers.replace.mock.lastCall?.[0]).toHaveLength(2);

  expect((await guestEdit(older, { teamUpdates: false })).status).toBe(200);
  expect((await readReservation(recent.reservation.id))?.teamUpdates).toBeUndefined();
  expect((await scheduler()).status).toBe(200);
  expect(providers.replace).toHaveBeenLastCalledWith([{ email: "erasure@example.com", team: "Home FC" }]);

  const cancelled = await guestEdit(erased, { status: "cancelled" });
  expect(cancelled.status).toBe(200);
  const retention = await retain(request("retention", { action: "erase", id: erased.reservation.id }));
  expect(retention.status).toBe(200);
  expect(await (await sync(request("supporters"))).json()).toEqual({ status: "synced", count: 0 });
  expect(providers.replace).toHaveBeenLastCalledWith([]);

  const audit = db.prepare("SELECT actor, action, scope FROM openres_access_audit WHERE action = 'supporter_audience_sync'").all();
  expect(audit).toEqual(expect.arrayContaining([
    { actor: "Manager", action: "supporter_audience_sync", scope: "records=2" },
    { actor: "Notification scheduler", action: "supporter_audience_sync", scope: "records=1" },
    { actor: "Manager", action: "supporter_audience_sync", scope: "records=0" },
  ]));
  expect(JSON.stringify(audit)).not.toContain("@example.com");
});

it("keeps the private deposit form available after SMS consent is withdrawn", async () => {
  settings({ deposit: { ...NO_DEPOSIT, enabled: true, perGuest: 2000 } });
  const pending = await guestBooking({ phone, smsConsent: true });
  const withdrawal = await guestEdit(pending, { smsConsent: false });
  expect(withdrawal.status).toBe(200);
  expect(await withdrawal.json()).toMatchObject({ depositPayable: true, emailed: false });
  expect(providers.send).not.toHaveBeenCalled();
});

it("removes the old team without enrolling the guest in their new team", async () => {
  const match = { kind: "fixture", fixture, side: "home" };
  const booking = await guestBooking({ match, teamUpdates: true, email: "supporter@example.invalid" });
  providers.currentStaff.mockResolvedValue({ actor: "Manager", manager: true });
  expect((await sync(request("supporters"))).status).toBe(200);
  expect(providers.replace).toHaveBeenLastCalledWith([{ email: "supporter@example.invalid", team: "Home FC" }]);

  expect((await guestEdit(booking, { match: { ...match, side: "away" }, teamUpdates: false })).status).toBe(200);
  expect((await sync(request("supporters"))).status).toBe(200);
  expect(providers.replace).toHaveBeenLastCalledWith([]);
});

it("reports audience failures without returning provider details and permits a retry", async () => {
  providers.currentStaff.mockResolvedValue({ actor: "Manager", manager: true });
  providers.replace.mockRejectedValueOnce(new Error("sensitive provider detail"));
  const failed = await sync(request("supporters"));
  expect(failed.status).toBe(503);
  expect(await failed.json()).toEqual({ error: "Supporter sync failed. Try again." });
  expect((await sync(request("supporters"))).status).toBe(200);
  expect(providers.replace.mock.calls).toEqual([[[]], [[]]]);
});

it("lets the guest withdraw consent after the visit and erases SMS consent on retention", async () => {
  const booking = await guestBooking({ phone, smsConsent: true });
  const completed = await updateReservation(booking.reservation.id, {
    version: booking.reservation.version, status: "cancelled",
  }, "Staff", now);
  vi.setSystemTime(new Date("2026-11-14T01:00:00Z"));
  const withdrawn = await guestEdit({ ...booking, reservation: completed }, { smsConsent: false });
  expect(withdrawn.status).toBe(200);
  expect((await withdrawn.json()).reservation).not.toHaveProperty("smsConsent");

  vi.setSystemTime(now);
  const erased = await guestBooking({ phone, smsConsent: true });
  const cancelled = await guestEdit(erased, { status: "cancelled" });
  expect(cancelled.status).toBe(200);
  providers.currentStaff.mockResolvedValue({ actor: "Manager", manager: true });
  expect((await retain(request("retention", { action: "erase", id: erased.reservation.id }))).status).toBe(200);
  expect(await readReservation(erased.reservation.id)).not.toHaveProperty("smsConsent");
});
