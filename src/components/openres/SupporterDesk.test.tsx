import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createAgent } from "@ui-sdk/react/agent";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, type BookingFixture } from "@/lib/openres/model";
import type { Person, ProgramDesk } from "@/lib/openres/program-types";
import { StaffDesk } from "./StaffDesk";
import { SupporterDesk } from "./SupporterDesk";
import { OpenResPathsProvider } from "./paths";

vi.mock("@/config/venue", async (importOriginal) => {
  const { venue } = await importOriginal<typeof import("@/config/venue")>();
  return { venue: { ...venue, program: { ...venue.program, enabled: true, enrollment: true, measure: true } } };
});

const today = "2026-12-12";
const fixture: BookingFixture = { id: "cup-1", date: today, time: "18:00", home: "North", away: "South", competition: "Cup" };
const future = { ...fixture, id: "cup-2", date: "2026-12-13" };
const person: Person = {
  id: "synthetic-profile", name: "Sample Guest", phoneEnd: "0100", merged: true, conflict: false,
  member: true, standingEmails: false, teamEmails: ["North"], newsletter: null, accountMember: false,
  visits: 3, cancellations: 1, noShows: 0, lastVisit: today, neutral: 0,
  teams: [{ tag: "North", attended: 3, level: 1, toNext: 5 }], segments: ["Member"], sources: ["Native"], sourceIds: ["source-example"],
  importedTags: [], importedNotes: [], spend: 4600, currency: "USD", stayMinutes: 80,
  history: [{ fixtureId: fixture.id, date: today, time: "18:00", team: "North", status: "completed", partySize: 2, source: "Native" }],
};
const initial: ProgramDesk = {
  today, fixtures: [fixture, future], checkins: [],
  manager: {
    people: [person], requests: [], revision: 1, mailing: false, deliveryConfigured: false, holds: [],
    report: { hostUpdatedAt: null, steps: { match: 3 }, intents: 2, linked: 1, pending: 1, clubs: [], matches: [], weekdays: [] },
  },
};

let approve = false;
const agent = createAgent({ allow: step => !step.confirm || approve });
Object.assign(Element.prototype, { checkVisibility: () => true, getAnimations: () => [], scrollIntoView: () => {} });
Object.assign(HTMLElement.prototype, { showPopover: () => {}, hidePopover: () => {} });
Object.assign(document, { elementFromPoint: () => null, elementsFromPoint: () => [] });
document.head.append(Object.assign(document.createElement("style"), { textContent: "[popover] { display: block !important }" }));
let data: ProgramDesk;
let actions: Record<string, unknown>[];

