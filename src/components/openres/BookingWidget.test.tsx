import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { BookingWidget } from "./BookingWidget";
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
let smsEnabled: boolean;
let slotTimes: string[];
let availabilityError: string;
let reservationError: { error: string; code?: string } | undefined;
let requests: Record<string, unknown>[];
const unavailable = {
  error: "That table was just booked. Please choose another time or join the waitlist.",
  code: "slot_unavailable",
};
beforeEach(() => {
  submitted = undefined;
  smsEnabled = false;
  slotTimes = ["18:00"];
  availabilityError = "";
  reservationError = undefined;
  requests = [];
  HTMLDialogElement.prototype.showModal = function () {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function () {
    this.removeAttribute("open");
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, options?: RequestInit) => {
      if (url.includes("availability")) {
        if (availabilityError)
          return { ok: false, status: 503, json: async () => ({ error: availabilityError }) };
        return {
          ok: true,
          json: async () => ({
            slots: slotTimes.map((time) => ({ time, areas: ["tables"] })),
            enabled: true,
            advanceDays: 30,
            duration: 90,
            smsEnabled,
          }),
        };
      }
      const request: Record<string, unknown> = JSON.parse(String(options?.body));
      submitted = request;
      requests.push(request);
      if (reservationError)
        return { ok: false, status: 409, json: async () => reservationError };
      return {
        ok: true,
        json: async () => ({
          reservation: { ...request, status: request.waitlist ? "waitlisted" : "confirmed", duration: 90 },
          token: "local-test-token",
          emailed: false,
        }),
      };
    }),
  );
});

