import "server-only";
import { randomUUID } from "node:crypto";
import { paymentAdapter } from "@/config/payments";
import { venue } from "@/config/venue";
import {
  availableTables, BookingError, depositDue, depositLapsed, directEnabled, liveOffer, minutes, validateSlot, venueNow,
  type BookingFixture, type Reservation,
} from "./model";
import { accountContext, invalidAccount, sharedHostContact, type AccountProof } from "./program-access";
import { buildBook } from "./program-book";
import { address, choiceTag, digits, fixtureFor, offeredChoice, protectedSlot } from "./program-rules";
import { activeHold, type Choice, type EarlyOffer, type Member } from "./program-state";
import type { Inventory } from "./store";
import { wallTimeToISO } from "./time";

const unavailable = () => new BookingError("This offer is unavailable. Refresh your account or ask the venue for a table.", 409);
const samePerson = (row: Pick<Reservation, "email" | "phone">, member: Member) =>
  address(row.email) === address(member.email) && digits(row.phone) === digits(member.phone);
const sameMatch = (f: BookingFixture, other: BookingFixture) => f.id === other.id && f.date === other.date;
const current = (offer: EarlyOffer, now: Date) => liveOffer({ status: "waitlisted", offer }, now);

function deposit(inventory: Inventory, match: Choice, partySize: number) {
  const amount = depositDue({ match, partySize }, inventory.settings);
  if (!amount) return null;
  if (!paymentAdapter) throw unavailable();
  return { amount, currency: paymentAdapter.currency, refundHours: inventory.settings.deposit.refundHours };
}

function qualify(inv: Inventory, book: ReturnType<typeof buildBook>, member: Member, match: Choice, partySize: number, now: Date) {
  if (!directEnabled() || !inv.settings.enabled || choiceTag(match) !== member.tag || sharedHostContact(inv, member)) throw unavailable();
  const { fixture } = offeredChoice(match, partySize, inv.program, now);
  const today = venueNow(now).date;
  const hold = activeHold(inv.program.holds, fixture, today);
  const standing = book.standing(member);
  if (!hold || hold.time !== fixture.time || !standing || standing.level < hold.minLevel ||
      protectedSlot(inv.program.holds.filter(h => h !== hold), today, fixture.date, fixture.time, inv.settings.duration))
    throw unavailable();
  validateSlot(fixture, inv.settings, now);
  return hold;
}

// Only an unaccepted offer needs a separate capacity check. An accepted offer
// occupies a normal reservation, including during its bounded deposit period.
export function offeredTables(inv: Inventory, input: Pick<Reservation, "date" | "time">, duration: number, now: Date, except?: string) {
  const start = minutes(input.time);
  const blocked = new Set<string>();
  if (directEnabled()) for (const offer of inv.program.earlyOffers ?? []) {
    const f = offer.match.fixture;
    if (offer.id !== except && !offer.reservationId && current(offer, now) && f.date === input.date &&
        start < minutes(f.time) + offer.duration && start + duration > minutes(f.time)) blocked.add(offer.tableId);
  }
  return blocked;
}

function freeTables(inv: Inventory, match: Choice, partySize: number, now: Date, except?: EarlyOffer) {
  const { date, time } = match.fixture;
  const blocked = offeredTables(inv, match.fixture, inv.settings.duration, now, except?.id);
  return availableTables({ date, time, partySize, area: "any" }, inv.reservations, inv.settings, except?.reservationId, now)
    .filter(t => !blocked.has(t.id));
}

/** Run under the same inventory lock as a capacity decision, with full history. */
export function refreshOffers(inv: Inventory, now: Date) {
  const saved = inv.program.earlyOffers;
  const pending = inv.reservations.filter(r => r.payment?.earlyAccess && r.payment.status === "pending");
  if (!saved?.length && !pending.length) return;
  const book = buildBook(inv, venueNow(now).date);
  const retained = (saved ?? []).filter(offer => {
    if (!current(offer, now)) return false;
    const member = inv.program.members.find(m => m.id === offer.memberId);
    if (!member) return false;
    const row = offer.reservationId && inv.reservations.find(r => r.id === offer.reservationId);
    if (offer.reservationId && (!row || !samePerson(row, member) || row.status !== "confirmed")) return false;
    // A short retry receipt has no claim on additional inventory.
    if (row && (!row.payment || row.payment.status === "paid")) return true;
    if (row && (row.payment?.status !== "pending" || depositLapsed(row, now) || row.match.kind !== "fixture" ||
        row.match.side !== offer.match.side || !sameMatch(row.match.fixture, offer.match.fixture) ||
        choiceTag(row.match) !== member.tag || row.duration !== offer.duration ||
        row.tableId !== offer.tableId || row.partySize !== offer.partySize ||
        row.date !== offer.match.fixture.date || row.time !== offer.match.fixture.time)) return false;
    try {
      const hold = qualify(inv, book, member, offer.match, offer.partySize, now);
      const due = deposit(inv, offer.match, offer.partySize);
      return hold.opensOn === offer.opensOn && hold.minLevel === offer.minLevel && inv.settings.duration === offer.duration &&
        due?.amount === offer.deposit?.amount && due?.currency === offer.deposit?.currency && due?.refundHours === offer.deposit?.refundHours &&
        freeTables(inv, offer.match, offer.partySize, now, offer).some(t => t.id === offer.tableId);
    } catch (error) {
      if (error instanceof BookingError) return false;
      throw error;
    }
  });
  inv.program.earlyOffers = retained;
  for (const row of pending) {
    if (depositLapsed(row, now) || retained.some(offer => offer.reservationId === row.id)) continue;
    expireEarlyDeposit(row, now);
  }
}

