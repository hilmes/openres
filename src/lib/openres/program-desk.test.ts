// @vitest-environment node
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { venue } from "@/config/venue";
import { GET as desk, POST as command } from "@/app/api/openres/program/desk/route";
import { GET as listTeam } from "@/app/api/openres/supporters/route";
import { POST as retention } from "@/app/api/openres/retention/route";
import { POST as schedule } from "@/app/api/openres/program/delivery/route";
import { POST as capture } from "@/app/api/openres/program/route";
import { addDays, DEFAULT_SETTINGS, TABLES, venueNow } from "./model";
import { buildBook } from "./program-book";
import { operate, programDesk } from "./program-desk";
import { choiceTag, programFixtures, suppressed } from "./program-rules";
import { emptyProgram, type Choice, type Member } from "./program-state";
import { hostVisitSchema, upsertVisits } from "./host-evidence";
import { attestFixture, createReservation, eraseGuest, purgeExpired } from "./service";
import { readProgram, withProgram } from "./store";

const auth = vi.hoisted(() => ({ currentStaff: vi.fn(), requestClientKey: () => "synthetic" }));
vi.mock("server-only", () => ({}));
vi.mock("./auth", () => auth);
vi.mock("next/server", async original => ({ ...await original<typeof import("next/server")>(), after: vi.fn() }));
const day = "2026-12-12", now = new Date("2026-12-12T17:00:00Z");
const manager = "Manager", staff = "Host";
const person = { name: "Synthetic Guest", email: "one@example.test", phone: "2125550100" };
const config = structuredClone(venue);
const choice = (index = 0): Choice => ({ kind: "fixture", fixture: attestFixture(programFixtures(day, [])[index], now), side: "home" });
function input(match = choice()) {
  return { id: randomUUID(), requestKey: randomUUID(), ...person, match, date: match.fixture.date, time: "17:30", partySize: 2 };
}
const request = (body?: object) => new Request("https://example.test/api/openres/program", {
  method: body ? "POST" : "GET", headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body),
});
const member = (n = 0): Member => ({ id: randomUUID(), email: n ? "second@example.test" : person.email,
  phone: n ? "2125550101" : person.phone, source: "booking", joinedAt: now.toISOString(), policy: "1", tag: "North team", standingEmails: false });
beforeAll(() => {
  vi.stubEnv("OPENRES_DEMO", "1");
  vi.stubEnv("OPENRES_SQLITE_PATH", ":memory:");
  vi.stubEnv("OPENRES_SEED", "0");
  vi.stubEnv("VERCEL", "");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
});
beforeEach(async () => {
  Object.assign(venue.program, config.program, { enabled: true, enrollment: true });
  venue.supporters = { seasonStartMonth: 7, levels: [1, 8, 15], teams: [] };
  auth.currentStaff.mockResolvedValue({ actor: manager, manager: true });
  await withProgram(inv => {
    Object.assign(inv.program, emptyProgram());
    inv.settings = { ...DEFAULT_SETTINGS, enabled: true };
    for (const r of inv.reservations) Object.assign(r, { anonymizedAt: now.toISOString(), status: "cancelled", email: "", phone: "" });
  });
});
afterAll(() => { Object.assign(venue, config); vi.unstubAllEnvs(); vi.useRealTimers(); });

