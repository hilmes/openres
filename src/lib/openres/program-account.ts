import "server-only";
import { randomUUID } from "node:crypto";
import { fixtures } from "@/config/fixtures";
import { venue } from "@/config/venue";
import { addDays, BookingError, directEnabled, supportedTeam, type BookingFixture, type Reservation } from "./model";
import { accountContext, invalidAccount, type AccountContext, type AccountProof } from "./program-access";
import type { AccountFixture, SupporterAccount, SupporterClub } from "./program-account-types";
import { removeMembers } from "./program-members";
import { refreshOffers } from "./program-offers";
import { activeHold, type CorrectionRequest, type Member } from "./program-state";
import { address, choiceTag, programFixtures } from "./program-rules";
import { supporterProfile, teamTag } from "./supporter-profile";
import type { Inventory } from "./store";

function publicFixture({ id, date, time, home, away }: BookingFixture): AccountFixture {
  return { fixtureId: id, date, time, home, away };
}
const fixtureKey = (f: Pick<AccountFixture, "fixtureId" | "date">) => JSON.stringify([f.fixtureId, f.date]);
function forClub(f: BookingFixture, tag: string) {
  return !!venue.supporters && [f.home, f.away].some(name => teamTag(name, f.competition, venue.supporters!) === tag);
}
function verified(record: Reservation) {
  const choice = record.match;
  const proof = record.provenance;
  return choice.kind === "fixture" && choice.fixture.date === record.date && !!proof &&
    proof.match.sourceId === choice.fixture.id &&
    proof.match.source === (proof.environment === "live" ? "calendar_feed" : "sample_fixture") &&
    record.payment?.status !== "pending" && record.payment?.status !== "void";
}
function latestChoice({ book }: AccountContext, member: Member) {
  return book.rows.filter(r => !r.anonymizedAt && address(r.email) === address(member.email) &&
    !book.ambiguous(r) && choiceTag(r.match) === member.tag && book.source.get(r) !== "Door")
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
}
function canRequestTeam(ctx: AccountContext, choice?: Reservation) {
  return !!choice && ctx.book.source.get(choice) === "Booking" && verified(choice) &&
    ["completed", "confirmed", "seated", "arrived"].includes(choice.status);
}

function describeClub(inventory: Inventory, ctx: AccountContext, member: Member, start: string): SupporterClub {
  const { book, today } = ctx;
  const rows = book.creditRecords(member);
  const summary = supporterProfile(rows.filter(r => r.date < today), today);
  const team = book.standing(member);
  const level = team?.level ?? 0;
  const history = new Map<string, SupporterClub["matches"][number]>();
  const reviewable = new Map<string, AccountFixture>();
  for (const f of fixtures) {
    if (f.date >= start && f.date <= today && forClub(f, member.tag)) {
      const card = publicFixture(f);
      reviewable.set(fixtureKey(card), card);
    }
  }
  for (const row of rows) {
    if (!verified(row) || row.match.kind !== "fixture" || choiceTag(row.match) !== member.tag ||
        !["completed", "confirmed", "seated", "arrived"].includes(row.status)) continue;
    const card = publicFixture(row.match.fixture);
    const key = fixtureKey(card);
    if (row.date >= start && row.date <= today) reviewable.set(key, card);
    const completed = row.status === "completed";
    if (history.get(key)?.status === "completed") continue;
    history.set(key, { ...card, status: completed ? "completed" : "confirmed",
      credited: !!team && completed && row.date >= start && row.date < today });
  }
  const upcoming = programFixtures(today, inventory.program.holds).flatMap(f => {
    const hold = activeHold(inventory.program.holds, f, today);
    if (!hold || hold.time !== f.time || !forClub(f, member.tag) || (f.bookingMode && f.bookingMode !== "reserve")) return [];
    const eligible = !!team && !summary?.conflict && level >= hold.minLevel;
    return [{ ...publicFixture(f), minLevel: hold.minLevel, opensOn: hold.opensOn, eligible,
      ...(eligible && directEnabled() && inventory.settings.enabled ? { direct: { maxParty: venue.program.maxParty } } : {}) }];
  });
  const choice = latestChoice(ctx, member);
  const corrections = (inventory.program.corrections ?? []).filter(r => r.memberId === member.id)
    .map(r => ({ fixtureId: r.fixtureId, date: r.date, issue: r.issue,
      outcome: book.review.requestDecision(r.id)?.outcome ?? "pending" as const }));
  const adjustments = book.creditAdjustments(member).filter(a =>
    reviewable.has(fixtureKey(a)) ||
    corrections.some(c => c.date === a.date && c.fixtureId === a.fixtureId));
  return {
    tag: member.tag, level, attended: team?.attended ?? 0,
    toNext: team ? team.toNext : venue.supporters?.levels[0] ?? null,
    onHold: !!summary?.conflict, standingEmails: member.standingEmails, teamEmails: !!choice?.teamUpdates,
    canRequestTeam: canRequestTeam(ctx, choice), adjustments, corrections,
    matches: [...history.values()].sort((a, b) => b.date.localeCompare(a.date)),
    reviewable: [...reviewable.values()].sort((a, b) => b.date.localeCompare(a.date)),
    upcoming: upcoming.sort((a, b) => a.date.localeCompare(b.date)),
  };
}

