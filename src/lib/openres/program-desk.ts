import "server-only";
import { hasBooking, hasClaim, refreshOffers } from "./program-offers";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { venue } from "@/config/venue";
import { bookingSchema, BookingError, dateSchema, depositDue, minutes, timeSchema, venueNow } from "./model";
import { buildBook, report } from "./program-book";
import { choiceTag, digits, fixtureFor, mobile, programFixtures } from "./program-rules";
import { deliveryConfigured, standingMail } from "./program-mail";
import { eligible } from "./program-members";
import { eraseProfile } from "./program-privacy";
import type { ProgramDesk } from "./program-types";
import { readProgram, withProgram, type Inventory } from "./store";
import { anonymized, attestFixture, createReservation } from "./service";
import { sendReservationEmail } from "./email";

const id = z.string().uuid(), fixtureId = z.string().min(1).max(300);
const profile = { id: z.string().regex(/^[a-f0-9]{64}$/), revision: z.number().int().nonnegative() };
export const deskCommand = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("checkin"), fixtureId, side: z.enum(["home","away"]), phone: bookingSchema.shape.phone.refine(mobile) }),
  z.strictObject({ action: z.literal("reverse"), id }),
  z.strictObject({ action: z.literal("hold"), fixtureId, opensOn: z.union([dateSchema, z.literal("")]), minLevel: z.number().int().positive() }),
  z.strictObject({ action: z.literal("fulfill"), id, time: timeSchema.optional(), externalId: z.string().min(1).max(200).optional() }),
  z.strictObject({ action: z.literal("mail"), send: z.boolean() }),
  z.strictObject({ action: z.literal("mailing"), enabled: z.boolean() }),
  z.strictObject({ action: z.literal("merge"), ...profile, otherId: profile.id }),
  z.strictObject({ action: z.enum(["split","erase"]), ...profile }),
]);
type Command = z.infer<typeof deskCommand>;
const stale = () => new BookingError("This record changed or is unavailable. Refresh the desk.", 409);

export async function programDesk(actor: string, manager: boolean, now = new Date()): Promise<ProgramDesk> {
  const today = venueNow(now).date;
  return withProgram(inventory => {
    const state = inventory.program;
    const desk: ProgramDesk = {
      today, fixtures: programFixtures(today, state.holds),
      checkins: state.checkins.filter(c => c.match.fixture.date === today).map(c => ({
        id: c.id, team: choiceTag(c.match) ?? "Unmapped", phoneEnd: c.phone.slice(-4), fixtureId: c.match.fixture.id,
      })),
    };
    if (manager) {
      const book = buildBook(inventory, today);
      const people = book.people();
      const review = book.review.queue();
      if (book.review.observe()) review.revision++;
      desk.manager = {
        revision: review.revision, review, mailing: state.mailing, deliveryConfigured: deliveryConfigured(),
        holds: state.holds.filter(h => h.opensOn > today),
        people, report: report(inventory, today, book, people),
        requests: state.requests.filter(r => r.match.fixture.date >= today).map(r => ({
          id: r.id, name: r.name, team: choiceTag(r.match) ?? "Unmapped", fixtureId: r.match.fixture.id,
          partySize: r.partySize, status: r.booking ? "booked" : "pending", date: r.match.fixture.date,
        })),
      };
      inventory.audit.push({ actor, action: "supporter_roster_view", scope: "records=" + people.length });
    }
    return desk;
  }, manager);
}

