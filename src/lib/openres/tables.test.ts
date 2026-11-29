// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import Database from "better-sqlite3";
vi.mock("server-only", () => ({}));
import {
  availableTables,
  availability,
  bookingSchema,
  combinationWith,
  DEFAULT_SETTINGS,
  ONLINE_PARTY_LIMIT,
  PARTY_LIMIT,
  SEATINGS,
  seatingTables,
  type Reservation,
  type Settings,
} from "./model";
import { advanceWaitlist, createReservation, updateReservation } from "./service";
import { readReservation, readReservations, readSettings } from "./store";

// The example floor: 2-tops 11 and 12 join to seat 4; 4-top 14 and 6-top 15 to seat 9;
// 15 and the 8-top 16 to seat 13. Guests book online up to 12.
const folder = mkdtempSync(join(tmpdir(), "openres-tables-test-"));
const file = join(folder, "reservations.sqlite");
const now = new Date("2026-11-12T17:00:00Z"); // Noon in New York
const date = "2026-11-13";
let db: Database.Database;
const input = (patch = {}) => ({ id: randomUUID(), requestKey: randomUUID(), date, time: "18:00", partySize: 2, area: "any", name: "Test Guest", email: `${randomUUID()}@example.com`, phone: "", ...patch });
const book = (patch = {}, actor?: string) => createReservation(input(patch), actor, undefined, now);
const staffBook = (patch = {}) => book({ source: "phone", ...patch }, "host");
function settings(patch: Partial<Settings> = {}) {
  db.prepare("UPDATE openres_settings SET payload = ? WHERE id = 1").run(JSON.stringify({ ...structuredClone(DEFAULT_SETTINGS), enabled: true, ...patch }));
}
const free = async (partySize: number, time = "18:00", on = date) =>
  availableTables({ date: on, time, partySize, area: "any" }, await readReservations(on), await readSettings(), undefined, now).map((s) => s.id);
const edit = async (id: string, changes: object, actor?: string) =>
  updateReservation(id, { version: (await readReservation(id))!.version, ...changes }, actor, now);
/** Every pair of live bookings whose visits overlap must hold no table in common. */
function noTableHeldTwice(records: Reservation[]) {
  const live = records.filter((r) => r.tableId && ["confirmed", "arrived", "seated"].includes(r.status));
  for (const a of live)
    for (const b of live)
      if (a.id < b.id && a.date === b.date && a.time === b.time)
        expect(seatingTables(a.tableId).filter((t) => seatingTables(b.tableId).includes(t))).toEqual([]);
}