export function supporterAccount(inventory: Inventory, ctx: AccountContext): SupporterAccount {
  const seasonStart = supporterProfile([], ctx.today)!.seasonStart;
  return { expiresAt: new Date(ctx.expires).toISOString(), through: addDays(ctx.today, -1), seasonStart,
    clubs: ctx.members.map(member => describeClub(inventory, ctx, member, seasonStart)) };
}

type AccountChange = { tag: string } & (
  | { action: "preference"; kind: "standing" | "team"; enabled: boolean }
  | { action: "leave" }
  | { action: "correction"; date: string; fixtureId: string; issue: CorrectionRequest["issue"] }
);

function setTeamEmails(inventory: Inventory, ctx: AccountContext, member: Member, enabled: boolean, at: string) {
  const latest = latestChoice(ctx, member);
  if (enabled && latest?.teamUpdates) return;
  if (enabled && !canRequestTeam(ctx, latest))
    throw new BookingError("Choose team emails on your next verified reservation.", 409);
  const belongs = (r: Pick<Reservation, "email" | "match">) =>
    address(r.email) === address(member.email) && choiceTag(r.match) === member.tag;
  // Withdraw across all older choices so an earlier request cannot resurface.
  for (const row of inventory.reservations) {
    if (!belongs(row) || (enabled ? row !== latest : !row.teamUpdates)) continue;
    if (enabled) row.teamUpdates = { team: supportedTeam(row.match)!, at };
    else delete row.teamUpdates;
    row.version++;
    row.updatedAt = at;
    row.history.push({ actor: "Guest", action: enabled ? "Requested team emails" : "Stopped team emails", at, fields: ["teamUpdates"] });
  }
  if (!enabled) for (const intent of inventory.program.host.intents) if (belongs(intent)) intent.teamUpdates = false;
}

export function changeAccount(inventory: Inventory, proof: AccountProof, change: AccountChange, now: Date) {
  const ctx = accountContext(inventory, proof, now);
  const member = ctx?.members.find(m => m.tag === change.tag);
  if (!ctx || !member) throw invalidAccount();
  const { program, audit } = inventory;
  if (change.action === "leave") {
    removeMembers(program, new Set([member.id]));
    refreshOffers(inventory, now);
    audit.push({ actor: "Guest", action: "supporter_leave", scope: "records=1" });
    return null;
  }
  if (change.action === "preference") {
    if (change.kind === "standing") {
      member.standingEmails = change.enabled;
      program.challenges = program.challenges.filter(c => c.kind !== "join" || c.email !== member.email || c.tag !== member.tag);
    } else setTeamEmails(inventory, ctx, member, change.enabled, now.toISOString());
    audit.push({ actor: "Guest", action: "supporter_" + change.kind + "_preference", scope: change.enabled ? "enabled" : "disabled" });
  } else {
    const { date, fixtureId, issue } = change;
    const club = supporterAccount(inventory, ctx).clubs.find(c => c.tag === member.tag)!;
    if (!club.reviewable.some(f => f.date === date && f.fixtureId === fixtureId))
      throw new BookingError("Choose a match from the current season.", 409);
    const requests = program.corrections ??= [];
    if (!requests.some(r => r.memberId === member.id && r.date === date && r.fixtureId === fixtureId)) {
      requests.push({ id: randomUUID(), memberId: member.id, date, fixtureId, issue, createdAt: now.toISOString() });
      audit.push({ actor: "Guest", action: "supporter_correction_requested", scope: "records=1" });
    }
  }
  return supporterAccount(inventory, accountContext(inventory, proof, now)!);
}
