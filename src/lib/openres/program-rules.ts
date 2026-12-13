import "server-only";
import { createHmac } from "node:crypto";
import { venue } from "@/config/venue";
import { fixtures } from "@/config/fixtures";
import { addDays, BookingError, fixtureSchema, minutes, supportedTeam, venueNow, type BookingFixture, type MatchPreference } from "./model";
import { activeHold, type Choice, type Hold, type ProgramState } from "./program-state";
import { teamTag } from "./supporter-profile";
import { localMode } from "./store";

export const digits = (phone: string) => phone.replace(/\D/g, "");
export const address = (email: string) => email.trim().toLowerCase();
export const mobile = (phone: string) => /^\d{10,15}$/.test(digits(phone));
export function fingerprint(purpose: string, value: string) {
  const secret = localMode() ? "openres-synthetic-demo" : process.env.OPENRES_TOKEN_SECRET;
  if (!secret || (!localMode() && secret.length < 32)) throw new BookingError("Configure a token secret.", 503);
  return createHmac("sha256", secret).update(JSON.stringify([venue.id, purpose, value])).digest("hex");
}
export function requireProgram() {
  if (!venue.program.enabled) throw new BookingError("Supporter program unavailable.", 404);
}
export function choiceTag(match: MatchPreference) {
  const name = supportedTeam(match);
  if (!name || match.kind !== "fixture" || !venue.supporters) return null;
  return teamTag(name, match.fixture.competition, venue.supporters);
}
export function withinWindow(date: string, today: string) {
  return date >= today && date < addDays(today, venue.program.windowDays);
}

export function programFixtures(today: string, holds: Hold[]): BookingFixture[] {
  const sample = (date: string, time: string) => ({
    id: `demo-${date}-${time}`, date, time, home: "North team", away: "South team", competition: "Demo fixture",
  });
  const catalog = localMode() && !fixtures.length
    ? [sample(today, "18:00"), sample(addDays(today, 1), "18:00"), sample(addDays(today, 4), "20:00")]
    : fixtures;
  return catalog.map(f => fixtureSchema.parse(f)).filter(f => withinWindow(f.date, today))
    .map(f => ({ ...f, opensOn: activeHold(holds, f, today)?.opensOn }));
}

export function fixtureFor(id: string, today: string, holds: Hold[]) {
  const matches = programFixtures(today, holds).filter(f => f.id === id);
  if (matches.length !== 1) throw new BookingError("Refresh the fixture list and choose again.", 409);
  return matches[0];
}

export function offeredChoice(choice: Choice, party: number, state: ProgramState, now: Date) {
  const clock = venueNow(now);
  const f = fixtureFor(choice.fixture.id, clock.date, state.holds);
  if (f.date !== choice.fixture.date || f.time !== choice.fixture.time || f.home !== choice.fixture.home ||
      f.away !== choice.fixture.away || f.competition !== choice.fixture.competition ||
      (f.bookingMode && f.bookingMode !== "reserve") || party > venue.program.maxParty ||
      (f.date === clock.date && minutes(f.time) <= clock.minutes)) {
    throw new BookingError("This match is unavailable. Refresh the fixture list.", 409);
  }
  return { ...choice, fixture: f };
}

// A direct dining URL or a different fixture must not bypass a held service.
export function protectedSlot(holds: Hold[], today: string, date: string, time: string, duration: number) {
  const start = minutes(time);
  return holds.some(h => h.date === date && h.opensOn > today && start < minutes(h.time) + duration && start + duration > minutes(h.time));
}

export function validateProgramBooking(state: ProgramState, booking: {
  date: string; time: string; partySize: number; match: MatchPreference; phone: string;
}, duration: number, now: Date) {
  if (!venue.program.enabled) return;
  if (venue.program.checkoutUrl) throw new BookingError("Use the venue's booking provider.", 409);
  if (booking.partySize > venue.program.maxParty) throw new BookingError("Please contact the venue for a larger party.");
  const today = venueNow(now).date;
  if (protectedSlot(state.holds, today, booking.date, booking.time, duration)) throw new BookingError("This time is reserved for supporter requests.", 409);
  if (booking.match.kind !== "fixture") return;
  const choice = offeredChoice(booking.match, booking.partySize, state, now);
  if (choice.fixture.opensOn) throw new BookingError("This fixture is reserved for supporter requests.", 409);
  if (venue.program.requireMobile && !mobile(booking.phone)) throw new BookingError("Enter your mobile number.");
}

export function suppressionKeys(contact: { email?: string; phone?: string }, source: { visit?: string; profile?: string; intent?: string } = {}) {
  return Object.entries({ ...source, email: address(contact.email || ""), phone: digits(contact.phone || "") })
    .flatMap(([key, value]) => value ? [fingerprint("erased-" + key, value)] : []);
}
export function suppressed(state: ProgramState, contact: { email?: string; phone?: string }, source?: { visit?: string; profile?: string; intent?: string }) {
  return suppressionKeys(contact, source).some(key => state.suppressed.includes(key));
}
