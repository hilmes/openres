import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { addDays, venueNow } from "@/lib/openres/model";
import { BookingWidget } from "./BookingWidget";

const date = addDays(venueNow().date, 1);
const laterDate = addDays(date, 1);
const { showModal, close } = HTMLDialogElement.prototype;

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
    this.querySelector("button")?.focus();
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  vi.stubGlobal("fetch", vi.fn(async (url: string) => new Response(JSON.stringify({
    slots: url.includes(laterDate)
      ? [{ time: "18:30", areas: ["tables"] }]
      : [{ time: "18:00", areas: ["tables"] }, { time: "18:30", areas: ["tables"] }],
    enabled: true,
    advanceDays: 30,
    duration: 90,
  }))));
});

afterEach(() => {
  cleanup();
  HTMLDialogElement.prototype.showModal = showModal;
  HTMLDialogElement.prototype.close = close;
  vi.unstubAllGlobals();
});

it.each(["Escape", "close button"])("returns focus to the slot when dismissed via %s", async (method) => {
  render(<BookingWidget initialDate={date} initialMatch={{ kind: "none" }} />);
  const slot = await screen.findByRole("button", { name: "Reserve at 6:00 PM" });
  slot.focus();
  fireEvent.click(slot);
  const dialog = screen.getByRole("dialog");
  const close = screen.getByRole("button", { name: "Close dialog" });
  expect(close).toHaveFocus();

  if (method === "Escape") fireEvent(dialog, new Event("cancel", { cancelable: true }));
  else fireEvent.click(close);

  expect(dialog).not.toBeInTheDocument();
  expect(slot).toHaveFocus();
});

it("returns focus to the time chooser if the slot disappears before dismissal", async () => {
  render(<BookingWidget initialDate={date} initialMatch={{ kind: "none" }} />);
  const slot = await screen.findByRole("button", { name: "Reserve at 6:00 PM" });
  fireEvent.click(slot);
  fireEvent.change(screen.getByLabelText("Reservation date"), { target: { value: laterDate } });
  await screen.findByRole("button", { name: "Reserve at 6:30 PM" });
  expect(slot).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "Close dialog" }));
  expect(screen.getByLabelText("Near")).toHaveFocus();
});
