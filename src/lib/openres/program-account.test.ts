// @vitest-environment node
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { GET, POST } from "@/app/api/openres/program/account/route";
import { POST as offerPost } from "@/app/api/openres/program/offers/route";
import { supporterHost } from "@/config/supporter-host";
import { venue } from "@/config/venue";
import { fixtures } from "@/config/fixtures";
import { addDays, DEFAULT_SETTINGS, NO_DEPOSIT, TABLES, type Reservation } from "./model";
import { ACCOUNT_COOKIE, issueAccountLink } from "./program-access";
import { buildBook } from "./program-book";
import { operate } from "./program-desk";
import { emptyProgram, type Member } from "./program-state";
import { readProgram, readReservation, readReservations, readSettings, withProgram } from "./store";
import { confirmPayment, createReservation, eraseGuest, managementToken, purgeExpired, settleLapsedDeposits, updateReservation } from "./service";
import { redeem, requestChallenge, tokenFor } from "./program-members";

const browser = vi.hoisted(() => ({ token: "", after: vi.fn(), send: vi.fn() }));
const payment = vi.hoisted(() => ({
  currency: "usd", create: vi.fn(), status: vi.fn(), refund: vi.fn(), cancel: vi.fn(), receipt: vi.fn(),
}));
vi.mock("@/config/payments", () => ({ paymentAdapter: payment }));
vi.mock("./email", () => ({ sendReservationEmail: payment.receipt }));
vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: (key: string) =>
  key === "openres-supporter" ? { value: browser.token } : undefined }) }));
vi.mock("next/server", async load => ({ ...await load<typeof import("next/server")>(), after: browser.after }));
vi.mock("./program-mail", () => ({ sendAccountLink: browser.send }));

const folder = mkdtempSync(join(tmpdir(), "openres-account-"));
const file = join(folder, "test.sqlite");
const now = new Date("2027-02-16T18:00:00Z");
const today = "2027-02-16";
const yesterday = addDays(today, -1);
const tomorrow = addDays(today, 1);
const at = now.toISOString();
const initialProgram = { ...venue.program };
const initialSupporters = venue.supporters;
const originalFixtures = [...fixtures];
const member: Member = { id: randomUUID(), email: "member@example.test", phone: "2125550123", tag: "North",
  joinedAt: at, source: "import", policy: "one", standingEmails: false };
const other = { ...member, id: randomUUID(), email: "another@example.test", phone: "2125550100" };
const fixture = { id: "fixture", date: yesterday, time: "18:00", home: "North", away: "South", competition: "Synthetic" };
const next = { ...fixture, date: tomorrow, id: "upcoming" };
const host = { subject: "test-subject", sessionId: "test-session", verifiedEmail: member.email, verifiedMobile: member.phone };
const request = (input?: unknown) => new Request("http://localhost/api/openres/program/account",
  input ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input) } : {});
const post = (input: unknown) => POST(request(input));
const get = async () => (await GET(request())).json();
function sessionToken(response: Response) {
  const [key, token] = response.headers.get("set-cookie")!.split(";")[0].split("=");
  expect(key).toBe(ACCOUNT_COOKIE);
  return token;
}
let db: Database.Database;

