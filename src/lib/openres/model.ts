import '@/config/zod';
import { z } from "zod";
import { venue } from '@/config/venue';
import { wallTimeToISO } from './time';
export const AREAS: Record<string, string> = venue.areas;
export type Area = string;
export const TABLES = venue.tables;
/**
 * Where a party sits: one table, or a combination of tables the venue joins (venue.combinations).
 * Its ID is what a reservation stores as tableId: the table ID, or the member IDs in floor order
 * joined with "+", e.g. "14+15". The ID alone names the tables it holds, so a stored booking
 * stays readable even if the venue later changes its combinations.
 */
export type Seating = { id: string; tables: string[]; seats: number; area: Area; combined: boolean };
const floorOrder = new Map(TABLES.map((t, i) => [t.id, i]));
export const SEATINGS: Seating[] = [
  ...TABLES.map((t) => ({ id: t.id, tables: [t.id], seats: t.seats, area: t.area, combined: false })),
  ...venue.combinations.map((c) => {
    const tables = [...c.tables].sort((a, b) => floorOrder.get(a)! - floorOrder.get(b)!);
    return { id: tables.join("+"), tables, seats: c.seats, area: TABLES.find((t) => t.id === tables[0])!.area, combined: true };
  }),
];
/** The tables a booking or offer holds: its one table, or each table of its combination. */
export function seatingTables(id: string | null | undefined): string[] {
  return id ? id.split("+") : [];
}
export function seatingFor(id: string | null | undefined) {
  return SEATINGS.find((s) => s.id === id);
}
/** The smallest configured combination that includes this table and seats the party; for tapping one table on the floor. */
export function combinationWith(tableId: string, partySize: number) {
  return SEATINGS.filter((s) => s.combined && s.tables.includes(tableId) && s.seats >= partySize)
    .sort((a, b) => a.seats - b.seats || a.tables.length - b.tables.length)[0];
}
/** The largest party a guest can book online. */
export const ONLINE_PARTY_LIMIT = venue.maxPartySize;
/** The largest party anyone can book: staff can seat any party a table or combination fits. */
export const PARTY_LIMIT = Math.max(venue.maxPartySize, ...SEATINGS.map((s) => s.seats));
export const STATUSES = [
  "confirmed",
  "arrived",
  "seated",
  "completed",
  "cancelled",
  "no_show",
  "waitlisted",
] as const;
export type Status = (typeof STATUSES)[number];
export const STATUS_LABEL: Record<Status, string> = {
  confirmed: "Confirmed",
  arrived: "Arrived",
  seated: "Seated",
  completed: "Completed",
  cancelled: "Cancelled",
  no_show: "No-show",
  waitlisted: "Waitlist",
};
export type Reservation = {
  id: string;
  /** Internal retry proof; never include in guest projections. */
  requestKeyHash?: string;
  /** The deposit taken for this booking, if the venue asks for one. */
  payment?: Payment;
  /** A freed table held for this waitlisted party until it expires. The guest confirms from their private link. */
  offer?: { tableId: string; offeredAt: string; expiresAt: string };
  /** Offers this party let expire. They go behind parties that have missed fewer. */
  offersMissed?: number;
  /**
   * The guest asked to be emailed when this team is showing again. Only the guest can give it,
   * and it is the only basis on which their address appears in the manager's supporter list.
   */
  teamUpdates?: { team: string; at: string };
  smsConsent?: { at: string; confirmation?: string; reminder?: string };
  /** Set when retention or a manager removed this guest's details. The visit itself stays for reporting. */
  anonymizedAt?: string;
  date: string;
  time: string;
  partySize: number;
  area: Area | "any";
  tableId: string | null;
  duration: number;
  name: string;
  email: string;
  phone: string;
  notes: string;
  staffNotes: string;
  occasion: string;
  status: Status;
  source: "online" | "phone" | "walk_in";
  createdAt: string;
  updatedAt: string;
  version: number;
  history: {
    at: string;
    actor: string;
    action: string;
    version?: number;
    fields?: string[];
    state?: {
      date: string;
      time: string;
      partySize: number;
      tableId: string | null;
      status: Status;
    };
    matchSource?: string;
  }[];
  provenance?: {
    system: "OpenRes";
    environment: "local_preview" | "public_demo" | "live";
    createdBy: "guest" | "staff";
    actor: string;
    recordedAt: string;
    floorPlan: string;
    floorPlanRevision: string;
    match: {
      source:
        | "calendar_feed"
        | "sample_fixture"
        | "supplied_fixture"
        | "match_request"
        | "no_preference";
      sourceId?: string;
      reference?: string;
      capturedAt?: string;
      recordedAt: string;
    };
  };
  match: MatchPreference;
};
/**
 * A deposit's life: pending until the guest pays (the table is held until expiresAt), then paid.
 * It ends as applied (the party came; it comes off the bill), refunded, forfeited (a late
 * cancellation or no-show) or void (never paid).
 */