export function expireEarlyDeposit(row: Reservation, now: Date) {
  if (!row.payment?.earlyAccess || row.payment.status !== "pending" || depositLapsed(row, now)) return;
  row.updatedAt = row.payment.expiresAt = now.toISOString();
  row.version++;
  row.history.push({ actor: "System", at: row.updatedAt, version: row.version, action: "Early offer released", fields: ["payment"] });
}

export function hasBooking(inv: Inventory, member: Member, fixture: BookingFixture, now: Date) {
  return inv.reservations.some(r => !r.anonymizedAt && r.match.kind === "fixture" && sameMatch(r.match.fixture, fixture) &&
    samePerson(r, member) && !["no_show", "cancelled"].includes(r.status) && !depositLapsed(r, now));
}

/** One table per contact and match, including people enrolled in both clubs. */
export function hasClaim(inv: Inventory, member: Member, fixture: BookingFixture, except?: string) {
  const owns = (id: string) => inv.program.members.some(m => m.id === id && samePerson(m, member));
  return inv.program.requests.some(r => r.id !== except && owns(r.memberId) && sameMatch(r.match.fixture, fixture)) ||
    inv.program.earlyOffers?.some(o => o.id !== except && owns(o.memberId) && sameMatch(o.match.fixture, fixture));
}

const view = ({ id, expiresAt, partySize, deposit }: EarlyOffer) => ({ id, expiresAt, partySize, deposit });
export function holdOffer(inv: Inventory, proof: AccountProof, input: {
  tag: string; fixtureId: string; date: string; partySize: number;
}, now: Date) {
  const ctx = accountContext(inv, proof, now);
  const member = ctx?.members.find(m => m.tag === input.tag);
  if (!ctx || !member) throw invalidAccount();
  if (!directEnabled()) throw unavailable();
  refreshOffers(inv, now);
  const fixture = fixtureFor(input.fixtureId, ctx.today, inv.program.holds);
  const sides = (["home", "away"] as const).filter(side => choiceTag({ kind: "fixture", fixture, side }) === member.tag);
  if (fixture.date !== input.date || sides.length !== 1) throw unavailable();
  const match: Choice = { kind: "fixture", fixture, side: sides[0] };
  const hold = qualify(inv, ctx.book, member, match, input.partySize, now);
  const offers = inv.program.earlyOffers ??= [];
  const existing = offers.find(o => o.memberId === member.id && sameMatch(o.match.fixture, fixture));
  if (existing) {
    if (existing.partySize !== input.partySize) throw new BookingError("Release the existing offer before changing party size.", 409);
    return view(existing);
  }
  if (hasBooking(inv, member, fixture, now) || hasClaim(inv, member, fixture)) throw unavailable();
  const table = freeTables(inv, match, input.partySize, now)[0];
  if (!table) throw unavailable();
  const release = Date.parse(wallTimeToISO(hold.opensOn, "00:00", venue.timeZone));
  const expires = Math.min(release, now.getTime() + (inv.settings.offerMinutes ?? 15) * 60_000);
  const offer: EarlyOffer = {
    id: randomUUID(), memberId: member.id, match, partySize: input.partySize, duration: inv.settings.duration,
    tableId: table.id, offeredAt: now.toISOString(), expiresAt: new Date(expires).toISOString(),
    minLevel: hold.minLevel, opensOn: hold.opensOn, deposit: deposit(inv, match, input.partySize),
  };
  offers.push(offer);
  inv.audit.push({ actor: "Guest", action: "supporter_offer_held", scope: "records=1" });
  return view(offer);
}

export function ownedOffer(inv: Inventory, proof: AccountProof, id: string, now: Date) {
  const ctx = accountContext(inv, proof, now);
  if (!ctx) throw invalidAccount();
  const offer = inv.program.earlyOffers?.find(o => o.id === id);
  const member = ctx.members.find(m => m.id === offer?.memberId);
  if (!offer || !member) throw unavailable();
  const reservation = inv.reservations.find(row => row.id === offer.reservationId);
  if (reservation && !samePerson(reservation, member)) throw unavailable();
  return { offer, member, reservation };
}

export function releaseOffer(inv: Inventory, proof: AccountProof, id: string, now: Date) {
  const { offer, reservation } = ownedOffer(inv, proof, id, now);
  if (reservation) {
    if (!reservation.payment?.earlyAccess || reservation.payment.status !== "pending") throw unavailable();
    expireEarlyDeposit(reservation, now);
  }
  inv.program.earlyOffers = inv.program.earlyOffers!.filter(o => o !== offer);
  inv.audit.push({ actor: "Guest", action: "supporter_offer_released", scope: "records=1" });
  return reservation?.date;
}
