import "server-only";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { venue } from "@/config/venue";
import { BookingError, venueNow, type MatchPreference } from "./model";
import { buildBook } from "./program-book";
import { removeCreditReview } from "./program-review";
import { hasBooking, hasClaim, refreshOffers } from "./program-offers";
import { sharedHostContact } from "./program-access";
import { address, choiceTag, digits, fingerprint, mobile, offeredChoice } from "./program-rules";
import { activeHold, type Challenge, type Choice, type ProgramState, type TableRequest } from "./program-state";
import type { Inventory } from "./store";

const lifetime = 30 * 60000;
const invalid = () => new BookingError("This link has expired or was already used.", 409);
export function tokenFor(action: "confirm" | "stop" | "leave" | "team", id: string) {
  return id + "." + fingerprint("supporter-" + action, id);
}

export function teamPermission(email: string, tag: string, askedAt: string) {
  return fingerprint("team-permission", JSON.stringify([address(email), tag, askedAt]));
}

// This capability can only revoke its own team, up to the consent timestamp in the link.
function stopTeam(inventory: Inventory, id: string) {
  const list = [...inventory.reservations, ...inventory.program.host.intents];
  for (const row of list) {
    const tag = choiceTag(row.match);
    const askedAt = row.teamUpdates === true ? row.createdAt : row.teamUpdates && row.teamUpdates.at;
    if (!tag || !askedAt || teamPermission(row.email, tag, askedAt) !== id) continue;
    for (const record of inventory.reservations) {
      if (record.teamUpdates && record.teamUpdates.at <= askedAt && address(record.email) === address(row.email) &&
          choiceTag(record.match) === tag) {
        delete record.teamUpdates;
        record.version++;
        record.updatedAt = new Date().toISOString();
        record.history.push({ actor: "Guest", at: record.updatedAt, action: "Stopped team mail", fields: ["teamUpdates"] });
      }
    }
    for (const i of inventory.program.host.intents)
      if (i.createdAt <= askedAt && address(i.email) === address(row.email) && choiceTag(i.match) === tag) i.teamUpdates = false;
    break;
  }
  return { ok: true };
}

function enqueue(state: ProgramState, challenge: Challenge, now: Date) {
  state.challenges = state.challenges.filter(c => c.expires > now.getTime());
  if (state.challenges.some(c => c.key === challenge.key) ||
      state.challenges.filter(c => c.email === challenge.email).length >= 3) return;
  state.challenges.push(challenge);
  return challenge;
}
export function join(state: ProgramState, source: "booking" | "handoff", input: {
  id: string; email: string; phone: string; match: MatchPreference; join?: boolean; standingEmails?: boolean;
}, now: Date) {
  if (!venue.program.enabled || !venue.program.enrollment || !input.join) return;
  const tag = choiceTag(input.match);
  if (!tag || !mobile(input.phone)) throw new BookingError("Choose an eligible club and enter a mobile number to join.");
  return enqueue(state, {
    kind: "join", tag, source, key: source + ":" + input.id, id: randomUUID(),
    email: address(input.email), phone: digits(input.phone), expires: now.getTime() + lifetime,
    policy: venue.program.policyVersion, standingEmails: !!input.standingEmails,
  }, now);
}

export function eligible(inventory: Inventory, match: Choice, partySize: number, now: Date) {
  const today = venueNow(now).date;
  const choice = offeredChoice(match, partySize, inventory.program, now);
  const hold = activeHold(inventory.program.holds, choice.fixture, today);
  const tag = choiceTag(choice);
  const book = buildBook(inventory, today);
  return (memberId: string) => {
    const member = inventory.program.members.find(m => m.id === memberId);
    if (hold && member && tag && member.tag === tag && !sharedHostContact(inventory, member) &&
        (book.standing(member)?.level ?? 0) >= hold.minLevel) return member;
  };
}

