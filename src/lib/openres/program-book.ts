import "server-only";
import { venue } from "@/config/venue";
import { addDays, type Reservation } from "./model";
import { reconcile, type HostProfile } from "./host-evidence";
import { address, choiceTag, digits, fingerprint } from "./program-rules";
import type { Checkin, Member } from "./program-state";
import type { Person, Report } from "./program-types";
import { supporterProfile } from "./supporter-profile";
import { creditReviewProjection } from "./program-review";
import type { Inventory } from "./store";

type Contact = { email: string; phone: string };
type Source = "Booking" | "Host" | "Door";
const unique = (values: string[]) => [...new Set(values.filter(Boolean))];
const recent = (a: Reservation, b: Reservation) => (b.date + b.time).localeCompare(a.date + a.time);
const counted = (row: Reservation) => ["confirmed", "arrived", "seated", "completed"].includes(row.status) &&
  row.payment?.status !== "pending" && row.payment?.status !== "void";

function attendance(check: Checkin): Reservation {
  const { fixture } = check.match;
  return {
    id: check.id, date: fixture.date, time: fixture.time, partySize: 1, match: check.match,
    name: "", email: "", phone: check.phone, area: "any", tableId: null, duration: 0,
    notes: "", staffNotes: "", occasion: "", status: "completed", source: "walk_in",
    createdAt: check.at, updatedAt: check.at, version: 1, history: [],
    provenance: {
      system: "OpenRes", environment: "live", createdBy: "staff", actor: check.actor, recordedAt: check.at,
      floorPlan: "", floorPlanRevision: "",
      match: { source: "calendar_feed", sourceId: fixture.id, recordedAt: check.at },
    },
  };
}