beforeAll(async () => {
  vi.stubEnv("OPENRES_DEMO", "1");
  vi.stubEnv("OPENRES_SQLITE_PATH", file);
  vi.stubEnv("OPENRES_SEED", "0");
  vi.stubEnv("VERCEL", "");
  await readSettings();
  db = new Database(file);
});
beforeEach(() => {
  db.exec("DELETE FROM openres_reservations; DELETE FROM openres_limits;");
  settings();
});
afterAll(() => {
  db.close();
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

describe("the venue's combinations", () => {
  it("are named by their tables in floor order, and the name alone says which tables a booking holds", () => {
    expect(SEATINGS.filter((s) => s.combined).map((s) => [s.id, s.seats])).toEqual([["11+12", 4], ["14+15", 9], ["15+16", 13]]);
    expect(seatingTables("14+15")).toEqual(["14", "15"]);
    expect(seatingTables("16")).toEqual(["16"]);
    expect(seatingTables(null)).toEqual([]);
    // Tapping one table on the floor for a big party finds the smallest set that includes it.
    expect(combinationWith("15", 10)?.id).toBe("15+16");
    expect(combinationWith("15", 9)?.id).toBe("14+15");
    expect(combinationWith("13", 6)).toBeUndefined();
  });
});

describe("allocation", () => {
  it("seats a party at one table whenever one fits", async () => {
    expect((await book({ partySize: 8 })).reservation.tableId).toBe("16");
    expect((await book({ partySize: 6 })).reservation.tableId).toBe("15");
    expect((await book({ partySize: 2 })).reservation.tableId).toBe("11");
  });

  it("joins tables only for a party no free table can seat", async () => {
    expect((await book({ partySize: 9 })).reservation.tableId).toBe("14+15");
    expect((await book({ partySize: 8, time: "20:00" })).reservation.tableId).toBe("16");
    // The only 8-top is taken: the next party of 8 gets the smallest combination that seats it.
    expect((await book({ partySize: 8, time: "20:00" })).reservation.tableId).toBe("14+15");
  });

  it("offers a time to guests when only a combination is free", async () => {
    expect(availability(date, 11, "any", [], { ...(await readSettings()) }, now).length).toBeGreaterThan(0);
    settings({ disabledTables: ["16"] });
    expect(availability(date, 11, "any", [], await readSettings(), now)).toEqual([]);
  });

  it("holds every table of a combination, so none of them is booked twice", async () => {
    const joined = (await book({ partySize: 9 })).reservation;
    expect(joined.tableId).toBe("14+15");
    const left = await free(2);
    expect(left).not.toContain("14");
    expect(left).not.toContain("15");
    expect(left).not.toContain("15+16");
    expect((await book({ partySize: 6 })).reservation.tableId).toBe("16");
    noTableHeldTwice(await readReservations(date));
  });

  it("takes a combination off the floor while any of its tables is booked or offline", async () => {
    await book({ partySize: 6 }); // 15
    await expect(book({ partySize: 9 })).rejects.toMatchObject({ status: 409 });
    db.exec("DELETE FROM openres_reservations;");
    settings({ disabledTables: ["14"] });
    expect(await free(9)).toEqual(["15+16"]);
  });

  it("lets one of two simultaneous requests have a shared table, never both", async () => {
    // With the 8-top offline, a party of 9 needs 14+15 and a party of 6 needs 15.
    settings({ disabledTables: ["16"] });
    const results = await Promise.allSettled([book({ partySize: 9 }), book({ partySize: 6 }), book({ partySize: 9 })]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    noTableHeldTwice(await readReservations(date));
  });

  it("releases a combination as a unit when the party cancels or leaves", async () => {
    const joined = (await book({ partySize: 9 })).reservation;
    await edit(joined.id, { status: "cancelled" });
    expect(await free(2)).toEqual(expect.arrayContaining(["14", "15"]));
    // A walk-in seated today: both tables stay held until staff complete the visit.
    const today = "2026-11-12";
    const walkIn = (await createReservation(input({ source: "walk_in", partySize: 9, date: today, time: "12:00" }), "host", undefined, now)).reservation;
    expect(walkIn).toMatchObject({ status: "seated", tableId: "14+15" });
    expect(await free(2, "12:15", today)).not.toContain("14");
    expect(await free(2, "12:15", today)).not.toContain("15");
    await edit(walkIn.id, { status: "completed" }, "host");
    expect(await free(2, "12:15", today)).toEqual(expect.arrayContaining(["14", "15"]));
  });
});

describe("party size", () => {
  it("holds guests to the online limit and lets staff book what the floor can seat", async () => {
    expect(ONLINE_PARTY_LIMIT).toBe(12);
    expect(PARTY_LIMIT).toBe(13);
    await expect(book({ partySize: 13 })).rejects.toMatchObject({ status: 400, message: expect.stringContaining("contact the venue") });
    expect((await staffBook({ partySize: 13 })).reservation.tableId).toBe("15+16");
    expect(bookingSchema.safeParse(input({ partySize: 14 })).success).toBe(false);
  });

  it("lets a guest keep a large party staff booked, but not grow a party past the online limit", async () => {
    const large = (await staffBook({ partySize: 13 })).reservation;
    expect((await edit(large.id, { partySize: 13, notes: "High chair, please" })).notes).toBe("High chair, please");
    expect((await edit(large.id, { partySize: 12 })).tableId).toBe("15+16");
    await expect(edit(large.id, { partySize: 13 })).rejects.toMatchObject({ status: 400 });
  });
});

describe("moving parties", () => {
  it("lets staff move a party onto joined tables and back to one", async () => {
    const party = (await staffBook({ partySize: 4 })).reservation;
    expect(party.tableId).toBe("13");
    const joined = await edit(party.id, { tableId: "11+12" }, "host");
    expect(joined.tableId).toBe("11+12");
    expect(joined.history.at(-1)?.state?.tableId).toBe("11+12");
    expect((await edit(party.id, { tableId: "14" }, "host")).tableId).toBe("14");
    await expect(edit(party.id, { tableId: "12+13" }, "host")).rejects.toMatchObject({ status: 409 });
  });

  it("moves a party off joined tables when a change means one table fits", async () => {
    const party = (await book({ partySize: 9 })).reservation;
    expect((await edit(party.id, { partySize: 4 })).tableId).toBe("13");
    expect((await edit(party.id, { partySize: 9 })).tableId).toBe("14+15");
    // Same size, new time: the party keeps its combination if it is free then.
    expect((await edit(party.id, { time: "19:00" })).tableId).toBe("14+15");
  });

  it("holds a combination for a waitlisted party and keeps guests off its tables", async () => {
    settings({ waitlistOffers: true });
    const waiting = (await book({ partySize: 9, waitlist: true })).reservation;
    const [offered] = await advanceWaitlist(date, now);
    expect(offered).toMatchObject({ id: waiting.id, offer: { tableId: "14+15" } });
    const left = await free(4);
    expect(left).not.toContain("14");
    expect(left).not.toContain("15+16");
    expect((await edit(waiting.id, { status: "confirmed" })).tableId).toBe("14+15");
  });
});
