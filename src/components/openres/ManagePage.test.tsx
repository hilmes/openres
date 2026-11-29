import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ManagePage } from "./ManagePage";
import { OpenResPaymentProvider, type PaymentFormProps } from "./payment";
import { addDays, venueNow } from "@/lib/openres/model";

const id = "550e8400-e29b-41d4-a716-446655440000";
// A week ahead of the venue's today: the edit form refuses dates in the past.
const visitDate = addDays(venueNow().date, 7);
const base = { id, date: visitDate, time: "18:00", partySize: 2, area: "any", duration: 90, name: "Sample Guest", email: "guest@example.com", phone: "", notes: "", occasion: "", source: "online", createdAt: "", updatedAt: "", version: 2, match: { kind: "none" } };
let sent: { url: string; method?: string; body?: unknown }[];
function serve(first: unknown, afterPatch?: unknown) {
  vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
    sent.push({ url, method: options?.method, body: options?.body ? JSON.parse(String(options.body)) : undefined });
    return { ok: true, status: 200, json: async () => ({ reservation: options?.method === "PATCH" ? afterPatch : first, emailed: false }) };
  }));
}
beforeEach(() => {
  sent = [];
  window.location.hash = `#${id}.token`;
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
});
afterEach(() => vi.unstubAllGlobals());