export type Payment = {
  /** Integer minor units (cents). */
  amount: number;
  currency: string;
  status: "pending" | "paid" | "applied" | "refunded" | "forfeited" | "void";
  /** The provider's payment ID. Staff-only; never sent to the guest. */
  intentId: string;
  /** Reuse the original provider parameters if the create response is lost. */
  intentDescription?: string;
  /** While pending: when the unpaid booking stops holding its table. */
  expiresAt?: string;
  /** The guest gets the deposit back if they cancel before this moment (the policy when they booked). */
  refundableUntil: string;
  paidAt?: string;
  settledAt?: string;
  reconciliation?: "cancel" | "refund";
  refundFailed?: boolean;
  /** Staff-only check reference and the last verified result from the point of sale. */
  checkDeposit?: { checkId: string; status: "pending" | "recorded"; idempotencyKey?: string };
};
export type VisitSummary = {
  completedVisits: number;
  lastVisit: string | null;
  matchedBy: "email" | "phone" | null;
};
export type VisitHistory = Pick<
  Reservation,
  "id" | "name" | "date" | "time" | "partySize" | "status"
> & { guestKey: string; team: string | null; teamUpdates: boolean };
export const dateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const d = new Date(`${value}T12:00:00Z`);
    return (
      Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value
    );
  }, "Choose a valid date");