function record(who = member): Reservation {
  return {
    id: randomUUID(), date: yesterday, time: "17:45", partySize: 2, area: "any", tableId: "11", duration: 90,
    name: "Private name", email: who.email, phone: who.phone, notes: "private request", staffNotes: "manager only", occasion: "",
    status: "completed", source: "online", match: { kind: "fixture", fixture, side: "home" },
    version: 1, createdAt: at, updatedAt: at, history: [],
    provenance: { system: "OpenRes", environment: "live", createdBy: "guest", actor: "Test operator", recordedAt: at,
      floorPlan: "", floorPlanRevision: "", match: { source: "calendar_feed", sourceId: fixture.id, recordedAt: at } },
  };
}
const issue = () => withProgram(inv => issueAccountLink(inv, member, new Date()));
const open = async () => {
  const { code } = (await issue())!;
  const response = await post({ action: "verify", code, phone: member.phone });
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(response.headers.get("set-cookie")).toMatch(/HttpOnly.*SameSite=strict/i);
  browser.token = sessionToken(response);
  return (await response.json()).account;
};
beforeAll(async () => {
  vi.stubEnv("OPENRES_DEMO", "1");
  vi.stubEnv("OPENRES_SQLITE_PATH", file);
  vi.stubEnv("OPENRES_SEED", "0");
  vi.stubEnv("VERCEL", "");
  await readSettings();
  db = new Database(file);
});
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  browser.token = "";
  browser.after.mockClear();
  browser.send.mockReset();
  payment.create.mockReset().mockImplementation(async ({ reservationId }) => ({ id: "pi-" + reservationId, clientSecret: "form-secret" }));
  payment.status.mockReset().mockResolvedValue({ paid: false, amount: 2000 });
  payment.refund.mockReset().mockResolvedValue(undefined);
  payment.cancel.mockReset().mockResolvedValue(undefined);
  payment.receipt.mockReset().mockResolvedValue(true);
  Object.assign(venue.program, { enabled: true, enrollment: true, policyVersion: "one" });
  venue.supporters = { levels: [1, 3], seasonStartMonth: 7, teams: [] };
  fixtures.splice(0, fixtures.length, fixture, next);
  db.exec("DELETE FROM openres_program; DELETE FROM openres_reservations; DELETE FROM openres_limits; DELETE FROM openres_access_audit;");
  await withProgram(inv => {
    inv.settings = { ...structuredClone(DEFAULT_SETTINGS), enabled: true, disabledTables: TABLES.filter(t => t.id !== "11").map(t => t.id) };
    Object.assign(inv.program, emptyProgram());
    inv.program.members.push(structuredClone(member));
    inv.program.holds.push({ fixtureId: next.id, date: tomorrow, time: next.time, opensOn: tomorrow, minLevel: 1 });
    inv.reservations.push(record(), record(other));
  });
});

