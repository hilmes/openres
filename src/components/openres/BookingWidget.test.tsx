import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createAgent } from "@ui-sdk/react/agent";
import { BookingWidget } from "./BookingWidget";
import { OpenResPathsProvider } from "./paths";
import { venue } from "@/config/venue";
import { addDays, venueNow, type BookingFixture } from "@/lib/openres/model";
const date = addDays(venueNow().date, 1);
const fixture: BookingFixture = {
  id: "match-1",
  date,
  time: "18:00",
  home: "Arsenal",
  away: "Chelsea",
  competition: "PL",
};
let submitted: Record<string, unknown> | undefined;
const originalProgram = { ...venue.program };
const agent = createAgent();
beforeEach(() => {
  submitted = undefined;
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, options?: RequestInit) => {
      if (url.includes("availability"))
        return {
          ok: true,
          json: async () => ({
            slots: [{ time: "18:00", areas: ["tables"] }],
            enabled: true,
            advanceDays: 30,
            duration: 90,
          }),
        };
      submitted = JSON.parse(String(options?.body));
      return {
        ok: true,
        json: async () => ({
          reservation: { ...submitted, status: "confirmed", duration: 90 },
          token: "local-test-token",
          emailed: false,
        }),
      };
    }),
  );
});
afterEach(() => {
  Object.assign(venue.program, originalProgram);
  vi.restoreAllMocks();
});
async function book() {
  fireEvent.click(
    await screen.findByRole("button", { name: "Reserve at 6:00 PM" }),
  );
  fireEvent.change(screen.getByLabelText("Full name"), {
    target: { value: "Test Guest" },
  });
  fireEvent.change(screen.getByLabelText("Email"), {
    target: { value: "guest@example.com" },
  });
  expect(screen.getByLabelText("Phone (optional)")).not.toBeRequired();
  fireEvent.click(screen.getByRole("button", { name: "Confirm reservation" }));
  await screen.findByText("Your reservation is confirmed");
}
describe("fixture-first reservation flow", () => {
  it("books an ordinary venue without asking for a match", async () => {
    render(<BookingWidget initialDate={date} />);
    expect(screen.getByLabelText("Reservation date")).toBeEnabled();
    expect(screen.queryByRole("button", { name: "OTHER" })).not.toBeInTheDocument();
    expect(screen.queryByText("No match preference")).not.toBeInTheDocument();
    await book();
    expect(submitted?.match).toEqual({ kind: "none" });
  });
  it("starts with fixtures, + Other and Skip before showing booking controls", () => {
    render(<BookingWidget fixtures={[fixture]} />);
    expect(screen.getByRole("button", { name: "OTHER" })).toBeVisible();
    expect(screen.getByRole("button", { name: "SKIP" })).toBeVisible();
    expect(screen.queryByLabelText("Reservation date")).not.toBeInTheDocument();
  });
  it("books a selected fixture and locks the date to the match", async () => {
    render(<BookingWidget fixtures={[fixture]} />);
    fireEvent.click(screen.getByRole("button", { name: /Arsenal vs Chelsea/ }));
    expect(screen.getByLabelText("Reservation date")).toHaveValue(date);
    expect(screen.getByLabelText("Reservation date")).toBeDisabled();
    await book();
    expect(submitted?.match).toEqual({ kind: "fixture", fixture });
    expect(submitted?.date).toBe(date);
    expect(submitted?.phone).toBe("");
    expect(submitted?.requestKey).toMatch(/^[a-f0-9-]{36}$/);
    expect(submitted?.requestKey).not.toEqual(submitted?.id);
    expect(submitted).not.toHaveProperty("occasion");
  });
  it("asks which team the party is with and offers team emails only once a team is chosen", async () => {
    render(<BookingWidget fixtures={[fixture]} />);
    fireEvent.click(screen.getByRole("button", { name: /Arsenal vs Chelsea/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Reserve at 6:00 PM" }));
    // Neutral until the guest says otherwise, and no opt-in to tick.
    expect(screen.getByRole("button", { name: "Neutral" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("checkbox", { name: /Email me when/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Chelsea" }));
    const optIn = screen.getByRole("checkbox", { name: /Email me when Chelsea are showing/ });
    expect(optIn).not.toBeChecked();
    fireEvent.click(optIn);
    fireEvent.change(screen.getByLabelText("Full name"), { target: { value: "Test Guest" } });
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "guest@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm reservation" }));
    await screen.findByText("Your reservation is confirmed");
    expect(submitted?.match).toEqual({ kind: "fixture", fixture, side: "away" });
    expect(submitted?.teamUpdates).toBe(true);
  });
  it("sends no team and no opt-in when the guest leaves both alone", async () => {
    render(<BookingWidget fixtures={[fixture]} />);
    fireEvent.click(screen.getByRole("button", { name: /Arsenal vs Chelsea/ }));
    await book();
    expect(submitted?.match).toEqual({ kind: "fixture", fixture });
    expect(submitted?.teamUpdates).toBe(false);
  });
  it("requires an Other match request and carries it through confirmation", async () => {
    render(<BookingWidget fixtures={[fixture]} initialDate={date} />);
    fireEvent.click(screen.getByRole("button", { name: "OTHER" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.queryByLabelText("Reservation date")).not.toBeInTheDocument();
    fireEvent.input(screen.getByLabelText("Which match?"), {
      target: { value: "Mexico vs USA" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByText("Requested: Mexico vs USA")).toBeVisible();
    await book();
    expect(submitted?.match).toEqual({
      kind: "other",
      request: "Mexico vs USA",
    });
  });
  it("Skip records no match preference and lets guests choose their date", async () => {
    render(<BookingWidget fixtures={[fixture]} initialDate={date} />);
    fireEvent.click(screen.getByRole("button", { name: "SKIP" }));
    expect(screen.getByText("No match preference")).toBeVisible();
    expect(screen.getByLabelText("Reservation date")).toBeEnabled();
    await book();
    expect(submitted?.match).toEqual({ kind: "none" });
  });
  it("a calendar fixture prefill can be changed to no preference", async () => {
    render(<BookingWidget fixtures={[fixture]} initialFixtureId="match-1" />);
    await waitFor(() =>
      expect(screen.getByLabelText("Reservation date")).toHaveValue(date),
    );
    fireEvent.click(screen.getByRole("button", { name: "Change" }));
    fireEvent.click(screen.getByRole("button", { name: "SKIP" }));
    expect(screen.getByText("No match preference")).toBeVisible();
    await screen.findByRole("button", { name: "Reserve at 6:00 PM" });
  });
});

describe("enabled guest supporter program", () => {
  const signed = { ...fixture, proof: "synthetic-proof", screening: "confirmed" } satisfies BookingFixture;
  const checkout = "https://booking.example.test/book?source=openres";
  let requests: { url: string; options?: RequestInit; body?: Record<string, unknown> }[];
  beforeEach(() => {
    Object.assign(venue.program, {
      enabled: true,
      enrollment: true,
      checkoutUrl: checkout,
      inquiryUrl: "https://booking.example.test/inquire",
      requireMobile: false,
    });
    requests = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
      const body = options?.body ? JSON.parse(String(options.body)) as Record<string, unknown> : undefined;
      requests.push({ url, options, body });
      return {
        ok: body?.action !== "intent",
        json: async () => url.includes("/times") ? { times: ["15:00", "17:15", "17:30"] } : { ok: true },
      };
    }));
    vi.spyOn(window, "open").mockReturnValue(null);
  });
  function selectFixture(choice = signed) {
    fireEvent.click(screen.getByRole("button", { name: "Watch a match" }));
    fireEvent.click(screen.getByRole("button", { name: new RegExp(`${choice.home} vs ${choice.away}`) }));
  }
  it("opens dining directly and offers large-party inquiries without sending contact or requesting inventory", () => {
    render(<BookingWidget fixtures={[signed]} initialDate={date} initialPartySize={4} />);
    const dining = screen.getByRole("link", { name: "Food and drinks" });
    expect(dining).toHaveAttribute("href", `${checkout}&date=${date}&seats=4`);
    expect(dining).toHaveAttribute("target", "_blank");
    expect(screen.getByRole("link", { name: "Ask about a large party" })).toHaveAttribute("href", `https://booking.example.test/inquire?date=${date}`);
    expect(requests).toEqual([]);
  });
  it("routes a large dining party from an embedded prefill to inquiry", () => {
    venue.program.maxParty = 6;
    render(<BookingWidget initialDate={date} initialPartySize={8} />);
    expect(screen.queryByRole("link", { name: "Food and drinks" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Food and drinks" }));
    expect(screen.getByRole("link", { name: "Ask about a large party" })).toHaveAttribute("href", `https://booking.example.test/inquire?date=${date}&seats=8`);
    expect(requests).toEqual([]);
  });
  it("chooses explicit sides and hands off once with the selected time and three separate permissions", async () => {
    venue.program.measure = true;
    render(
      <OpenResPathsProvider paths={{ api: "/api/test-reservations" }}>
        <BookingWidget fixtures={[signed]} />
      </OpenResPathsProvider>,
    );
    selectFixture();
    expect(screen.getByText("Screening confirmed")).toBeVisible();
    expect(screen.getByRole("radio", { name: "Neutral" })).not.toBeChecked();
    expect(screen.queryByRole("button", { name: "Continue" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "Chelsea" }));
    expect(await screen.findByRole("button", { name: "5:30 PM" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("button", { name: "3:00 PM" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "5:15 PM" }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    const updates = screen.getByRole("checkbox", { name: /Email me when Chelsea/ });
    const join = screen.getByRole("checkbox", { name: /Join the supporter program for Chelsea/ });
    const standing = screen.getByRole("checkbox", { name: /Email me updates about my supporter standing/ });
    for (const control of [updates, join, standing]) expect(control).not.toBeChecked();
    fireEvent.click(updates);
    fireEvent.click(standing);
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "supporter@example.test" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue to booking provider" }));
    expect(window.open).toHaveBeenCalledWith(`${checkout}&date=${date}&seats=2&time=17%3A15`, "_blank", "noopener,noreferrer");
    await screen.findByText("Finish your reservation on the booking provider’s site.");
    expect(screen.getByRole("link", { name: "Open booking provider again" })).toHaveAttribute("href", `${checkout}&date=${date}&seats=2&time=17%3A15`);
    const intents = requests.filter((request) => request.body?.action === "intent");
    expect(intents).toHaveLength(1);
    expect(intents[0]).toMatchObject({
      url: "/api/test-reservations/program",
      options: { keepalive: true },
      body: {
        action: "intent",
        match: { kind: "fixture", fixture: signed, side: "away" },
        time: "17:15",
        email: "supporter@example.test",
        teamUpdates: true,
        join: false,
        standingEmails: true,
      },
    });
    expect(requests.filter((request) => request.body?.action === "step").map((request) => request.body)).toEqual(
      ["entry", "match", "fixture", "side", "details", "handoff"].map((step) => ({ action: "step", step })),
    );
    expect(requests.some(({ url }) => url.includes("/availability"))).toBe(false);
  });
  it("routes held fixtures to a verification request and removes external checkout", async () => {
    const held = { ...signed, opensOn: date };
    render(<BookingWidget fixtures={[held]} initialFixtureId={held.id} />);
    expect(await screen.findByText(/Public booking opens/)).toBeVisible();
    fireEvent.click(screen.getByRole("radio", { name: "Neutral" }));
    expect(screen.queryByRole("button", { name: "Request early access" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "Chelsea" }));
    fireEvent.click(screen.getByRole("button", { name: "Request early access" }));
    expect(screen.getByLabelText("Mobile number")).toBeRequired();
    fireEvent.change(screen.getByLabelText("Full name"), { target: { value: "Test Guest" } });
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "supporter@example.test" } });
    fireEvent.change(screen.getByLabelText("Mobile number"), { target: { value: "2125550100" } });
    fireEvent.click(screen.getByRole("button", { name: "Send early-access request" }));
    expect(await screen.findByText(/If eligible, check your email/)).toBeVisible();
    expect(requests.map((request) => request.body?.action)).toEqual(["request"]);
    expect(window.open).not.toHaveBeenCalled();
  });
  it("retains the chosen booking and permissions while a joining guest corrects their mobile number", async () => {
    render(<BookingWidget fixtures={[signed]} />);
    selectFixture();
    fireEvent.click(screen.getByRole("radio", { name: "Chelsea" }));
    await screen.findByRole("button", { name: "5:30 PM" });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByLabelText("Phone (optional)")).not.toBeRequired();
    fireEvent.click(screen.getByRole("checkbox", { name: /Join the supporter program for Chelsea/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: /standing if I join the program/ }));
    expect(screen.getByLabelText("Mobile number")).toBeRequired();
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "guest@example.test" } });
    fireEvent.change(screen.getByLabelText("Mobile number"), { target: { value: "5550123" } });
    const submit = screen.getByRole("button", { name: "Continue to booking provider" });
    fireEvent.click(submit);
    expect(await screen.findByRole("alert")).toHaveTextContent("Enter a mobile number with 10 to 15 digits");
    expect(window.open).not.toHaveBeenCalled();
    expect(requests.some((request) => request.body?.action === "intent")).toBe(false);
    fireEvent.change(screen.getByLabelText("Mobile number"), { target: { value: "+1 (212) 555-0100" } });
    fireEvent.click(submit);
    expect(window.open).toHaveBeenCalledTimes(1);
    expect(requests.find((request) => request.body?.action === "intent")?.body).toMatchObject({
      email: "guest@example.test",
      phone: "+1 (212) 555-0100",
      time: "17:30",
      join: true,
      standingEmails: true,
      teamUpdates: false,
    });
  });
  it("allows agents to choose entry and refuses unapproved checkout", async () => {
    render(<BookingWidget fixtures={[signed]} />);
    expect(agent.snapshot().filter(({ offPage }) => !offPage).map(({ label }) => label)).toContain("Watch a match");
    await act(async () => {
      expect((await agent.act({ steps: [{ ref: "Watch a match", action: "press" }] })).ok).toBe(true);
    });
    fireEvent.click(screen.getByRole("button", { name: /Arsenal vs Chelsea/ }));
    fireEvent.click(screen.getByRole("radio", { name: "Neutral" }));
    await screen.findByRole("button", { name: "5:30 PM" });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "guest@example.test" } });
    const visible = agent.snapshot().filter(({ offPage }) => !offPage);
    expect(visible.find(({ label }) => label === "Email")).toBeDefined();
    expect(JSON.stringify(visible)).not.toContain("guest@example.test");
    await act(async () => {
      const result = await agent.act({ steps: [{ ref: "Continue to booking provider", action: "press" }] });
      expect(result.ok).toBe(false);
      expect(result.error?.message).toMatch(/person/i);
    });
    expect(window.open).not.toHaveBeenCalled();
  });
});
