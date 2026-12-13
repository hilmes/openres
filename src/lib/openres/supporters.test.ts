// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

vi.mock("server-only", () => ({}));
import { DEFAULT_SETTINGS, editedMatchPreference, guestReservation, matchLabel, matchPreferenceSchema, supporterTally, type MatchPreference, type Reservation } from "./model";
import { anonymized, attestFixture, createReservation, eraseGuest, supporterContacts, supporterTeams, updateReservation, visitHistory } from "./service";
import { supporterProfile } from "./supporter-profile";
import { readGuestReservations, readReservation, readReservations, readSettings } from "./store";

const folder = mkdtempSync(join(tmpdir(), "openres-supporters-test-"));
const file = join(folder, "reservations.sqlite");
const now = new Date("2026-11-12T17:00:00Z"); // Noon in New York; the visits below are the next day
const later = (minutes: number) => new Date(now.getTime() + minutes * 60000);
const date = "2026-11-13";
const fixture = { id: "fixture-1", date, time: "15:00", home: "Arsenal", away: "Chelsea", competition: "Cup" };
const withSide = (side?: "home" | "away"): MatchPreference => ({ kind: "fixture", fixture, ...(side ? { side } : {}) });
let db: Database.Database;

const input = (patch = {}) => ({ id: randomUUID(), requestKey: randomUUID(), date, time: "15:00", partySize: 2, area: "any", name: "Test Guest", email: `${randomUUID()}@example.com`, phone: "", match: withSide("home"), ...patch });
const book = async (patch = {}, actor?: string, at = now) => (await createReservation(input(patch), actor, undefined, at)).reservation;
const guestEdit = async (id: string, patch: Record<string, unknown>, at = later(1)) => updateReservation(id, { version: (await readReservation(id))!.version, ...patch }, undefined, at);

beforeAll(async () => {
  vi.stubEnv("OPENRES_DEMO", "1");
  vi.stubEnv("OPENRES_SQLITE_PATH", file);
  vi.stubEnv("OPENRES_SEED", "0");
  vi.stubEnv("VERCEL", "");
  await readSettings();
  db = new Database(file);
});
beforeEach(() => {
  db.exec("DELETE FROM openres_reservations; DELETE FROM openres_limits; DELETE FROM openres_access_audit;");
  db.prepare("UPDATE openres_settings SET payload = ? WHERE id = 1").run(JSON.stringify({ ...structuredClone(DEFAULT_SETTINGS), enabled: true }));
});
afterAll(() => {
  db.close();
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true, force: true });
});

describe("the side a party is with", () => {
  it("is accepted only on a fixture, shows in the label, and counts toward that side", async () => {
    expect(matchPreferenceSchema.parse(withSide("away"))).toMatchObject({ side: "away" });
    expect(() => matchPreferenceSchema.parse({ kind: "fixture", fixture, side: "both" })).toThrow();
    expect(matchLabel(withSide("away"))).toBe("Arsenal vs Chelsea (with Chelsea)");
    expect(matchLabel(withSide())).toBe("Arsenal vs Chelsea");
    await book({ partySize: 4 });
    await book({ partySize: 3, match: withSide("away") });
    await book({ partySize: 2, match: withSide() });
    const cancelled = await book({ partySize: 6 });
    await guestEdit(cancelled.id, { status: "cancelled" });
    expect(supporterTally(await readReservations(date))).toEqual([{ fixture: expect.objectContaining({ id: "fixture-1" }), home: 4, away: 3, neutral: 2 }]);
  });

  it("keeps the fixture when only the side is edited, and drops it for a different match", () => {
    expect(editedMatchPreference(withSide("home"), "Arsenal vs Chelsea", "away")).toEqual(withSide("away"));
    expect(editedMatchPreference(withSide("home"), "Arsenal vs Chelsea", "neutral")).toEqual(withSide());
    expect(editedMatchPreference(withSide("home"), "Arsenal vs Chelsea")).toEqual(withSide("home"));
    expect(editedMatchPreference(withSide("home"), "The rugby", "away")).toEqual({ kind: "other", request: "The rugby" });
  });
});