const offerCommand = (data: unknown) => offerPost(request(data));
const offerRequest = { action: "hold", fixtureId: next.id, date: tomorrow, tag: member.tag, partySize: 2 };
const accept = (id: string) => offerCommand({ action: "accept", id, name: "Test Guest" });
const release = (id: string) => offerCommand({ action: "release", id });
async function reserveOffer() {
  const result = await offerCommand(offerRequest);
  const data = await result.json();
  expect(result.status, data.error).toBe(200);
  return data.offer as { id: string; expiresAt: string; deposit: null | { amount: number } };
}
async function enableDirect(deposits = false) {
  venue.program.directOffers = true;
  if (deposits) await withProgram(inv => {
    inv.settings = { ...inv.settings, deposit: { ...NO_DEPOSIT, enabled: true, perGuest: 1000, payMinutes: 10, refundHours: 24 } };
  });
  return open();
}
const staffBooking = () => createReservation({
  id: randomUUID(), name: "Another Guest", email: other.email, phone: other.phone,
  date: tomorrow, time: next.time, partySize: 2,
}, "Staff");
it("compares a scripted 30-second decision with a five-minute staff pickup and an abandoned hold", async () => {
  await enableDirect();
  const elapsed = (iso: string) => (Date.parse(iso) - now.getTime()) / 1000;
  const advance = (seconds: number) => vi.setSystemTime(now.getTime() + seconds * 1000);
  const abandoned = await reserveOffer();
  expect(elapsed(abandoned.expiresAt)).toBe(900);
  advance(900);
  const direct = await reserveOffer();
  expect(direct.id).not.toBe(abandoned.id);
  expect((await readProgram()).earlyOffers).toHaveLength(1);
  advance(930);
  const receipt = await (await accept(direct.id)).json();
  expect(elapsed(receipt.reservation.createdAt) - 900).toBe(30);
  await updateReservation(receipt.reservation.id, { version: receipt.reservation.version, status: "cancelled" });
  advance(940);
  const challenge = await withProgram(inv => requestChallenge(inv, {
    id: randomUUID(), name: "Test Guest", email: member.email, phone: member.phone, partySize: 2,
    match: { kind: "fixture", fixture: next, side: "home" },
  }, new Date()));
  advance(970);
  await withProgram(inv => redeem(inv, "confirm", tokenFor("confirm", challenge!.id), new Date()));
  const manual = (await readProgram()).requests[0];
  expect((await readProgram()).earlyOffers).toHaveLength(0);
  advance(1270);
  await operate({ action: "fulfill", id: manual.id, time: next.time }, "Staff", new Date());
  const booking = await readReservation(manual.id);
  expect(booking?.status).toBe("confirmed");
  expect(elapsed(booking!.createdAt) - 940).toBe(330);
});
it("enforces native-only account access, suppresses direct offers on external checkout and protects manual requests", async () => {
  expect((await offerCommand(offerRequest)).status).toBe(401);
  expect((await open()).clubs[0].upcoming[0].direct).toBeUndefined();
  expect((await offerCommand(offerRequest)).status).toBe(409);
  venue.program.directOffers = true;
  venue.program.checkoutUrl = "https://booking.example.test";
  expect((await get()).account.clubs[0].upcoming[0].direct).toBeUndefined();
  expect((await offerCommand(offerRequest)).status).toBe(409);
  venue.program.checkoutUrl = "";
  await withProgram(inv => {
    inv.program.requests.push({ id: randomUUID(), memberId: member.id, partySize: 2, createdAt: at, name: "Test Guest",
      match: { kind: "fixture", fixture: next, side: "home" } });
  });
  expect((await offerCommand(offerRequest)).status).toBe(409);
  expect(await readReservations(tomorrow)).toHaveLength(0);
});
it("holds the last table against staff, then returns one receipt on simultaneous accepts and frees it on cancellation", async () => {
  const account = await enableDirect();
  expect(account.clubs[0].upcoming[0].direct).toMatchObject({ maxParty: venue.program.maxParty });
  const offer = await reserveOffer();
  expect(Object.keys(offer).sort()).toEqual(["deposit", "expiresAt", "id", "partySize"]);
  expect(await reserveOffer()).toEqual(offer);
  await expect(staffBooking()).rejects.toMatchObject({ status: 409 });
  expect((await offerCommand({ ...offerRequest, partySize: 3 })).status).toBe(409);
  const race = await Promise.all([accept(offer.id), accept(offer.id)]);
  expect(race.map(r => r.status).sort()).toEqual([200, 201]);
  const [a, b] = await Promise.all(race.map(r => r.json()));
  expect(a.token).toBe(b.token);
  expect(a.reservation.match.side).toBe("home");
  expect(a.reservation).not.toHaveProperty("tableId");
  expect(a.reservation).not.toHaveProperty("staffNotes");
  expect(payment.receipt).toHaveBeenCalledOnce();
  expect(await readReservations(tomorrow)).toHaveLength(1);
  expect((await release(offer.id)).status).toBe(409);
  await updateReservation(a.reservation.id, { version: a.reservation.version, status: "cancelled" });
  expect((await staffBooking()).created).toBe(true);
});
it.each(["timeout", "standing", "membership", "public", "feature", "release", "price", "catalog"])(
  "restores unclaimed capacity after a change to %s", async change => {
    await enableDirect();
    const offer = await reserveOffer();
    if (change === "timeout") vi.setSystemTime(Date.parse(offer.expiresAt));
    if (change === "standing") await withProgram(inv => { inv.reservations.find(r => r.email === member.email)!.status = "cancelled"; });
    if (change === "membership") await post({ action: "leave", tag: member.tag });
    if (change === "public") await operate({ action: "hold", fixtureId: next.id, opensOn: "", minLevel: 1 }, "Manager", now);
    if (change === "feature") venue.program.directOffers = false;
    if (change === "release") expect((await release(offer.id)).ok).toBe(true);
    if (change === "price") await withProgram(inv => {
      inv.settings = { ...inv.settings, deposit: { ...NO_DEPOSIT, enabled: true, perGuest: 1000 } };
    });
    if (change === "catalog") fixtures[1] = { ...next, away: "Changed" };
    expect((await accept(offer.id)).ok).toBe(false);
    expect((await staffBooking()).created).toBe(true);
    expect(payment.create).not.toHaveBeenCalled();
  });