it("denies unauthenticated and non-manager roster operations and minimizes the door reply", async () => {
  auth.currentStaff.mockResolvedValue(null);
  expect((await desk(request())).status).toBe(401);
  auth.currentStaff.mockResolvedValue({ actor: staff, manager: false });
  expect((await command(request({ action: "mail", send: false }))).status).toBe(403);
  expect((await command(request({ action: "hold", fixtureId: "test", opensOn: "", minLevel: 1 }))).status).toBe(403);
  const check = { action: "checkin" as const, fixtureId: choice().fixture.id, side: "home" as const, phone: person.phone };
  await Promise.all([operate(check, staff, now), operate(check, staff, now)]);
  const response = await desk(request());
  expect(response.headers.get("Cache-Control")).toContain("no-store");
  const data = await response.json();
  expect(data.manager).toBeUndefined();
  expect(data.checkins).toHaveLength(1);
  expect(JSON.stringify(data)).not.toContain(person.phone);
  await expect(operate({ ...check, side: "away" }, staff, now)).rejects.toMatchObject({ status: 409 });
  await operate({ action: "reverse", id: data.checkins[0].id }, staff, now);
  expect((await readProgram()).checkins).toHaveLength(0);
});

it("credits one club match for the door and a completed booking, suppresses conflicts, and erases both", async () => {
  const data = input();
  await createReservation({ ...data, join: true, standingEmails: false }, undefined, undefined, now);
  expect((await readProgram()).challenges).toHaveLength(1);
  await operate({ action: "checkin", fixtureId: data.match.fixture.id, side: "home", phone: data.phone }, staff, now);
  await expect(eraseGuest(data.id, manager, now)).rejects.toMatchObject({ status: 409 });
  await withProgram(inv => {
    inv.reservations.find(r => r.id === data.id)!.status = "completed";
    inv.program.members.push(member());
  });
  const roster = (await programDesk(manager, true, now)).manager!;
  expect(roster.people).toHaveLength(1);
  expect(roster.people[0].teams[0]).toMatchObject({ attended: 1, level: 1 });
  expect(roster.report.matches[0]).toMatchObject({ booked: 1, choices: 1, completed: 1, covers: 2 });
  expect(roster.report.clubs[0]).toMatchObject({ attendees: 1, matches: 1, members: 1, emailable: 0 });
  await withProgram(inv => {
    const r = inv.reservations.find(r => r.id === data.id)!;
    const prior = buildBook(inv, day);
    expect(prior.recognition(r)).toBeUndefined();
    const later = buildBook(inv, addDays(day, 1));
    expect(later.recognition(r)).toEqual({ tag: "North team", attended: 1, level: 1 });
    inv.program.members.push({ ...member(1), phone: person.phone });
    expect(buildBook(inv, day).people().every(p => !p.teams.length)).toBe(true);
    inv.program.members.pop();
  });
  await eraseGuest(data.id, manager, now);
  const state = await readProgram();
  expect(state).toMatchObject({ members: [], challenges: [], checkins: [] });
  expect(suppressed(state, person)).toBe(true);
  expect(JSON.stringify(state)).not.toContain(person.email);
});