describe("asking to hear about a team", () => {
  it("is recorded only when the guest ticks it with a side chosen, and the guest sees only the team", async () => {
    const asked = await book({ teamUpdates: true }, undefined, now);
    expect(asked.teamUpdates).toEqual({ team: "Arsenal", at: now.toISOString() });
    expect(guestReservation(asked).teamUpdates).toEqual({ team: "Arsenal" });
    expect((await book()).teamUpdates).toBeUndefined();
    expect((await book({ teamUpdates: true, match: withSide() })).teamUpdates).toBeUndefined();
    expect((await book({ teamUpdates: true, match: { kind: "none" } })).teamUpdates).toBeUndefined();
  });

  it("cannot be given by staff, on a new booking or an existing one", async () => {
    expect((await book({ teamUpdates: true, source: "phone" }, "host")).teamUpdates).toBeUndefined();
    const record = await book();
    await expect(updateReservation(record.id, { version: record.version, teamUpdates: true }, "host", later(1))).rejects.toMatchObject({ status: 403 });
    expect((await readReservation(record.id))!.teamUpdates).toBeUndefined();
  });

  it("lets the guest start and stop it, and staff stop it on their behalf", async () => {
    const record = await book();
    const started = await guestEdit(record.id, { teamUpdates: true });
    expect(started.teamUpdates).toEqual({ team: "Arsenal", at: later(1).toISOString() });
    expect(started.history.at(-1)).toMatchObject({ actor: "Guest", action: "Asked for team updates" });
    // Saving again without a change keeps the original moment of consent.
    expect((await guestEdit(record.id, { teamUpdates: true, notes: "By the window" }, later(2))).teamUpdates?.at).toBe(later(1).toISOString());
    expect((await guestEdit(record.id, { teamUpdates: false }, later(3))).teamUpdates).toBeUndefined();
    await guestEdit(record.id, { teamUpdates: true }, later(4));
    const stopped = await updateReservation(record.id, { version: (await readReservation(record.id))!.version, teamUpdates: false }, "host", later(5));
    expect(stopped.teamUpdates).toBeUndefined();
    expect(stopped.history.at(-1)).toMatchObject({ actor: "host", action: "Stopped team updates" });
  });

  it("ends when the guest changes side or match, and follows them if they ask again", async () => {
    const record = await book({ teamUpdates: true });
    expect((await guestEdit(record.id, { match: withSide("away") })).teamUpdates).toBeUndefined();
    expect((await guestEdit(record.id, { match: withSide("away"), teamUpdates: true }, later(2))).teamUpdates).toEqual({ team: "Chelsea", at: later(2).toISOString() });
    expect((await guestEdit(record.id, { match: withSide() }, later(3))).teamUpdates).toBeUndefined();
    const other = await book({ teamUpdates: true });
    expect((await guestEdit(other.id, { match: { kind: "none" } })).teamUpdates).toBeUndefined();
  });
});

describe("the manager's supporter list", () => {
  it("lists only guests who asked, once per team, by their most recent booking with that team", async () => {
    await book({ name: "Asked Guest", email: "asked@example.com", teamUpdates: true });
    await book({ name: "Silent Guest", email: "silent@example.com" });
    await book({ name: "Away Guest", email: "away@example.com", match: withSide("away"), teamUpdates: true });
    await book({ name: "Neutral Guest", email: "neutral@example.com", match: withSide() });
    // Asked once, then booked with the same team again without asking: the later booking decides.
    await book({ name: "Lapsed Guest", email: "lapsed@example.com", teamUpdates: true }, undefined, now);
    await book({ name: "Lapsed Guest", email: "lapsed@example.com", time: "17:00" }, undefined, later(60));
    // Asked on both bookings: listed once.
    await book({ name: "Keen Guest", email: "keen@example.com", teamUpdates: true }, undefined, now);
    await book({ name: "Keen Guest", email: "keen@example.com", time: "17:00", teamUpdates: true }, undefined, later(60));
    const records = await readReservations();
    expect(supporterContacts(records).map((c) => [c.team, c.email])).toEqual([
      ["Arsenal", "asked@example.com"],
      ["Arsenal", "keen@example.com"],
      ["Chelsea", "away@example.com"],
    ]);
    expect(supporterTeams(records)).toEqual([
      { team: "Arsenal", guests: 4, contactable: 2 },
      { team: "Chelsea", guests: 1, contactable: 1 },
    ]);
  });

  it("drops a guest who withdraws, and one whose details were removed", async () => {
    const withdrawn = await book({ email: "withdrawn@example.com", teamUpdates: true });
    const erased = await book({ email: "erased@example.com", teamUpdates: true });
    await guestEdit(withdrawn.id, { teamUpdates: false });
    const removed = anonymized((await readReservation(erased.id))!, "manager", later(1));
    expect(removed.teamUpdates).toBeUndefined();
    expect(supporterContacts([(await readReservation(withdrawn.id))!, removed])).toEqual([]);
    expect(supporterTeams([removed])).toEqual([]);
  });

  it("shows the team in the guest book without any contact details", async () => {
    const [visit] = visitHistory([await book({ teamUpdates: true })]);
    expect(visit).toMatchObject({ team: "Arsenal", teamUpdates: true });
    expect(JSON.stringify(visit)).not.toContain("@example.com");
  });
});