export function requestChallenge(inventory: Inventory, input: {
  id: string; name: string; match: Choice; email: string; phone: string; partySize: number;
}, now: Date) {
  const state = inventory.program;
  const qualifies = eligible(inventory, input.match, input.partySize, now);
  const email = address(input.email), phone = digits(input.phone);
  const member = state.members.find(m => m.email === email && m.phone === phone && qualifies(m.id));
  if (!member) return;
  return enqueue(state, { id: randomUUID(), key: "request:" + input.id, kind: "request",
    email, phone, name: input.name, memberId: member.id, match: input.match, partySize: input.partySize, expires: now.getTime() + lifetime,
  }, now);
}

export function removeMembers(state: ProgramState, ids: Set<string>) {
  const removed = state.members.filter(m => ids.has(m.id));
  state.access = state.access?.filter(entry => !entry.members.some(id => ids.has(id)));
  state.earlyOffers = state.earlyOffers?.filter(entry => !ids.has(entry.memberId));
  removeCreditReview(state, (state.corrections ?? []).filter(r => ids.has(r.memberId))
    .map(r => ({ source: "Member", id: r.id })));
  state.corrections = state.corrections?.filter(r => !ids.has(r.memberId));
  state.members = state.members.filter(m => !ids.has(m.id));
  state.challenges = state.challenges.filter(c => c.kind === "request" ? !ids.has(c.memberId) :
    !removed.some(m => m.email === c.email && m.tag === c.tag));
  state.requests = state.requests.filter(r => !ids.has(r.memberId));
  state.sends = state.sends.filter(s => !ids.has(s.memberId));
}

export function redeem(inventory: Inventory, action: "confirm" | "leave" | "stop" | "team", token: string, now: Date) {
  const state = inventory.program;
  const id = token.split(".")[0];
  const expected = Buffer.from(tokenFor(action, id)), supplied = Buffer.from(token);
  if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) throw invalid();
  if (action === "team") return stopTeam(inventory, id);
  if (action !== "confirm") {
    const member = state.members.find(m => m.id === id);
    if (member) {
      if (action === "leave") {
        removeMembers(state, new Set([id]));
        refreshOffers(inventory, now);
      }
      else {
        member.standingEmails = false;
        state.challenges = state.challenges.filter(c => c.kind !== "join" || c.email !== member.email || c.tag !== member.tag);
      }
    }
    return { ok: true };
  }
  const c = state.challenges.find(c => c.id === id);
  if (!c || c.expires <= now.getTime() || !venue.program.enrollment) throw invalid();
  state.challenges = state.challenges.filter(other => other.id !== id);
  if (c.kind === "join") {
    if (c.policy !== venue.program.policyVersion) throw invalid();
    const existing = state.members.find(m => m.email === c.email && m.tag === c.tag);
    if (existing && existing.phone !== c.phone) throw invalid();
    const member = existing ?? { id: randomUUID(), email: c.email, phone: c.phone, tag: c.tag, source: c.source,
      joinedAt: now.toISOString(), standingEmails: false, policy: c.policy };
    member.standingEmails = c.standingEmails;
    member.policy = c.policy;
    if (!existing) state.members.push(member);
    state.challenges = state.challenges.filter(other => other.kind !== "join" || other.email !== c.email || other.tag !== c.tag);
    return { ok: true, kind: c.kind, leave: tokenFor("leave", member.id) };
  }
  const member = eligible(inventory, c.match, c.partySize, now)(c.memberId);
  if (!member) throw invalid();
  refreshOffers(inventory, now);
  const previous = state.requests.find(r => r.memberId === c.memberId && r.match.fixture.id === c.match.fixture.id &&
    r.match.fixture.date === c.match.fixture.date);
  if (previous?.booking || hasBooking(inventory, member, c.match.fixture, now) ||
      hasClaim(inventory, member, c.match.fixture, previous?.id)) throw invalid();
  const request: TableRequest = {
    id: previous?.id ?? randomUUID(), memberId: c.memberId, match: c.match,
    partySize: c.partySize, name: c.name, createdAt: now.toISOString(),
  };
  if (previous) Object.assign(previous, request);
  else state.requests.push(request);
  return { ok: true, kind: c.kind };
}
