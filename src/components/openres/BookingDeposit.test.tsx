import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { BookingWidget } from "./BookingWidget";
import { OpenResPaymentProvider, type PaymentFormProps } from "./payment";
import { addDays, venueNow } from "@/lib/openres/model";

const date = addDays(venueNow().date, 1);
let calls: { url: string; method?: string; auth?: string | null }[];
// Whether the installation's provider can hand an unfinished payment back later.
let resumable: boolean;
let paymentConflict: boolean;
beforeEach(() => {
  calls = [];
  resumable = false;
  paymentConflict = false;
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
  vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
    calls.push({ url, method: options?.method, auth: new Headers(options?.headers).get("Authorization") });
    const reservation = { id: "550e8400-e29b-41d4-a716-446655440000", date, time: "18:00", partySize: 2, status: "confirmed", duration: 90, match: { kind: "none" } };
    if (url.includes("availability"))
      return { ok: true, json: async () => ({ slots: [{ time: "18:00", areas: ["tables"] }], enabled: true, advanceDays: 30, duration: 90, deposit: { enabled: true, perGuest: 2000, minParty: 1, fixturesOnly: false, refundHours: 24, payMinutes: 10, currency: "usd" } }) };
    if (url.endsWith("/reservations"))
      return { ok: true, json: async () => ({ reservation: { ...reservation, payment: { amount: 4000, currency: "usd", status: "pending" } }, token: "private-token", emailed: false, payment: { clientSecret: "pi_secret", amount: 4000, currency: "usd", expiresAt: new Date(Date.now() + 10 * 60000).toISOString(), resumable } }) };
    if (paymentConflict)
      return { ok: false, status: 409, json: async () => ({ error: "This reservation can no longer be confirmed by paying a deposit." }) };
    return { ok: true, json: async () => ({ reservation: { ...reservation, payment: { amount: 4000, currency: "usd", status: "paid" } }, emailed: true }) };
  }));
});
afterEach(() => vi.unstubAllGlobals());

/** Stands in for the provider's card form. */
function CardForm({ clientSecret, amount, onPaid }: PaymentFormProps) {
  return <button onClick={onPaid}>Pay {amount} with {clientSecret}</button>;
}
async function fillAndSubmit() {
  fireEvent.click(await screen.findByRole("button", { name: /6:00 PM/ }));
  expect(screen.getByText(/\$40\.00 deposit today/)).toBeVisible();
  expect(screen.getByText(/Refunded if you cancel at least 24 hours before/)).toBeVisible();
  fireEvent.change(screen.getByLabelText("Full name"), { target: { value: "Sample Guest" } });
  fireEvent.change(screen.getByLabelText("Email"), { target: { value: "guest@example.com" } });
  fireEvent.click(screen.getByRole("button", { name: /Continue to deposit/ }));
}

it("shows the deposit before the guest commits, then confirms only after the server has checked the payment", async () => {
  render(<OpenResPaymentProvider form={CardForm}><BookingWidget initialDate={date} initialMatch={{ kind: "none" }} /></OpenResPaymentProvider>);
  await fillAndSubmit();
  // Held, not confirmed: the card form is up and there is no confirmation yet.
  const payButton = await screen.findByRole("button", { name: "Pay 4000 with pi_secret" });
  expect(screen.queryByText("Your reservation is confirmed")).toBeNull();
  fireEvent.click(payButton);
  await waitFor(() => expect(calls.at(-1)).toMatchObject({ url: "/api/openres/reservations/550e8400-e29b-41d4-a716-446655440000", method: "POST", auth: "Bearer private-token" }));
  expect(await screen.findByText("Your reservation is confirmed")).toBeVisible();
  expect(screen.getByText(/\$40\.00 deposit paid/)).toBeVisible();
});

it("says so plainly when no card form is installed, instead of confirming", async () => {
  render(<BookingWidget initialDate={date} initialMatch={{ kind: "none" }} />);
  await fillAndSubmit();
  expect(await screen.findByRole("alert")).toHaveTextContent("Card payment is not set up here");
  expect(screen.queryByText("Your reservation is confirmed")).toBeNull();
});

it("replaces a stale payment form with the private reservation link", async () => {
  paymentConflict = true;
  render(<OpenResPaymentProvider form={CardForm}><BookingWidget initialDate={date} initialMatch={{ kind: "none" }} /></OpenResPaymentProvider>);
  await fillAndSubmit();
  fireEvent.click(await screen.findByRole("button", { name: "Pay 4000 with pi_secret" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("can no longer be confirmed");
  expect(screen.queryByRole("button", { name: "Pay 4000 with pi_secret" })).toBeNull();
  expect(screen.queryByText("Your reservation is confirmed")).toBeNull();
  expect(screen.getByRole("link", { name: /Open your reservation/ })).toHaveAttribute("href", expect.stringContaining(".private-token"));
});

it("keeps the table and hands over the private link when the guest closes the card form", async () => {
  resumable = true;
  render(<OpenResPaymentProvider form={CardForm}><BookingWidget initialDate={date} initialMatch={{ kind: "none" }} /></OpenResPaymentProvider>);
  await fillAndSubmit();
  await screen.findByRole("button", { name: "Pay 4000 with pi_secret" });
  fireEvent.click(screen.getByRole("button", { name: "Close dialog" }));
  expect(await screen.findByText("Deposit not paid yet")).toBeVisible();
  expect(screen.getByText(/We are holding your table until .+\. You have not been charged/)).toBeVisible();
  expect(screen.getByRole("link", { name: /Open your reservation/ }).getAttribute("href")).toMatch(/\/manage#550e8400-e29b-41d4-a716-446655440000\.private-token$/);
  // Changing their mind brings the same card form back; nothing is asked of the server.
  const before = calls.length;
  fireEvent.click(screen.getByRole("button", { name: "Pay the deposit now" }));
  expect(await screen.findByRole("button", { name: "Pay 4000 with pi_secret" })).toBeVisible();
  expect(calls.length).toBe(before);
});

it("tells the guest to book again when the provider cannot pick the payment up later", async () => {
  render(<OpenResPaymentProvider form={CardForm}><BookingWidget initialDate={date} initialMatch={{ kind: "none" }} /></OpenResPaymentProvider>);
  await fillAndSubmit();
  await screen.findByRole("button", { name: "Pay 4000 with pi_secret" });
  fireEvent.click(screen.getByRole("button", { name: "Close dialog" }));
  expect(await screen.findByText(/Book again to pay the deposit/)).toBeVisible();
  expect(screen.queryByText("Deposit not paid yet")).toBeNull();
});