async function fulfill(input: Extract<Command, {action:"fulfill"}>, actor: string, now: Date) {
  const state = await readProgram();
  const pending = state.requests.find(r => r.id === input.id);
  if (!pending || pending.booking) throw stale();
  const person = state.members.find(m => m.id === pending.memberId);
  if (!person) throw stale();
  const { fixture } = pending.match;
  const finalize = (inv: Inventory) => {
    const current = inv.program.requests.find(r => r.id === input.id);
    if (!current || current.booking || JSON.stringify(current) !== JSON.stringify(pending)) throw stale();
    const member = eligible(inv, current.match, current.partySize, now)(current.memberId);
    if (!member || member.email !== person.email || member.phone !== person.phone) throw stale();
    const external = !!venue.program.checkoutUrl;
    if (!external && (hasBooking(inv, member, fixture, now) || hasClaim(inv, member, fixture, current.id))) throw stale();
    if (external) {
      const host = inv.program.host;
      const v = host.visits.find(row => row.id === input.externalId);
      if (!v || host.visitConflicts.includes(v.id) || v.booker !== "verified" || v.nativeReservationId ||
          v.date !== fixture.date || v.phone !== member.phone || v.email !== member.email || v.partySize !== current.partySize ||
          Math.abs(minutes(fixture.time) - minutes(v.time)) > 120 || v.status !== "confirmed" ||
          inv.program.requests.some(r => r.booking?.id === v.id) || v.intentId ||
          host.intents.some(i => i.visitId === v.id)) throw stale();
      host.intents.push({ id: current.id, visitId: v.id, email: member.email, phone: member.phone,
        partySize: current.partySize, time: v.time, match: current.match, createdAt: current.createdAt, teamUpdates: false });
      if (!buildBook(inv, venueNow(now).date).result.reservations.some(r => r.id === v.id && choiceTag(r.match) === member.tag)) throw stale();
    } else if (depositDue(current, inv.settings)) {
      throw new BookingError("A deposit is required. Use the venue’s deposit workflow.", 409);
    }
    current.booking = { external, id: input.externalId ?? current.id };
    inv.audit.push({ actor, action: "supporter_fulfill", scope: "records=1" });
  };
  if (venue.program.checkoutUrl) {
    if (!input.externalId || input.time) throw stale();
    return withProgram(finalize);
  }
  if (!input.time || input.externalId || Math.abs(minutes(input.time) - minutes(fixture.time)) > 120) throw stale();
  const result = await createReservation({
    id: pending.id, match: { ...pending.match, fixture: attestFixture(fixture, now) },
    date: fixture.date, time: input.time, partySize: pending.partySize, source: "phone",
    email: person.email, name: pending.name, phone: person.phone,
  }, actor, undefined, now, finalize);
  if (result.created) await sendReservationEmail(result.reservation);
}

export async function operate(input: Command, actor: string, now = new Date()) {
  if (input.action === "mail") return standingMail(input.send, actor, now);
  if (input.action === "fulfill") {
    await fulfill(input, actor, now);
    return {};
  }
  return withProgram(inventory => {
    const state = inventory.program;
    const today = venueNow(now).date;
    if (input.action === "checkin") {
      const fixture = fixtureFor(input.fixtureId, today, state.holds);
      const match = { kind: "fixture" as const, side: input.side, fixture };
      if (fixture.date !== today || !choiceTag(match)) throw stale();
      const phone = digits(input.phone);
      const existing = state.checkins.find(c => c.match.fixture.id === fixture.id && c.match.fixture.date === today && c.phone === phone);
      if (existing && existing.match.side !== input.side) throw new BookingError("Reverse the previous check-in to change sides.", 409);
      if (existing) return {};
      state.checkins.push({ id: randomUUID(), match, phone, actor, at: now.toISOString() });
    } else if (input.action === "reverse") {
      const record = state.checkins.find(c => c.id === input.id);
      if (!record || record.match.fixture.date !== today) throw stale();
      state.checkins = state.checkins.filter(c => c.id !== input.id);
    } else if (input.action === "hold") {
      const fixture = fixtureFor(input.fixtureId, today, state.holds);
      state.holds = state.holds.filter(h => h.fixtureId !== fixture.id);
      if (input.opensOn) {
        if (!venue.program.enrollment || input.opensOn <= today || input.opensOn > fixture.date ||
            input.minLevel > (venue.supporters?.levels.length ?? 0) || (fixture.bookingMode && fixture.bookingMode !== "reserve")) throw stale();
        state.holds.push({ fixtureId: fixture.id, date: fixture.date, time: fixture.time, opensOn: input.opensOn, minLevel: input.minLevel });
      }
      refreshOffers(inventory, now);
    } else if (input.action === "mailing") {
      if (input.enabled && !deliveryConfigured()) throw new BookingError("Standing delivery is unavailable.", 409);
      state.mailing = input.enabled;
    } else {
      if (input.revision !== state.revision) throw stale();
      if (input.action === "erase") return eraseProfile(inventory, input.id, actor, now, anonymized);
      const { groups } = buildBook(inventory, today);
      if (!groups.has(input.id)) throw stale();
      const ids = [input.id];
      if (input.action === "merge") {
        if (input.otherId === input.id || !groups.has(input.otherId)) throw stale();
        ids.push(input.otherId);
      }
      const links = state.merges.filter(g => ids.includes(g[0]));
      state.merges = state.merges.filter(g => !ids.includes(g[0]));
      if (input.action === "merge") state.merges.push([...new Set([...ids, ...links.flat()])]);
      else if (!links.length) throw stale();
    }
    inventory.audit.push({ actor, action: "supporter_" + input.action, scope: "records=1" });
    return {};
  }, "revision" in input || input.action === "hold");
}