it("keeps intent separate from inventory, converges after import and expires unmatched evidence", async () => {
  venue.program.checkoutUrl = "https://booking.example.test/";
  const data = input();
  const payload = { action: "intent", id: data.id, match: data.match, email: data.email, phone: data.phone, partySize: 2, time: data.time, teamUpdates: true };
  expect((await capture(request(payload))).status).toBe(200);
  expect((await capture(request(payload))).status).toBe(200);
  expect((await capture(request({ ...payload, id: randomUUID(), match: { ...data.match, fixture: { ...data.match.fixture, proof: "" } } }))).status).toBe(400);
  const before = (await programDesk(manager, true, now)).manager!;
  expect(before.report).toMatchObject({ intents: 1, pending: 1, linked: 0, hostUpdatedAt: null });
  expect(before.people).toHaveLength(0);
  await expect(createReservation(data, undefined, undefined, now)).rejects.toMatchObject({ status: 409 });
  const visit = hostVisitSchema.parse({ ...person, id: "external", intentId: data.id, booker: "verified", date: day,
    status: "completed", time: "17:30", partySize: 2, updatedAt: now.toISOString(),
    profile: { id: "host-profile", notes: ["Private"], tags: ["VIP"], updatedAt: now.toISOString() } });
  await withProgram(inv => {
    upsertVisits(inv.program.host, [visit, visit]);
    inv.program.host.intents.push({ ...inv.program.host.intents[0], id: randomUUID(), email: "other@example.test", phone: "2125550123" });
  });
  const after = (await programDesk(manager, true, now)).manager!;
  expect(after.report).toMatchObject({ linked: 1, pending: 1 });
  expect(after.people[0]).toMatchObject({ importedNotes: ["Private"], importedTags: ["VIP"], teamEmails: ["North team"], visits: 1 });
  expect(after.people[0].teams).toMatchObject([{ tag: "North team", attended: 1 }]);
  vi.stubEnv("OPENRES_BASE_URL", "https://booking.example.test");
  const response = await listTeam(new Request("https://example.test/api/openres/supporters?team=North%20team"));
  const [contact] = (await response.json()).contacts;
  expect(contact.unsubscribe).toContain("/supporters#team.");
  const token = contact.unsubscribe.split("#team.")[1];
  expect((await capture(request({ action: "leave", token }))).status).toBe(409);
  expect((await capture(request({ action: "team", token }))).status).toBe(200);
  expect((await readProgram()).host.intents.find(i => i.id === data.id)?.teamUpdates).toBe(false);
  await purgeExpired(manager, new Date("2027-01-13T17:00:00Z"));
  expect((await readProgram()).host.intents.map(i => i.id)).toEqual([data.id]);
  const latest = (await programDesk(manager, true, now)).manager!;
  await operate({ action: "erase", id: latest.people[0].id, revision: latest.revision }, manager, now);
  const erased = await readProgram();
  expect(erased.host.visits).toHaveLength(0);
  expect(suppressed(erased, {}, { profile: "host-profile" })).toBe(true);
  expect(JSON.stringify(erased)).not.toContain("Private");
});

it("requires the current revision to merge or split and never transfers benefits", async () => {
  await withProgram(inv => { inv.program.members.push(member(), member(1)); });
  const first = (await programDesk(manager, true, now)).manager!;
  const [a,b] = first.people;
  const merge = { action: "merge" as const, id: a.id, otherId: b.id, revision: first.revision };
  await operate(merge, manager, now);
  await expect(operate(merge, manager, now)).rejects.toMatchObject({ status: 409 });
  const combined = (await programDesk(manager, true, now)).manager!;
  expect(combined.people).toHaveLength(1);
  await operate({ action: "split", id: a.id, revision: combined.revision }, manager, now);
  expect((await programDesk(manager, true, now)).manager?.people).toHaveLength(2);
});

it("blocks direct dining, waitlist and deposit bypass, then allocates the last table once", async () => {
  const match = choice(1);
  const fixture = match.fixture;
  await operate({ action: "hold", fixtureId: fixture.id, opensOn: fixture.date, minLevel: 1 }, manager, now);
  for (const request of [input(match), { ...input(match), waitlist: true }, { ...input(match), match: { kind: "none" } }]) {
    await expect(createReservation(request, undefined, undefined, now)).rejects.toMatchObject({ status: 409 });
  }
  const ids = await withProgram(inv => {
    inv.settings = { ...inv.settings, disabledTables: TABLES.filter(t => t.id !== "11").map(t => t.id),
      deposit: { ...inv.settings.deposit, enabled: true, perGuest: 200, minParty: 2 } };
    for (const m of [member(), member(1)]) {
      inv.program.members.push(m);
      inv.program.checkins.push({ phone: m.phone, at: now.toISOString(), id: randomUUID(), actor: staff,
        match: { ...match, fixture: { ...fixture, id: "past", date: addDays(day, -1) } } });
      inv.program.requests.push({ id: randomUUID(), memberId: m.id, match, createdAt: now.toISOString(), name: person.name, partySize: 2 });
    }
    return inv.program.requests.map(r => r.id);
  });
  const fulfill = (id: string) => operate({ action: "fulfill", id, time: "17:30" }, manager, now);
  await expect(fulfill(ids[0])).rejects.toMatchObject({ status: 409 });
  await withProgram(inv => { inv.settings = { ...inv.settings, deposit: DEFAULT_SETTINGS.deposit }; });
  const attempts = await Promise.allSettled(ids.map(fulfill));
  expect(attempts.filter(r => r.status === "fulfilled")).toHaveLength(1);
  const state = await readProgram();
  expect(state.requests.filter(r => r.booking)).toHaveLength(1);
  expect(choiceTag(match)).toEqual("North team");
  expect(venueNow(new Date("2026-12-13T05:00:00Z")).date).toBe(fixture.date);
});

