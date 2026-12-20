import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createAgent } from "@ui-sdk/react/agent";
import { SupporterOffer } from "./SupporterOffer";
import { OpenResPaymentProvider, type PaymentFormProps } from "./payment";

const fixture = { fixtureId: "match-1", date: "2026-12-22", time: "18:00", home: "Test City", away: "Test United" };
const response = (body: object) => ({ ok: true, json: async () => body });
const reservation = {
  id: "synthetic-id", date: fixture.date, time: fixture.time, partySize: 2,
  status: "confirmed", name: "Synthetic guest", email: "guest@example.test", phone: "5551234567",
};
const token = "synthetic-token";
const agent = createAgent({ allow: () => false });

function openOffer({ deposit = false, disabled = false, expiresIn = 60000, form }: {
  deposit?: boolean; disabled?: boolean; expiresIn?: number; form?: (props: PaymentFormProps) => React.JSX.Element;
} = {}) {
  const hold = {
    id: "test-hold", partySize: 2, expiresAt: new Date(Date.now() + expiresIn).toISOString(),
    deposit: deposit ? { amount: 2000, currency: "USD", refundHours: 24 } : null,
  };
  const fetch = vi.fn<(url: string, options?: RequestInit) => Promise<ReturnType<typeof response>>>(async () => response({ offer: hold }));
  vi.stubGlobal("fetch", fetch);
  const component = <SupporterOffer fixture={fixture} tag="Test City" maxParty={4} disabled={disabled} />;
  render(form ? <OpenResPaymentProvider form={form}>{component}</OpenResPaymentProvider> : component);
  return { fetch, hold };
}

async function chooseHold() {
  fireEvent.click(screen.getByRole("button", { name: /^Hold a table/ }));
  await screen.findByText(/Table held for 2 guests/);
}