it("caps the offer at local public release and permits ordinary online booking immediately afterwards", async () => {
  vi.setSystemTime(new Date("2027-02-17T04:58:00Z"));
  await enableDirect();
  const offer = await reserveOffer();
  expect(offer.expiresAt).toBe("2027-02-17T05:00:00.000Z");
  vi.setSystemTime(Date.parse(offer.expiresAt));
  expect((await accept(offer.id)).status).toBe(409);
  expect((await createReservation({ id: randomUUID(), requestKey: randomUUID(), date: tomorrow, time: next.time,
    partySize: 2, name: "Online Guest", email: other.email, phone: other.phone })).created).toBe(true);
});
it("accepts a deposit once after server verification, using one provider identity on retries", async () => {
  await enableDirect(true);
  const offer = await reserveOffer();
  expect(offer.deposit).toMatchObject({ amount: 2000, currency: "usd", refundHours: 24 });
  const accepted = await (await accept(offer.id)).json();
  expect(accepted.payment).toMatchObject({ amount: 2000, currency: "usd", clientSecret: "form-secret" });
  const id = accepted.reservation.id;
  expect(payment.receipt).not.toHaveBeenCalled();
  expect((await (await accept(offer.id)).json()).reservation.id).toBe(id);
  expect(new Set(payment.create.mock.calls.map(([input]) => input.reservationId))).toEqual(new Set([id]));
  await expect(confirmPayment(id)).rejects.toMatchObject({ status: 402 });
  payment.status.mockResolvedValue({ paid: true, amount: 2000 });
  expect((await confirmPayment(id)).payment?.status).toBe("paid");
  expect((await release(offer.id)).status).toBe(409);
  expect(payment.refund).not.toHaveBeenCalled();
});
it.each(["deadline", "release", "leave", "revoked", "public", "disabled"])(
  "releases a pending deposit on %s, with at most one refund for a late charge", async change => {
    await enableDirect(true);
    const offer = await reserveOffer();
    const accepted = await (await accept(offer.id)).json();
    const id = accepted.reservation.id;
    payment.status.mockResolvedValue({ paid: true, amount: 2000 });
    if (change === "deadline") vi.setSystemTime(Date.parse(accepted.payment.expiresAt));
    if (change === "release") expect((await release(offer.id)).status).toBe(200);
    if (change === "leave") await post({ action: "leave", tag: member.tag });
    if (change === "revoked") await withProgram(inv => { inv.reservations.find(r => r.date === yesterday && r.email === member.email)!.status = "cancelled"; });
    if (change === "public") await operate({ action: "hold", fixtureId: next.id, opensOn: "", minLevel: 1 }, "Manager", now);
    if (change === "disabled") venue.program.directOffers = false;
    await Promise.allSettled([confirmPayment(id), confirmPayment(id)]);
    expect(payment.refund).toHaveBeenCalledExactlyOnceWith("pi-" + id);
    expect(await readReservation(id)).toMatchObject({ status: "cancelled", payment: { status: "refunded" } });
    expect((await staffBooking()).created).toBe(true);
  });