it("lets a waitlisted guest confirm a table that is being held for them", async () => {
  serve({ ...base, status: "waitlisted", offer: { expiresAt: new Date(Date.now() + 10 * 60000).toISOString() } }, { ...base, status: "confirmed", version: 3 });
  render(<ManagePage />);
  expect(await screen.findByText("A table is ready for you.")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Confirm my table" }));
  await waitFor(() => expect(sent.at(-1)).toMatchObject({ url: `/api/openres/reservations/${id}`, method: "PATCH", body: { status: "confirmed", version: 2 } }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Confirm my table" })).toBeNull());
  expect(screen.getByText("Confirmed")).toBeVisible();
  expect(screen.queryByRole("dialog", { name: "Pay your deposit" })).toBeNull();
  expect(sent.some(({ method }) => method === "POST")).toBe(false);
});

it("shows the plain waitlist message with no offer or once the offer has lapsed", async () => {
  serve({ ...base, status: "waitlisted", offer: { expiresAt: new Date(Date.now() - 60000).toISOString() } });
  render(<ManagePage />);
  expect(await screen.findByText(/You’re on the waitlist/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Confirm my table" })).toBeNull();
});

it("lets a guest change the team they are with and stop team emails from their link", async () => {
  const fixture = { id: "match-1", date: visitDate, time: "18:00", home: "Arsenal", away: "Chelsea", competition: "PL" };
  const booked = { ...base, status: "confirmed", match: { kind: "fixture", fixture, side: "home" }, teamUpdates: { team: "Arsenal" } };
  serve(booked, { ...booked, version: 3, match: { kind: "fixture", fixture, side: "away" }, teamUpdates: undefined });
  render(<ManagePage />);
  expect(await screen.findByText("Arsenal vs Chelsea (with Arsenal)")).toBeVisible();
  expect(screen.getByText(/You asked to hear when Arsenal are showing again/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Stop team emails" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /Change reservation/ }));
  expect(screen.getByLabelText("Supporting")).toHaveValue("home");
  const optIn = screen.getByRole("checkbox", { name: /Email me when Arsenal are showing/ });
  expect(optIn).toBeChecked();
  fireEvent.change(screen.getByLabelText("Supporting"), { target: { value: "away" } });
  expect(screen.getByRole("checkbox", { name: /Email me when Chelsea are showing/ })).not.toBeChecked();
  fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
  await waitFor(() => expect(sent.at(-1)).toMatchObject({ method: "PATCH", body: { match: { kind: "fixture", fixture, side: "away" }, teamUpdates: false } }));
  expect(await screen.findByText("Arsenal vs Chelsea (with Chelsea)")).toBeVisible();
  expect(screen.queryByText(/We will email you when/)).toBeNull();
});

/** Stands in for the provider's card form. */
function CardForm({ clientSecret, amount, onPaid }: PaymentFormProps) {
  return <button onClick={onPaid}>Pay {amount} with {clientSecret}</button>;
}
const pendingDeposit = (expiresAt: string) => ({ ...base, status: "confirmed", payment: { amount: 4000, currency: "usd", status: "pending", expiresAt, refundableUntil: new Date(Date.now() + 86400000).toISOString() } });

it("lets a guest finish paying a deposit they left, while the table is still held", async () => {
  const expiresAt = new Date(Date.now() + 8 * 60000).toISOString();
  const pending = pendingDeposit(expiresAt);
  const paid = { ...pending, version: 3, payment: { ...pending.payment, status: "paid", expiresAt: undefined } };
  vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
    const body = options?.body ? JSON.parse(String(options.body)) : undefined;
    sent.push({ url, method: options?.method, body });
    const reply = options?.method !== "POST"
      ? { reservation: pending, depositPayable: true }
      : body?.resume
        ? { reservation: pending, emailed: false, payment: { clientSecret: "pi_secret", amount: 4000, currency: "usd", expiresAt } }
        : { reservation: paid, emailed: true };
    return { ok: true, status: 200, json: async () => reply };
  }));
  render(<OpenResPaymentProvider form={CardForm}><ManagePage /></OpenResPaymentProvider>);
  expect(await screen.findByText(/not paid yet\. Your table is held until/)).toBeVisible();
  expect(screen.getByText("Awaiting deposit")).toBeVisible();
  expect(screen.queryByText("Confirmed")).toBeNull();
  expect(screen.queryByRole("button", { name: "Add to calendar" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Pay the deposit" }));
  const payButton = await screen.findByRole("button", { name: "Pay 4000 with pi_secret" });
  expect(sent.at(-1)).toMatchObject({ url: `/api/openres/reservations/${id}`, method: "POST", body: { resume: true } });
  fireEvent.click(payButton);
  // The browser only reports that the form finished; the server checks with the provider.
  await waitFor(() => expect(sent.at(-1)?.body).toEqual({}));
  expect(await screen.findByText(/Deposit paid\. Your reservation is confirmed and we/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Pay the deposit" })).toBeNull();
  expect(screen.getByText(/deposit: paid/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Add to calendar" })).toBeVisible();
});

it("tells the guest to book again when the deposit can no longer be paid here", async () => {
  serve(pendingDeposit(new Date(Date.now() - 60000).toISOString()));
  render(<ManagePage />);
  expect(await screen.findByText(/Book again to pay/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Pay the deposit" })).toBeNull();
});

it("shows the booking as it now stands when the time ran out before the guest pressed pay", async () => {
  const pending = pendingDeposit(new Date(Date.now() + 60000).toISOString());
  let released = false;
  vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
    sent.push({ url, method: options?.method });
    if (options?.method === "POST") {
      released = true;
      return { ok: false, status: 409, json: async () => ({ error: "The time to pay the deposit ran out, so the table was released. You have not been charged. Please book again." }) };
    }
    return { ok: true, status: 200, json: async () => released
      ? { reservation: { ...pending, status: "cancelled", payment: { ...pending.payment, status: "void" } }, depositPayable: false }
      : { reservation: pending, depositPayable: true } };
  }));
  render(<ManagePage />);
  fireEvent.click(await screen.findByRole("button", { name: "Pay the deposit" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("ran out");
  expect(await screen.findByText("Cancelled")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Pay the deposit" })).toBeNull();
});

it("closes the card form and shows the refund when the money arrived after the table was released", async () => {
  const pending = pendingDeposit(new Date(Date.now() + 60000).toISOString());
  let refunded = false;
  vi.stubGlobal("fetch", vi.fn(async (url: string, options?: RequestInit) => {
    const body = options?.body ? JSON.parse(String(options.body)) : undefined;
    sent.push({ url, method: options?.method, body });
    if (options?.method === "POST" && body?.resume)
      return { ok: true, status: 200, json: async () => ({ reservation: pending, emailed: false, payment: { clientSecret: "pi_secret", amount: 4000, currency: "usd", expiresAt: pending.payment.expiresAt } }) };
    if (options?.method === "POST") {
      refunded = true;
      return { ok: false, status: 409, json: async () => ({ error: "Your table was released before the deposit arrived. You have been refunded in full. Please book again." }) };
    }
    return { ok: true, status: 200, json: async () => refunded
      ? { reservation: { ...pending, status: "cancelled", payment: { ...pending.payment, status: "refunded" } }, depositPayable: false }
      : { reservation: pending, depositPayable: true } };
  }));
  render(<OpenResPaymentProvider form={CardForm}><ManagePage /></OpenResPaymentProvider>);
  fireEvent.click(await screen.findByRole("button", { name: "Pay the deposit" }));
  fireEvent.click(await screen.findByRole("button", { name: "Pay 4000 with pi_secret" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("refunded in full");
  await waitFor(() => expect(screen.queryByRole("button", { name: "Pay 4000 with pi_secret" })).toBeNull());
  expect(await screen.findByText(/deposit: refunded/)).toBeVisible();
});

it("shows a paid deposit on a cancelled booking and directs the guest to the venue", async () => {
  const pending = pendingDeposit(new Date(Date.now() - 60000).toISOString());
  serve({ ...pending, status: "cancelled", payment: { ...pending.payment, status: "paid", expiresAt: undefined } });
  render(<ManagePage />);
  expect(await screen.findByText("Cancelled")).toBeVisible();
  expect(screen.getByText(/deposit: paid\. Contact the venue about your refund\./)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Pay the deposit" })).toBeNull();
});
