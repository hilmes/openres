import "server-only";
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { venue } from '@/config/venue';
import { publicDemoHour, publicDemoMode, publicDemoReservationId, publicDemoSecret, suppressOutboundIntegrations } from './demo-mode';
import { depositProvider } from './payment-provider';
import { pointOfSaleAdapter } from "@/config/point-of-sale";
import {
  addDays,
  availableTables,
  BookingError,
  depositDue,
  depositLapsed,
  FINAL_STATUSES,
  FORMER_GUEST,
  liveOffer,
  bookingSchema,
  minutes,
  ONLINE_PARTY_LIMIT,
  timeString,
  seatingFor,
  settingsSchema,
  STATUSES,
  TRANSITIONS,
  validateSlot,
  venueNow,
  type Reservation,
  type BookingFixture,
  type MatchPreference,
  type Payment,
  type Settings,
  supportedTeam,
  type VisitHistory,
} from "./model";
import { wallTimeToISO } from "./time";
import { claimOnce, consumeAuthLimit, localMode, readReservation, readReservations, readSettings, withGuestRecords, withInventory } from "./store";
import { visitorContact } from "./visitors";
import { smsNumber } from "./sms-phone";
import { smsEnabled } from "./sms";

// Keep the existing revision for single-table floors. Joined seats also affect allocation.
const floorPlanRevision = createHash('sha256')
  .update(JSON.stringify(venue.floor))
  .update(JSON.stringify(venue.tables))
  .update(venue.combinations.length ? JSON.stringify(venue.combinations) : '')
  .digest('hex');