async function accept() {
  fireEvent.input(screen.getByLabelText(/^Name for the reservation/), { target: { value: reservation.name } });
  fireEvent.click(screen.getByRole("button", { name: /Confirm reservation|Accept and continue to deposit/ }));
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("holds and accepts a table explicitly, keeping the private management link out of the agent snapshot", async () => {
  const { fetch } = openOffer();
  const party = screen.getByLabelText(/^Party size/);
  expect(party).toHaveAttribute("min", "1");
  expect(party).toHaveAttribute("max", "4");
  expect(screen.getByRole("button", { name: /^Hold a table/ })).toHaveAttribute("data-agent-confirm");
  expect((await agent.act({ steps: [{ ref: screen.getByRole("button", { name: /^Hold a table/ }).getAttribute("aria-label")!, action: "press" }] })).ok).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
  await chooseHold();
  expect(fetch).toHaveBeenCalledExactlyOnceWith("/api/openres/program/offers", expect.objectContaining({
    method: "POST", body: JSON.stringify({ action: "hold", tag: "Test City", fixtureId: fixture.fixtureId, date: fixture.date, partySize: 2 }),
  }));
  expect(screen.getByLabelText(/^Name for the reservation/)).toHaveAttribute("data-agent-secret");
  expect(screen.getByRole("button", { name: /^Confirm reservation/ })).toBeDisabled();
  expect(screen.getByRole("button", { name: /^Confirm reservation/ })).toHaveAttribute("data-agent-confirm");
  fetch.mockResolvedValueOnce(response({ reservation, token, emailed: false }));
  await accept();
  expect(await screen.findByText("Your reservation is confirmed")).toBeVisible();
  expect(fetch).toHaveBeenLastCalledWith("/api/openres/program/offers", expect.objectContaining({
    method: "POST", body: JSON.stringify({ action: "accept", id: "test-hold", name: reservation.name }),
  }));
  const manage = screen.getByRole("link", { name: "Manage your reservation" });
  expect(manage).toHaveAttribute("href", "/manage#synthetic-id.synthetic-token");
  expect(manage).toHaveAttribute("data-agent-hidden");
  expect(JSON.stringify(agent.snapshot())).not.toContain(token);
  expect(screen.queryByText(reservation.email)).not.toBeInTheDocument();
});

it("provides explicit release and expires local hold controls", async () => {
  const { fetch } = openOffer();
  await chooseHold();
  expect(screen.getByRole("button", { name: "Release table" })).toHaveAttribute("data-agent-confirm");
  fetch.mockResolvedValueOnce(response({ ok: true }));
  fireEvent.click(screen.getByRole("button", { name: "Release table" }));
  expect(await screen.findByText("The table has been released.")).toBeVisible();
  expect(fetch).toHaveBeenLastCalledWith("/api/openres/program/offers", expect.objectContaining({
    body: JSON.stringify({ action: "release", id: "test-hold" }),
  }));
  fetch.mockResolvedValueOnce(response({ offer: { id: "expired", partySize: 2, deposit: null, expiresAt: new Date(Date.now() - 1000).toISOString() } }));
  fireEvent.click(screen.getByRole("button", { name: /^Hold a table/ }));
  expect(await screen.findByText("Your timed offer has expired.")).toBeVisible();
  expect(screen.queryByRole("button", { name: /^Confirm reservation/ })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Choose another offer" }));
  expect(screen.getByRole("button", { name: /^Hold a table/ })).toBeVisible();
});

it("stops offer acceptance when the running timer expires", async () => {
  vi.useFakeTimers();
  openOffer({ expiresIn: 1000 });
  await act(async () => { fireEvent.click(screen.getByRole("button", { name: /^Hold a table/ })); });
  expect(screen.getByText(/Table held for 2 guests/)).toBeVisible();
  act(() => { vi.advanceTimersByTime(1100); });
  expect(screen.getByText("Your timed offer has expired.")).toBeVisible();
  expect(screen.queryByRole("button", { name: /^Confirm reservation/ })).not.toBeInTheDocument();
});

it("requires server-verified payment before showing the confirmed booking", async () => {
  const { fetch, hold } = openOffer({ deposit: true, form: ({ onPaid }) => <button onClick={onPaid}>Provider payment callback</button> });
  await chooseHold();
  expect(screen.getByText(/deposit required.*refundable/)).toBeVisible();
  const pending = { amount: 2000, currency: "USD", status: "pending", expiresAt: hold.expiresAt };
  fetch.mockResolvedValueOnce(response({
    reservation: { ...reservation, payment: pending }, token, emailed: false,
    payment: { clientSecret: "synthetic-card-secret", amount: 2000, currency: "USD", expiresAt: hold.expiresAt },
  }));
  await accept();
  expect(await screen.findByRole("button", { name: "Continue to card payment" })).toHaveAttribute("data-agent-confirm");
  expect(screen.queryByText("Your reservation is confirmed")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Continue to card payment" }));
  fetch.mockResolvedValueOnce(response({ reservation: { ...reservation, payment: pending }, emailed: false }));
  fireEvent.click(screen.getByRole("button", { name: "Provider payment callback" }));
  expect(await screen.findByText(/Your deposit has not been confirmed/)).toBeVisible();
  expect(screen.queryByRole("link", { name: "Manage your reservation" })).not.toBeInTheDocument();
  expect(fetch).toHaveBeenLastCalledWith("/api/openres/reservations/synthetic-id", expect.objectContaining({
    method: "POST", headers: expect.objectContaining({ Authorization: "Bearer synthetic-token" }),
  }));
  fetch.mockResolvedValueOnce(response({ reservation: { ...reservation, payment: { ...pending, status: "paid" } }, emailed: true }));
  fireEvent.click(screen.getByRole("button", { name: "Check payment status" }));
  expect(await screen.findByText("Your reservation is confirmed")).toBeVisible();
  expect(screen.getByText(/deposit paid/)).toBeVisible();
});

it("allows cancellation when the required deposit form is unavailable", async () => {
  const { fetch, hold } = openOffer({ deposit: true });
  await chooseHold();
  fetch.mockResolvedValueOnce(response({
    reservation, token, emailed: false,
    payment: { clientSecret: "synthetic-card-secret", amount: 2000, currency: "USD", expiresAt: hold.expiresAt },
  }));
  await accept();
  fireEvent.click(await screen.findByRole("button", { name: "Continue to card payment" }));
  expect(screen.getByText(/Card payment is unavailable here/)).toBeVisible();
  const cancel = screen.getByRole("button", { name: "Cancel and release table" });
  expect(cancel).toHaveAttribute("data-agent-confirm");
  fetch.mockResolvedValueOnce(response({ ok: true }));
  fireEvent.click(cancel);
  expect(await screen.findByText("The table has been released.")).toBeVisible();
  expect(screen.queryByRole("link", { name: "Manage your reservation" })).not.toBeInTheDocument();
});

it("returns to a fresh offer after the server confirms a late deposit refund", async () => {
  const { fetch } = openOffer({ deposit: true });
  await chooseHold();
  fetch.mockResolvedValueOnce(response({ reservation, token, emailed: false, payment: {
    clientSecret: "form-secret", amount: 2000, currency: "USD", expiresAt: new Date(Date.now() - 1000).toISOString(),
  } }));
  await accept();
  expect(await screen.findByRole("button", { name: "Return to offers" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Continue to card payment" })).toBeNull();
  fetch.mockResolvedValueOnce(response({ reservation: {
    ...reservation, status: "cancelled", payment: { status: "refunded" },
  } }));
  fireEvent.click(screen.getByRole("button", { name: "Check payment status" }));
  expect(await screen.findByText(/deposit was refunded/)).toBeVisible();
  expect(screen.getByRole("button", { name: /^Hold a table/ })).toBeVisible();
  expect(screen.queryByRole("link", { name: "Manage your reservation" })).toBeNull();
});

it("disables direct commands while the account is busy", () => {
  const { fetch } = openOffer({ disabled: true });
  const button = screen.getByRole("button", { name: /^Hold a table/ });
  expect(button).toBeDisabled();
  fireEvent.click(button);
  expect(fetch).not.toHaveBeenCalled();
});
