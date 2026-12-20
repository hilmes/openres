import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createAgent } from "@ui-sdk/react/agent";
import type { SupporterAccount } from "@/lib/openres/program-account-types";
import { SupporterAccountPage } from "./SupporterAccountPage";

const fixture = { fixtureId: "match-1", date: "2026-12-02", time: "18:00", home: "Test City", away: "Test United" };
const code = "x".repeat(43);
const account: SupporterAccount = {
  expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
  through: "2026-12-10",
  seasonStart: "2026-07-01",
  clubs: [{
    tag: "Test City", level: 1, attended: 3, toNext: 5, onHold: false,
    standingEmails: true, teamEmails: false, canRequestTeam: false,
    matches: [{ ...fixture, status: "completed", credited: true }],
    upcoming: [{ ...fixture, fixtureId: "match-2", date: "2026-12-22", eligible: true, opensOn: "2026-12-21", minLevel: 1 }],
    adjustments: [{ fixtureId: fixture.fixtureId, date: fixture.date, code: "duplicate_checkin", outcome: "reviewed" }],
    reviewable: [fixture],
    corrections: [],
  }],
};

const response = (body: object) => ({ ok: true, json: async () => body });
const mockFetch = (initial: SupporterAccount | null = null) => {
  const fetch = vi.fn(async (_url: string, options?: RequestInit) =>
    response(options?.method === "POST" ? { ok: true } : { account: initial }));
  vi.stubGlobal("fetch", fetch);
  return fetch;
};
const agent = createAgent({ allow: () => false });