it("rejects untrusted schedules and honors a manager pause without contacting a provider", async () => {
  vi.stubEnv("OPENRES_SCHEDULE_SECRET", "test-only-daily-schedule-secret-for-local-tests");
  const call = request({});
  expect((await schedule(call)).status).toBe(401);
  call.headers.set("Authorization", "Bearer " + process.env.OPENRES_SCHEDULE_SECRET);
  expect(await (await schedule(call)).json()).toEqual({ paused: true });
});

it("requires the actual booker's imported confirmation to fulfill outside OpenRes", async () => {
  venue.program.checkoutUrl = "https://booking.example.test/";
  const match = choice(1), fixture = match.fixture, id = randomUUID(), m = member();
  await operate({ action: "hold", fixtureId: fixture.id, opensOn: fixture.date, minLevel: 1 }, manager, now);
  await withProgram(inv => {
    inv.program.members.push(m);
    inv.program.requests.push({ id, memberId: m.id, match, createdAt: now.toISOString(), name: person.name, partySize: 2 });
    inv.program.checkins.push({ phone: m.phone, at: now.toISOString(), id: randomUUID(), actor: staff,
      match: { ...match, fixture: { ...fixture, id: "past", date: addDays(day, -1) } } });
  });
  const fulfill = () => operate({ action: "fulfill", id, externalId: "host-visit" }, manager, now);
  await expect(fulfill()).rejects.toMatchObject({ status: 409 });
  const visit = { ...person, id: "host-visit", status: "confirmed", time: "17:30", date: fixture.date, partySize: 2 };
  await withProgram(inv => upsertVisits(inv.program.host, [hostVisitSchema.parse({
    ...visit, booker: "proxy", updatedAt: now.toISOString(),
  })]));
  await expect(fulfill()).rejects.toMatchObject({ status: 409 });
  await withProgram(inv => upsertVisits(inv.program.host, [hostVisitSchema.parse({
    ...visit, booker: "verified", updatedAt: new Date(now.getTime() + 1000).toISOString(),
  })]));
  await fulfill();
  await expect(fulfill()).rejects.toMatchObject({ status: 409 });
  expect((await readProgram()).requests[0].booking).toEqual({ external: true, id: "host-visit" });
  expect(await withProgram(inv => inv.reservations.filter(r => !r.anonymizedAt))).toHaveLength(0);
});

it("removes a pending handoff and its unredeemed link without allowing a delayed retry", async () => {
  venue.program.checkoutUrl = "https://booking.example.test/";
  const payload = { action: "intent", id: randomUUID(), match: choice(), email: person.email,
    phone: person.phone, partySize: 2, time: "17:30", join: true };
  expect((await capture(request(payload))).status).toBe(200);
  expect((await readProgram()).challenges).toHaveLength(1);
  const erase = () => retention(request({ action: "eraseHandoff", email: person.email, phone: person.phone }));
  auth.currentStaff.mockResolvedValueOnce({ actor: staff, manager: false });
  expect((await erase()).status).toBe(403);
  expect(await (await erase()).json()).toEqual({ erased: 1 });
  expect((await capture(request(payload))).status).toBe(200);
  expect(await readProgram()).toMatchObject({ host: { intents: [] }, challenges: [] });
});
