import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("lets a waitlisted guest confirm a table that is being held for them", async () => {
  serve({ ...base, status: "waitlisted", offer: { expiresAt: new Date(Date.now() + 10 * 60000).toISOString() } }, { ...base, status: "confirmed", version: 3 });
  render(<ManagePage />);
  expect(await screen.findByText("A table is ready for you.")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Confirm my table" }));
  await waitFor(() => expect(sent.at(-1)).toMatchObject({ url: `/api/openres/reservations/${id}`, method: "PATCH", body: { status: "confirmed", version: 2 } }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Confirm my table" })).toBeNull());
  expect(screen.getByText("Confirmed")).toBeVisible();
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
  expect(screen.getByText(/We will email you when Arsenal are showing here again/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /Change reservation/ }));
  expect(screen.getByLabelText("Supporting")).toHaveValue("home");
  const optIn = screen.getByRole("checkbox", { name: /Email me when my team is showing/ });
  expect(optIn).toBeChecked();
  fireEvent.change(screen.getByLabelText("Supporting"), { target: { value: "away" } });
  fireEvent.click(optIn);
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
  fireEvent.click(screen.getByRole("button", { name: "Pay the deposit" }));
  const payButton = await screen.findByRole("button", { name: "Pay 4000 with pi_secret" });
  expect(sent.at(-1)).toMatchObject({ url: `/api/openres/reservations/${id}`, method: "POST", body: { resume: true } });
  fireEvent.click(payButton);
  // The browser only reports that the form finished; the server checks with the provider.
  await waitFor(() => expect(sent.at(-1)?.body).toEqual({}));
  expect(await screen.findByText(/Deposit paid\. Your reservation is confirmed and we/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Pay the deposit" })).toBeNull();
  expect(screen.getByText(/deposit: paid/)).toBeVisible();
});

it("hides payment when the deposit deadline has passed", async () => {
  serve(pendingDeposit(new Date(Date.now() - 60000).toISOString()));
  render(<ManagePage />);
  expect(await screen.findByText(/payment deadline has passed/)).toBeVisible();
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
  expect(screen.getByText("Your payment deadline passed and the table was released.")).toBeVisible();
  expect(screen.getByRole("link", { name: "Find another table" })).toHaveAttribute("href", "/book");
  expect(screen.queryByRole("button", { name: "Pay the deposit" })).toBeNull();
});

it("omits the expiry recovery action after a guest cancellation", async () => {
  const pending = pendingDeposit(new Date(Date.now() + 60000).toISOString());
  serve({ ...pending, status: "cancelled", payment: { ...pending.payment, status: "void", expiresAt: undefined } });
  render(<ManagePage />);
  expect(await screen.findByText("Cancelled")).toBeVisible();
  expect(screen.queryByRole("link", { name: "Find another table" })).toBeNull();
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
  expect(screen.queryByRole("link", { name: "Find another table" })).toBeNull();
});

it("hides an open offer at its deadline, refreshes and uses a replacement offer", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  const start = Date.now();
  const oldOffer = { ...base, status: "waitlisted", offer: { expiresAt: new Date(start + 1000).toISOString() } };
  const newOffer = { ...oldOffer, version: 4, offer: { expiresAt: new Date(start + 60000).toISOString() } };
  let releaseRead: (() => void) | undefined;
  const fetch = vi.fn()
    .mockResolvedValueOnce({ ok: true, json: async () => ({ reservation: oldOffer }) })
    .mockImplementationOnce(() => new Promise((resolve) => {
      releaseRead = () => resolve({ ok: true, json: async () => ({ reservation: newOffer }) });
    }));
  vi.stubGlobal("fetch", fetch);
  render(<ManagePage />);
  await act(async () => {});
  expect(screen.getByRole("button", { name: "Confirm my table" })).toBeVisible();
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(screen.queryByRole("button", { name: "Confirm my table" })).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(2);
  await act(async () => { releaseRead?.(); });
  expect(screen.getByRole("button", { name: "Confirm my table" })).toBeVisible();
});

it("refreshes on focus and ignores a stale response that races a newer read", async () => {
  const offered = { ...base, status: "waitlisted", offer: { expiresAt: new Date(Date.now() + 60000).toISOString() } };
  let releaseRead: (() => void) | undefined;
  const fetch = vi.fn()
    .mockImplementationOnce(() => new Promise((resolve) => {
      releaseRead = () => resolve({ ok: true, json: async () => ({ reservation: offered }) });
    }))
    .mockResolvedValueOnce({ ok: true, json: async () => ({ reservation: { ...base, status: "confirmed", version: 3 } }) });
  vi.stubGlobal("fetch", fetch);
  render(<ManagePage />);
  fireEvent.focus(window);
  expect(await screen.findByText("Confirmed")).toBeVisible();
  await act(async () => { releaseRead?.(); });
  expect(screen.getByText("Confirmed")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Confirm my table" })).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(2);
});