export const timeSchema = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
export const areaSchema = z.string().refine((value) => value === "any" || Object.hasOwn(AREAS, value), "Choose a valid seating area");
export const fixtureSchema = z.object({
  id: z.string().min(1).max(300),
  date: dateSchema,
  time: timeSchema,
  home: z.string().trim().min(1).max(120),
  away: z.string().trim().min(1).max(120),
  competition: z.string().max(120),
  proof: z.string().max(120).optional(),
});
export type BookingFixture = z.infer<typeof fixtureSchema>;
export const matchPreferenceSchema = z.discriminatedUnion("kind", [
  // The side the party is with; leaving it out means neutral.
  z.object({ kind: z.literal("fixture"), fixture: fixtureSchema, side: z.enum(["home", "away"]).optional() }),
  z.object({
    kind: z.literal("other"),
    request: z
      .string()
      .trim()
      .min(2, "Enter the match you want to watch")
      .max(240),
  }),
  z.object({ kind: z.literal("none") }),
]);
export type MatchPreference = z.infer<typeof matchPreferenceSchema>;
export function matchLabel(match?: MatchPreference) {
  return !match || match.kind === "none"
    ? "No match preference"
    : match.kind === "other"
      ? `Requested: ${match.request}`
      : `${match.fixture.home} vs ${match.fixture.away}${match.side ? ` (with ${match.fixture[match.side]})` : ""}`;
}
/** The team a party said they are with, exactly as the fixture spells it. */
export function supportedTeam(match?: MatchPreference | null) {
  return match?.kind === "fixture" && match.side ? match.fixture[match.side] : null;
}
const TALLIED: Status[] = ["confirmed", "arrived", "seated", "waitlisted"];
/** Guests booked for each fixture by the side they are with, for seating and for choosing screens. */
export function supporterTally(reservations: Pick<Reservation, "match" | "partySize" | "status">[]) {
  const tally = new Map<string, { fixture: BookingFixture; home: number; away: number; neutral: number }>();
  for (const r of reservations) {
    if (r.match?.kind !== "fixture" || !TALLIED.includes(r.status)) continue;
    const row = tally.get(r.match.fixture.id) || { fixture: r.match.fixture, home: 0, away: 0, neutral: 0 };
    row[r.match.side || "neutral"] += r.partySize;
    tally.set(r.match.fixture.id, row);
  }
  return [...tally.values()].sort((a, b) => a.fixture.time.localeCompare(b.fixture.time));
}
export function matchRequestValue(match?: MatchPreference) {
  return !match || match.kind === "none"
    ? ""
    : match.kind === "other"
      ? match.request
      : `${match.fixture.home} vs ${match.fixture.away}`;
}
export function editedMatchPreference(
  current: MatchPreference | undefined,
  value: string,
  /** "home", "away" or anything else for neutral; leave out to keep the side as it is. */
  side?: unknown,
): MatchPreference {
  const request = value.trim();
  if (!request) return { kind: "none" };
  if (!current || request !== matchRequestValue(current)) return { kind: "other", request };
  if (current.kind !== "fixture" || side === undefined || side === null) return current;
  return side === "home" || side === "away" ? { ...current, side } : { kind: "fixture", fixture: current.fixture };
}
export const bookingSchema = z.object({
  id: z.string().uuid(),
  date: dateSchema,
  time: timeSchema,
  // Guests are held to ONLINE_PARTY_LIMIT when they book or edit; staff can go up to PARTY_LIMIT.
  partySize: z.number().int().min(1).max(PARTY_LIMIT),
  area: areaSchema.default("any"),
  name: z.string().trim().min(2).max(100),
  email: z
    .string()
    .trim()
    .email()
    .max(254)
    .transform((s) => s.toLowerCase()),
  phone: z
    .union([
      z
        .string()
        .trim()
        .min(7)
        .max(32)
        .regex(/^[+\d() .-]+$/)
        .refine((s) => s.replace(/\D/g, "").length >= 7),
      z.literal(""),
    ])
    .default(""),
  notes: z.string().trim().max(1000).default(""),
  occasion: z.string().trim().max(80).default(""),
  website: z.string().max(0).optional(),
  match: matchPreferenceSchema.default({ kind: "none" }),
  /** The guest ticked "email me when my team is showing again". Counts only with a side chosen. */
  teamUpdates: z.boolean().default(false),
  smsConsent: z.boolean().default(false),
});
export type BookingInput = z.infer<typeof bookingSchema>;
export const depositSchema = z.object({
  enabled: z.boolean(),
  /** Per guest, integer minor units (cents). */
  perGuest: z.number().int().min(100).max(50000),
  /** Smallest party that pays a deposit. */
  minParty: z.number().int().min(1).max(PARTY_LIMIT),
  /** Only bookings that picked a fixture pay a deposit. */
  fixturesOnly: z.boolean(),
  /** A guest who cancels at least this many hours before the visit is refunded. */
  refundHours: z.number().int().min(0).max(168),
  /** Minutes an unpaid booking holds its table. */
  payMinutes: z.number().int().min(5).max(60),
});
export const NO_DEPOSIT: z.infer<typeof depositSchema> = { enabled: false, perGuest: 2000, minParty: 1, fixturesOnly: false, refundHours: 24, payMinutes: 10 };
export const settingsSchema = z.object({
  enabled: z.boolean(),
  duration: z.number().int().min(45).max(240).multipleOf(15),
  advanceDays: z.number().int().min(1).max(90),
  leadMinutes: z.number().int().min(0).max(1440),
  disabledTables: z
    .array(z.string().refine((id) => TABLES.some((t) => t.id === id)))
    .max(TABLES.length),
  hours: z
    .array(
      z
        .object({
          open: z.number().int().min(0).max(1410).multipleOf(30),
          close: z.number().int().min(30).max(1440).multipleOf(30),
          closed: z.boolean(),
        })
        .refine(
          (v) => v.closed || v.close > v.open,
          "Closing must be after opening",
        ),
    )
    .length(7),
  closedDates: z.array(dateSchema).max(365),
  /** A deposit at booking, taken by the installation's payment provider. */
  deposit: depositSchema.default(NO_DEPOSIT),
  /** Offer a freed table to the next waitlisted party by email instead of waiting for staff. */
  waitlistOffers: z.boolean().default(false),
  /** Minutes a waitlisted party has to confirm an offered table. */
  offerMinutes: z.number().int().min(5).max(120).default(15),
  /** Days after a finished visit before guest details are removed. Null keeps them until a manager erases them. */
  retentionDays: z.number().int().min(30).max(1095).nullable().default(null),
  version: z.number().int().min(1),
});
export type Settings = z.infer<typeof settingsSchema>;
// Bookable service windows, Sunday first. Managers can change them before opening intake.
export const DEFAULT_SETTINGS: Settings = {
  enabled: false,
  duration: 90,
  advanceDays: 30,
  leadMinutes: 30,
  disabledTables: [],
  closedDates: [],
  retentionDays: null,
  deposit: { ...NO_DEPOSIT },
  waitlistOffers: false,
  offerMinutes: 15,
  version: 1,
  hours: Array.from({ length: 7 }, () => ({
    open: 660,
    close: 1380,
    closed: false,
  })),
};
export class BookingError extends Error {
  constructor(
    message: string,
    public status = 400,
    public code?: "slot_unavailable",
  ) {
    super(message);
  }
}
export function venueNow(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: venue.timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (key: string) => parts.find((p) => p.type === key)!.value;
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    minutes: Number(get("hour")) * 60 + Number(get("minute")),
  };
}
export function addDays(date: string, amount: number) {
  return new Date(Date.parse(`${date}T12:00:00Z`) + amount * 86400000)
    .toISOString()
    .slice(0, 10);
}
export function minutes(time: string) {
  const [h, m] = time.split(":").map(Number);
  return h * 60 + m;
}
export function timeString(value: number) {
  return `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
}
export function timeLabel(time: string) {
  const [h, m] = time.split(":").map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h >= 12 ? "PM" : "AM"}`;
}
export function dateLabel(date: string) {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });
}
export function serviceHours(date: string, settings: Settings) {
  return settings.hours[new Date(`${date}T12:00:00Z`).getUTCDay()];
}
export function validateSlot(
  input: Pick<BookingInput, "date" | "time">,
  settings: Settings,
  now = new Date(),
  staff = false,
) {
  try {
    wallTimeToISO(input.date, input.time, venue.timeZone);
  } catch {
    throw new BookingError("Choose an unambiguous venue date and time.");
  }
  const today = venueNow(now);
  const h = serviceHours(input.date, settings);
  if (
    input.date < today.date ||
    input.date > addDays(today.date, settings.advanceDays)
  )
    throw new BookingError("Choose a date within the booking window.");
  if (h.closed || settings.closedDates.includes(input.date))
    throw new BookingError("Reservations are closed for this date.");
  const start = minutes(input.time);
  if (start % 15 !== 0 || start < h.open || start + settings.duration > h.close)
    throw new BookingError("Choose a time during bookable service hours.");
  if (
    input.date === today.date &&
    start < today.minutes + (staff ? -15 : settings.leadMinutes)
  )
    throw new BookingError("That time has passed. Please choose a later time.");
}
/** The deposit an online booking owes under the venue's current rules, in minor units; 0 for none. */
export function depositDue(input: { partySize: number; match?: MatchPreference }, settings: Pick<Settings, "deposit">) {
  const rule = settings.deposit;
  if (!rule?.enabled || input.partySize < rule.minParty || (rule.fixturesOnly && input.match?.kind !== "fixture")) return 0;
  return rule.perGuest * input.partySize;
}
/** An unpaid booking whose time to pay has run out no longer holds its table. */
export function depositLapsed(r: Pick<Reservation, "payment">, now = new Date()) {
  return r.payment?.status === "pending" && Date.parse(r.payment.expiresAt || "") <= now.getTime();
}
export function moneyLabel(amount: number, currency: string) {
  return new Intl.NumberFormat(venue.locale, { style: "currency", currency: currency.toUpperCase() }).format(amount / 100);
}
/** Whether a waitlisted party currently holds an offered table. */
export function liveOffer(r: Pick<Reservation, "status" | "offer">, now = new Date()) {
  return r.status === "waitlisted" && !!r.offer && Date.parse(r.offer.expiresAt) > now.getTime();
}
/**
 * Every seating that can take this party: single tables first (smallest that fits), then
 * combinations, so a party is only given joined tables when no single table fits, or when
 * staff ask for a combination by its ID. A seating is free only if each of its tables is.
 */