function largePartyMessage() {
  return `For a party of more than ${ONLINE_PARTY_LIMIT}, please contact the venue.`;
}
function secret() {
  if (publicDemoMode()) return publicDemoSecret();
  const key = localMode()
    ? "openres-local-preview-only"
    : process.env.OPENRES_TOKEN_SECRET;
  if (!key || (!localMode() && key.length < 32))
    throw new BookingError("Reservation management is not configured.", 503);
  return key;
}
export function managementToken(id: string) {
  return createHmac("sha256", secret())
    .update(`openres:manage:${id}`)
    .digest("base64url");
}
export function verifyManagementToken(id: string, token: string) {
  const expected = Buffer.from(managementToken(id));
  const actual = Buffer.from(token);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
export function requestRateKey(ip: string) {
  return createHmac("sha256", secret())
    .update(`openres:rate:${ip}`)
    .digest("hex");
}
/** A venue-only projection; contact information and free-text notes never reach the history UI. */
export function visitHistory(records: Reservation[]): VisitHistory[] {
  return records.map((r) => {
    const contact = visitorContact(r);
    const identity = contact ? `${contact.kind}:${contact.value}` : `reservation:${r.id}`;
    return {
      id: r.id,
      name: r.name,
      date: r.date,
      time: r.time,
      partySize: r.partySize,
      status: r.status,
      team: supportedTeam(r.match),
      teamUpdates: !!r.teamUpdates,
      guestKey: createHmac("sha256", secret())
        .update(`openres:venue-visit-history:${identity}`)
        .digest("hex"),
    };
  });
}
function fixtureDigest(f: BookingFixture, captured: string) {
  return createHmac("sha256", secret())
    .update(
      JSON.stringify([
        "openres:fixture",
        captured,
        f.id,
        f.date,
        f.time,
        f.home,
        f.away,
        f.competition,
      ]),
    )
    .digest("base64url");
}
/** Attests only that this snapshot came through our calendar adapter, not that the venue will screen it. */
export function attestFixture(
  f: BookingFixture,
  now = new Date(),
): BookingFixture {
  const captured = String(now.getTime());
  return { ...f, proof: `${captured}.${fixtureDigest(f, captured)}` };
}
function matchProvenance(
  match: MatchPreference,
  now: Date,
): NonNullable<Reservation["provenance"]>["match"] {
  const recordedAt = now.toISOString();
  if (match.kind !== "fixture")
    return {
      source: match.kind === "other" ? "match_request" : "no_preference",
      recordedAt,
    };
  const f = match.fixture;
  const [captured, signature] = (f.proof || "").split(".");
  const capturedMs = Number(captured);
  const expected = Buffer.from(fixtureDigest(f, captured || ""));
  const actual = Buffer.from(signature || "");
  const verified =
    /^\d{13}$/.test(captured || "") &&
    capturedMs <= now.getTime() + 60000 &&
    now.getTime() - capturedMs <= 86400000 &&
    actual.length === expected.length &&
    timingSafeEqual(actual, expected);
  return {
    source: verified
      ? localMode()
        ? "sample_fixture"
        : "calendar_feed"
      : "supplied_fixture",
    sourceId: f.id,
    ...(verified
      ? {
          reference: localMode()
            ? "local sample fixtures"
            : "operator-configured fixture catalog",
        }
      : {}),
    ...(verified ? { capturedAt: new Date(capturedMs).toISOString() } : {}),
    recordedAt,
  };
}
function auditState(r: Reservation) {
  return {
    date: r.date,
    time: r.time,
    partySize: r.partySize,
    tableId: r.tableId,
    status: r.status,
  };
}
export const createSchema = bookingSchema.extend({
  requestKey: z.string().uuid(),
  source: z.enum(["online", "phone", "walk_in"]).default("online"),
  waitlist: z.boolean().default(false),
});
const staffCreateSchema = createSchema.extend({
  requestKey: createSchema.shape.requestKey.optional(),
  tableId: z.string().optional(),
  email: z
    .union([
      z
        .string()
        .trim()
        .email()
        .max(254)
        .transform((s) => s.toLowerCase()),
      z.literal(""),
    ])
    .default(""),
  phone: z.union([bookingSchema.shape.phone, z.literal("")]).default(""),
});
const publicDemoCreateSchema = createSchema.pick({
  id: true,
  requestKey: true,
  date: true,
  time: true,
  partySize: true,
  area: true,
  source: true,
  waitlist: true,
  website: true,
});
const publicDemoTableId = z.string().refine((id) => !!seatingFor(id), "Choose a valid table.").optional();
const publicDemoStaffCreateSchema = publicDemoCreateSchema.extend({
  requestKey: staffCreateSchema.shape.requestKey,
  tableId: publicDemoTableId,
});
function depositDescription(record: Reservation) {
  return `${venue.name} deposit, ${record.date} ${record.time}, ${record.partySize} guests`;
}

function pendingDeposit(record: Reservation, settings: Settings, now: Date): Payment | undefined {
  const amount = depositDue(record, settings);
  if (!amount) return undefined;
  const paymentAdapter = depositProvider();
  if (!paymentAdapter) throw new BookingError("Deposits are not available right now. Please contact the venue.", 503);
  const start = Date.parse(wallTimeToISO(record.date, record.time, venue.timeZone));
  return {
    amount,
    currency: paymentAdapter.currency,
    status: "pending",
    intentId: "",
    intentDescription: depositDescription(record),
    expiresAt: new Date(now.getTime() + settings.deposit.payMinutes * 60000).toISOString(),
    refundableUntil: new Date(start - settings.deposit.refundHours * 3600000).toISOString(),
  };
}

export async function createReservation(
  raw: unknown,
  actor?: string,
  rateKey?: string,
  at?: Date,
) {
  const now = at ?? new Date();
  const publicDemo = publicDemoMode();
  let input: z.infer<typeof staffCreateSchema>;
  if (publicDemo) {
    const booking = (actor ? publicDemoStaffCreateSchema : publicDemoCreateSchema).parse(raw);
    const id = publicDemoReservationId(booking.id, now);
    input = {
      ...booking,
      id,
      name: `Demo Guest ${id.slice(0, 6).toUpperCase()}`,
      email: `${id}@example.invalid`,
      phone: "",
      notes: "",
      occasion: "",
      match: { kind: "none" },
      teamUpdates: false,
      smsConsent: false,
    };
  } else {
    input = (actor ? staffCreateSchema : createSchema).parse(raw);
  }
  if (!actor && input.partySize > ONLINE_PARTY_LIMIT) throw new BookingError(largePartyMessage());
  // Consume outside the inventory transaction: rejected bookings still cost an attempt.
  if (!actor && rateKey) await consumeAuthLimit(
    `booking:${rateKey}`, 8, Date.now() + 3600000,
    'Too many requests. Please try again in an hour or contact the venue.',
  );
  const requestKeyHash = input.requestKey
    ? createHash('sha256').update(input.requestKey).digest('hex')
    : undefined;
  const token = managementToken(input.id);
  const result = await withInventory(
    input.date,
    input.id,
    (inventory) => {
      if (publicDemo && publicDemoHour(now.getTime()) !== publicDemoHour())
        throw new BookingError("The public demo just reset. Please try again.", 409);
      const existing = inventory.reservations.find((r) => r.id === input.id);
      if (existing) {
        // Public IDs and contact details are not authentication. Legacy rows without
        // a retry hash must use their original management link instead.
        if (
          (!actor && (!existing.requestKeyHash || existing.requestKeyHash !== requestKeyHash)) ||
          existing.email !== input.email ||
          existing.name !== input.name ||
          existing.phone !== input.phone
        )
          throw new BookingError(
            "Please retry with a new booking request.",
            409,
          );
        return { reservation: existing, created: false };
      }
      const { settings, reservations } = inventory;
      if (!actor && !settings.enabled)
        throw new BookingError(
          "Online reservations are not open yet. Please contact the venue.",
          503,
        );
      validateSlot(input, settings, now, !!actor);
      if (
        input.match.kind === "fixture" &&
        input.match.fixture.date !== input.date
      )
        throw new BookingError(
          "Choose the fixture date, or change your match preference.",
        );
      if (actor && input.source === "walk_in" && !input.waitlist) {
        const clock = venueNow(now);
        if (
          input.date !== clock.date ||
          Math.abs(minutes(input.time) - clock.minutes) > 15
        )
          throw new BookingError(
            "Walk-ins must be seated now. Use a phone reservation for a future visit.",
          );
        input.time = timeString(clock.minutes);
      }
      if (
        !actor &&
        reservations.filter(
          (r) =>
            r.email === input.email &&
            r.date === input.date &&
            !["cancelled", "completed", "no_show"].includes(r.status),
        ).length >= 2
      )
        throw new BookingError(
          "You already have bookings for this date. Please manage an existing booking or contact us.",
          409,
        );
      const candidates = availableTables(
        input,
        reservations,
        settings,
        undefined,
        now,
        settings.duration,
        !actor,
      );
      const requestedTable = "tableId" in input ? input.tableId : undefined;
      const table = requestedTable
        ? candidates.find((t) => t.id === requestedTable)
        : candidates[0];
      if (!input.waitlist && !table)
        throw new BookingError(
          "That table was just booked. Please choose another time or join the waitlist.",
          409,
          actor ? undefined : "slot_unavailable",
        );
      const wantsSms = !actor && input.smsConsent && smsEnabled();
      if (wantsSms && !smsNumber(input.phone))
        throw new BookingError("Enter a phone number with its country code to receive texts, for example +1 212 555 0100.");
      const at = now.toISOString();
      const reservation: Reservation = {
        id: input.id,
        ...(requestKeyHash ? { requestKeyHash } : {}),
        date: input.date,
        time: input.time,
        partySize: input.partySize,
        area: input.area,
        tableId: input.waitlist ? null : table!.id,
        duration: settings.duration,
        name: input.name,
        email: input.email,
        phone: input.phone,
        notes: input.notes,
        occasion: input.occasion,
        staffNotes: "",
        match: input.match,
        // Consent is the guest's to give: a booking entered by staff never carries it.
        ...(!actor && input.teamUpdates && supportedTeam(input.match) ? { teamUpdates: { team: supportedTeam(input.match)!, at } } : {}),
        ...(wantsSms ? { smsConsent: { at } } : {}),
        provenance: {
          system: "OpenRes",
          environment: publicDemo ? "public_demo" : localMode() ? "local_preview" : "live",
          createdBy: actor ? "staff" : "guest",
          actor: actor || "Guest",
          recordedAt: at,
          floorPlan: venue.floor.revision,
          floorPlanRevision,
          match: matchProvenance(input.match, now),
        },
        status: input.waitlist
          ? "waitlisted"
          : actor && input.source === "walk_in"
            ? "seated"
            : "confirmed",
        source: actor ? input.source : "online",
        createdAt: at,
        updatedAt: at,
        version: 1,
        history: [
          {
            at,
            actor: actor || "Guest",
            action: input.waitlist ? "Joined waitlist" : "Created reservation",
          },
        ],
      };
      reservation.history[0] = {
        ...reservation.history[0],
        version: 1,
        fields: wantsSms ? ["created", "smsConsent"] : ["created"],
        state: auditState(reservation),
        matchSource: reservation.provenance!.match.source,
      };
      if (!actor && !input.waitlist) {
        const payment = pendingDeposit(reservation, settings, now);
        if (payment) {
          reservation.payment = payment;
          reservation.history[0].action = "Created reservation; deposit pending";
        }
      }
      reservations.push(reservation);
      return { reservation, created: true };
    },
  );
  if (actor || result.reservation.payment?.status !== "pending") return { ...result, token };
  try {
    return { ...result, token, ...await startDeposit(result.reservation, at) };
  } catch (error) {
    if (result.created && error instanceof BookingError && error.status === 503)
      await releaseUnpaid(result.reservation.id, "Deposit could not be started", at ?? new Date(), true);
    throw error;
  }
}
// PATCH must preserve omitted fields: Zod 4 applies defaults even inside .partial().
const updateSchema = z.object({
    date: bookingSchema.shape.date.optional(),
    time: bookingSchema.shape.time.optional(),
    partySize: bookingSchema.shape.partySize.optional(),
    area: bookingSchema.shape.area.removeDefault().optional(),
    notes: bookingSchema.shape.notes.removeDefault().optional(),
    occasion: bookingSchema.shape.occasion.removeDefault().optional(),
    match: bookingSchema.shape.match.removeDefault().optional(),
    /** true: email me about my team (guest only). false: stop. */
    teamUpdates: z.boolean().optional(),
    smsConsent: z.literal(false).optional(),
    version: z.number().int().positive(),
    status: z.enum(STATUSES).optional(),
    tableId: z.string().optional(),
    staffNotes: z.string().trim().max(2000).optional(),
  });
const publicDemoUpdateSchema = updateSchema.pick({
  date: true,
  time: true,
  partySize: true,
  area: true,
  version: true,
  status: true,
}).extend({ tableId: publicDemoTableId });

export function parseReservationChanges(raw: unknown): z.infer<typeof updateSchema> {
  return (publicDemoMode() ? publicDemoUpdateSchema : updateSchema).parse(raw);
}

export function isConsentWithdrawal(input: z.infer<typeof updateSchema>) {
  return (input.teamUpdates === false || input.smsConsent === false) &&
    Object.keys(input).every((key) => key === "version" || key === "teamUpdates" || key === "smsConsent") &&
    input.teamUpdates !== true;
}
function clearTeamConsent(record: Reservation, actor: string, at: string) {
  delete record.teamUpdates;
  record.updatedAt = at;
  record.version += 1;
  record.history.push({ at, actor, action: "Stopped team updates", fields: ["teamUpdates"], version: record.version, state: auditState(record) });
}

function newerBooking(a: Reservation, b: Reservation) {
  return a.createdAt > b.createdAt || (a.createdAt === b.createdAt && a.id > b.id);
}

export async function updateReservation(
  id: string,
  raw: unknown,
  actor?: string,
  at?: Date,
) {
  return applyReservationChanges(id, parseReservationChanges(raw), actor, at);
}

export async function applyReservationChanges(
  id: string,
  input: z.infer<typeof updateSchema>,
  actor?: string,
  at?: Date,
) {
  return withInventory(input.date || "", id, (inventory) => {
    const now = at ?? new Date();
    const record = inventory.reservations.find((r) => r.id === id);
    if (!record) throw new BookingError("Reservation not found.", 404);
    if (record.version !== input.version)
      throw new BookingError(
        "This reservation changed. Refresh before trying again.",
        409,
      );
    if (
      !actor &&
      (input.staffNotes !== undefined ||
        input.tableId !== undefined ||
        // A guest may cancel, or confirm a table that is being held for them.
        (input.status && input.status !== "cancelled" && !(input.status === "confirmed" && liveOffer(record, now))))
    )
      throw new BookingError("This action is for staff only.", 403);
    // A guest can keep a large party staff booked for them, but cannot grow one past the online limit.
    if (!actor && input.partySize !== undefined && input.partySize !== record.partySize && input.partySize > ONLINE_PARTY_LIMIT)
      throw new BookingError(largePartyMessage());
    const { teamUpdates: wantsUpdates, smsConsent: wantsSms, ...changes } = input;
    const withdrawal = isConsentWithdrawal(input);
    if (actor && wantsUpdates)
      throw new BookingError("Only the guest can ask to hear about their team.", 403);
    if (!actor && !withdrawal && !["confirmed", "waitlisted"].includes(record.status))
      throw new BookingError(
        "Please contact the venue to change this reservation.",
        409,
      );
    if (!actor && !withdrawal) {
      const clock = venueNow(now);
      if (
        record.date < clock.date ||
        (record.date === clock.date && minutes(record.time) <= clock.minutes)
      )
        throw new BookingError(
          "Please contact the venue to change a reservation that has already started.",
          409,
        );
    }
    if (
      input.status &&
      input.status !== record.status &&
      !TRANSITIONS[record.status].includes(input.status)
    )
      throw new BookingError("This status change is not available.", 409);
    const next = {
      ...record,
      ...changes,
      version: record.version + 1,
      updatedAt: now.toISOString(),
    };
    if (next.match?.kind === "fixture" && next.match.fixture.date !== next.date)
      throw new BookingError(
        "The fixture is on a different date. Change the match preference before moving your booking.",
      );
    // Consent is for one team: it ends when the guest withdraws it or is no longer with that team.
    const team = supportedTeam(next.match);
    const previousTeam = supportedTeam(record.match);
    const contact = previousTeam && visitorContact(record);
    const stopTeamUpdates = wantsUpdates === false && (withdrawal || !!record.teamUpdates);
    if (contact && contact.kind === "email" && (stopTeamUpdates || team !== previousTeam)) {
      for (const related of inventory.reservations) {
        if (related.id === id || related.anonymizedAt ||
            related.email.trim().toLowerCase() !== contact.value || related.teamUpdates?.team !== previousTeam ||
            (!stopTeamUpdates && newerBooking(related, record))) continue;
        clearTeamConsent(related, actor || "Guest", next.updatedAt);
      }
    }
    if (wantsSms === false) delete next.smsConsent;
    if (wantsUpdates === false || next.teamUpdates?.team !== team) delete next.teamUpdates;
    if (wantsUpdates && team) next.teamUpdates = record.teamUpdates?.team === team ? record.teamUpdates : { team, at: next.updatedAt };
    const changesSlot =
      input.date !== undefined ||
      input.time !== undefined ||
      input.partySize !== undefined ||
      input.area !== undefined ||
      input.tableId !== undefined;
    if (record.payment?.status === "pending" && (input.status === "arrived" || input.status === "seated" || input.status === "no_show"))
      throw new BookingError("The deposit is still pending.", 409);
    const seatsParty = input.status === "seated" && record.status !== "seated";
    const movesSeatedParty =
      !!actor &&
      record.status === "seated" &&
      input.tableId !== undefined &&
      input.date === undefined &&
      input.time === undefined &&
      input.partySize === undefined &&
      input.area === undefined &&
      input.status === undefined;
    if (
      changesSlot &&
      !movesSeatedParty &&
      !["confirmed", "waitlisted", "arrived"].includes(record.status)
    )
      throw new BookingError("Only upcoming reservations can be moved.", 409);
    // Seating uses the actual service time so a late guest cannot collide with a later booking.
    if (seatsParty) {
      const clock = venueNow(now);
      if (next.date !== clock.date)
        throw new BookingError("Only today's guests can be seated.", 409);
      next.time = timeString(clock.minutes);
    }
    if (
      (changesSlot ||
        (record.status === "waitlisted" && next.status === "confirmed")) &&
      !seatsParty &&
      !movesSeatedParty
    )
      validateSlot(
        next,
        { ...inventory.settings, duration: next.duration },
        now,
        !!actor,
      );
    if (
      changesSlot ||
      seatsParty ||
      (record.status === "waitlisted" && next.status === "confirmed")
    ) {
      if (next.status !== "waitlisted") {
        const moveClock = venueNow(now);
        if (movesSeatedParty && next.date !== moveClock.date)
          throw new BookingError(
            "Close the previous service before moving this party.",
            409,
          );
        const moveTime = `${String(Math.floor(moveClock.minutes / 60)).padStart(2, "0")}:${String(moveClock.minutes % 60).padStart(2, "0")}`;
        const candidates = availableTables(
          movesSeatedParty ? { ...next, time: moveTime } : next,
          inventory.reservations,
          inventory.settings,
          id,
          now,
          movesSeatedParty
            ? Math.max(
                15,
                minutes(next.time) + next.duration - moveClock.minutes,
              )
            : next.duration,
          !actor,
        );
        // Keep the party where it is if that is still free, unless it holds joined tables and one table now fits.
        const kept = candidates.find((t) => t.id === (record.offer?.tableId ?? record.tableId));
        const table = input.tableId
          ? candidates.find((t) => t.id === input.tableId)
          : kept && (!kept.combined || candidates[0].combined) ? kept : candidates[0];
        if (!table)
          throw new BookingError(
            "No suitable table is free for this visit. Choose another table or time.",
            409,
          );
        next.tableId = table.id;
      }
    }
    const paymentAction = next.status !== record.status ? planDepositSettlement(next, !actor, now) : undefined;
    // An offer belongs to the waitlisted request as it stood: any change of slot or status ends it.
    if (next.offer && (changesSlot || next.status !== "waitlisted")) delete next.offer;
    if (input.match && next.provenance)
      next.provenance = {
        ...next.provenance,
        match: matchProvenance(next.match, now),
      };
    next.history = [
      ...record.history,
      {
        at: next.updatedAt,
        actor: actor || "Guest",
        version: next.version,
        fields: [
          ...Object.keys(input).filter((key) => key !== "version"),
          ...(paymentAction ? ["payment"] : []),
        ],
        state: auditState(next),
        ...(input.match
          ? { matchSource: matchProvenance(next.match, now).source }
          : {}),
        action: paymentAction ?? (
          movesSeatedParty
            ? "Moved seated party"
            : input.status
              ? `Status: ${input.status}`
              : changesSlot
                ? "Updated reservation / table"
                : input.match
                  ? "Changed match preference"
                  : wantsUpdates !== undefined
                    ? wantsUpdates ? "Asked for team updates" : "Stopped team updates"
                    : wantsSms === false ? "Stopped reservation texts" : "Updated notes"
        ),
      },
    ];
    inventory.reservations[inventory.reservations.indexOf(record)] = next;
    return next;
  }, input.teamUpdates === false || input.match !== undefined);
}
export async function updateSettings(raw: unknown, actor = "System") {
  const input = settingsSchema.parse(raw);
  if (publicDemoMode() && (input.deposit.enabled || input.waitlistOffers))
    throw new BookingError("Deposits and emailed waitlist offers are unavailable in the public demo.", 409);
  if (input.deposit.enabled && !depositProvider()) throw new BookingError("No payment provider is set up for this installation, so deposits cannot be switched on.", 409);
  return withInventory("", "", (inventory) => {
    if (input.version !== inventory.settings.version)
      throw new BookingError("Settings changed. Refresh and try again.", 409);
    const changed = Object.keys(input).filter(
      (key) =>
        key !== "version" &&
        JSON.stringify(input[key as keyof typeof input]) !==
          JSON.stringify(inventory.settings[key as keyof typeof input]),
    );
    inventory.audit.push({
      actor,
      action: "settings_changed",
      scope: JSON.stringify({
        version: input.version + 1,
        fields: changed,
        settings: input,
        floorPlanRevision,
      }),
    });
    inventory.settings = { ...input, version: input.version + 1 };
    return inventory.settings;
  });
}

/**
 * Remove what identifies the guest and keep the visit: date, time, party, table, status and
 * source stay for reporting. The record can no longer be matched to a returning guest, and
 * its retry proof is dropped so the original browser cannot recover a receipt.
 */
export function anonymized(record: Reservation, actor: string, now = new Date()): Reservation {
  const { requestKeyHash: _retry, ...rest } = record;
  void _retry;
  const at = now.toISOString();
  const next: Reservation = {
    ...rest,
    name: FORMER_GUEST,
    email: "",
    phone: "",
    notes: "",
    staffNotes: "",
    occasion: "",
    // A typed match request is free text and can name people; a catalog fixture cannot.
    match: record.match?.kind === "other" ? { kind: "none" } : record.match,
    teamUpdates: undefined,
    smsConsent: undefined,
    anonymizedAt: at,
    updatedAt: at,
    version: record.version + 1,
  };
  next.history = [
    ...record.history,
    { at, actor, action: "Guest details removed", version: next.version, fields: ["anonymized"], state: auditState(next) },
  ];
  return next;
}
const PURGE_BATCH = 500;
/**
 * Apply the venue's retention period: anonymize finished visits older than it. Active
 * bookings keep their guest details. Returns how many records changed and whether more remain.
 */
export async function purgeExpired(actor = "System", now = new Date()) {
  const days = (await readSettings()).retentionDays ?? null;
  if (!days) return { removed: 0, more: false, retentionDays: null };
  const before = addDays(venueNow(now).date, -days);
  return withGuestRecords({ kind: "expired", before, limit: PURGE_BATCH }, (inventory) => {
    // Re-read under the lock: a manager may have just switched retention off or lengthened it.
    const current = inventory.settings.retentionDays ?? null;
    if (!current) return { removed: 0, more: false, retentionDays: null };
    const cutoff = addDays(venueNow(now).date, -current);
    const expired = inventory.reservations.filter((record) =>
      !record.anonymizedAt && record.date < cutoff && FINAL_STATUSES.includes(record.status),
    ).slice(0, PURGE_BATCH);
    const ids = new Set(expired.map((record) => record.id));
    const latest = new Map<string, Reservation>();
    for (const record of expired) {
      const team = supportedTeam(record.match);
      if (!record.email || !team) continue;
      const key = JSON.stringify([record.email.trim().toLowerCase(), team]);
      const previous = latest.get(key);
      if (!previous || newerBooking(record, previous)) latest.set(key, record);
    }
    inventory.reservations = inventory.reservations.map((record) => {
      if (ids.has(record.id)) return anonymized(record, actor, now);
      if (record.teamUpdates) {
        const removed = latest.get(JSON.stringify([record.email.trim().toLowerCase(), record.teamUpdates.team]));
        if (removed && newerBooking(removed, record)) clearTeamConsent(record, actor, now.toISOString());
      }
      return record;
    });
    const removed = expired.length;
    // Counts and the cutoff only: an audit entry must not carry what was just removed.
    if (removed) inventory.audit.push({ actor, action: "retention_purge", scope: `before=${cutoff}; records=${removed}` });
    return { removed, more: removed === PURGE_BATCH, retentionDays: current };
  });
}
let purgeCheckedOn = "";
/** Run the retention pass at most once per venue day, however many desks and server instances are open. */
export async function purgeIfDue(now = new Date()) {
  const today = venueNow(now).date;
  if (purgeCheckedOn === today) return;
  purgeCheckedOn = today;
  try {
    if (await claimOnce(`retention:${today}`, now.getTime() + 2 * 86400000)) await purgeExpired("System", now);
  } catch (error) {
    purgeCheckedOn = "";
    console.error("[openres] retention pass failed", error instanceof Error ? error.name : "UnknownError");
  }
}
/**
 * A manager erases one guest on request: every retained record sharing that reservation's
 * contact, whatever its age. Refused while the guest still has a booking in progress.
 */
export async function eraseGuest(id: string, actor: string, now = new Date()) {
  const target = await readReservation(id);
  if (!target) throw new BookingError("Reservation not found.", 404);
  if (target.anonymizedAt) throw new BookingError("This guest's details were already removed.", 409);
  const contact = visitorContact(target);
  return withGuestRecords(contact ? { kind: "contact", contact } : { kind: "id", id }, (inventory) => {
    const records = inventory.reservations.filter((record) => !record.anonymizedAt);
    if (!records.some((record) => record.id === id)) throw new BookingError("This reservation changed. Refresh before trying again.", 409);
    if (records.some((record) => !FINAL_STATUSES.includes(record.status)))
      throw new BookingError("This guest has a booking in progress. Cancel or complete it first.", 409);
    inventory.reservations = inventory.reservations.map((record) => (record.anonymizedAt ? record : anonymized(record, actor, now)));
    inventory.audit.push({ actor, action: "guest_erasure", scope: `records=${records.length}; matched=${contact?.kind || "record"}` });
    return { erased: records.length };
  });
}

/**
 * Move the waitlist for one service date: let lapsed offers go, then hold each free table
 * for the next waitlisted party it fits. Returns the parties newly offered a table, for the
 * caller to notify. Does nothing unless the venue switched waitlist offers on.
 */
export async function advanceWaitlist(date: string, now = new Date()): Promise<Reservation[]> {
  return withInventory(date, "", (inventory) => {
    const { settings } = inventory;
    if (!settings.waitlistOffers) return [];
    const at = now.toISOString();
    const touch = (record: Reservation, action: string, fields: string[]) => {
      record.version += 1;
      record.updatedAt = at;
      record.history = [...record.history, { at, actor: "System", action, version: record.version, fields, state: auditState(record) }];
    };
    const waiting = inventory.reservations.filter((r) => r.date === date && r.status === "waitlisted");
    for (const record of waiting) {
      if (!record.offer || liveOffer(record, now)) continue;
      delete record.offer;
      record.offersMissed = (record.offersMissed || 0) + 1;
      touch(record, "Table offer expired", ["offer"]);
    }
    const offered: Reservation[] = [];
    const queue = waiting
      .filter((r) => !r.offer)
      .sort((a, b) => (a.offersMissed || 0) - (b.offersMissed || 0) || a.createdAt.localeCompare(b.createdAt));
    for (const record of queue) {
      try {
        validateSlot(record, { ...settings, duration: record.duration }, now);
      } catch {
        continue; // The requested time has passed or the day closed; staff can still seat them.
      }
      // Earlier offers in this pass already count as held, so one table is never offered twice.
      const table = availableTables(record, inventory.reservations, settings, record.id, now, record.duration)[0];
      if (!table) continue;
      record.offer = { tableId: table.id, offeredAt: at, expiresAt: new Date(now.getTime() + (settings.offerMinutes ?? 15) * 60000).toISOString() };
      touch(record, "Offered a table", ["offer"]);
      offered.push(record);
    }
    return offered;
  });
}
const waitlistChecked = new Map<string, number>();
/** The same, at most once a minute per date and server instance: called from desk reads so offers expire without a scheduler. */
export async function advanceWaitlistIfDue(date: string, now = new Date()): Promise<Reservation[]> {
  if (now.getTime() - (waitlistChecked.get(date) || 0) < 60000) return [];
  if (waitlistChecked.size > 64) waitlistChecked.clear();
  waitlistChecked.set(date, now.getTime());
  try {
    return await advanceWaitlist(date, now);
  } catch (error) {
    console.error("[openres] waitlist pass failed", error instanceof Error ? error.name : "UnknownError");
    return [];
  }
}

function paymentEvent(record: Reservation, action: string, actor: string, now: Date, fields = ["payment"]) {
  record.version += 1;
  record.updatedAt = now.toISOString();
  record.history = [...record.history, { at: record.updatedAt, actor, action, version: record.version, fields, state: auditState(record) }];
}

function planDepositSettlement(record: Reservation, byGuest: boolean, now: Date) {
  const payment = record.payment;
  if (!payment || payment.reconciliation) return;
  if (payment.status === "pending" && record.status === "cancelled") {
    record.payment = { ...payment, reconciliation: "cancel" };
    return "Booking cancelled before the deposit was paid";
  }
  if (payment.status !== "paid") return;
  const settledAt = now.toISOString();
  if (record.status === "completed") {
    record.payment = { ...payment, status: "applied", settledAt };
    return "Deposit applied to the bill";
  }
  if (record.status === "no_show") {
    record.payment = { ...payment, status: "forfeited", settledAt };
    return "Deposit kept: no-show";
  }
  if (record.status !== "cancelled") return;
  if (byGuest && !payment.refundFailed && now.getTime() > Date.parse(payment.refundableUntil)) {
    record.payment = { ...payment, status: "forfeited", settledAt };
    return "Deposit kept: cancelled after the refund cutoff";
  }
  record.payment = { ...payment, reconciliation: "refund" };
  return "Booking cancelled. Deposit refund pending";
}

const paymentUnavailable = () => new BookingError("Deposits are not available right now. Please contact the venue.", 503);
const paymentExpired = () => new BookingError("The time to pay the deposit ran out, so the table was released. Please book again.", 409);

function createDepositIntent(record: Reservation, payment: Payment, adapter: NonNullable<ReturnType<typeof depositProvider>>) {
  return adapter.create({
    reservationId: record.id,
    amount: payment.amount,
    description: payment.intentDescription ?? depositDescription(record),
  });
}

async function startDeposit(record: Reservation, now?: Date) {
  const payment = record.payment;
  const adapter = depositProvider();
  if (record.status !== "confirmed" || payment?.status !== "pending" || payment.reconciliation) return { reservation: record };
  if (!adapter) throw paymentUnavailable();
  const checkedAt = now ?? new Date();
  if (depositLapsed(record, checkedAt)) {
    await settleExpiredDeposit(record, checkedAt);
    throw paymentExpired();
  }
  const intent = await createDepositIntent(record, payment, adapter).catch(() => {
    throw new BookingError("We could not start the deposit payment. Please try again.", 503);
  });
  const current = await withInventory(record.date, record.id, (inventory) => {
    const current = inventory.reservations.find((r) => r.id === record.id);
    if (current?.payment?.status === "pending" && (!current.payment.intentId || current.payment.intentId === intent.id))
      current.payment.intentId = intent.id;
    return current;
  });
  if (!current) throw new BookingError("Reservation not found.", 404);
  if (current.status !== "confirmed" || current.payment?.status !== "pending" || current.payment.reconciliation) return { reservation: current };
  if (current.payment.intentId !== intent.id) throw new BookingError("The deposit has changed. Please reopen the reservation.", 409);
  const returnedAt = now ?? new Date();
  if (depositLapsed(current, returnedAt)) {
    await settleExpiredDeposit(current, returnedAt);
    throw paymentExpired();
  }
  const { amount, currency, expiresAt } = current.payment;
  return { reservation: current, payment: { clientSecret: intent.clientSecret, amount, currency, expiresAt, resumable: !!adapter.resume } };
}

async function releaseUnpaid(id: string, action: string, now: Date, onlyIfUnstarted = false) {
  const released = await withInventory("", id, (inventory) => {
    const record = inventory.reservations.find((r) => r.id === id);
    if (record?.payment?.status !== "pending" || record.payment.reconciliation || (onlyIfUnstarted && record.payment.intentId)) return record;
    record.payment.reconciliation = "cancel";
    if (!FINAL_STATUSES.includes(record.status)) record.status = "cancelled";
    paymentEvent(record, action, "System", now, ["status", "payment"]);
    return record;
  });
  return released ? reconcileDeposit(released, "System", now) : null;
}

async function refundDeposit(record: Reservation, actor: string, now: Date) {
  const adapter = depositProvider();
  const payment = record.payment;
  if (!adapter || payment?.reconciliation !== "refund") return record;
  const intentId = payment.intentId;
  let refunded: boolean;
  try {
    await adapter.refund(intentId, `openres/refund/${intentId}`);
    refunded = true;
  } catch {
    refunded = (await adapter.status(intentId).catch(() => null))?.refunded === true;
  }
  return withInventory("", record.id, (inventory) => {
    const current = inventory.reservations.find((r) => r.id === record.id);
    if (current?.payment?.reconciliation !== "refund" || current.payment.intentId !== intentId) return current ?? record;
    if (refunded) {
      current.payment.status = "refunded";
      current.payment.settledAt = now.toISOString();
      current.payment.refundFailed = false;
      delete current.payment.reconciliation;
      paymentEvent(current, "Deposit refunded", actor, now);
    } else if (!current.payment.refundFailed) {
      current.payment.refundFailed = true;
      paymentEvent(current, "Deposit refund failed", actor, now);
    }
    return current;
  });
}

async function reconcileDeposit(record: Reservation, actor: string, now: Date) {
  const adapter = depositProvider();
  const payment = record.payment;
  if (!adapter || !payment?.reconciliation) return record;
  if (payment.reconciliation === "refund") return refundDeposit(record, actor, now);

  // The create response can be lost. The reservation key recovers the same intent.
  const intentId = payment.intentId || (await createDepositIntent(record, payment, adapter).catch(() => null))?.id;
  if (!intentId) return record;
  const acknowledged = await adapter.cancel(intentId).then(() => true, () => false);
  const state = await adapter.status(intentId).catch(() => null);
  if (!state || (!state.paid && !state.refunded && !(state.cancelled ?? acknowledged))) return record;

  const next = await withInventory("", record.id, (inventory) => {
    const current = inventory.reservations.find((r) => r.id === record.id);
    if (current?.payment?.reconciliation !== "cancel" || (current.payment.intentId && current.payment.intentId !== intentId)) return current ?? record;
    current.payment.intentId = intentId;
    delete current.payment.expiresAt;
    if (state.refunded) {
      current.payment = { ...current.payment, status: "refunded", settledAt: now.toISOString(), refundFailed: false };
      delete current.payment.reconciliation;
      paymentEvent(current, "Deposit refunded", actor, now);
    } else if (state.paid) {
      current.payment = { ...current.payment, status: "paid", amount: state.amount, paidAt: now.toISOString(), reconciliation: "refund" };
      paymentEvent(current, "Deposit arrived after the table was released", "System", now);
    } else {
      current.payment = { ...current.payment, status: "void", settledAt: now.toISOString() };
      delete current.payment.reconciliation;
      paymentEvent(current, "Deposit cancelled by provider", "System", now);
    }
    return current;
  });
  return next.payment?.reconciliation === "refund" ? refundDeposit(next, actor, now) : next;
}

/** Record a deposit only after verifying payment with the provider. */
export async function confirmPayment(id: string, now?: Date): Promise<Reservation> {
  const record = await readReservation(id);
  if (!record) throw new BookingError("Reservation not found.", 404);
  const payment = record.payment;
  if (payment?.status !== "pending" || payment.reconciliation) return record;
  const paymentAdapter = depositProvider();
  if (!paymentAdapter) throw paymentUnavailable();
  if (!payment.intentId) throw new BookingError("The deposit has not been paid yet.", 402);
  const state = await paymentAdapter.status(payment.intentId);
  if (!state.paid || state.amount < payment.amount) throw new BookingError("The deposit has not been paid yet.", 402);

  const next = await withInventory("", id, (inventory) => {
    const current = inventory.reservations.find((r) => r.id === id);
    if (current?.payment?.status !== "pending" || current.payment.reconciliation || current.payment.intentId !== payment.intentId) return current ?? record;
    const checkedAt = now ?? new Date();
    const stillHeld = current.status === "confirmed" && (!depositLapsed(current, checkedAt) ||
      availableTables(current, inventory.reservations, inventory.settings, id, checkedAt, current.duration).some((table) => table.id === current.tableId));
    current.payment = { ...current.payment, status: "paid", paidAt: checkedAt.toISOString() };
    delete current.payment.expiresAt;
    if (stillHeld) {
      paymentEvent(current, "Deposit paid", "System", checkedAt);
    } else {
      current.payment.reconciliation = "refund";
      current.payment.amount = state.amount;
      const wasConfirmed = current.status === "confirmed";
      if (wasConfirmed) current.status = "cancelled";
      paymentEvent(current, "Deposit arrived after the table was released", "System", checkedAt, wasConfirmed ? ["status", "payment"] : ["payment"]);
    }
    return current;
  });
  if (next.payment?.reconciliation === "refund" || (next.status === "cancelled" && next.payment?.reconciliation === "cancel")) {
    const settled = await reconcileDeposit(next, "System", now ?? new Date());
    const refundMessage = settled.payment?.status === "refunded"
      ? "You have been refunded in full. Please book again."
      : "We received your deposit. Please contact the venue about your refund.";
    throw new BookingError(`Your table was released before the deposit arrived. ${refundMessage}`, 409);
  }
  return next;
}

async function settleExpiredDeposit(record: Reservation, now: Date) {
  try {
    return await confirmPayment(record.id, now);
  } catch (error) {
    if (error instanceof BookingError && error.status === 409) return readReservation(record.id);
    return releaseUnpaid(record.id, "Deposit not completed in time", now);
  }
}

export function depositPayable(r: Reservation, now = new Date()) {
  const paymentAdapter = depositProvider();
  return !!paymentAdapter && r.status === "confirmed" && r.payment?.status === "pending" && !r.payment.reconciliation &&
    !depositLapsed(r, now) && (!r.payment.intentId || !!paymentAdapter.resume);
}

export async function resumePayment(id: string, now?: Date): Promise<{
  reservation: Reservation;
  payment?: { clientSecret: string; amount: number; currency: string; expiresAt?: string };
}> {
  async function checkPayment() {
    try {
      return await confirmPayment(id, now);
    } catch (error) {
      if (!(error instanceof BookingError && error.status === 402)) throw error;
      const record = await readReservation(id);
      if (!record) throw new BookingError("Reservation not found.", 404);
      return record;
    }
  }
  async function checkHold(record: Reservation, checkedAt: Date) {
    if (record.status === "confirmed" && depositLapsed(record, checkedAt)) {
      const settled = await settleExpiredDeposit(record, checkedAt);
      if (settled?.payment?.status === "paid" && settled.status === "confirmed") return settled;
      throw paymentExpired();
    }
    if (!depositPayable(record, checkedAt)) throw new BookingError("This deposit cannot be paid from here. Please book again or contact the venue.", 409);
    return record;
  }

  const record = await checkPayment();
  if (record.status !== "confirmed" || record.payment?.status !== "pending") return { reservation: record };
  const held = await checkHold(record, now ?? new Date());
  if (held.payment?.status !== "pending") return { reservation: held };
  if (!held.payment.intentId) {
    const { reservation, payment } = await startDeposit(held, now);
    return { reservation, ...(payment ? { payment: { clientSecret: payment.clientSecret, amount: payment.amount, currency: payment.currency, expiresAt: payment.expiresAt } } : {}) };
  }
  const resumed = await depositProvider()?.resume?.(held.payment.intentId).catch(() => null);
  const current = await readReservation(id);
  if (!current) throw new BookingError("Reservation not found.", 404);
  if (current.status !== "confirmed" || current.payment?.status !== "pending") return { reservation: current };
  const latest = await checkHold(current, now ?? new Date());
  if (latest.payment?.status !== "pending") return { reservation: latest };
  if (latest.payment.intentId !== held.payment.intentId)
    throw new BookingError("This deposit has changed. Please reopen the payment form.", 409);
  if (!resumed) throw new BookingError("We could not reopen your payment. Please try again.", 503);
  const { amount, currency, expiresAt } = latest.payment;
  return { reservation: latest, payment: { clientSecret: resumed.clientSecret, amount, currency, expiresAt } };
}

function legacyVoidUnverified(record: Reservation) {
  return record.payment?.status === "void" && !!record.payment.intentId &&
    !record.history.some((event) => event.action === "Deposit cancelled by provider");
}

export async function settleDeposit(id: string, now = new Date()): Promise<Reservation | null> {
  const record = await withInventory("", id, (inventory) => {
    const current = inventory.reservations.find((r) => r.id === id);
    if (!current) return null;
    if (legacyVoidUnverified(current) && current.payment) {
      current.payment.status = "pending";
      current.payment.reconciliation = "cancel";
      delete current.payment.settledAt;
      paymentEvent(current, "Verifying legacy deposit cancellation", "System", now);
      return current;
    }
    const cancelled = current.history.findLast((entry) => entry.fields?.includes("status") && entry.state?.status === "cancelled");
    const action = planDepositSettlement(current, cancelled?.actor === "Guest", cancelled ? new Date(cancelled.at) : now);
    if (action) paymentEvent(current, action, "System", now);
    return current;
  });
  return record ? reconcileDeposit(record, "System", now) : null;
}

export async function refundDepositNow(id: string, actor: string, now = new Date()) {
  const record = await withInventory("", id, (inventory) => {
    const current = inventory.reservations.find((r) => r.id === id);
    const payment = current?.payment;
    if (!current || !payment) throw new BookingError("This reservation has no deposit.", 404);
    if (payment.status === "refunded") return current;
    if (payment.checkDeposit || (payment.status !== "paid" && payment.status !== "forfeited"))
      throw new BookingError("This deposit cannot be refunded.", 409);
    if (!payment.reconciliation) {
      payment.reconciliation = "refund";
      paymentEvent(current, "Deposit refund requested", actor, now);
    }
    return current;
  });
  const next = await reconcileDeposit(record, actor, now);
  if (next.payment?.status !== "refunded") throw new BookingError("The refund is still unconfirmed. Retry or check with the payment provider.", 502);
  return next;
}

export function checkDepositAvailable() {
  return !!pointOfSaleAdapter && !suppressOutboundIntegrations();
}

export async function recordCheckDeposit(id: string, checkId: string, actor: string, now = new Date()) {
  const adapter = pointOfSaleAdapter;
  if (!adapter || !checkDepositAvailable()) throw new BookingError("Point-of-sale deposit credit is unavailable.", 503);
  const { record, payment, check } = await withInventory("", id, (inventory) => {
    const current = inventory.reservations.find((r) => r.id === id);
    if (!current) throw new BookingError("Reservation not found.", 404);
    const payment = current.payment;
    if (!payment || payment.reconciliation || !["paid", "applied"].includes(payment.status) || !["seated", "completed"].includes(current.status))
      throw new BookingError("Check credit requires a paid deposit and a seated or completed visit.", 409);
    if (payment.checkDeposit?.checkId === checkId) return { record: current, payment, check: payment.checkDeposit };
    if (payment.checkDeposit) throw new BookingError("This deposit is already linked to another check.", 409);
    payment.checkDeposit = { checkId, status: "pending", idempotencyKey: `openres/check-deposit/${id}/${randomUUID()}` };
    paymentEvent(current, "Check deposit requested", actor, now);
    return { record: current, payment, check: payment.checkDeposit };
  });
  if (check.status === "recorded") return record;
  const idempotencyKey = check.idempotencyKey ?? `openres/check-deposit/${id}`;
  const matchesAttempt = (saved: Payment["checkDeposit"]) => saved?.checkId === checkId && saved.idempotencyKey === check.idempotencyKey;
  let outcome: Awaited<ReturnType<typeof adapter.recordDeposit>>;
  try {
    outcome = await adapter.recordDeposit({ reservationId: id, checkId, amount: payment.amount, currency: payment.currency, idempotencyKey });
  } catch {
    const current = await readReservation(id);
    const saved = current?.payment?.checkDeposit;
    if (current && saved?.status === "recorded" && matchesAttempt(saved)) return current;
    throw new BookingError("Check credit is still unconfirmed. Retry with the same check reference.", 502);
  }
  const current = await withInventory("", id, (inventory) => {
    const current = inventory.reservations.find((r) => r.id === id);
    const payment = current?.payment;
    const saved = payment?.checkDeposit;
    if (current && payment && saved?.status === "pending" && matchesAttempt(saved)) {
      if (outcome === "recorded") {
        saved.status = "recorded";
        paymentEvent(current, "Deposit recorded on check", actor, now);
      } else if (outcome === "not_recorded") {
        delete payment.checkDeposit;
        paymentEvent(current, "Point of sale rejected check credit", actor, now);
      }
    }
    return current;
  });
  const saved = current?.payment?.checkDeposit;
  if (current && saved?.status === "recorded" && matchesAttempt(saved)) return current;
  if (outcome === "not_recorded") throw new BookingError("The point of sale wrote no credit. Check the reference and try again.", 422);
  throw new BookingError("Check credit is still unconfirmed. Refresh the desk for the latest status.", 502);
}

const depositsChecked = new Map<string, number>();
export async function settleLapsedDeposits(date: string, now = new Date(), force = false) {
  if (!depositProvider()) return;
  if (!force) {
    if (now.getTime() - (depositsChecked.get(date) || 0) < 60000) return;
    if (depositsChecked.size > 64) depositsChecked.clear();
    depositsChecked.set(date, now.getTime());
  }
  const records = await readReservations(date);
  for (const record of records) {
    const payment = record.payment;
    try {
      if (record.status === "confirmed" && depositLapsed(record, now)) await settleExpiredDeposit(record, now);
      else if (payment?.reconciliation || legacyVoidUnverified(record) ||
        (FINAL_STATUSES.includes(record.status) && (payment?.status === "paid" || (record.status === "cancelled" && payment?.status === "pending"))))
        await settleDeposit(record.id, now);
    } catch (error) {
      console.error("[openres] deposit reconciliation failed", error instanceof Error ? error.name : "UnknownError");
    }
  }
}

export type SupporterContact = { name: string; email: string; team: string; askedAt: string; lastBooked: string; visits: number };
/**
 * The guests a venue may email about a team: those whose most recent booking with that team
 * carries their consent. A later booking for the same team without it, or a withdrawal, takes
 * them off; so does retention or erasure, which removes the address itself.
 */
export function supporterContacts(records: Reservation[]): SupporterContact[] {
  const latest = new Map<string, Reservation>();
  const visits = new Map<string, number>();
  for (const r of records) {
    const team = supportedTeam(r.match);
    if (!team || !r.email || r.anonymizedAt) continue;
    const key = JSON.stringify([r.email.trim().toLowerCase(), team]);
    if (r.status === "completed") visits.set(key, (visits.get(key) || 0) + 1);
    const seen = latest.get(key);
    if (!seen || newerBooking(r, seen)) latest.set(key, r);
  }
  return [...latest.entries()]
    .filter(([, r]) => r.teamUpdates)
    .map(([key, r]) => ({ name: r.name, email: r.email.trim().toLowerCase(), team: r.teamUpdates!.team, askedAt: r.teamUpdates!.at, lastBooked: r.date, visits: visits.get(key) || 0 }))
    .sort((a, b) => a.team.localeCompare(b.team) || a.name.localeCompare(b.name));
}
/** Per team: how many distinct guests have booked with it, and how many of them may be emailed. */
export function supporterTeams(records: Reservation[]) {
  const guests = new Map<string, Set<string>>();
  for (const r of records) {
    const team = supportedTeam(r.match);
    if (!team || r.anonymizedAt) continue;
    const contact = visitorContact(r);
    guests.set(team, (guests.get(team) || new Set()).add(contact ? `${contact.kind}:${contact.value}` : r.id));
  }
  const contactable = new Map<string, number>();
  for (const c of supporterContacts(records)) contactable.set(c.team, (contactable.get(c.team) || 0) + 1);
  return [...guests.entries()]
    .map(([team, set]) => ({ team, guests: set.size, contactable: contactable.get(team) || 0 }))
    .sort((a, b) => b.guests - a.guests || a.team.localeCompare(b.team));
}
