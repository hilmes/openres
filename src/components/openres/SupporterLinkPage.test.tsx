import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { SupporterLinkPage } from "./SupporterLinkPage";

afterEach(() => {
  window.history.replaceState(null, "", window.location.pathname);
  vi.unstubAllGlobals();
});

function openLink(fragment: string, result: object = { ok: true }) {
  window.history.replaceState(null, "", `#${fragment}`);
  const fetch = vi.fn(async () => ({ ok: true, json: async () => result }));
  vi.stubGlobal("fetch", fetch);
  render(<SupporterLinkPage />);
  return fetch;
}

describe("private supporter link", () => {
  it("verifies a request only after a person confirms it", async () => {
    const fetch = openLink("confirm.test-id.test-proof", { ok: true, kind: "request" });
    const verify = screen.getByRole("button", { name: "Verify supporter link" });
    expect(verify).toHaveAttribute("data-agent-confirm");
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.queryByText(/test-proof/)).not.toBeInTheDocument();
    fireEvent.click(verify);
    expect(await screen.findByText(/Your request is verified/)).toBeVisible();
    expect(fetch).toHaveBeenCalledExactlyOnceWith("/api/openres/program", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ action: "confirm", token: "test-id.test-proof" }),
    }));
  });
  it("offers a distinct withdrawal confirmation after joining", async () => {
    const fetch = openLink("confirm.test-id.test-proof", { ok: true, kind: "join", leave: "leave-id.leave-proof" });
    fireEvent.click(screen.getByRole("button", { name: "Verify supporter link" }));
    fireEvent.click(await screen.findByRole("button", { name: "Review how to leave" }));
    expect(fetch).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Leave the supporter program" }));
    expect(await screen.findByText(/You’ve left the supporter program/)).toBeVisible();
    expect(fetch).toHaveBeenLastCalledWith("/api/openres/program", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ action: "leave", token: "leave-id.leave-proof" }),
    }));
  });
  it("opts out of standing emails without withdrawing", async () => {
    const fetch = openLink("stop.test-id.test-proof");
    expect(fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Stop standing emails" }));
    expect(await screen.findByText(/You’ve stopped standing emails/)).toBeVisible();
    expect(fetch).toHaveBeenCalledExactlyOnceWith("/api/openres/program", expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ action: "stop", token: "test-id.test-proof" }),
    }));
  });
  it("does not submit malformed links", () => {
    const fetch = openLink("confirm.only-id");
    expect(screen.getByRole("alert")).toHaveTextContent("Open the complete private link");
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });
});