beforeEach(() => {
  approve = false;
  data = structuredClone(initial);
  actions = [];
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
  vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
    if (options?.method === "POST") {
      const action = JSON.parse(String(options.body));
      actions.push(action);
      if (action.action === "checkin") data.checkins = [{ id: "door-1", team: "North", phoneEnd: "0100", fixtureId: fixture.id }];
      if (action.action === "reverse") data.checkins = [];
      return { ok: true, json: async () => ({ ok: true, due: 2 }) };
    }
    if (url.endsWith("/program/desk")) return { ok: true, json: async () => data };
    return { ok: true, json: async () => ({ reservations: [], settings: DEFAULT_SETTINGS, manager: true, local: true }) };
  }));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("offers staff today’s fixtures, redacts the mobile from the bridge, and requires approval to check in", async () => {
  const onChanged = vi.fn();
  render(<OpenResPathsProvider paths={{ api: "/embedded/api" }}><SupporterDesk manager={false} onUnauthorized={vi.fn()} onChanged={onChanged} /></OpenResPathsProvider>);
  const submit = await screen.findByRole("button", { name: "Record check-in" });
  const snapshot = agent.snapshot().filter(entry => !entry.offPage);
  expect(snapshot.map(entry => entry.label)).toEqual(expect.arrayContaining(["Today's fixture", "Guest's team", "Guest mobile number", "Record check-in"]));
  expect(snapshot.find(entry => entry.label === "Today's fixture")?.items).toHaveLength(1);
  expect(screen.queryByRole("tab", { name: "Roster" })).toBeNull();
  expect(screen.queryByText("Sample Guest")).toBeNull();
  expect(submit).toBeDisabled();
  const north = snapshot.find(entry => entry.label === "Guest's team")?.items?.find(item => item.label === "North");
  expect(north).toBeDefined();
  const filled = await agent.act({ steps: [
    { ref: "Guest's team", action: "setValue", args: [north?.value] },
    { ref: "Guest mobile number", action: "setValue", args: ["2125550100"] },
  ] });
  expect(filled.ok, filled.error?.message).toBe(true);
  expect(agent.snapshot().find(entry => entry.label === "Guest mobile number")?.value).toBe("[redacted]");
  const submitStep = { steps: [{ ref: "Record check-in", action: "press" }] };
  expect((await agent.act(submitStep)).ok).toBe(false);
  expect(actions).toEqual([]);
  approve = true;
  const submitted = await agent.act(submitStep);
  expect(submitted.ok, submitted.error?.message).toBe(true);
  await screen.findByText("Door check-in recorded.");
  expect(await screen.findByText("Mobile ending 0100")).toHaveAttribute("data-agent-hidden");
  expect(JSON.stringify(agent.snapshot())).not.toContain("2125550100");
  expect(screen.getByLabelText("Guest mobile number")).toHaveValue("");
  expect(actions).toEqual([{ action: "checkin", fixtureId: fixture.id, side: "home", phone: "2125550100" }]);
  expect(fetch).toHaveBeenCalledWith("/embedded/api/program/desk", expect.anything());
  expect(onChanged).toHaveBeenCalledOnce();

  fireEvent.click(screen.getByRole("button", { name: "Reverse check-in" }));
  let dialog = await screen.findByRole("alertdialog", { name: "Reverse this check-in?" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  expect(actions).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Reverse check-in" }));
  dialog = await screen.findByRole("alertdialog", { name: "Reverse this check-in?" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove door attendance" }));
  await screen.findByText("Door check-in reversed.");
  expect(actions.at(-1)).toEqual({ action: "reverse", id: "door-1" });
});

it("shows manager-only profiles and mail counts, then clears the desk on tab hide", async () => {
  render(<StaffDesk />);
  fireEvent.click(await screen.findByRole("button", { name: "Supporter desk" }));
  fireEvent.click(await screen.findByRole("tab", { name: "Standing mail" }));
  expect(screen.getByRole("button", { name: "Send standing updates" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Run dry preview" }));
  await screen.findByText("2 standing messages are due.");
  expect(actions).toEqual([{ action: "mail", send: false }]);
  fireEvent.click(screen.getByRole("tab", { name: "Roster" }));
  fireEvent.change(screen.getByRole("searchbox", { name: "Search supporter roster" }), { target: { value: "source-example" } });
  fireEvent.click(screen.getByRole("button", { name: /Sample Guest/ }));
  const profile = screen.getByRole("region", { name: "Supporter profile" });
  expect(profile).toHaveTextContent("$46.00");
  expect(profile).toHaveTextContent("Mobile ending 0100");
  expect(profile).toHaveTextContent("Host account membershipInactive");
  expect(agent.snapshot().some(entry => entry.label?.includes("Sample Guest"))).toBe(false);
  Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
  fireEvent(document, new Event("visibilitychange"));
  await waitFor(() => expect(screen.queryByText("Sample Guest")).toBeNull());
  expect(screen.getByRole("heading", { name: "Guest details hidden" })).toBeInTheDocument();
});

it("shows only the selected club’s prior standing in the floor, list, and guest details", async () => {
  const id = "synthetic-booking";
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({
    local: true, manager: false, settings: DEFAULT_SETTINGS,
    reservations: [{ id, name: "Sample Arrival", date: today, time: "18:00", partySize: 2, duration: 90, tableId: "11", area: "any",
      email: "", phone: "", notes: "", staffNotes: "", occasion: "", status: "confirmed", source: "phone",
      version: 1, history: [], match: { kind: "fixture", fixture, side: "home" } }],
    standings: { [id]: { tag: "North", level: 1, attended: 3 } },
  }) })));
  render(<StaffDesk />);
  const standing = "North · Level 1 · 3 prior matches";
  const floorParty = await screen.findByRole("button", { name: /Sample Arrival.*North.*Level 1/ });
  expect(floorParty).toHaveTextContent(standing);
  fireEvent.click(floorParty);
  expect(screen.getByLabelText("Prior supporter standing")).toHaveTextContent(standing);
  fireEvent.click(screen.getByRole("button", { name: "List" }));
  const listParty = screen.getByRole("button", { name: /Sample Arrival.*North.*Level 1/ });
  expect(listParty).toHaveTextContent(standing);
  expect(screen.queryByRole("button", { name: "Guest book" })).toBeNull();
});

it("saves the release threshold and fulfills a pending native request by arrival time", async () => {
  data.manager!.requests = [{ id: "request-example", name: "Sample Request", team: "North", fixtureId: fixture.id, partySize: 2, status: "pending", date: today }];
  render(<SupporterDesk manager onUnauthorized={vi.fn()} onChanged={vi.fn()} />);
  fireEvent.click(await screen.findByRole("tab", { name: "Early access" }));
  fireEvent.input(screen.getByLabelText("Public release date"), { target: { value: future.date } });
  const schedule = screen.getByRole("button", { name: "Save release date" });
  expect(schedule).toHaveAttribute("data-agent-confirm");
  fireEvent.click(schedule);
  await screen.findByText("Public release updated.");
  expect(actions).toEqual([{ action: "hold", fixtureId: future.id, opensOn: future.date, minLevel: 1 }]);
  fireEvent.input(screen.getByLabelText("Arrival time"), { target: { value: "17:30" } });
  const fulfill = screen.getByRole("button", { name: "Confirm reservation" });
  expect(fulfill).toHaveAttribute("data-agent-confirm");
  fireEvent.click(fulfill);
  await screen.findByText("Early access request fulfilled.");
  expect(actions.at(-1)).toEqual({ action: "fulfill", id: "request-example", time: "17:30" });
});

it("previews credit reconciliation and requires manager approval to record a decision", async () => {
  const item = { id: "review-id", proof: "review-proof", code: "lost_credit" as const, fixtureId: "cup-1", date: today, ageDays: 0,
    evidence: [{ source: "Booking" as const, id: "private-visit-reference", status: "cancelled" }],
    options: [{ id: "reviewed", label: "Confirm lost credit after correction", creditDelta: 0, outcome: "withheld" as const }] };
  data.manager!.review = { revision: 1, unresolved: 1, sources: [{ source: "Booking", count: 1, oldestDays: 0 }], items: [item] };
  render(<SupporterDesk manager onUnauthorized={vi.fn()} onChanged={vi.fn()} />);
  fireEvent.click(await screen.findByRole("tab", { name: "Credit review" }));
  expect(await screen.findByText(/Confirm lost credit after correction · Preview/)).toHaveTextContent("0 net fixture credits");
  expect(screen.getByText("private-visit-reference")).toHaveAttribute("data-agent-hidden");
  const label = "Confirm lost credit after correction · cup-1 · review";
  expect(agent.snapshot().filter(e => !e.offPage).map(e => e.label)).toContain(label);
  const confirm = { steps: [{ ref: label, action: "press", args: ["Apply confirm lost credit after correction · cup-1 · review"] }] };
  expect((await agent.act(confirm)).ok).toBe(false);
  expect(actions).toEqual([]);
  approve = true;
  const result = await agent.act(confirm);
  expect(result.ok, result.error?.message).toBe(true);
  await waitFor(() => expect(actions).toEqual([{ action: "resolve", id: item.id, proof: item.proof, revision: 1, option: "reviewed" }]));
  expect(fetch).toHaveBeenCalledWith(expect.stringContaining("/program/review"), expect.anything());
});