it("voids an unpaid deposit at the deadline and releases a failed provider checkout", async () => {
  await enableDirect(true);
  const offer = await reserveOffer();
  const accepted = await (await accept(offer.id)).json();
  vi.setSystemTime(Date.parse(accepted.payment.expiresAt));
  await settleLapsedDeposits(tomorrow, new Date(), true);
  expect((await readReservation(accepted.reservation.id))?.payment?.status).toBe("void");
  expect(payment.cancel).toHaveBeenCalledOnce();
  payment.create.mockRejectedValueOnce(new Error("checkout failed"));
  const retry = await reserveOffer();
  expect((await accept(retry.id)).status).toBe(503);
  expect((await staffBooking()).created).toBe(true);
});
it("never releases a late payment secret or starts a second checkout if the first call is still in flight", async () => {
  await enableDirect(true);
  const offer = await reserveOffer();
  let started!: () => void, finish!: () => void;
  const creating = new Promise<void>(resolve => { started = resolve; });
  const resume = new Promise<void>(resolve => { finish = resolve; });
  payment.create.mockImplementationOnce(async () => {
    started();
    await resume;
    return { id: "late", clientSecret: "must-not-reach-browser" };
  });
  const opening = accept(offer.id);
  await creating;
  expect((await accept(offer.id)).status).toBe(409);
  expect(payment.create).toHaveBeenCalledOnce();
  expect((await release(offer.id)).status).toBe(200);
  expect((await staffBooking()).created).toBe(true);
  finish();
  const result = await opening;
  expect(result.status).toBe(409);
  expect(await result.text()).not.toContain("must-not-reach-browser");
  expect(payment.cancel).toHaveBeenCalledExactlyOnceWith("late");
  expect((await readReservations(tomorrow)).filter(r => r.status === "confirmed")).toHaveLength(1);
});
it("does not discard a viable checkout when the provider cannot resume it", async () => {
  await enableDirect(true);
  const offer = await reserveOffer();
  const accepted = await (await accept(offer.id)).json();
  payment.create.mockRejectedValueOnce(new Error("intermittent failure"));
  expect((await accept(offer.id)).status).toBe(503);
  expect(payment.cancel).not.toHaveBeenCalled();
  payment.status.mockResolvedValue({ paid: true, amount: 2000 });
  expect((await confirmPayment(accepted.reservation.id)).payment?.status).toBe("paid");
});
it.each(["paid", "provider down"])("reconciles a payment when cancellation reports %s", async failure => {
  await enableDirect(true);
  const offer = await reserveOffer();
  const accepted = await (await accept(offer.id)).json();
  const id = accepted.reservation.id;
  payment.cancel.mockImplementationOnce(async () => {
    if (failure === "paid") payment.status.mockResolvedValue({ paid: true, amount: 2000 });
    throw new Error("could not void");
  });
  expect((await release(offer.id)).ok).toBe(true);
  if (failure === "provider down") {
    expect((await readReservation(id))?.payment?.status).toBe("pending");
    expect((await staffBooking()).created).toBe(true);
    payment.status.mockResolvedValue({ paid: true, amount: 2000 });
    await settleLapsedDeposits(tomorrow, new Date(), true);
  }
  expect((await readReservation(id))?.payment?.status).toBe("refunded");
  expect(payment.refund).toHaveBeenCalledExactlyOnceWith("pi-" + id);
});
it("blocks changes, seating and arrival until payment, then releases capacity immediately when switched off", async () => {
  await enableDirect(true);
  const offer = await reserveOffer();
  const accepted = await (await accept(offer.id)).json();
  const { id, version } = accepted.reservation;
  for (const action of [{ status: "arrived" }, { status: "seated" }, { status: "no_show" }, { time: "18:15" },
    { match: { kind: "fixture", fixture: next, side: "away" } }]) {
    await expect(updateReservation(id, { version, ...action }, "Manager")).rejects.toMatchObject({
      status: 409, message: expect.stringContaining("Wait for the deposit"),
    });
  }
  venue.program.directOffers = false;
  expect((await staffBooking()).created).toBe(true);
  payment.status.mockResolvedValue({ paid: true, amount: 2000 });
  await expect(confirmPayment(id)).rejects.toMatchObject({ status: 409 });
  expect(payment.refund).toHaveBeenCalledOnce();
});
it("drops a pending claim when contradictory handoff evidence arrives without a booking", async () => {
  await enableDirect(true);
  const accepted = await (await accept((await reserveOffer()).id)).json();
  await withProgram(inv => {
    inv.program.host.intents.push({ id: "other", email: member.email, phone: other.phone, match: {
      kind: "fixture", fixture, side: "home",
    }, partySize: 2, time: fixture.time, createdAt: at, teamUpdates: false });
  });
  expect((await get()).account).toBeNull();
  payment.status.mockResolvedValue({ paid: true, amount: 2000 });
  await expect(confirmPayment(accepted.reservation.id)).rejects.toMatchObject({ status: 409 });
  expect(payment.refund).toHaveBeenCalledOnce();
  expect((await staffBooking()).created).toBe(true);
});
it("prevents a manual request from duplicating a direct offer for the opponent under the same identity", async () => {
  await withProgram(inv => {
    const second = { ...member, id: randomUUID(), tag: "South" };
    inv.program.members.push(second);
    const row = record();
    row.match = { kind: "fixture", fixture: { ...fixture, id: "prior-south" }, side: "away" };
    row.provenance!.match.sourceId = "prior-south";
    inv.reservations.push(row);
  });
  await enableDirect();
  const challenge = await withProgram(inv => requestChallenge(inv, {
    id: randomUUID(), name: "Test Guest", email: member.email, phone: member.phone, partySize: 2,
    match: { kind: "fixture", fixture: next, side: "away" },
  }, now));
  const offer = await reserveOffer();
  await expect(withProgram(inv => redeem(inv, "confirm", tokenFor("confirm", challenge!.id), now))).rejects.toMatchObject({ status: 409 });
  expect((await offerCommand({ ...offerRequest, tag: "South" })).status).toBe(409);
  expect((await accept(offer.id)).status).toBe(201);
  expect((await readProgram()).requests).toHaveLength(0);
});
afterEach(() => {
  supporterHost.resolve = null;
  Object.assign(venue.program, initialProgram);
  venue.supporters = initialSupporters;
  fixtures.splice(0, fixtures.length, ...originalFixtures);
  vi.useRealTimers();
});
afterAll(() => { db.close(); vi.unstubAllEnvs(); rmSync(folder, { recursive: true, force: true }); });

