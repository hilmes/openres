"use client";

import { useState, type ReactNode } from "react";
import { Button } from "@ui-sdk/react/button";
import { venue } from "@/config/venue";
import { dateLabel, STATUS_LABEL, timeLabel, type BookingFixture } from "@/lib/openres/model";
import type { Person, ProgramDesk, Report } from "@/lib/openres/program-types";
import { ConfirmAction, DeskInput, DeskSelect, fixtureLabel, type ProgramAction } from "./SupporterDeskControls";
import styles from "./supporter-desk.module.css";

const ALL = "all";
const segments = ["New", "Regular", "Lapsed", "Repeat no-show", "Large party", "Never seated", "Member", "Supporter", "VIP"];
const flowSteps: Record<string, string> = {
  entry: "Booking opened",
  dining: "Dining selected",
  match: "Match path selected",
  fixture: "Fixture picked",
  side: "Side chosen",
  details: "Details entered",
  handoff: "Checkout opened",
};

function keyLabel(value: string) {
  const words = value.replace(/[_-]/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function Stats({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className={styles.stats}>
      {items.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
    </dl>
  );
}

function Details({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className={styles.details}>
      {items.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
    </dl>
  );
}

function Table({ label, columns, children }: { label: string; columns: string[]; children: ReactNode }) {
  return (
    <div className={styles.tableWrap}>
      <table className={styles.table} aria-label={label}>
        <thead><tr>{columns.map(column => <th key={column} scope="col">{column}</th>)}</tr></thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

function nameWithMask(person: Person) {
  const mask = person.phoneEnd ? ` · Mobile ending ${person.phoneEnd}` : "";
  return `${person.name || "Unnamed guest"}${mask} · ${person.id.slice(-8)}`;
}

function matchesSearch(person: Person, query: string) {
  return [person.name, person.id, ...person.sources, ...(person.sourceIds ?? [])]
    .some(value => value.toLowerCase().includes(query));
}

export function SupporterRoster({ data, fixtures, perform, busy }: {
  data: NonNullable<ProgramDesk["manager"]>;
  fixtures: BookingFixture[];
  perform: ProgramAction;
  busy: boolean;
}) {
  const [query, setQuery] = useState("");
  const [team, setTeam] = useState<string | null>(ALL);
  const [fixtureId, setFixture] = useState<string | null>(ALL);
  const [segment, setSegment] = useState<string | null>(ALL);
  const [selected, select] = useState<string | null>(null);
  const [limit, setLimit] = useState(24);
  const teams = [...new Set(data.people.flatMap(person => person.teams.map(item => item.tag)))].sort();
  const displayedSegments = [...new Set([...segments, ...data.people.flatMap(person => person.segments)].map(item => item.toLowerCase().replace(/[_]/g, " ")))];
  const fixtureMap = new Map(fixtures.map(fixture => [fixture.id, `${fixtureLabel(fixture)} · ${dateLabel(fixture.date)}`]));
  for (const match of data.report.matches) fixtureMap.set(match.id, `${match.label} · ${dateLabel(match.date)}`);
  const term = query.trim().toLowerCase();
  const filtered = data.people.filter(person => {
    if (team && team !== ALL && !person.teams.some(item => item.tag === team)) return false;
    if (fixtureId && fixtureId !== ALL && !person.history.some(visit => visit.fixtureId === fixtureId)) return false;
    if (segment && segment !== ALL && !person.segments.some(item => item.toLowerCase().replace(/[_]/g, " ") === segment)) return false;
    return !term || matchesSearch(person, term);
  });
  const profile = filtered.find(person => person.id === selected);
  const memberCount = filtered.filter(person => person.member).length;
  const accountCount = filtered.filter(person => person.accountMember).length;
  const accountStatusAvailable = filtered.some(person => person.accountMember !== null);
  const resetList = () => { select(null); setLimit(24); };
  return (
    <div className={styles.panel}>
      <section className={styles.section} aria-label="Roster filters">
        <h3>Supporter roster</h3>
        <Stats items={[["Active supporter members", memberCount], ["Active host accounts", accountStatusAvailable ? accountCount : "Unavailable"]]} />
        <div className={styles.fields}>
          <DeskInput label="Search supporter roster" type="search" placeholder="Name or source ID" maxLength={120} value={query}
            onValueChange={value => { setQuery(value); resetList(); }} data-agent-secret autoComplete="off" />
          <DeskSelect label="Filter by team" value={team} onChange={value => { setTeam(value); resetList(); }}
            items={[{ value: ALL, label: "All teams" }, ...teams.map(tag => ({ value: tag, label: tag }))]} />
          <DeskSelect label="Filter by fixture" value={fixtureId} onChange={value => { setFixture(value); resetList(); }}
            items={[{ value: ALL, label: "All fixtures" }, ...[...fixtureMap].map(([value, label]) => ({ value, label }))]} />
          <DeskSelect label="Filter by segment" value={segment} onChange={value => { setSegment(value); resetList(); }}
            items={[{ value: ALL, label: "All segments" }, ...displayedSegments.map(value => ({ value, label: keyLabel(value) }))]} />
        </div>
      </section>
      <div className={styles.roster}>
        <section className={styles.section} aria-label="Matching supporter profiles">
          <div className={styles.cardHeader}><h3>Profiles</h3><span className={styles.meta}>{filtered.length} {filtered.length === 1 ? "guest" : "guests"}</span></div>
          {filtered.length ? <ul className={styles.list} data-agent-hidden>
            {filtered.slice(0, limit).map(person => <li key={person.id}>
              <Button className={styles.person} aria-pressed={person.id === selected} onClick={() => select(person.id === selected ? null : person.id)}>
                <strong>{person.name || "Unnamed guest"}</strong>
                <small>{person.phoneEnd ? `Mobile ending ${person.phoneEnd} · ` : ""}{person.visits} {person.visits === 1 ? "visit" : "visits"}</small>
                {person.conflict && <small>Identity needs review</small>}
              </Button>
            </li>)}
          </ul> : <p className={styles.meta}>No guests match the roster filters.</p>}
          {filtered.length > limit && <Button className={styles.button} onClick={() => setLimit(limit + 24)}>Show more profiles</Button>}
        </section>
        {profile && <Profile key={profile.id} person={profile} people={data.people} revision={data.revision} perform={perform} busy={busy} onClose={() => select(null)} />}
      </div>
    </div>
  );
}

function providerStatus(value: boolean | null) {
  return value === null ? "Unavailable" : value ? "Active" : "Inactive";
}

function Profile({ person, people, revision, perform, busy, onClose }: {
  person: Person; people: Person[]; revision: number; perform: ProgramAction; busy: boolean; onClose: () => void;
}) {
  const [mergeQuery, setMergeQuery] = useState("");
  const [candidateId, setCandidateId] = useState<string | null>(null);
  const term = mergeQuery.trim().toLowerCase();
  const candidates = term ? people.filter(other => other.id !== person.id && matchesSearch(other, term)).slice(0, 20) : [];
  const candidate = candidates.find(other => other.id === candidateId);
  const spend = person.spend === null ? "Unavailable" : formatSpend(person.spend, person.currency);
  return (
    <section className={styles.section} aria-label="Supporter profile">
      <div className={styles.cardHeader}>
        <h3 data-agent-hidden>{person.name || "Unnamed guest"}</h3>
        <Button className={styles.button} onClick={onClose}>Close profile</Button>
      </div>
      <div className={styles.stack} data-agent-hidden>
        {person.phoneEnd && <p className={styles.meta}>Mobile ending {person.phoneEnd}</p>}
        <p className={styles.meta}>{person.sources.length ? `Sources · ${person.sources.join(" · ")}` : "Source unavailable"}</p>
        {person.sourceIds?.length ? <p className={styles.meta}>Source references · {person.sourceIds.join(" · ")}</p> : null}
        {person.segments.length > 0 && <p className={styles.meta}>{person.segments.map(keyLabel).join(" · ")}</p>}
        {person.conflict && <p className={styles.error}>This identity has conflicting contact details or sides. Disputed matches do not earn attendance credit.</p>}
        <Stats items={[["Visits", person.visits], ["Last visit", person.lastVisit ? dateLabel(person.lastVisit) : "—"], ["Cancellations", person.cancellations],
          ["No-shows", person.noShows], ["Neutral matches", person.neutral]]} />
        <h4>Season standing</h4>
        {person.teams.length ? <ul className={styles.list}>{person.teams.map(item => <li key={item.tag}>
          <strong>{item.tag}</strong> · {item.attended} {item.attended === 1 ? "match" : "matches"} · Level {item.level}
          {item.toNext !== null && <><br /><small>{item.toNext} more to level {item.level + 1}</small></>}
        </li>)}</ul> : <p className={styles.meta}>No chosen teams or credited matches.</p>}
        <h4>Membership and email</h4>
        <Details items={[["OpenRes supporter membership", person.member ? "Active" : "Inactive"], ["Standing email", person.standingEmails ? "Opted in" : "Off"],
          ["Team email", person.teamEmails.join(", ") || "Off"], ["Host newsletter", providerStatus(person.newsletter)], ["Host account membership", providerStatus(person.accountMember)]]} />
        <h4>Host estimates and notes</h4>
        <Details items={[["Estimated spend", spend], ["Estimated stay", person.stayMinutes === null ? "Unavailable" : `${person.stayMinutes} minutes`],
          ["Imported tags", person.importedTags.length ? person.importedTags.join(", ") : "None available"]]} />
        {person.importedNotes.length > 0 && <ul className={styles.list}>{[...new Set(person.importedNotes)].map(note => <li key={note}>{note}</li>)}</ul>}
        <h4>Booking and attendance history</h4>
        {person.history.length ? <Table label="Booking and attendance history" columns={["Date and time", "Team", "Status", "Guests", "Source"]}>
          {person.history.map(visit => <tr key={visit.id ?? `${visit.date}/${visit.time}/${visit.fixtureId ?? ""}/${visit.source}/${visit.team ?? ""}/${visit.status}/${visit.partySize}`}>
            <th scope="row">{dateLabel(visit.date)} · {timeLabel(visit.time)}</th>
            <td>{visit.team ?? "—"}</td><td>{STATUS_LABEL[visit.status]}</td><td>{visit.partySize}</td><td>{keyLabel(visit.source)}</td>
          </tr>)}
        </Table> : <p className={styles.meta}>No booking or attendance records.</p>}
      </div>
      <section className={styles.stack} aria-label="Review guest identity" data-agent-hidden>
        <h4>Review identity</h4>
        <p className={styles.meta}>Check the source and masked contact before linking two profiles.</p>
        <div className={styles.fields}>
          <DeskInput label="Find another profile to merge" type="search" value={mergeQuery} onValueChange={value => { setMergeQuery(value); setCandidateId(null); }}
            maxLength={120} placeholder="Name or source ID" autoComplete="off" data-agent-secret disabled={busy} />
          <DeskSelect label="Merge with profile" value={candidateId} onChange={setCandidateId} placeholder={term && !candidates.length ? "No matching profile" : "Choose a profile"}
            disabled={busy || !candidates.length} items={candidates.map(other => ({ value: other.id, label: nameWithMask(other) }))} />
        </div>
        <div className={styles.actions}>
          <ConfirmAction label="Merge profiles" title="Merge these guest profiles?" confirmLabel="Link guest identities"
            description={candidate ? `Link ${person.name || "this guest"} and ${candidate.name || "the selected guest"} and recompute supporter standing.` : "Link two guest identities and recompute supporter standing."}
            disabled={busy || !candidate} onConfirm={() => {
              if (candidate) void perform({ action: "merge", id: person.id, otherId: candidate.id, revision }, "Profiles merged.");
            }} />
          {person.merged && <ConfirmAction label="Split profile" title="Remove the manual identity links?" confirmLabel="Unlink guest identities"
            description="Remove manual links from this profile and recompute standing for the split profiles." disabled={busy}
            onConfirm={() => { void perform({ action: "split", id: person.id, revision }, "Manual links removed."); }} />}
          <ConfirmAction label="Erase profile details" title="Erase this guest’s details?" confirmLabel="Permanently erase details"
            description="Permanently erase guest details and suppress future mail for this identity." disabled={busy}
            onConfirm={() => { void perform({ action: "erase", id: person.id, revision }, "Guest details erased.").then(saved => { if (saved) onClose(); }); }} />
        </div>
      </section>
    </section>
  );
}

function formatSpend(amount: number, currency: string) {
  if (!/^[A-Z]{3}$/.test(currency)) return "Unavailable";
  const formatter = new Intl.NumberFormat(venue.locale, { style: "currency", currency });
  const decimals = formatter.resolvedOptions().maximumFractionDigits ?? 2;
  return formatter.format(amount / (10 ** decimals));
}

export function SupporterReports({ report }: { report: Report }) {
  const stepNames = [...new Set([...Object.keys(flowSteps), ...Object.keys(report.steps)])];
  return (
    <div className={styles.panel}>
      <section className={styles.section} aria-label="Booking funnel">
        <h3>Booking funnel</h3>
        <p className={styles.meta}>{report.hostUpdatedAt ? `Host booking feed last updated ${dateLabel(report.hostUpdatedAt.slice(0, 10))}.` : "Host booking feed unavailable."}</p>
        {venue.program?.measure ? <Stats items={stepNames.map(name => [flowSteps[name] ?? keyLabel(name), report.steps[name] ?? 0])} /> : <p className={styles.meta}>Booking-step measurement is off for this venue.</p>}
        <Stats items={[["Match intents", report.intents], ["Linked bookings", report.linked], ["Unresolved handoffs", report.pending]]} />
      </section>
      <section className={styles.section} aria-label="Fixture bookings and attendance">
        <h3>Fixture bookings and attendance</h3>
        {report.matches.length ? <Table label="Fixture booking outcomes" columns={["Fixture", "Choices", "Bookings", "Covers", "Completed", "Home", "Away", "Neutral"]}>
          {report.matches.map(match => <tr key={match.id}>
            <th scope="row">{match.label}<br /><small>{dateLabel(match.date)}</small></th>
            <td>{match.choices}</td><td>{match.booked}</td><td>{match.covers}</td><td>{match.completed}</td><td>{match.home}</td><td>{match.away}</td><td>{match.neutral}</td>
          </tr>)}
        </Table> : <p className={styles.meta}>No fixtures have reported activity.</p>}
      </section>
      <section className={styles.section} aria-label="Club totals">
        <h3>Club totals</h3>
        {report.clubs.length ? <Table label="Club standings and attendance" columns={["Club", "Followers", "Members", "Attendees", "Match credits", "Levels", "Door only", "Can email"]}>
          {report.clubs.map(club => <tr key={club.tag}>
            <th scope="row">{club.tag}</th><td>{club.followers}</td><td>{club.members}</td><td>{club.attendees}</td><td>{club.matches}</td>
            <td>{club.levels.map((count, level) => `L${level} ${count}`).join(" · ") || "—"}</td><td>{club.doorOnly}</td><td>{club.emailable}</td>
          </tr>)}
        </Table> : <p className={styles.meta}>No clubs have reported activity.</p>}
      </section>
      <section className={styles.section} aria-label="Past visit outcomes">
        <h3>Past visit outcomes</h3>
        {report.weekdays.length ? <Table label="Past visits by weekday" columns={["Weekday", "Completed", "Cancelled", "No-shows", "Left open"]}>
          {report.weekdays.map(weekday => <tr key={weekday.day}>
            <th scope="row">{weekday.day}</th><td>{weekday.completed}</td><td>{weekday.cancelled}</td><td>{weekday.noShow}</td><td>{weekday.leftOpen}</td>
          </tr>)}
        </Table> : <p className={styles.meta}>No past visit outcomes available.</p>}
      </section>
    </div>
  );
}