export function availableTables(
  input: Pick<BookingInput, "date" | "time" | "partySize" | "area">,
  reservations: Reservation[],
  settings: Settings,
  ignoreId?: string,
  now = new Date(),
  duration = settings.duration,
  /** Guests cannot book a table held for a waitlist offer; staff can, and the offer then fails at confirmation. */
  respectOffers = true,
): Seating[] {
  const start = minutes(input.time),
    end = start + duration;
  const clock = venueNow(now);
  // The tables taken during this visit, by any booking, seated party or live offer.
  const busy = new Set<string>();
  for (const r of reservations) {
    if (respectOffers && r.id !== ignoreId && r.offer && liveOffer(r, now)) {
      if (r.date === input.date && start < minutes(r.time) + r.duration && end > minutes(r.time))
        for (const id of seatingTables(r.offer.tableId)) busy.add(id);
      continue;
    }
    if (
      r.id === ignoreId ||
      depositLapsed(r, now) ||
      !r.tableId ||
      !["confirmed", "arrived", "seated"].includes(r.status)
    )
      continue;
    let overlaps: boolean;
    if (r.date !== input.date) overlaps = r.status === "seated" && r.date < input.date;
    else {
      const occupiedUntil =
        r.status === "seated" && r.date <= clock.date
          ? Math.max(
              minutes(r.time) + r.duration,
              r.date === clock.date ? clock.minutes + 15 : 1440,
            )
          : minutes(r.time) + r.duration;
      overlaps = start < occupiedUntil && end > minutes(r.time);
    }
    if (overlaps) for (const id of seatingTables(r.tableId)) busy.add(id);
  }
  return SEATINGS.filter(
    (s) =>
      s.seats >= input.partySize &&
      (input.area === "any" || input.area === s.area) &&
      s.tables.every((id) => !busy.has(id) && !settings.disabledTables.includes(id)),
  ).sort(
    (a, b) =>
      Number(a.combined) - Number(b.combined) ||
      a.seats - b.seats ||
      a.tables.length - b.tables.length ||
      Number(a.tables[0]) - Number(b.tables[0]),
  );
}
export function availability(
  date: string,
  partySize: number,
  area: Area | "any",
  reservations: Reservation[],
  settings: Settings,
  now = new Date(),
  ignoreId?: string,
) {
  if (!settings.enabled) return [];
  const hours = serviceHours(date, settings);
  const slots: { time: string; areas: Area[] }[] = [];
  for (
    let start = hours.open;
    start + settings.duration <= hours.close;
    start += 15
  ) {
    const input = { date, time: timeString(start), partySize, area };
    try {
      validateSlot(input, settings, now);
    } catch {
      continue;
    }
    const tables = availableTables(
      input,
      reservations,
      settings,
      ignoreId,
      now,
    );
    if (tables.length)
      slots.push({
        time: input.time,
        areas: [...new Set(tables.map((t) => t.area))],
      });
  }
  return slots;
}
/** A visit that is over: nothing more will happen to it. */
export const FINAL_STATUSES: Status[] = ["completed", "cancelled", "no_show"];
export const FORMER_GUEST = "Former guest";
export const TRANSITIONS: Record<Status, Status[]> = {
  confirmed: ["arrived", "seated", "cancelled", "no_show"],
  arrived: ["seated", "cancelled", "no_show"],
  seated: ["completed"],
  completed: [],
  cancelled: [],
  no_show: [],
  waitlisted: ["confirmed", "seated", "cancelled"],
};
export function guestReservation(r: Reservation) {
  return {
    id: r.id,
    date: r.date,
    time: r.time,
    partySize: r.partySize,
    area: r.area,
    duration: r.duration,
    name: r.name,
    email: r.email,
    phone: r.phone,
    notes: r.notes,
    occasion: r.occasion,
    status: r.status,
    source: r.source,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    version: r.version,
    // The guest sees the amount and where it stands, never the provider's payment ID.
    ...(r.payment ? { payment: { amount: r.payment.amount, currency: r.payment.currency, status: r.payment.status, expiresAt: r.payment.expiresAt, refundableUntil: r.payment.refundableUntil } } : {}),
    // The guest sees that a table is held and until when, never which table.
    ...(r.status === "waitlisted" && r.offer ? { offer: { expiresAt: r.offer.expiresAt } } : {}),
    match: r.match || ({ kind: "none" } as MatchPreference),
    ...(r.teamUpdates ? { teamUpdates: { team: r.teamUpdates.team } } : {}),
    ...(r.smsConsent ? { smsConsent: true as const } : {}),
  };
}
export type GuestReservation = ReturnType<typeof guestReservation>;