export function buildBook({ program: state, reservations }: Inventory, today: string) {
  const result = reconcile(state.host, today, choiceTag);
  const intents = new Map(state.host.intents.map(i => [i.id, i]));
  const latest = new Map<string, typeof state.host.intents[number]>();
  for (const [intentId, visit] of Object.entries(result.linked)) {
    const intent = intents.get(intentId)!;
    if ((latest.get(visit)?.createdAt ?? "") < intent.createdAt) latest.set(visit, intent);
  }
  const profiles = new Map(result.profiles.map(p => [p.id, p]));
  const hostRows = new Map(state.host.visits.map(v => [v.id, v]));
  const native = reservations.filter(r => !r.anonymizedAt);
  const door = state.checkins.map(attendance);
  const source = new Map<Reservation, Source>();
  for (const row of native) source.set(row, "Booking");
  for (const row of door) source.set(row, "Door");
  for (const row of result.reservations) {
    source.set(row, "Host");
    const intent = latest.get(row.id);
    if (intent?.teamUpdates && intent.email === row.email && row.match.kind === "fixture" && row.match.side) {
      row.teamUpdates = { team: row.match.fixture[row.match.side], at: intent.createdAt };
    }
  }
  const rows = [...source.keys()];
  const byPhone = new Map<string, Set<string>>();
  const byAddress = new Map<string, Set<string>>();
  for (const c of [...rows, ...state.members]) {
    const phone = digits(c.phone), email = address(c.email);
    if (email && phone) {
      byPhone.set(phone, (byPhone.get(phone) ?? new Set()).add(email));
      byAddress.set(email, (byAddress.get(email) ?? new Set()).add(phone));
    }
  }
  const ambiguous = (c: Contact) => (byPhone.get(digits(c.phone))?.size ?? 0) > 1 || (byAddress.get(address(c.email))?.size ?? 0) > 1;
  function identity(c: Contact) {
    const phone = digits(c.phone);
    const candidates = byPhone.get(phone);
    const email = address(c.email) || (candidates?.size === 1 ? [...candidates][0] : "");
    if (!email && phone.length < 7) return "";
    return fingerprint(email ? "profile-email" : "profile-phone", email || phone);
  }
  const merged = new Map(state.merges.flatMap(group => group.map(key => [key, group] as const)));
  const groupId = (c: Contact) => {
    const key = identity(c);
    return merged.get(key)?.[0] || key;
  };
  const groups = new Map<string, { records: Reservation[]; members: Member[] }>();
  function group(c: Contact) {
    const id = groupId(c);
    if (!groups.has(id)) groups.set(id, { records: [], members: [] });
    return groups.get(id)!;
  }
  for (const record of rows) if (identity(record)) group(record).records.push(record);
  for (const member of state.members) group(member).members.push(member);
  const review = creditReviewProjection({ state, today, result, identity, ambiguous, rows: rows.map(record => ({ record, source: source.get(record)! })) });
  const creditsByIdentity = new Map<string, Reservation[]>();
  const creditsByGroup = new Map<string, Reservation[]>();
  for (const { record } of review.rows) {
    const key = identity(record);
    const id = merged.get(key)?.[0] || key;
    const byIdentity = creditsByIdentity.get(key) ?? [];
    const byGroup = creditsByGroup.get(id) ?? [];
    byIdentity.push(record);
    byGroup.push(record);
    creditsByIdentity.set(key, byIdentity);
    creditsByGroup.set(id, byGroup);
  }
  function creditRecords(member: Member) {
    if (ambiguous(member) || !state.members.some(m => m.id === member.id && address(m.email) === address(member.email) && digits(m.phone) === digits(member.phone))) return [];
    const key = identity(member);
    return (creditsByIdentity.get(key) ?? []).filter(r => !ambiguous(r));
  }
  const prior = new Map<string, ReturnType<typeof supporterProfile>>();
  // Manual profile links never grant membership, access or delivery rights.
  function standing(member: Member) {
    const key = identity(member);
    if (ambiguous(member) || !venue.program.enrollment || member.policy !== venue.program.policyVersion) return;
    if (!prior.has(key)) {
      const records = creditRecords(member).filter(r => r.date < today);
      prior.set(key, supporterProfile(records, today));
    }
    const profile = prior.get(key);
    return profile?.conflict ? undefined : profile?.teams.find(t => t.tag === member.tag);
  }
  function recognition(record: Reservation) {
    if (!counted(record) || record.match.kind !== "fixture" || !record.match.side ||
        !["calendar_feed", "sample_fixture"].includes(record.provenance?.match.source ?? "")) return;
    const tag = choiceTag(record.match);
    const member = groups.get(groupId(record))?.members.find(m => m.tag === tag && m.email === address(record.email) && m.phone === digits(record.phone));
    const team = member && standing(member);
    if (team?.attended) return { tag: team.tag, attended: team.attended, level: team.level };
  }
  function profile(id: string) {
    const records = groups.get(id)?.records ?? [];
    const data = supporterProfile(creditsByGroup.get(id) ?? [], today);
    return data && records.some(ambiguous) ? { ...data, conflict: true, teams: [] } : data;
  }
  function person(id: string): Person {
    const { records, members } = groups.get(id)!;
    const history = [...records].sort(recent);
    const completed = history.filter(r => r.status === "completed" && r.date <= today && source.get(r) !== "Door");
    const last = completed[0]?.date;
    const external = history.filter(r => source.get(r) === "Host");
    const imported = unique(external.map(r => hostRows.get(r.id)?.profile?.id ?? ""))
      .map(key => profiles.get(key)).filter((p): p is HostProfile => !!p).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    const latestProfile = imported[0];
    const lastVisit = [last, ...imported.map(p => p.lastVisit)].filter(Boolean).sort().at(-1) ?? null;
    const visits = Math.max(completed.length, ...imported.map(p => p.visits ?? 0));
    const noShows = records.filter(r => r.status === "no_show").length;
    const summary = profile(id);
    const tags = unique(imported.flatMap(p => [...p.tags, ...p.flags]));
    const segments: string[] = [];
    if (completed.filter(r => r.date >= addDays(today, -45)).length >= 3) segments.push("Regular");
    if (lastVisit && lastVisit < addDays(today, -90)) segments.push("Lapsed");
    if (visits === 1) segments.push("New");
    if (!visits && !history.some(r => r.status === "seated")) segments.push("Never seated");
    if (noShows >= 2) segments.push("Repeat no-show");
    if (history.some(r => r.partySize >= 6)) segments.push("Large party");
    if (members.length) segments.push("Supporter");
    if (latestProfile?.membership === "active") segments.push("Member");
    if (tags.some(t => t.toLowerCase() === "vip")) segments.push("VIP");
    const consent = new Map<string, boolean>();
    for (const r of [...records].sort((a,b) => a.createdAt.localeCompare(b.createdAt))) {
      const tag = choiceTag(r.match);
      if (tag && r.email && source.get(r) !== "Door") consent.set(tag, !!r.teamUpdates);
    }
    return {
      id, name: history.find(r => r.name)?.name || "Unnamed supporter",
      phoneEnd: (digits(history.find(r => r.phone)?.phone ?? "") || members[0]?.phone || "").slice(-4),
      merged: merged.has(id), conflict: !!summary?.conflict || members.some(ambiguous), member: !!members.length,
      standingEmails: members.some(m => m.standingEmails),
      teamEmails: [...consent].filter(([,yes]) => yes).map(([tag]) => tag),
      newsletter: !latestProfile?.newsletter || latestProfile.newsletter === "unknown" ? null : latestProfile.newsletter === "subscribed",
      accountMember: !latestProfile?.membership || latestProfile.membership === "unknown" ? null : latestProfile.membership === "active",
      visits, lastVisit, noShows, cancellations: records.filter(r => r.status === "cancelled").length,
      neutral: records.filter(r => r.match.kind === "fixture" && !r.match.side).length,
      teams: summary?.teams ?? [], segments, sources: unique([...records.map(r => source.get(r)!), ...members.map(() => "Enrollment")]),
      sourceIds: unique([...imported.map(p => p.id), ...external.map(r => r.id)]),
      importedTags: tags, importedNotes: unique(imported.flatMap(p => p.notes)),
      spend: latestProfile?.spend?.minorUnits ?? null, currency: latestProfile?.spend?.currency ?? "",
      stayMinutes: latestProfile?.stayMinutes ?? null,
      history: history.map(r => ({
        id: r.id, fixtureId: r.match.kind === "fixture" ? r.match.fixture.id : undefined,
        date: r.date, time: r.time, team: choiceTag(r.match), status: r.status, partySize: r.partySize, source: source.get(r)!,
      })),
    };
  }
  const people = () => [...groups.keys()].map(person);
  return { rows, source, native, groups, groupId, identity, ambiguous, standing, recognition, profile, people, result, review, creditRecords, creditAdjustments: review.adjustments };
}

