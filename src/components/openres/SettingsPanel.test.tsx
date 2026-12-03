import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, type Settings } from "@/lib/openres/model";
import { SettingsPanel } from "./SettingsPanel";

const response = (data: object, status = 200) => new Response(JSON.stringify(data), { status });
const status = () => screen.getByRole("status");
const saveButton = () => screen.getByRole("button", { name: "Save settings" });
const retention = () => screen.getByLabelText("Keep guest details after a visit");
const purgeButton = () => screen.getByRole("button", { name: "Remove expired details now" });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("marks lower-form edits as unsaved and disables saving when they are reverted", () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  render(<SettingsPanel initial={DEFAULT_SETTINGS} onSaved={vi.fn()} />);

  expect(status()).toHaveTextContent("Settings saved.");
  expect(saveButton()).toHaveAttribute("aria-disabled", "true");
  fireEvent.change(retention(), { target: { value: "30" } });
  expect(status()).toHaveTextContent("Unsaved changes.");
  expect(saveButton()).toHaveAttribute("aria-disabled", "false");
  expect(purgeButton()).toBeDisabled();
  fireEvent.change(retention(), { target: { value: "" } });
  expect(status()).toHaveTextContent("Settings saved.");
  fireEvent.click(saveButton());
  expect(fetch).not.toHaveBeenCalled();
});

it("preserves a failed edit for retry and uses only the saved retention period for removal", async () => {
  const initial = { ...DEFAULT_SETTINGS, retentionDays: 30 };
  const onSaved = vi.fn();
  const fetch = vi.fn()
    .mockResolvedValueOnce(response({ error: "Couldn't save settings." }, 500))
    .mockResolvedValueOnce(response({ settings: { ...initial, retentionDays: 90, version: 2 } }))
    .mockResolvedValueOnce(response({ removed: 1, more: false }));
  vi.stubGlobal("fetch", fetch);
  render(<SettingsPanel initial={initial} onSaved={onSaved} />);

  fireEvent.change(retention(), { target: { value: "90" } });
  expect(purgeButton()).toHaveAccessibleDescription(/saved 30-day retention period/);
  fireEvent.click(saveButton());
  expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't save settings.");
  expect(retention()).toHaveValue("90");
  expect(status()).toHaveTextContent("Unsaved changes.");
  expect(onSaved).not.toHaveBeenCalled();

  fireEvent.click(saveButton());
  await waitFor(() => expect(status()).toHaveTextContent("Settings saved."));
  expect(purgeButton()).toHaveAccessibleDescription(/saved 90-day retention period/);
  expect(onSaved).toHaveBeenCalledOnce();

  fireEvent.change(retention(), { target: { value: "" } });
  fireEvent.click(purgeButton());
  expect(await screen.findByText("Removed guest details from 1 past reservation.")).toBeVisible();
  expect(fetch).toHaveBeenLastCalledWith(expect.stringContaining("/retention"), expect.objectContaining({
    method: "POST", body: JSON.stringify({ action: "purge" }),
  }));
});

it("keeps edits made during an in-flight save and retries them with the returned version", async () => {
  const firstSave = Promise.withResolvers<Response>();
  const fetch = vi.fn()
    .mockReturnValueOnce(firstSave.promise)
    .mockImplementationOnce(async (_url: string, options: RequestInit) => {
      const submitted: Settings = JSON.parse(String(options.body));
      return response({ settings: { ...submitted, version: submitted.version + 1 } });
    });
  vi.stubGlobal("fetch", fetch);
  render(<SettingsPanel initial={DEFAULT_SETTINGS} onSaved={vi.fn()} />);

  fireEvent.change(retention(), { target: { value: "30" } });
  saveButton().focus();
  fireEvent.click(saveButton());
  expect(status()).toHaveTextContent("Saving settings");
  expect(saveButton()).toHaveFocus();
  fireEvent.change(retention(), { target: { value: "180" } });
  fireEvent.click(saveButton());
  expect(fetch).toHaveBeenCalledOnce();

  await act(async () => firstSave.resolve(response({
    settings: { ...DEFAULT_SETTINGS, retentionDays: 30, version: 2 },
  })));
  expect(retention()).toHaveValue("180");
  expect(status()).toHaveTextContent("Unsaved changes.");
  expect(purgeButton()).toHaveAccessibleDescription(/saved 30-day retention period/);

  fireEvent.click(saveButton());
  await waitFor(() => expect(status()).toHaveTextContent("Settings saved."));
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toMatchObject({ retentionDays: 180, version: 2 });
  expect(purgeButton()).toHaveAccessibleDescription(/saved 180-day retention period/);
});