describe("recovering a time just taken by another guest", () => {
  async function fillForm() {
    fireEvent.click(await screen.findByRole("button", { name: "Reserve at 6:00 PM" }));
    fireEvent.change(screen.getByLabelText("Full name"), { target: { value: "Test Guest" } });
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "guest@example.com" } });
    fireEvent.change(screen.getByLabelText("Seating requests (optional)"), { target: { value: "Please seat us together." } });
    return screen.getByRole("button", { name: "Confirm reservation" });
  }

  it("refreshes the same search, preserves guest details and consents, and requires a new time on each conflict", async () => {
    smsEnabled = true;
    reservationError = unavailable;
    render(<BookingWidget initialMatch={{ kind: "fixture", fixture, side: "home" }} initialPartySize={12} />);
    fireEvent.change(screen.getByLabelText("Seating"), { target: { value: "tables" } });
    const confirm = await fillForm();
    const sms = screen.getByRole("checkbox", { name: /Text me a confirmation/ });
    const updates = screen.getByRole("checkbox", { name: /Email me when Arsenal/ });
    fireEvent.click(sms);
    fireEvent.change(screen.getByLabelText("Phone with country code"), { target: { value: "+12125550100" } });
    fireEvent.click(updates);
    slotTimes = ["19:30", "20:00"];
    fireEvent.click(confirm);

    const choices = await screen.findByLabelText("Choose another time");
    expect(screen.getByRole("alert")).toHaveTextContent(unavailable.error);
    expect(choices).toHaveValue("");
    expect(screen.queryByRole("option", { name: "6:00 PM" })).not.toBeInTheDocument();
    expect(confirm).toBeDisabled();
    fireEvent.submit(confirm.closest("form")!);
    expect(requests).toHaveLength(1);
    expect(vi.mocked(fetch).mock.calls.at(-1)?.[0]).toBe(
      `/api/openres/availability?date=${date}&partySize=12&area=tables`,
    );
    expect(screen.getByLabelText("Full name")).toHaveValue("Test Guest");
    expect(screen.getByLabelText("Email")).toHaveValue("guest@example.com");
    expect(screen.getByLabelText("Phone with country code")).toHaveValue("+12125550100");
    expect(screen.getByLabelText("Seating requests (optional)")).toHaveValue("Please seat us together.");
    expect(sms).toBeChecked();
    expect(updates).toBeChecked();

    fireEvent.change(choices, { target: { value: "19:30" } });
    expect(requests).toHaveLength(1);
    expect(confirm).toBeEnabled();
    slotTimes = ["20:00"];
    fireEvent.click(confirm);
    await screen.findByRole("alert");
    const secondChoices = await screen.findByLabelText("Choose another time");
    expect(secondChoices).toHaveValue("");
    expect(confirm).toBeDisabled();
    expect(screen.queryByRole("option", { name: "7:30 PM" })).not.toBeInTheDocument();
    fireEvent.change(secondChoices, { target: { value: "20:00" } });
    reservationError = undefined;
    fireEvent.click(confirm);
    await screen.findByText("Your reservation is confirmed");

    expect(requests.map((request) => request.time)).toEqual(["18:00", "19:30", "20:00"]);
    expect(new Set(requests.map((request) => request.id)).size).toBe(3);
    expect(new Set(requests.map((request) => request.requestKey)).size).toBe(3);
    for (const request of requests) {
      expect(request).toMatchObject({
        date, partySize: 12, area: "tables", name: "Test Guest", email: "guest@example.com",
        phone: "+12125550100", notes: "Please seat us together.", smsConsent: true, teamUpdates: true,
      });
    }
  });

  it("retries a failed availability request and offers the waitlist when no other times are available", async () => {
    reservationError = unavailable;
    render(<BookingWidget initialDate={date} />);
    const confirm = await fillForm();
    availabilityError = "Availability could not be checked.";
    fireEvent.click(confirm);
    const dialog = screen.getByRole("dialog");
    const dialogView = within(dialog);
    const retry = await dialogView.findByRole("button", { name: "Try again" });
    expect(dialogView.getByText(availabilityError)).toBeVisible();
    expect(confirm).toBeDisabled();
    availabilityError = "";
    slotTimes = [];
    fireEvent.click(retry);
    fireEvent.click(await dialogView.findByRole("button", { name: "Join waitlist" }));
    expect(dialogView.getByLabelText("Preferred time")).toHaveValue("18:00");
    expect(dialogView.getByLabelText("Full name")).toHaveValue("Test Guest");
    expect(requests).toHaveLength(1);
    reservationError = undefined;
    fireEvent.click(dialogView.getByRole("button", { name: "Join the waitlist" }));
    await screen.findByRole("dialog", { name: "Waitlist request received" });
    expect(requests).toHaveLength(2);
    expect(requests[1]).toMatchObject({ waitlist: true, time: "18:00", name: "Test Guest" });
    expect(requests[1].id).not.toBe(requests[0].id);
    expect(requests[1].requestKey).not.toBe(requests[0].requestKey);
  });

  it("retries the same alternate booking when its response is lost", async () => {
    reservationError = unavailable;
    render(<BookingWidget initialDate={date} />);
    const confirm = await fillForm();
    slotTimes = ["19:30", "20:00"];
    fireEvent.click(confirm);
    fireEvent.change(await screen.findByLabelText("Choose another time"), { target: { value: "20:00" } });

    reservationError = undefined;
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockRejectedValueOnce(new TypeError("Connection lost"));
    fireEvent.click(confirm);
    expect(await screen.findByRole("alert")).toHaveTextContent("Connection lost");
    const attemptedBody = fetchMock.mock.calls.at(-1)?.[1]?.body;
    expect(JSON.parse(String(attemptedBody))).toMatchObject({ time: "20:00", name: "Test Guest" });
    expect(screen.queryByLabelText("Choose another time")).not.toBeInTheDocument();
    fireEvent.click(confirm);
    await screen.findByText("Your reservation is confirmed");
    expect(submitted).toEqual(JSON.parse(String(attemptedBody)));
  });

  it("keeps the same request identity and form for another kind of 409", async () => {
    reservationError = { error: "Please retry with a new booking request." };
    render(<BookingWidget initialDate={date} />);
    const confirm = await fillForm();
    fireEvent.click(confirm);
    expect(await screen.findByRole("alert")).toHaveTextContent(reservationError.error);
    expect(screen.queryByLabelText("Choose another time")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Full name")).toHaveValue("Test Guest");
    expect(vi.mocked(fetch).mock.calls).toHaveLength(2);
    expect(confirm).toBeEnabled();
    reservationError = undefined;
    fireEvent.click(confirm);
    await screen.findByText("Your reservation is confirmed");
    expect(requests[1]).toEqual(requests[0]);
  });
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
    fireEvent.change(screen.getByLabelText("Which match?"), {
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

it("makes phone required only when the guest requests reservation texts", async () => {
  smsEnabled = true;
  render(<BookingWidget initialDate={date} />);
  fireEvent.click(await screen.findByRole("button", { name: "Reserve at 6:00 PM" }));
  const consent = screen.getByRole("checkbox", { name: /Text me a confirmation/ });
  expect(consent).not.toBeChecked();
  expect(screen.getByLabelText("Phone (optional)")).not.toBeRequired();
  fireEvent.click(consent);
  const phone = screen.getByLabelText("Phone with country code");
  expect(phone).toBeRequired();
  fireEvent.change(screen.getByLabelText("Full name"), { target: { value: "Test Guest" } });
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "guest@example.com" } });
  fireEvent.change(phone, { target: { value: "2125550100" } });
  fireEvent.click(screen.getByRole("button", { name: "Confirm reservation" }));
  expect(await screen.findByText(/Enter a phone number with its country code/)).toBeVisible();
  expect(submitted).toBeUndefined();
  fireEvent.change(phone, { target: { value: "+1 212 555 0100" } });
  fireEvent.click(screen.getByRole("button", { name: "Confirm reservation" }));
  await screen.findByText("Your reservation is confirmed");
  expect(submitted).toMatchObject({ smsConsent: true, phone: "+1 212 555 0100" });
});