export function report(inventory: Inventory, today: string, book: ReturnType<typeof buildBook>, people: Person[]): Report {
  const { hostUpdatedAt, steps, host } = inventory.program;
  const clubs = new Map<string, Report["clubs"][number]>();
  for (const p of people) {
    const active = book.groups.get(p.id)!.members.filter(m => m.policy === venue.program.policyVersion);
    const tags = unique([...p.teams.map(t => t.tag), ...active.map(m => m.tag)]);
    for (const tag of tags) {
      const team = p.teams.find(t => t.tag === tag);
      const { attended, level } = team ?? { attended: 0, level: 0 };
      const club = clubs.get(tag) ?? { tag, followers: 0, members: 0, attendees: 0, matches: 0, levels: Array((venue.supporters?.levels.length ?? 0) + 1).fill(0), doorOnly: 0, emailable: 0 };
      if (team) club.followers++;
      if (active.some(m => m.tag === tag)) club.members++;
      if (attended) club.attendees++;
      const history = p.history.filter(r => r.team === tag);
      if (history.length && history.every(r => r.source === "Door")) club.doorOnly++;
      if (p.teamEmails.includes(tag)) club.emailable++;
      club.matches += attended;
      if (team) club.levels[level]++;
      clubs.set(tag, club);
    }
  }
  const matches = new Map<string, Report["matches"][number]>();
  const weekdays = ["Sun","Mon","Tue","Wed","Thu","Fri","Sat"].map(day => ({ day, completed: 0, cancelled: 0, noShow: 0, leftOpen: 0 }));
  const choices = new Map<string, { match: Reservation["match"]; createdAt: string }>();
  function choice(c: { match: Reservation["match"]; createdAt: string } & Contact) {
    if (c.match.kind !== "fixture") return;
    const f = c.match.fixture;
    const key = JSON.stringify([book.identity(c), f.id, f.date]);
    if ((choices.get(key)?.createdAt ?? "") < c.createdAt) choices.set(key, c);
    if (!matches.has(f.id)) matches.set(f.id, { id: f.id, label: f.home + " vs " + f.away, date: f.date, choices: 0, booked: 0, covers: 0, completed: 0, home: 0, away: 0, neutral: 0 });
  }
  for (const intent of host.intents) choice(intent);
  for (const r of book.rows) {
    if (book.source.get(r) === "Door") continue;
    const day = weekdays[new Date(r.date + "T12:00:00Z").getUTCDay()];
    if (r.date <= today) {
      if (r.status === "completed") day.completed++;
      else if (r.status === "no_show") day.noShow++;
      else if (r.status === "cancelled") day.cancelled++;
      else if (r.date < today && r.status !== "waitlisted") day.leftOpen++;
    }
    if (r.match.kind !== "fixture") continue;
    if (book.source.get(r) === "Booking") choice(r);
    const match = matches.get(r.match.fixture.id);
    if (match && counted(r)) {
      match.booked++;
      match.covers += r.partySize;
      if (r.status === "completed") match.completed++;
    }
  }
  for (const { match } of choices.values()) if (match.kind === "fixture") {
    const row = matches.get(match.fixture.id)!;
    row.choices++;
    row[match.side ?? "neutral"]++;
  }
  return { hostUpdatedAt, steps, intents: host.intents.length, linked: new Set(Object.values(book.result.linked)).size,
    pending: book.result.pending, clubs: [...clubs.values()], matches: [...matches.values()], weekdays };
}
