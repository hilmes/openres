// @vitest-environment node
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { venue } from "@/config/venue";
import { GET, POST } from "@/app/api/openres/program/review/route";
import { DEFAULT_SETTINGS, type Reservation } from "./model";
import { buildBook, report } from "./program-book";
import { removeCreditReview } from "./program-review";
import { emptyProgram, type Choice, type Member } from "./program-state";
import { hostVisitSchema, upsertVisits } from "./host-evidence";
import { withProgram, type Inventory } from "./store";

const auth = vi.hoisted(() => ({ currentStaff: vi.fn(), requestClientKey: () => "review-test" }));
vi.mock("server-only", () => ({}));
vi.mock("./auth", () => auth);
vi.mock("next/server", async original => ({ ...await original<typeof import("next/server")>(), after: vi.fn() }));
const today = "2026-12-12", day = "2026-12-11", time = "18:00", now = new Date(`${today}T20:00:00Z`);
const config = structuredClone(venue);
const at = now.toISOString();
const contact = (n: number) => ({ name: `Synthetic ${n}`, email: `person${n}@example.test`, phone: `21255501${String(n).padStart(2, "0")}` });
const choice = (id: string, side: "home" | "away" = "home"): Choice => ({ kind: "fixture", side, fixture: { id, date: day, time, competition: "Test cup", home: "North", away: "South" } });
const member = (n: number): Member => ({ ...contact(n), id: `member-${n}`, tag: "North", joinedAt: at, policy: venue.program.policyVersion, source: "booking", standingEmails: false });
function row(id: string, n: number, match: Choice, status: Reservation["status"] = "completed"): Reservation {
  return { id, ...contact(n), date: day, time, partySize: 2, area: "any", tableId: null, duration: 90, notes: "", staffNotes: "", occasion: "", status,
    source: "phone", createdAt: at, updatedAt: at, version: 1, history: [], match,
    provenance: { system: "OpenRes", environment: "live", createdBy: "staff", actor: "Synthetic manager", recordedAt: at,
      floorPlan: "", floorPlanRevision: "", match: { source: "calendar_feed", sourceId: match.fixture.id, recordedAt: at } } };
}
const inventory = (): Inventory => ({ program: emptyProgram(), reservations: [], settings: structuredClone(DEFAULT_SETTINGS), audit: [] });
const request = (data?: object) => new Request("https://example.test/api/openres/program/review", { method: data ? "POST" : "GET", headers: { "Content-Type": "application/json" }, body: data && JSON.stringify(data) });

beforeAll(() => {
  vi.stubEnv("OPENRES_DEMO", "1"); vi.stubEnv("OPENRES_SQLITE_PATH", ":memory:"); vi.stubEnv("OPENRES_SEED", "0"); vi.stubEnv("VERCEL", "");
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(now);
  Object.assign(venue.program, { enabled: true, enrollment: true });
  venue.supporters = { seasonStartMonth: 7, levels: [1, 2, 3], teams: [] };
});
afterAll(() => { Object.assign(venue, config); vi.unstubAllEnvs(); vi.useRealTimers(); });

it("reconciles seeded anomalies, computes standings once, guards evidence changes and reverses decisions", () => {
  const inv = inventory();
  const state = inv.program;
  state.members.push(member(1), member(2), member(3), member(4), member(5));
  state.host.intents.push({ id: "handoff", ...contact(1), match: choice("host-match"), createdAt: at, partySize: 2, time, teamUpdates: false });
  upsertVisits(state.host, ["host-1", "host-2"].map(id => hostVisitSchema.parse({ id, ...contact(1), date: day, time, partySize: 2, status: "completed", booker: "verified", updatedAt: at })));
  inv.reservations.push(row("one", 2, choice("opposing")), row("two", 2, choice("opposing", "away")), row("open", 4, choice("overdue"), "confirmed"), row("lost", 5, choice("correction")));
  state.checkins.push(...["door-1", "door-2"].map(id => ({ id, phone: contact(3).phone, match: choice("duplicate"), actor: "Synthetic staff", at })));
  let book = buildBook(inv, today);
  expect(book.review.observe()).toBe(true);
  inv.reservations.find(r => r.id === "lost")!.status = "cancelled";
  book = buildBook(inv, today);
  expect(book.review.queue().unresolved).toBe(5);
  expect(book.review.queue().items.map(i => i.code).sort()).toEqual(["duplicate_checkin", "lost_credit", "opposing_squads", "overdue_status", "unmatched_visit"]);
  for (const reason of ["unmatched_visit", "opposing_squads", "duplicate_checkin", "overdue_status", "lost_credit"]) {
    book = buildBook(inv, today);
    const item = book.review.queue().items.find(i => i.code === reason)!;
    const option = item.options.find(o => o.creditDelta === 1 && (reason !== "opposing_squads" || o.label.includes("North"))) ?? item.options.at(-1)!;
    book.review.decide({ action: "resolve", revision: state.revision, id: item.id, proof: item.proof, option: option.id }, "Synthetic manager", now);
    state.revision++;
  }
  book = buildBook(inv, today);
  expect(book.review.queue().unresolved).toBe(0);
  state.host.intents[0].teamUpdates = true;
  expect(buildBook(inv, today).review.queue().unresolved).toBe(0);
  const people = book.people();
  expect(report(inv, today, book, people).clubs.find(c => c.tag === "North")).toMatchObject({ matches: 3, attendees: 3 });
  expect(book.standing(state.members[0])).toMatchObject({ attended: 1, level: 1 });
  expect(book.creditRecords(state.members[0]).filter(r => r.match.kind === "fixture")).toHaveLength(1);
  expect(book.creditAdjustments(state.members[1])).toEqual([{ fixtureId: "opposing", date: day, code: "opposing_squads", outcome: "credited" }]);
  expect(inv.reservations.find(r => r.id === "two")?.match).toMatchObject({ side: "away" });
  expect(inv.reservations.find(r => r.id === "open")?.status).toBe("confirmed");
  expect(state.sends).toEqual([]);
  const resolved = book.review.queue().items.find(i => i.code === "opposing_squads")!;
  expect(() => book.review.decide({ action: "undo", revision: state.revision - 1, id: resolved.id, proof: resolved.proof }, "Synthetic manager", now)).toThrow();
  book.review.decide({ action: "undo", revision: state.revision, id: resolved.id, proof: resolved.proof }, "Synthetic manager", now);
  expect(buildBook(inv, today).standing(state.members[1])).toBeUndefined();
  upsertVisits(state.host, [hostVisitSchema.parse({ id: "host-1", ...contact(6), date: day, time, partySize: 2, status: "completed", booker: "verified", updatedAt: new Date(now.getTime() + 1).toISOString() })]);
  // Changing either candidate invalidates the previous decision, regardless of which was chosen.
  expect(buildBook(inv, today).review.queue().items.find(i => i.code === "unmatched_visit")?.decision).toBeUndefined();
  removeCreditReview(state, [{ source: "Door", id: "door-1" }]);
  expect(state.creditReview?.decisions.some(d => d.code === "duplicate_checkin")).toBe(false);
});