it("returns the same response for absent and enrolled contacts, throttles requests and stores no bearer code", async () => {
  for (const who of [other, member, member]) {
    const result = await post({ action: "request", email: who.email, phone: who.phone });
    expect(await result.json()).toEqual({ ok: true });
    await browser.after.mock.calls.at(-1)![0]();
  }
  const queued = browser.send.mock.calls.map(call => call[0]).filter(Boolean);
  expect(queued).toHaveLength(1);
  expect(queued[0].email).toBe(member.email);
  expect(JSON.stringify(await readProgram())).not.toContain(queued[0].code);
  expect((await get()).account).toBeNull();
});
it("consumes a link once under contention, excludes private fields and expires the session", async () => {
  const { code } = (await issue())!;
  const verify = () => post({ action: "verify", code, phone: member.phone });
  const results = await Promise.all([verify(), verify()]);
  expect(results.map(r => r.status).sort()).toEqual([200, 401]);
  browser.token = sessionToken(results.find(r => r.ok)!);
  const result = await get();
  expect(result.account.clubs).toMatchObject([{ tag: "North", level: 1, attended: 1, toNext: 2,
    upcoming: [{ eligible: true }], matches: [{ credited: true, status: "completed" }] }]);
  expect(result.account.clubs[0].matches).toHaveLength(1);
  expect(JSON.stringify(result)).not.toMatch(/private name|manager only|private request|operator|example\.test|212555|tableId|sourceId|actor|emailAddress|billing/i);
  expect(JSON.stringify(await readProgram())).not.toContain(browser.token);
  vi.setSystemTime(now.getTime() + 30 * 60_000);
  expect(await get()).toEqual({ account: null });
});
it("rejects cross-guest mobile, expired links, reservation tokens, membership links and shared contacts", async () => {
  const { code } = (await issue())!;
  expect((await post({ action: "verify", code, phone: other.phone })).status).toBe(401);
  expect((await post({ action: "verify", code, phone: member.phone })).status).toBe(401);
  const expired = (await issue())!;
  vi.setSystemTime(now.getTime() + 15 * 60_000);
  expect((await post({ action: "verify", code: expired.code, phone: member.phone })).status).toBe(401);
  for (const code of [managementToken(randomUUID()), tokenFor("confirm", member.id)]) {
    expect((await post({ action: "verify", code, phone: member.phone })).ok).toBe(false);
    browser.token = code;
    expect(await get()).toEqual({ account: null });
  }
  await open();
  await withProgram(inv => { inv.program.members.push({ ...other, phone: member.phone }); });
  expect(await get()).toEqual({ account: null });
  expect(await issue()).toBeUndefined();
  await withProgram(inv => { inv.program.members[1] = { ...other, email: member.email }; });
  expect(await issue()).toBeUndefined();
});
it("requires a current verified host session and never turns a host account into membership", async () => {
  supporterHost.resolve = async () => ({ ...host, verifiedEmail: other.email, verifiedMobile: other.phone });
  expect((await post({ action: "host" })).status).toBe(401);
  expect((await post({ action: "host", sessionId: host.sessionId })).status).toBe(400);
  supporterHost.resolve = async () => host;
  const session = await post({ action: "host" });
  browser.token = sessionToken(session);
  expect((await get()).account.clubs).toHaveLength(1);
  supporterHost.resolve = async () => ({ ...host, sessionId: "different" });
  expect(await get()).toEqual({ account: null });
  supporterHost.resolve = async () => host;
  expect(await get()).toEqual({ account: null });
  expect((await readProgram()).members).toHaveLength(1);
});
it("keeps choices independent, rejects another club and revokes the account on logout or leave", async () => {
  await open();
  const change = (kind: string, enabled: boolean, tag = member.tag) => post({ action: "preference", kind, enabled, tag });
  expect((await change("team", true, "South")).status).toBe(401);
  await change("team", true);
  expect((await get()).account.clubs[0]).toMatchObject({ teamEmails: true, standingEmails: false });
  await change("standing", true);
  await change("team", false);
  expect((await get()).account.clubs[0]).toMatchObject({ teamEmails: false, standingEmails: true });
  await post({ action: "logout" });
  expect(await get()).toEqual({ account: null });
  await open();
  await post({ action: "leave", tag: member.tag });
  expect((await readProgram()).members).toHaveLength(0);
  expect(await get()).toEqual({ account: null });
  expect(await issue()).toBeUndefined();
});
it("can sign out while the host is unavailable", async () => {
  supporterHost.resolve = async () => host;
  browser.token = sessionToken(await post({ action: "host" }));
  supporterHost.resolve = async () => { throw new Error("host unavailable"); };
  expect(sessionToken(await post({ action: "logout" }))).toBe("");
  supporterHost.resolve = async () => host;
  expect(await get()).toEqual({ account: null });
});
it("erases native-only observations and decisions even when the program was turned off", async () => {
  const id = await withProgram(inv => {
    inv.program.members = [];
    const target = inv.reservations.find(r => r.email === member.email)!;
    buildBook(inv, today).review.observe();
    inv.reservations.push({ ...record(), match: { kind: "fixture", fixture, side: "away" } });
    const review = buildBook(inv, today).review;
    const item = review.queue().items.find(i => i.code === "opposing_squads")!;
    review.decide({ action: "resolve", revision: inv.program.revision, id: item.id, proof: item.proof,
      option: item.options[0].id }, "Test manager", now);
    return target.id;
  });
  const initial = (await readProgram()).creditReview!;
  expect(initial.observed).toHaveLength(2);
  expect(initial.decisions).toHaveLength(1);
  venue.program.enabled = false;
  await eraseGuest(id, "Manager", now);
  const after = (await readProgram()).creditReview!;
  expect(after.observed).toHaveLength(1);
  expect(after.decisions).toHaveLength(0);
  expect(JSON.stringify(after)).not.toContain(id);
  expect((await readReservation(id))?.email).toBe("");
});
it.each(["erase", "expire"])("invalidates a rollback copy even when only old observations remain on %s", async operation => {
  const id = await withProgram(inv => {
    inv.settings = { ...inv.settings, retentionDays: 30 };
    inv.program.members = [];
    const target = inv.reservations.find(r => r.email === member.email)!;
    buildBook(inv, today).review.observe();
    inv.program.migration = { digest: "synthetic", revision: inv.program.revision + 1, status: "applied",
      priorObservations: inv.program.creditReview!.observed };
    delete inv.program.creditReview;
    return target.id;
  });
  const before = await readProgram();
  expect(before.migration?.priorObservations).toHaveLength(2);
  venue.program.enabled = false;
  if (operation === "erase") await eraseGuest(id, "Manager", now);
  else await purgeExpired("System", new Date("2027-03-20T18:00:00Z"));
  const state = await readProgram();
  expect(state.migration?.priorObservations).toBeUndefined();
  expect(state.revision).toBeGreaterThan(before.revision);
  expect((await readReservation(id))?.email).toBe("");
});
it("changes the displayed level and eligibility only while an opposing-side decision remains valid", async () => {
  await withProgram(inv => {
    inv.reservations.push({ ...record(), match: { kind: "fixture", fixture, side: "away" } });
  });
  const held = { onHold: true, level: 0, attended: 0, upcoming: [{ eligible: false }] };
  expect((await open()).clubs[0]).toMatchObject(held);
  await withProgram(inv => {
    const review = buildBook(inv, today).review;
    const item = review.queue().items.find(i => i.code === "opposing_squads")!;
    const option = item.options.find(o => o.label.includes(member.tag))!;
    review.decide({ action: "resolve", revision: inv.program.revision, id: item.id, proof: item.proof,
      option: option.id }, "Test manager", now);
  });
  expect((await get()).account.clubs[0]).toMatchObject({
    level: 1, attended: 1, onHold: false, upcoming: [{ eligible: true }],
    adjustments: [{ fixtureId: fixture.id, code: "opposing_squads", outcome: "credited" }],
  });
  const optedIn = await post({ action: "preference", kind: "team", tag: member.tag, enabled: true });
  expect((await optedIn.json()).account.clubs[0]).toMatchObject({ teamEmails: true, level: 1, attended: 1, onHold: false });
  await post({ action: "preference", kind: "team", tag: member.tag, enabled: false });
  expect((await get()).account.clubs[0]).toMatchObject({ teamEmails: false, level: 1, attended: 1 });
  await withProgram(inv => {
    const review = buildBook(inv, today).review;
    const item = review.queue().items.find(i => i.code === "opposing_squads")!;
    review.decide({ action: "undo", revision: inv.program.revision, id: item.id, proof: item.proof }, "Test manager", now);
  });
  expect((await get()).account.clubs[0]).toMatchObject({ ...held, adjustments: [] });
});
it("shows only the member's fixture correction and current outcome, and forgets the request on leaving", async () => {
  await open();
  const change = { action: "correction", fixtureId: fixture.id, tag: member.tag, date: yesterday, issue: "duplicate" };
  expect((await post({ ...change, fixtureId: "unknown" })).status).toBe(409);
  await post(change);
  await post(change);
  expect((await get()).account.clubs[0].corrections).toMatchObject([{ outcome: "pending" }]);
  await withProgram(inv => {
    const review = buildBook(inv, today).review;
    const item = review.queue().items.find(i => i.code === "member_request")!;
    review.decide({ action: "resolve", revision: inv.program.revision, id: item.id, proof: item.proof,
      option: item.options[0].id }, "Test manager", now);
  });
  const account = (await get()).account;
  expect(account.clubs[0].corrections).toEqual([{ fixtureId: fixture.id, date: yesterday, issue: "duplicate", outcome: "credited" }]);
  expect(account.clubs[0].attended).toBe(1);
  expect(JSON.stringify(account)).not.toContain("Test manager");
  await post({ action: "leave", tag: member.tag });
  const state = await readProgram();
  expect(state.corrections).toEqual([]);
  expect(state.creditReview?.decisions).toEqual([]);
  expect(JSON.stringify(db.prepare("SELECT scope FROM openres_access_audit").all())).not.toContain(member.email);
});