afterEach(() => {
  window.history.replaceState(null, "", window.location.pathname);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("requests a private access email with a generic result and secret inputs", async () => {
  const fetch = mockFetch();
  render(<SupporterAccountPage />);
  const email = await screen.findByLabelText("Email address");
  const phone = screen.getByLabelText("Mobile number");
  expect(email).toHaveAttribute("data-agent-secret");
  expect(phone).toHaveAttribute("data-agent-secret");
  fireEvent.input(email, { target: { value: "guest@example.test" } });
  fireEvent.input(phone, { target: { value: "5551234567" } });
  const button = screen.getByRole("button", { name: "Email me an access link" });
  expect(button).toHaveAttribute("data-agent-confirm");
  const labels = agent.snapshot().filter(entry => !entry.offPage && entry.component !== "more");
  expect(labels.every(entry => !!entry.label)).toBe(true);
  expect(labels.map(entry => entry.label)).toEqual(expect.arrayContaining(["Email address", "Mobile number", "Email me an access link"]));
  const denied = await agent.act({ steps: [{ ref: "Email me an access link", action: "press" }] });
  expect(denied.ok).toBe(false);
  expect(fetch.mock.calls.some(([, options]) => options?.method === "POST")).toBe(false);
  fireEvent.click(button);
  expect(await screen.findByText(/If your details match/)).toHaveTextContent("15 minutes");
  expect(fetch).toHaveBeenLastCalledWith("/api/openres/program/account", expect.objectContaining({
    method: "POST", body: JSON.stringify({ action: "request", email: "guest@example.test", phone: "5551234567" }),
  }));
});

it("requires mobile confirmation before redeeming the fragment without reading an existing account", async () => {
  window.history.replaceState(null, "", "#access." + code);
  const fetch = mockFetch(account);
  fetch.mockResolvedValueOnce(response({ account }));
  render(<SupporterAccountPage />);
  const phone = await screen.findByLabelText("Mobile number");
  expect(fetch).not.toHaveBeenCalled();
  expect(screen.queryByText("Test City", { exact: true })).not.toBeInTheDocument();
  expect(screen.queryByLabelText("Email address")).not.toBeInTheDocument();
  fireEvent.input(phone, { target: { value: "5551234567" } });
  fireEvent.click(screen.getByRole("button", { name: "Verify and sign in" }));
  expect(await screen.findByText("Level 1")).toBeVisible();
  expect(window.location.hash).toBe("");
  expect(fetch).toHaveBeenCalledExactlyOnceWith("/api/openres/program/account", expect.objectContaining({
    method: "POST", body: JSON.stringify({ action: "verify", code, phone: "5551234567" }),
  }));
});

it("shows attendance, reviews and eligible booking options with independent email controls", async () => {
  const fetch = mockFetch(account);
  render(<SupporterAccountPage />);
  expect(await screen.findByText("Level 1")).toBeVisible();
  expect(screen.getByText("Attendance credited")).toBeVisible();
  expect(screen.getByText(/Duplicate check-in · Reviewed/)).toBeVisible();
  expect(screen.getByText(/Eligible for early booking/)).toBeVisible();
  expect(screen.getByRole("link", { name: "View booking options" })).toHaveAttribute("href", "/book?fixture=match-2");
  expect(screen.queryByRole("button", { name: /Start team emails/ })).not.toBeInTheDocument();
  fetch.mockResolvedValueOnce(response({ account: { ...account, clubs: [{ ...account.clubs[0], standingEmails: false }] } }));
  fireEvent.click(screen.getByRole("button", { name: "Stop standing emails for Test City" }));
  expect(await screen.findByRole("button", { name: "Start standing emails for Test City" })).toBeVisible();
  expect(fetch).toHaveBeenLastCalledWith("/api/openres/program/account", expect.objectContaining({
    method: "POST", body: JSON.stringify({ action: "preference", tag: "Test City", kind: "standing", enabled: false }),
  }));
  fireEvent.click(screen.getByRole("button", { name: "Leave Test City" }));
  expect(screen.getByText(/ends this club’s membership/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("button", { name: "Confirm leave Test City" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Leave Test City" }));
  fetch.mockResolvedValueOnce(response({ account: null })).mockResolvedValueOnce(response({ account: null }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm leave Test City" }));
  expect(await screen.findByText(/You’ve left the club and signed out/)).toBeVisible();
  expect(screen.queryByText("Level 1")).not.toBeInTheDocument();
});

it("clears private data while hidden and cannot restore it from a stale response", async () => {
  let hidden = false;
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  const fetch = mockFetch(account);
  render(<SupporterAccountPage />);
  expect(await screen.findByText("Level 1")).toBeVisible();
  let resolve!: (value: ReturnType<typeof response>) => void;
  fetch.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  fireEvent.click(screen.getByRole("button", { name: "Stop standing emails for Test City" }));
  hidden = true;
  fireEvent(document, new Event("visibilitychange"));
  expect(screen.queryByText("Level 1")).not.toBeInTheDocument();
  await act(async () => resolve(response({ account })));
  expect(screen.queryByText("Level 1")).not.toBeInTheDocument();
  fetch.mockResolvedValueOnce(response({ account: null }));
  hidden = false;
  fireEvent(document, new Event("visibilitychange"));
  await waitFor(() => expect(screen.getByRole("button", { name: "Email me an access link" })).toBeVisible());
  expect(screen.queryByText("Level 1")).not.toBeInTheDocument();
});

it("shows direct offers only when eligible and configured, retaining the manual option", async () => {
  const club = account.clubs[0];
  const upcoming = club.upcoming[0];
  mockFetch({
    ...account,
    clubs: [{ ...club, upcoming: [
      { ...upcoming, direct: { maxParty: 4 } },
      { ...upcoming, fixtureId: "ineligible-match", eligible: false, direct: { maxParty: 4 } },
      { ...upcoming, fixtureId: "manual-match" },
    ] }],
  });
  render(<SupporterAccountPage />);
  expect(await screen.findByRole("button", { name: /^Hold a table/ })).toBeVisible();
  expect(screen.getAllByRole("button", { name: /^Hold a table/ })).toHaveLength(1);
  expect(screen.getAllByRole("link", { name: "View booking options" })).toHaveLength(3);
});

it("removes the private direct booking receipt after sign out", async () => {
  const club = account.clubs[0];
  const fetch = mockFetch({ ...account, clubs: [{
    ...club, upcoming: [{ ...club.upcoming[0], direct: { maxParty: 4 } }],
  }] });
  render(<SupporterAccountPage />);
  const hold = await screen.findByRole("button", { name: /^Hold a table/ });
  fetch.mockResolvedValueOnce(response({ offer: { id: "hold", partySize: 2, deposit: null, expiresAt: new Date(Date.now() + 60000).toISOString() } }));
  fireEvent.click(hold);
  const name = await screen.findByLabelText(/^Name for the reservation/);
  fireEvent.input(name, { target: { value: "Synthetic guest" } });
  fetch.mockResolvedValueOnce(response({
    reservation: { id: "reservation", status: "confirmed", date: fixture.date, time: fixture.time, partySize: 2 },
    token: "synthetic-token", emailed: false,
  }));
  fireEvent.click(screen.getByRole("button", { name: /^Confirm reservation/ }));
  expect(await screen.findByRole("link", { name: "Manage your reservation" })).toBeVisible();
  fetch.mockResolvedValueOnce(response({ account: null })).mockResolvedValueOnce(response({ account: null }));
  fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
  expect(screen.queryByRole("link", { name: "Manage your reservation" })).not.toBeInTheDocument();
  expect(await screen.findByText("You’ve signed out.")).toBeVisible();
});