describe("automatic tags and season standing", () => {
  const signed = (id = "fixture-1", side: "home" | "away" = "home") => ({
    kind: "fixture" as const, side, fixture: attestFixture({ ...fixture, id }, now),
  });
  const profile = async (id: string) => supporterProfile(await readGuestReservations(id), date);

  it("follows a side edit after proof expiry, but loses the tag if the fixture was altered", async () => {
    const match = signed();
    const booking = await book({ match });
    expect((await profile(booking.id))?.teams).toEqual([{ tag: fixture.home, attended: 0, level: 0, toNext: 3 }]);
    const changed = await guestEdit(booking.id, { match: { ...match, side: "away" } }, later(1450));
    expect(changed.history.at(-1)?.matchSource).toBe("sample_fixture");
    expect((await profile(booking.id))?.teams.map(t => t.tag)).toEqual([fixture.away]);
    expect(supporterContacts([changed])).toEqual([]);
    expect(guestReservation(changed)).not.toHaveProperty("profile");
    const edited = await guestEdit(booking.id, { match: { ...match, fixture: { ...match.fixture, home: "VIP" } } }, later(1451));
    expect(edited.history.at(-1)?.matchSource).toBe("supplied_fixture");
    expect((await profile(booking.id))?.teams).toEqual([]);
  });

  it("counts a completion once despite a duplicate, then forgets it on erasure", async () => {
    const booking = await book({ match: signed(), partySize: 6 });
    const seated = await updateReservation(booking.id, { version: 1, status: "seated" }, "host", later(1620));
    expect((await profile(booking.id))?.teams[0].attended).toBe(0);
    const done = await updateReservation(booking.id, { version: seated.version, status: "completed" }, "host", later(1740));
    const duplicate = { ...done, id: randomUUID() };
    db.prepare("INSERT INTO openres_reservations VALUES (?, ?, ?, ?)").run(duplicate.id, date, duplicate.email, JSON.stringify(duplicate));
    expect((await profile(booking.id))?.teams).toEqual([{ tag: fixture.home, attended: 1, level: 0, toNext: 2 }]);
    expect((await eraseGuest(done.id, "manager", later(1745))).erased).toBe(2);
    expect(await readGuestReservations(done.id)).toEqual([]);
    expect((await profile(duplicate.id))?.teams).toEqual([]);
  });

  it("excludes unsupported choices, uncertain payments and unserved parties", async () => {
    const active = await book({ match: signed() });
    const choices: Reservation[] = [
      await book(), { ...active, match: { ...signed(), side: undefined } },
      { ...active, match: { kind: "other", request: "Team" } },
      { ...active, phone: "", email: "" }, anonymized(active, "manager", now),
      { ...active, payment: { status: "pending", amount: 100, currency: "USD", intentId: "sample", refundableUntil: now.toISOString() } },
      ...(["cancelled", "no_show", "waitlisted"] as const).map(status => ({ ...active, status })),
    ];
    expect(supporterProfile(choices, date)?.teams).toEqual([]);
  });

  it("keeps club levels separate, counts distinct matches and resets at the venue season boundary", async () => {
    const booking = await book({ match: signed() });
    function completed(index: number, side: "home" | "away" = "home"): Reservation {
      const id = String(index);
      return { ...booking, status: "completed", match: signed(id, side),
        provenance: { ...booking.provenance!, match: { ...booking.provenance!.match, sourceId: id } } };
    }
    const rows = Array.from({ length: 15 }, (_, i) => completed(i));
    const away = completed(20, "away");
    for (const [count, level, toNext] of [[2, 0, 1], [3, 1, 5], [8, 2, 7], [15, 3, null]] as const) {
      const season = supporterProfile([...rows.slice(0, count), away], "2027-06-30");
      expect(season).toEqual({ seasonStart: "2026-07-01", conflict: false, teams: [
        { tag: fixture.home, attended: count, level, toNext },
        { tag: fixture.away, attended: 1, level: 0, toNext: 2 },
      ] });
    }
    expect(supporterProfile(rows, "2027-07-01")).toMatchObject({
      seasonStart: "2027-07-01", teams: [{ tag: fixture.home, attended: 0, level: 0, toNext: 3 }],
    });
    expect(supporterProfile([completed(3), completed(3, "away")], date)).toMatchObject({
      conflict: true, teams: [{ attended: 0 }, { attended: 0 }],
    });
    for (const names of [[fixture.home], [fixture.home, fixture.away]]) {
      const teams = names.map(name => ({ name, tag: "City" }));
      const disputed = supporterProfile([completed(3), completed(3, "away"), completed(3)], date,
        { seasonStartMonth: 7, levels: [1], teams });
      expect(disputed).toMatchObject({ conflict: true, teams: [{ tag: "City", attended: 0 }] });
    }
    expect(supporterProfile([{ ...booking, phone: "2125550101" }, { ...away, phone: "2125550102" }], date))
      .toMatchObject({ conflict: true, teams: [] });
    expect(supporterProfile([rows[0], away], date, { seasonStartMonth: 9, levels: [1, 4], teams: [
      { name: fixture.home, tag: "City" }, { name: fixture.home, competition: fixture.competition, tag: "City Women" },
    ] })).toEqual({ seasonStart: "2026-09-01", conflict: false, teams: [{ tag: "City Women", attended: 1, level: 1, toNext: 3 }] });
  });

  it("keeps same-name squads separate and combines only configured aliases", async () => {
    const rows: Reservation[] = [];
    for (const [home, competition] of [["City", "Open"], ["City", "Women's Cup"], ["City FC", "Women's Cup"], ["City", "Youth"]]) {
      const match = { ...signed(), fixture: attestFixture({ ...fixture, id: randomUUID(), home, competition }, now) };
      const reservation = await book({ match, email: "city@example.com", source: "phone" }, "host");
      rows.push({ ...reservation, status: "completed" });
    }
    expect(supporterProfile(rows, date, { seasonStartMonth: 7, levels: [2], teams: [
      { name: "City", competition: "Open", tag: "City" },
      { name: "City", competition: "Women's Cup", tag: "City Women" },
      { name: "City FC", competition: "Women's Cup", tag: "City Women" },
    ] })?.teams).toEqual([
      { tag: "City Women", attended: 2, level: 1, toNext: null },
      { tag: "City", attended: 1, level: 0, toNext: 1 },
    ]);
  });

  it("reads earlier attendance outside the book's 5,000 rows without mixing another guest into it", async () => {
    const booking = await book({ match: signed(), email: "repeat@example.com" });
    const insert = db.prepare("INSERT INTO openres_reservations VALUES (?, ?, ?, ?)");
    const past = { ...booking, status: "completed" };
    db.prepare("UPDATE openres_reservations SET payload = ? WHERE id = ?").run(JSON.stringify(past), booking.id);
    const newer = { ...booking, id: randomUUID(), date: "2026-11-14", match: { kind: "none" } };
    insert.run(newer.id, newer.date, newer.email, JSON.stringify(newer));
    db.transaction(() => {
      for (let i = 0; i < 5000; i++) {
        const other = { ...newer, id: randomUUID(), email: "separate@example.com" };
        insert.run(other.id, other.date, other.email, JSON.stringify(other));
      }
    })();
    expect((await readReservations()).some(r => r.id === past.id)).toBe(false);
    expect(await readGuestReservations(newer.id)).toHaveLength(2);
    expect((await profile(newer.id))?.teams[0].attended).toBe(1);
  });
});
