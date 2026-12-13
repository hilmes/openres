import "server-only";
import { addDays, BookingError, FINAL_STATUSES, venueNow, type Reservation } from "./model";
import { buildBook } from "./program-book";
import { removeMembers } from "./program-members";
import { choiceTag, suppressionKeys } from "./program-rules";
import { eraseHost, reconcile } from "./host-evidence";
import type { Inventory } from "./store";

type Redact = (record: Reservation, actor: string, now: Date) => Reservation;

export function eraseProfile(inventory: Inventory, target: string | Reservation, actor: string, now: Date, redact: Redact) {
  const state = inventory.program;
  const book = buildBook(inventory, venueNow(now).date);
  const id = typeof target === "string" ? target : book.groupId(target);
  const selected = book.groups.get(id);
  if (!selected || selected.records.some(book.ambiguous) || selected.members.some(book.ambiguous) || state.merges.some(g => g.includes(id)))
    throw new BookingError("Resolve conflicting contacts and split linked profiles before erasure.", 409);
  const belongs = (c: { email: string; phone: string }) => book.groupId(c) === id;
  const visits = state.host.visits.filter(belongs);
  const intents = state.host.intents.filter(belongs);
  if ([...selected.records, ...visits].some(r => !FINAL_STATUSES.includes(r.status)))
    throw new BookingError("This guest has a booking in progress. Cancel or complete it first.", 409);
  const keys = new Set(state.suppressed);
  for (const c of [...selected.records, ...selected.members, ...visits, ...intents])
    for (const key of suppressionKeys(c)) keys.add(key);
  for (const v of visits) for (const key of suppressionKeys({}, { visit: v.id, profile: v.profile?.id, intent: v.intentId })) keys.add(key);
  for (const i of intents) for (const key of suppressionKeys({}, { intent: i.id, visit: i.visitId })) keys.add(key);
  state.suppressed = [...keys];
  const native = new Set(selected.records.filter(r => book.source.get(r) === "Booking"));
  inventory.reservations = inventory.reservations.map(r => native.has(r) ? redact(r, actor, now) : r);
  removeMembers(state, new Set(selected.members.map(m => m.id)));
  state.checkins = state.checkins.filter(c => !belongs({ email: "", phone: c.phone }));
  state.challenges = state.challenges.filter(c => !belongs(c));
  eraseHost(state.host, intents.map(i => i.id), visits.map(v => v.id));
  const erased = native.size + visits.length + intents.length + selected.members.length + selected.records.filter(r => book.source.get(r) === "Door").length;
  inventory.audit.push({ actor, action: "guest_erasure", scope: "records=" + erased });
  return { erased };
}

export function expireProgram(inventory: Inventory, actor: string, now: Date) {
  const { program: state, settings } = inventory;
  const today = venueNow(now).date;
  const cutoff = settings.retentionDays ? addDays(today, -settings.retentionDays) : null;
  const lifetime = addDays(today, -30);
  const evidence = reconcile(state.host, today, choiceTag);
  const visits = state.host.visits.filter(v => cutoff && v.date < cutoff && FINAL_STATUSES.includes(v.status));
  const removed = new Set(visits.map(v => v.id));
  const intents = state.host.intents.filter(i => removed.has(evidence.linked[i.id]) ||
    (!evidence.linked[i.id] && (i.match.fixture.date < lifetime || (cutoff && i.match.fixture.date < cutoff))));
  for (const v of visits) state.suppressed.push(...suppressionKeys({}, { visit: v.id }));
  for (const i of intents) state.suppressed.push(...suppressionKeys({}, { intent: i.id }));
  state.suppressed = [...new Set(state.suppressed)];
  eraseHost(state.host, intents.map(i => i.id), [...removed]);
  const before = state.checkins.length + state.challenges.length + state.requests.length;
  state.checkins = state.checkins.filter(c => !cutoff || c.match.fixture.date >= cutoff);
  state.challenges = state.challenges.filter(c => c.expires > now.getTime());
  state.requests = state.requests.filter(r => r.match.fixture.date >= (cutoff ?? lifetime));
  state.holds = state.holds.filter(h => h.opensOn > today);
  state.sends = state.sends.filter(s => s.day >= lifetime);
  const count = before - state.checkins.length - state.challenges.length - state.requests.length + visits.length + intents.length;
  if (count) inventory.audit.push({ actor, action: "supporter_expiry", scope: "records=" + count });
}