it("does not offer conflicting-contact credit and reviews a member request without granting attendance", () => {
  const inv = inventory();
  inv.program.members.push(member(1));
  inv.program.host.intents.push({ id: "handoff", ...contact(1), match: choice("fixture"), createdAt: at, partySize: 2, time, teamUpdates: false });
  upsertVisits(inv.program.host, [hostVisitSchema.parse({ id: "bad", ...contact(2), phone: contact(1).phone, intentId: "handoff", date: day, time, partySize: 2, status: "completed", booker: "verified", updatedAt: at })]);
  inv.program.corrections = [{ id: "request", memberId: "member-1", fixtureId: "fixture", date: day, createdAt: at, issue: "missing" }];
  const book = buildBook(inv, today);
  expect(book.review.queue().items.every(i => i.options.every(o => o.creditDelta === 0))).toBe(true);
  const item = book.review.queue().items.find(i => i.code === "member_request")!;
  book.review.decide({ action: "resolve", id: item.id, proof: item.proof, revision: 0, option: "reviewed" }, "Synthetic manager", now);
  expect(inv.program.corrections[0].decision?.outcome).toBe("withheld");
  expect(buildBook(inv, today).standing(inv.program.members[0])).toBeUndefined();
});

it("requires manager authority for review and returns no guest contacts", async () => {
  auth.currentStaff.mockResolvedValue({ actor: "Synthetic staff", manager: false });
  expect((await GET(request())).status).toBe(403);
  expect((await POST(request({}))).status).toBe(403);
  auth.currentStaff.mockResolvedValue({ actor: "Synthetic manager", manager: true });
  await withProgram(inv => { Object.assign(inv.program, emptyProgram()); inv.program.members.push(member(1));
    inv.program.corrections = [{ id: "request", memberId: "member-1", fixtureId: "fixture", date: day, createdAt: at, issue: "missing" }]; });
  const response = await GET(request());
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toContain("no-store");
  const data = await response.json();
  expect(JSON.stringify(data)).not.toContain(contact(1).email);
  const item = data.items[0];
  const command = { action: "resolve", id: item.id, proof: item.proof, revision: data.revision, option: "reviewed" };
  expect((await POST(request(command))).status).toBe(200);
  expect((await POST(request(command))).status).toBe(409);
});

it("keeps an approved host visit through a note edit and reopens when attendance changes", () => {
  const inv = inventory(), state = inv.program;
  const supporter = member(1);
  state.members.push(supporter);
  state.host.intents.push({ id: "intent", ...contact(1), match: choice("cup"), createdAt: at, partySize: 2, time, teamUpdates: false });
  const visit = hostVisitSchema.parse({ id: "visit", intentId: "intent", ...contact(1), date: day,
    time, partySize: 2, status: "completed", booker: "verified", updatedAt: at });
  upsertVisits(state.host, [visit]);
  inv.reservations.push(row("opposite", 1, choice("cup", "away")));
  const book = buildBook(inv, today);
  const item = book.review.queue().items.find(i => i.code === "opposing_squads")!;
  const option = item.options.find(o => o.label.includes("North"))!;
  book.review.decide({ action: "resolve", revision: state.revision, id: item.id, proof: item.proof, option: option.id }, "Synthetic manager", now);
  state.revision++;
  expect(buildBook(inv, today).standing(supporter)).toMatchObject({ attended: 1 });
  upsertVisits(state.host, [{ ...visit, notes: "Synthetic note", updatedAt: new Date(now.getTime() + 1).toISOString() }]);
  const refreshed = buildBook(inv, today);
  expect(refreshed.review.queue().unresolved).toBe(0);
  expect(refreshed.standing(supporter)).toMatchObject({ attended: 1 });
  upsertVisits(state.host, [{ ...visit, status: "cancelled", updatedAt: new Date(now.getTime() + 2).toISOString() }]);
  expect(buildBook(inv, today).standing(supporter)).toBeUndefined();
});
