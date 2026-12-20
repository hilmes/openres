import "server-only";
import { venue } from "@/config/venue";
import { canonicalEvidence, reconcile, type Handoff } from "./host-evidence";
import { BookingError, minutes, type Reservation } from "./model";
import { address, choiceTag, digits, fingerprint } from "./program-rules";
import type { Member, ProgramState } from "./program-state";
import type { CreditAdjustment, CreditReview, ReviewCommand, ReviewDecision, ReviewItem, ReviewReason, ReviewRef, ReviewSource } from "./program-review-types";

type Contact = { email: string; phone: string };
type RowSource = Exclude<ReviewSource, "Member">;
type Row = { record: Reservation; source: RowSource };
type Context = {
  state: ProgramState; rows: Row[]; result: ReturnType<typeof reconcile>; today: string;
  identity: (contact: Contact) => string; ambiguous: (contact: Contact) => boolean;
};
type Option = ReviewItem["options"][number] & { apply?: () => void };
type InternalItem = { item: ReviewItem; identity: string; refs: ReviewRef[]; decision?: ReviewDecision };
const hash = (scope: string, value: unknown) => fingerprint("credit-review-" + scope, canonicalEvidence(value));
const ref = (row: Row): ReviewRef => ({ source: row.source, id: row.record.id });
// Only attendance evidence can reopen a decision. A guest changing email
// preferences or a host editing a note must never remove earned credit.
function rowProof(row: Row) {
  const { time, partySize, email, phone, date, status, payment, match, provenance } = row.record;
  // Host imports refresh recordedAt even when the original match selection is unchanged.
  return { ...ref(row), time, partySize, identity: [address(email), digits(phone)], date, status,
    payment: payment?.status, match, provenance: provenance && {
      environment: provenance.environment, source: provenance.match.source,
      sourceId: provenance.match.sourceId, capturedAt: provenance.match.capturedAt,
    } };
}
const referenceKey = (r: ReviewRef) => JSON.stringify([r.source, r.id]);
const uniqueRefs = (refs: ReviewRef[]) => [...new Map(refs.map(r => [referenceKey(r), r])).values()];
const compareRefs = (a: ReviewRef, b: ReviewRef) => a.source.localeCompare(b.source) || a.id.localeCompare(b.id);
const ageDays = (date: string, today: string) => Math.max(0, Math.floor((Date.parse(today) - Date.parse(date)) / 86400000));
const validMatch = (r: Reservation) => r.match.kind === "fixture" && r.match.fixture.date === r.date &&
  r.provenance?.match.sourceId === r.match.fixture.id && r.provenance.match.source ===
  (r.provenance.environment === "live" ? "calendar_feed" : "sample_fixture");
const completed = (r: Reservation) => r.status === "completed" && r.payment?.status !== "pending" && r.payment?.status !== "void" && validMatch(r);
const fixtureKey = (r: Reservation) => r.match.kind === "fixture" ? JSON.stringify([r.date, r.match.fixture.id]) : "";
const evidenceLabel = (row: Row) => ({ ...ref(row), team: choiceTag(row.record.match), status: row.record.status });
const seasonStart = (today: string) => {
  const month = String(venue.supporters?.seasonStartMonth ?? 1).padStart(2, "0");
  return `${Number(today.slice(0, 4)) - Number(today.slice(5, 7) < month)}-${month}-01`;
};
function exactContact(a: Contact, b: Contact) {
  return !!address(a.email) && digits(a.phone).length >= 7 && address(a.email) === address(b.email) && digits(a.phone) === digits(b.phone);
}
function compatibleVisit(intent: Handoff, row: Row) {
  return row.source === "Host" && row.record.status === "completed" && exactContact(intent, row.record) &&
    intent.match.fixture.date === row.record.date && Math.abs(minutes(intent.match.fixture.time) - minutes(row.record.time)) <= 120 &&
    intent.partySize === row.record.partySize;
}

