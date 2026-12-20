import "server-only";
import { Resend } from "resend";
import { venue } from "@/config/venue";
import { addDays, BookingError, venueNow } from "./model";
import { buildBook } from "./program-book";
import { tokenFor } from "./program-members";
import { choiceTag, fingerprint } from "./program-rules";
import type { Challenge } from "./program-state";
import { localMode, withProgram, type Inventory } from "./store";

type Mail = { to: string; subject: string; text: string };
type Deliver = (message: Mail, key: string) => Promise<boolean>;
function base() {
  const url = process.env.OPENRES_BASE_URL;
  return url && URL.canParse(url) && new URL(url).protocol === "https:" ? new URL(url).origin : "";
}
export function deliveryConfigured() {
  return !!(!localMode() && base() && process.env.RESEND_API_KEY && process.env.OPENRES_EMAIL_FROM &&
    process.env.OPENRES_STANDING_MAIL === "1" && venue.program.enrollment);
}
const deliver: Deliver = async (message, key) => {
  if (localMode() || !base() || !process.env.RESEND_API_KEY || !process.env.OPENRES_EMAIL_FROM) return false;
  try {
    const result = await new Resend(process.env.RESEND_API_KEY).emails.send({
      ...message, from: process.env.OPENRES_EMAIL_FROM, replyTo: venue.contactEmail,
    }, { idempotencyKey: "openres/supporter/" + key });
    return !result.error;
  } catch { return false; }
};
function link(action: "confirm" | "leave" | "stop", id: string) {
  return base() + "/supporters#" + action + "." + tokenFor(action, id);
}
export async function sendChallenge(c?: Challenge) {
  if (!c) return;
  const active = await withProgram(({ program }) => program.challenges.some(challenge =>
    challenge.id === c.id && challenge.expires > Date.now()), false);
  if (!active) return;
  const summary = c.kind === "join"
    ? "Join the supporter program for " + c.tag + (c.standingEmails ? " and receive standing emails." : ".")
    : "Request a table for " + c.partySize + " on " + c.match.fixture.date + ". This does not reserve a table.";
  await deliver({ to: c.email, subject: venue.name + " supporter verification",
    text: summary + "\n\nConfirm within 30 minutes\n" + link("confirm", c.id) + "\n\nIf you did not ask for this, ignore this email." }, c.id);
}
export async function sendBookingChallenge(id: string) {
  if (!venue.program.enabled || !venue.program.enrollment) return;
  const c = await withProgram(({program}) => program.challenges.find(c => c.key === "booking:" + id), false);
  await sendChallenge(c);
}

export async function sendAccountLink(link: { email: string; code: string; digest: string } | undefined) {
  if (!link || localMode()) return;
  const active = await withProgram(({ program }) => program.access?.some(entry =>
    entry.kind === "link" && entry.digest === link.digest && entry.expires > Date.now()), false);
  if (!active) return;
  await deliver({
    to: link.email, subject: venue.name + " supporter sign-in",
    text: "Use this link once within 15 minutes and enter your mobile number to see your standing.\n\n" +
      base() + "/supporters/account#access." + link.code + "\n\nIf you did not request this email, ignore it.",
  }, link.digest);
}

const dailyCap = 100;
function candidates(inventory: Inventory, day: string, now: number) {
  const state = inventory.program;
  const book = buildBook(inventory, day);
  const busy = state.sends.filter(s => s.sent || s.claimedAt > now - 15 * 60000);
  const used = new Set(busy.filter(s => s.day === day).map(s => s.memberId));
  const picked = new Set(state.members.filter(m => used.has(m.id)).map(m => m.email));
  const ranked = [];
  for (const member of state.members) {
    if (!member.standingEmails || picked.has(member.email)) continue;
    const team = book.standing(member);
    if (!team?.attended) continue;
    const records = book.groups.get(book.groupId(member))?.records ?? [];
    const last = records.filter(r => book.identity(r) === book.identity(member) && r.status === "completed" &&
      r.date < day && choiceTag(r.match) === member.tag).map(r => r.date).sort().at(-1);
    const recent = last && last >= addDays(day, -7);
    const key = recent ? "match-" + last : day.endsWith("-01") ? "month-" + day.slice(0, 7) : "";
    if (!key) continue;
    ranked.push({ member, team, key, recent: recent ? last! : "" });
  }
  const due = [];
  // A person can join several clubs. Send only their newest follow-up or leading monthly club.
  ranked.sort((a,b) => b.recent.localeCompare(a.recent) || b.team.attended - a.team.attended);
  for (const { member, team, key } of ranked) {
    if (used.size >= dailyCap) break;
    if (picked.has(member.email)) continue;
    picked.add(member.email);
    if (busy.some(s => s.memberId === member.id && s.key === key)) continue;
    const text = [team.tag + " · Level " + team.level, team.attended + (team.attended === 1 ? " match" : " matches") + " this season.",
      team.toNext === null ? "You reached the highest level." : team.toNext + " more to the next level.",
      ...(team.level > 0 ? ["You can request early access for eligible fixtures. Staff confirm tables separately."] : []),
      "", "Stop standing emails", link("stop", member.id), "", "Leave this club’s program", link("leave", member.id)].join("\n");
    due.push({ memberId: member.id, key, message: { to: member.email, subject: venue.name + " · " + team.tag, text } });
    used.add(member.id);
  }
  return due;
}

export async function standingMail(send: boolean, actor: string, now = new Date(), provider: Deliver = deliver) {
  const day = venueNow(now).date, claimedAt = now.getTime();
  if (send && provider === deliver && !deliveryConfigured()) throw new BookingError("Standing delivery is unavailable.", 409);
  const batch = await withProgram(inventory => {
    const state = inventory.program;
    if (send && !state.mailing) throw new BookingError("Standing mail is paused.", 409);
    const due = candidates(inventory, day, claimedAt);
    if (send) for (const { memberId, key } of due) {
      state.sends = state.sends.filter(s => s.memberId !== memberId || s.key !== key);
      state.sends.push({ memberId, key, day, claimedAt, sent: false });
    }
    inventory.audit.push({ actor, action: send ? "standing_send" : "standing_preview", scope: "records=" + due.length });
    return due;
  });
  let sent = 0;
  if (send) for (const { memberId, key, message } of batch) {
    const current = await withProgram(inventory => {
      const state = inventory.program;
      const member = state.members.find(m => m.id === memberId);
      if (!state.mailing || !member?.standingEmails || member.email !== message.to) return false;
      const claim = state.sends.find(s => s.memberId === memberId && s.key === key && s.claimedAt === claimedAt && !s.sent);
      if (!claim) return false;
      const copy = { ...inventory, program: { ...state, sends: state.sends.filter(s => s !== claim) } };
      return candidates(copy, day, claimedAt).some(c => c.memberId === memberId && c.key === key && c.message.text === message.text);
    });
    const ok = current && await provider(message, fingerprint("standing-mail", memberId + "/" + key)).catch(() => false);
    await withProgram(({ program }) => {
      const claim = program.sends.find(s => s.memberId === memberId && s.key === key && s.claimedAt === claimedAt);
      if (claim && ok) claim.sent = true;
      else if (claim) program.sends = program.sends.filter(s => s !== claim);
    }, false);
    if (ok) sent++;
  }
  return { due: batch.length, sent, failed: send ? batch.length - sent : 0 };
}
