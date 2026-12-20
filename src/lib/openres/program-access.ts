import "server-only";
import { randomBytes } from "node:crypto";
import type { VerifiedSupporterHost } from "@/config/supporter-host";
import { venue } from "@/config/venue";
import { BookingError, venueNow } from "./model";
import { buildBook } from "./program-book";
import { address, digits, fingerprint, mobile } from "./program-rules";
import type { AccountAccess, Member } from "./program-state";
import type { Inventory } from "./store";

export const ACCOUNT_SECONDS = 30 * 60;
export const ACCOUNT_COOKIE = "openres-supporter";
export type AccountProof = { token: string; host?: VerifiedSupporterHost | null };
export type AccountContext = {
  members: Member[];
  book: ReturnType<typeof buildBook>;
  expires: number;
  today: string;
};
type Contact = { email: string; phone: string };
const sessionDigest = (token: string) => fingerprint("account-session", token);
const linkDigest = (token: string) => fingerprint("account-link", token);
const contactKey = (c: Contact) => fingerprint("account-contact", JSON.stringify([
  address(c.email), digits(c.phone), venue.program.policyVersion,
]));
function hostKey(host?: VerifiedSupporterHost | null) {
  if (!host?.sessionId || !host.subject || !host.verifiedEmail || !mobile(host.verifiedMobile)) return;
  return fingerprint("account-host", JSON.stringify([host.subject, host.sessionId,
    address(host.verifiedEmail), digits(host.verifiedMobile)]));
}
export const invalidAccount = () => new BookingError("Sign in with a new supporter link or your verified account.", 401);

function validAccess(inventory: Inventory, now: Date) {
  const { program } = inventory;
  return program.access = (program.access ?? []).filter(a => a.expires > now.getTime());
}

export function sharedHostContact({ program }: Inventory, contact: Contact) {
  const email = address(contact.email), phone = digits(contact.phone);
  // Unmatched handoffs may have no record in the book yet.
  return [...program.host.intents, ...program.host.visits].some(row => {
    const otherEmail = address(row.email), otherPhone = digits(row.phone);
    return !!otherEmail && !!otherPhone && (otherEmail === email) !== (otherPhone === phone);
  });
}

/** Never expand an identity through a manager's merged roster, account flags, or a booking link. */
function resolveAccount(inventory: Inventory, contact: Contact, now: Date, ids?: string[]) {
  if (!venue.program.enabled || !venue.program.enrollment || !mobile(contact.phone)) return;
  const email = address(contact.email), phone = digits(contact.phone);
  const { program } = inventory;
  const members = program.members.filter(m => m.policy === venue.program.policyVersion &&
    address(m.email) === email && digits(m.phone) === phone && (!ids || ids.includes(m.id)));
  if (!email || !members.length || (ids && ids.length !== members.length) ||
      new Set(members.map(m => m.tag)).size !== members.length) return;
  const today = venueNow(now).date;
  const book = buildBook(inventory, today);
  if (book.ambiguous(contact) || sharedHostContact(inventory, contact)) return;
  return { book, members, today };
}

export function issueAccountLink(inventory: Inventory, contact: Contact, now: Date) {
  const account = resolveAccount(inventory, contact, now);
  if (!account) return;
  const key = contactKey(contact);
  const code = randomBytes(32).toString("base64url");
  const digest = linkDigest(code);
  const active = validAccess(inventory, now).filter(a => a.kind !== "link" || a.contact !== key);
  inventory.program.access = [...active, { kind: "link", digest, contact: key,
    members: account.members.map(m => m.id), expires: now.getTime() + 15 * 60_000 }];
  return { email: address(contact.email), code, digest };
}

export function revokeAccountSession(inventory: Inventory, token: string, now: Date) {
  const digest = sessionDigest(token);
  inventory.program.access = validAccess(inventory, now).filter(a => a.kind !== "session" || a.digest !== digest);
}

function startSession(inventory: Inventory, account: Omit<AccountContext, "expires">,
  now: Date, previous: string, host?: string) {
  revokeAccountSession(inventory, previous, now);
  const token = (host ? "h." : "p.") + randomBytes(32).toString("base64url");
  const expires = now.getTime() + ACCOUNT_SECONDS * 1000;
  const contact = contactKey(account.members[0]);
  const session: AccountAccess = { kind: "session", digest: sessionDigest(token), contact, expires,
    members: account.members.map(m => m.id), host };
  // A new sign-in for this contact also invalidates an unused emailed link.
  inventory.program.access = [...inventory.program.access!.filter(a => a.contact !== contact), session];
  inventory.audit.push({ actor: "Guest", action: "supporter_sign_in", scope: host ? "host" : "email" });
  return { token, context: { ...account, expires } };
}

export function redeemAccountLink(inventory: Inventory, code: string, phone: string, now: Date, previous = "") {
  const digest = linkDigest(code);
  const entries = validAccess(inventory, now);
  const link = entries.find(a => a.kind === "link" && a.digest === digest);
  if (!link) return;
  // A link gets one attempt, including a wrong mobile or a stale membership.
  inventory.program.access = entries.filter(a => a !== link);
  const member = inventory.program.members.find(m => m.id === link.members[0]);
  if (!member || digits(member.phone) !== digits(phone) || contactKey(member) !== link.contact) return;
  const account = resolveAccount(inventory, member, now, link.members);
  if (account) return startSession(inventory, account, now, previous);
}

export function signInWithHost(inventory: Inventory, host: VerifiedSupporterHost | null, now: Date, previous = "") {
  const binding = hostKey(host);
  if (!host || !binding) return;
  const account = resolveAccount(inventory, { email: host.verifiedEmail, phone: host.verifiedMobile }, now);
  if (account) return startSession(inventory, account, now, previous, binding);
}

/** Read and mutation handlers call this under the same lock as the requested action. */
export function accountContext(inventory: Inventory, proof: AccountProof, now: Date): AccountContext | undefined {
  if (!/^[hp]\.[\w-]{43}$/.test(proof.token)) return;
  const digest = sessionDigest(proof.token);
  const session = validAccess(inventory, now).find(a => a.kind === "session" && a.digest === digest);
  if (!session) return;
  const member = inventory.program.members.find(m => m.id === session.members[0]);
  if (member && session.contact === contactKey(member) &&
      (session.host ? session.host === hostKey(proof.host) : proof.token.startsWith("p."))) {
    const current = resolveAccount(inventory, member, now, session.members);
    if (current) return { ...current, expires: session.expires };
  }
  revokeAccountSession(inventory, proof.token, now);
}