export function creditReviewProjection(ctx: Context) {
  const { state, today, identity, ambiguous } = ctx;
  const items: InternalItem[] = [];
  const baseRows = [...ctx.rows].sort((a, b) => compareRefs(ref(a), ref(b)));
  let rows = [...baseRows];
  const observations = state.creditReview?.observed ?? [];
  const policy = venue.supporters;
  const acknowledge: Option = { id: "reviewed", label: "Review without awarding credit", creditDelta: 0, outcome: "reviewed" };
  const unsafeIdentities = new Set(rows.filter(r => ambiguous(r.record)).map(r => identity(r.record)));
  for (const member of state.members) if (ambiguous(member)) unsafeIdentities.add(identity(member));
  const safe = (contact: Contact) => !!identity(contact) && !ambiguous(contact) && !unsafeIdentities.has(identity(contact));
  function add(code: ReviewReason, fixtureId: string, date: string, key: string, evidence: ReviewItem["evidence"], proofValues: unknown, options: Option[], discriminator = "") {
    const refs = uniqueRefs(evidence.map(({ source, id }) => ({ source, id }))).sort(compareRefs);
    const id = hash("case", [code, fixtureId, date, key, discriminator]);
    const proof = hash("proof", [id, refs, proofValues, options.map(({ id, creditDelta, outcome }) => [id, creditDelta, outcome]), policy]);
    const decision = state.creditReview?.decisions.find(d => d.id === id && d.proof === proof);
    const option = options.find(o => o.id === decision?.option);
    const active = option && decision;
    const item: ReviewItem = { id, proof, code, fixtureId, date, ageDays: ageDays(date, today), evidence,
      options: options.map(({ id, label, sourceRef, creditDelta, outcome }) => ({ id, label, sourceRef, creditDelta, outcome })),
      ...(active ? { decision: { option: active.option, outcome: active.outcome, at: active.at } } : {}) };
    items.push({ item, identity: key, refs, decision: active || undefined });
    if (active) option.apply?.();
  }
  function creditGroups(records: Row[]) {
    const groups = new Map<string, Row[]>();
    for (const row of records) {
      const r = row.record;
      if (!completed(r) || r.match.kind !== "fixture" || !r.match.side || r.date < seasonStart(today) || r.date > today || !identity(r)) continue;
      const key = JSON.stringify([identity(r), fixtureKey(r)]);
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    return [...groups.values()];
  }
  const choice = (r: Reservation) => r.match.kind === "fixture" ? JSON.stringify([r.match.side, choiceTag(r.match)]) : "";
  const credits = (records: Row[]) => creditGroups(records).flatMap(group => {
    const r = group[0].record, tag = choiceTag(r.match);
    if (!tag || !safe(r) || new Set(group.map(row => choice(row.record))).size !== 1 || r.match.kind !== "fixture") return [];
    const key = identity(r), { id: fixtureId, date } = r.match.fixture;
    return [{ id: hash("credit", [key, fixtureId, date, tag]), identity: key, fixtureId, date, tag, refs: group.map(ref).sort(compareRefs) }];
  });
  // A handoff establishes the chosen match, never attendance. Only a distinct,
  // verified completed host visit with the exact contact can supply that evidence.
  const hostRows = new Map(state.host.visits.map(v => [v.id, v]));
  for (const intent of state.host.intents) {
    const fixture = intent.match.fixture;
    if (fixture.date > today) continue;
    const existing = baseRows.find(r => r.source === "Host" && r.record.id === ctx.result.linked[intent.id] && r.record.match.kind === "fixture");
    if (existing) continue;
    const key = identity(intent);
    const related = ctx.result.review.filter(issue => issue.intentIds.includes(intent.id));
    const possible = baseRows.filter(row => compatibleVisit(intent, row) || related.some(issue => issue.visitIds.includes(row.record.id) && row.source === "Host"));
    const eligible = possible.filter(row => {
      const v = hostRows.get(row.record.id);
      if (!v || v.booker !== "verified" || v.nativeReservationId || state.host.visitConflicts.includes(v.id) ||
          row.record.match.kind === "fixture" || !compatibleVisit(intent, row) || !safe(intent) || !safe(row.record) ||
          fixture.date < seasonStart(today) || !choiceTag(intent.match)) return false;
      // Conflicting source IDs, competing fixtures and contact evidence require source correction.
      if ((v.intentId && v.intentId !== intent.id) || (intent.visitId && intent.visitId !== v.id) ||
          related.some(issue => issue.reason !== "ambiguous_visit")) return false;
      return !state.host.intents.some(other => other.id !== intent.id && (other.visitId === v.id || v.intentId === other.id || compatibleVisit(other, row)));
    });
    const options: Option[] = eligible.map(row => {
      const record = { ...row.record, match: intent.match, provenance: {
        system: "OpenRes" as const, environment: "live" as const, createdBy: "staff" as const, actor: "manager review",
        recordedAt: row.record.updatedAt, floorPlan: "", floorPlanRevision: "",
        match: { source: "calendar_feed" as const, sourceId: fixture.id, recordedAt: row.record.updatedAt },
      } };
      const projected = () => rows.map(r => r === row ? { ...row, record } : r);
      const delta = credits(projected()).length - credits(rows).length;
      // Do not permit a link that would create a new contradiction or remove an existing credit.
      const conflicting = creditGroups(projected()).some(g => g.some(r => r.record === record) && new Set(g.map(r => choice(r.record))).size > 1);
      const optionId = hash("option", ref(row));
      return { id: optionId, label: `Use verified completed host visit ${row.record.date} ${row.record.time} · ${optionId.slice(0, 6)}`, sourceRef: row.record.id,
        creditDelta: delta, outcome: "credited" as const, apply: conflicting || delta < 0 ? undefined : () => { rows = projected(); } };
    }).filter(option => !!option.apply);
    add("unmatched_visit", fixture.id, fixture.date, key,
      [{ source: "Host", id: intent.id, team: choiceTag(intent.match), status: "Handoff" }, ...possible.map(evidenceLabel)],
      [{ ...intent, teamUpdates: undefined }, related, possible.map(rowProof), safe(intent)], [...options, acknowledge], intent.id);
  }
  // Compare sides even when a policy maps two different sides to a single tag.
  for (const group of creditGroups(rows)) {
    const first = group[0].record;
    if (first.match.kind !== "fixture") continue;
    const key = identity(first), fixture = first.match.fixture;
    const choices = new Map(group.map(r => [choice(r.record), r]));
    if (choices.size > 1) {
      const options: Option[] = [];
      if (safe(first)) for (const [selected, row] of choices) {
        const tag = choiceTag(row.record.match);
        if (!tag) continue;
        const projected = () => rows.filter(r => !group.includes(r) || choice(r.record) === selected);
        options.push({ id: hash("side", selected), label: `Retain ${tag} attendance`, creditDelta: credits(projected()).length - credits(rows).length,
          outcome: "credited", apply: () => { rows = projected(); } });
      }
      add("opposing_squads", fixture.id, fixture.date, key, group.map(evidenceLabel), [group.map(rowProof), safe(first)],
        [...options, { ...acknowledge, outcome: "withheld" }]);
    }
    const doors = group.filter(r => r.source === "Door");
    if (doors.length > 1) add("duplicate_checkin", fixture.id, fixture.date, key, doors.map(evidenceLabel), doors.map(rowProof),
      [{ ...acknowledge, label: "Confirm the duplicate check-ins count once" }]);
  }
  for (const row of rows) {
    const r = row.record;
    if (r.match.kind !== "fixture" || r.date >= today || !["confirmed", "arrived", "seated"].includes(r.status)) continue;
    add("overdue_status", r.match.fixture.id, r.date, identity(r), [evidenceLabel(row)], rowProof(row),
      [{ ...acknowledge, label: "Review open visit without awarding credit" }], JSON.stringify(ref(row)));
  }
  const current = credits(rows);
  const currentIds = new Set(current.map(c => c.id));
  for (const prior of observations) {
    if (prior.date < seasonStart(today) || currentIds.has(prior.id)) continue;
    const sameFixture = baseRows.filter(r => identity(r.record) === prior.identity && r.record.match.kind === "fixture" &&
      r.record.match.fixture.id === prior.fixtureId && r.record.date === prior.date);
    const related = baseRows.filter(r => prior.refs.some(p => p.id === r.record.id && p.source === r.source));
    const evidence = [...new Set([...sameFixture, ...related])];
    add("lost_credit", prior.fixtureId, prior.date, prior.identity, uniqueRefs([...prior.refs, ...evidence.map(ref)]),
      [prior, evidence.map(rowProof), current.filter(c => c.identity === prior.identity && c.fixtureId === prior.fixtureId)],
      [{ ...acknowledge, label: "Confirm lost credit after correction", outcome: "withheld" }], prior.tag);
  }
  // Earlier versions did not retain credit observations. The operational audit can
  // still establish that a recorded completion was later corrected.
  for (const row of baseRows) {
    const r = row.record;
    if (row.source !== "Booking" || r.match.kind !== "fixture" || r.date < seasonStart(today) || completed(r) ||
        !r.history.some(h => h.state?.status === "completed") || observations.some(o => o.refs.some(p => p.source === row.source && p.id === r.id))) continue;
    if (current.some(c => c.identity === identity(r) && c.fixtureId === (r.match.kind === "fixture" && r.match.fixture.id) && c.date === r.date)) continue;
    add("lost_credit", r.match.fixture.id, r.date, identity(r), [evidenceLabel(row)], rowProof(row),
      [{ ...acknowledge, label: "Review corrected completion", outcome: "withheld" }], JSON.stringify(ref(row)));
  }
  for (const request of state.corrections ?? []) {
    const member = state.members.find(m => m.id === request.memberId);
    if (!member) continue;
    const key = identity(member);
    const supporting = rows.filter(r => identity(r.record) === key && r.record.date === request.date &&
      r.record.match.kind === "fixture" && r.record.match.fixture.id === request.fixtureId);
    const credited = safe(member) && venue.program.enrollment && member.policy === venue.program.policyVersion && current.some(c => c.identity === key && c.date === request.date && c.fixtureId === request.fixtureId && c.tag === member.tag);
    add("member_request", request.fixtureId, request.date, key, [{ source: "Member", id: request.id, status: request.issue }, ...supporting.map(evidenceLabel)],
      [request.id, request.issue, member.policy, venue.program.policyVersion, venue.program.enrollment, safe(member), supporting.map(rowProof)],
      [{ ...acknowledge, label: credited ? "Confirm current credit and review request" : "Review request without awarding credit", outcome: credited ? "credited" : "withheld" }], request.id);
  }
  function adjustments(member: Member): CreditAdjustment[] {
    const key = identity(member);
    if (!safe(member) || !state.members.some(m => m.id === member.id && exactContact(m, member))) return [];
    const belongs = (contact: Contact) => safe(contact) && identity(contact) === key &&
      (!address(contact.email) || address(contact.email) === address(member.email)) &&
      (!digits(contact.phone) || digits(contact.phone) === digits(member.phone));
    const ownEvidence = (r: ReviewRef) => baseRows.some(row => row.source === r.source && row.record.id === r.id && belongs(row.record)) ||
      (r.source === "Host" && state.host.intents.some(intent => intent.id === r.id && belongs(intent)));
    return items.filter(i => i.identity === key && i.decision && i.item.code !== "member_request" && i.refs.some(ownEvidence))
      .map(({ item, decision }) => ({ fixtureId: item.fixtureId, date: item.date, code: item.code,
        outcome: decision!.outcome === "credited" && !current.some(c => c.identity === key && c.fixtureId === item.fixtureId && c.date === item.date && c.tag === member.tag)
          ? "withheld" : decision!.outcome }));
  }
  const queue = (): CreditReview => {
    const ordered = items.map(i => i.item).sort((a, b) => Number(!!a.decision) - Number(!!b.decision) || b.ageDays - a.ageDays || a.id.localeCompare(b.id));
    const open = ordered.filter(i => !i.decision);
    return { revision: state.revision, unresolved: open.length, items: ordered,
      sources: (["Booking", "Host", "Door", "Member"] as const).map(source => {
        const matching = open.filter(i => i.evidence.some(e => e.source === source));
        return { source, count: matching.length, oldestDays: Math.max(0, ...matching.map(i => i.ageDays)) };
      }) };
  };
  function observe() {
    const observed = new Map(observations.filter(o => o.date >= seasonStart(today)).map(o => [o.id, o]));
    for (const observation of current) observed.set(observation.id, observation);
    const updated = [...observed.values()].sort((a,b) => a.id.localeCompare(b.id));
    if (canonicalEvidence(observations) === canonicalEvidence(updated)) return false;
    (state.creditReview ??= { decisions: [], observed: [] }).observed = updated;
    return true;
  }
  function decide(input: ReviewCommand, actor: string, now: Date) {
    const entry = items.find(i => i.item.id === input.id && i.item.proof === input.proof);
    if (input.revision !== state.revision || !entry) throw new BookingError("Review evidence changed. Refresh before deciding.", 409);
    const store = state.creditReview ??= { decisions: [], observed: [] };
    const requestRef = entry.refs.find(r => r.source === "Member");
    const request = requestRef && state.corrections?.find(r => r.id === requestRef.id);
    const selected = entry.item.options.find(o => o.id === (input.action === "undo" ? entry.decision?.option : input.option));
    if (!selected) throw new BookingError("Review decision changed. Refresh before deciding.", 409);
    if (input.action === "undo") {
      if (!entry.decision || input.option) throw new BookingError("Review decision changed. Refresh before deciding.", 409);
      store.decisions = store.decisions.filter(d => d.id !== entry.item.id);
      if (request) delete request.decision;
    } else {
      const option = selected;
      if (entry.decision) throw new BookingError("Review decision changed. Refresh before deciding.", 409);
      const { id, proof, code, fixtureId, date } = entry.item;
      store.decisions = store.decisions.filter(d => d.id !== id);
      store.decisions.push({ id, proof, code, fixtureId, date, option: option.id, outcome: option.outcome,
        refs: entry.refs, identity: entry.identity, actor, at: now.toISOString() });
      if (request) request.decision = { outcome: option.outcome, at: now.toISOString(), code };
    }
    return { code: entry.item.code, outcome: selected.outcome, creditDelta: selected.creditDelta * (input.action === "undo" ? -1 : 1) };
  }
  function requestDecision(requestId: string) {
    const entry = items.find(i => i.item.code === "member_request" && i.refs.some(r => r.source === "Member" && r.id === requestId));
    return entry?.decision ? { at: entry.decision.at, outcome: entry.decision.outcome, code: entry.decision.code } : undefined;
  }
  return { rows, queue, observe, decide, adjustments, requestDecision };
}

export function removeCreditReview(state: ProgramState, refs: ReviewRef[], identities: string[] = []) {
  const review = state.creditReview;
  const keys = new Set(refs.map(referenceKey));
  const keep = (item: { identity: string; refs: ReviewRef[] }) => !identities.includes(item.identity) && !item.refs.some(r => keys.has(referenceKey(r)));
  if (state.migration?.priorObservations?.some(item => !keep(item)))
    delete state.migration.priorObservations;
  if (!review) return;
  review.decisions = review.decisions.filter(keep);
  review.observed = review.observed.filter(keep);
}
