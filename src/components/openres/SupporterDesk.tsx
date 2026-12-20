"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@ui-sdk/react/button";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { venue } from "@/config/venue";
import { addDays, dateLabel, timeLabel, type BookingFixture } from "@/lib/openres/model";
import type { ProgramDesk } from "@/lib/openres/program-types";
import { usePaths } from "./paths";
import { api } from "./shared";
import { ConfirmAction, DeskInput, DeskSelect, fixtureLabel, type ProgramAction, type ProgramUpdate } from "./SupporterDeskControls";
import { SupporterRoster, SupporterReports } from "./SupporterRoster";
import { SupporterCreditReview } from "./SupporterCreditReview";
import styles from "./supporter-desk.module.css";

type ManagerDesk = NonNullable<ProgramDesk["manager"]>;
type Props = { manager: boolean; onUnauthorized: () => void; onChanged: () => void };
type Tab = "door" | "roster" | "early" | "reports" | "mail" | "review";

export function SupporterDesk({ manager, onUnauthorized, onChanged }: Props) {
  const paths = usePaths();
  const url = `${paths.api}/program/desk`;
  const [tab, setTab] = useState<Tab>("door");
  const [data, setData] = useState<ProgramDesk>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const active = useRef<AbortController | null>(null);

  const showError = useCallback((failure: unknown) => {
    if ([401, 403].includes((failure as { status?: number })?.status ?? 0)) {
      setData(undefined);
      onUnauthorized();
      return;
    }
    setError(failure instanceof Error ? failure.message : "Unable to connect to the supporter desk.");
  }, [onUnauthorized]);

  const refresh = useCallback(async () => {
    if (active.current) return;
    const abort = new AbortController();
    active.current = abort;
    setBusy(true);
    setError("");
    try {
      const result = await api<ProgramDesk>(url, { signal: abort.signal });
      if (!abort.signal.aborted) setData(result);
    } catch (failure) {
      if (!abort.signal.aborted) showError(failure);
    } finally {
      if (!abort.signal.aborted) setBusy(false);
      if (active.current === abort) active.current = null;
    }
  }, [showError, url]);

  useEffect(() => {
    let mounted = true;
    queueMicrotask(() => { if (mounted) void refresh(); });
    return () => {
      mounted = false;
      active.current?.abort();
      active.current = null;
    };
  }, [refresh]);

  const perform: ProgramAction = async (action, announcement) => {
    if (active.current) return false;
    const abort = new AbortController();
    active.current = abort;
    setBusy(true);
    setError("");
    setFeedback("");
    let saved = false;
    try {
      const actionUrl = action.action === "resolve" || action.action === "undo" ? `${paths.api}/program/review` : url;
      const result = await api<ProgramUpdate>(actionUrl, { method: "POST", body: JSON.stringify(action), signal: abort.signal });
      if (abort.signal.aborted) return false;
      saved = true;
      setFeedback(typeof announcement === "string" ? announcement : announcement(result));
      if (action.action === "mail") return true;
      const updated = await api<ProgramDesk>(url, { signal: abort.signal });
      if (abort.signal.aborted) return true;
      setData(updated);
      if (["checkin", "reverse", "fulfill", "merge", "split", "erase", "resolve", "undo"].includes(action.action)) onChanged();
    } catch (failure) {
      if (!abort.signal.aborted) showError(failure);
    } finally {
      if (!abort.signal.aborted) setBusy(false);
      if (active.current === abort) active.current = null;
    }
    return saved;
  };

  const privateData = manager ? data?.manager : undefined;
  const selectedTab = privateData ? tab : "door";
  return (
    <section className={styles.desk} aria-label="Supporter desk">
      <header className={styles.header}>
        <div className={styles.row}>
          <h1>Supporter desk</h1>
          <Button className={styles.button} onClick={refresh} disabled={busy}>Refresh supporter desk</Button>
        </div>
        {data && <p className={styles.meta}>Venue date · {dateLabel(data.today)}</p>}
      </header>
      <div className={styles.stack}>
        {error && <p role="alert" className={styles.error}>{error}</p>}
        {feedback && <p role="status" className={styles.feedback}>{feedback}</p>}
        {!data && busy && <p role="status" className={styles.meta}>Loading supporter desk…</p>}
        {data && <Tabs value={selectedTab} onValueChange={value => { if (value) setTab(value as Tab); setFeedback(""); setError(""); }}>
          {privateData && <TabsList aria-label="Supporter operations" className={styles.tabs}>
            <TabsTab value="door" className={styles.tab}>Door check-in</TabsTab>
            <TabsTab value="roster" className={styles.tab}>Roster</TabsTab>
            <TabsTab value="early" className={styles.tab}>Early access</TabsTab>
            <TabsTab value="review" className={styles.tab}>Credit review</TabsTab>
            <TabsTab value="reports" className={styles.tab}>Reports</TabsTab>
            <TabsTab value="mail" className={styles.tab}>Standing mail</TabsTab>
          </TabsList>}
          {privateData ? <>
            <TabsPanel value="door">{selectedTab === "door" && <Door key={data.today} data={data} perform={perform} busy={busy} />}</TabsPanel>
            <TabsPanel value="roster">{selectedTab === "roster" && <SupporterRoster data={privateData} fixtures={data.fixtures} perform={perform} busy={busy} />}</TabsPanel>
            <TabsPanel value="early">{selectedTab === "early" && <EarlyAccess data={privateData} fixtures={data.fixtures} today={data.today} perform={perform} busy={busy} />}</TabsPanel>
            <TabsPanel value="review">{selectedTab === "review" && <SupporterCreditReview review={privateData.review} perform={perform} busy={busy} />}</TabsPanel>
            <TabsPanel value="reports">{selectedTab === "reports" && <SupporterReports report={privateData.report} />}</TabsPanel>
            <TabsPanel value="mail">{selectedTab === "mail" && <StandingMail data={privateData} perform={perform} busy={busy} />}</TabsPanel>
          </> : <Door key={data.today} data={data} perform={perform} busy={busy} />}
        </Tabs>}
      </div>
    </section>
  );
}

function Door({ data, perform, busy }: { data: ProgramDesk; perform: ProgramAction; busy: boolean }) {
  const today = data.fixtures.filter(fixture => fixture.date === data.today);
  const [fixtureId, setFixture] = useState<string | null>(() => today[0]?.id ?? null);
  const [side, setSide] = useState<"home" | "away" | null>(null);
  const [phone, setPhone] = useState("");
  const fixture = today.find(row => row.id === fixtureId);
  const checkins = data.checkins.filter(row => row.fixtureId === fixtureId);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!fixture || !side || busy) return;
    void perform({ action: "checkin", fixtureId: fixture.id, side, phone }, "Door check-in recorded.")
      .then(saved => { if (saved) setPhone(""); });
  }

  return (
    <div className={styles.cards}>
      <section className={styles.section} aria-label="Door check-in">
        <h3>Door check-in</h3>
        {today.length ? <form className={styles.stack} onSubmit={submit} autoComplete="off">
          <DeskSelect label="Today's fixture" value={fixtureId} onChange={value => { setFixture(value); setSide(null); setPhone(""); }}
            items={today.map(row => ({ value: row.id, label: `${fixtureLabel(row)} · ${timeLabel(row.time)}` }))} disabled={busy} />
          <DeskSelect label="Guest's team" value={side} onChange={value => setSide(value === "home" || value === "away" ? value : null)}
            items={fixture ? [{ value: "home", label: fixture.home }, { value: "away", label: fixture.away }] : []} disabled={busy || !fixture} placeholder="Choose a team" />
          <DeskInput label="Guest mobile number" type="tel" name="phone" autoComplete="off" maxLength={32} required value={phone} onValueChange={setPhone} data-agent-secret disabled={busy} />
          <div className={styles.actions}>
            <Button className={styles.button} type="submit" data-primary data-agent-confirm="Record this guest’s door attendance." disabled={busy || !fixture || !side || !phone.trim()}>Record check-in</Button>
          </div>
        </form> : <p className={styles.meta}>No fixtures are scheduled for today.</p>}
      </section>
      <section className={styles.section} aria-label="Recorded door check-ins">
        <div className={styles.cardHeader}><h3>Recorded check-ins</h3><span className={styles.meta}>{checkins.length} for this fixture</span></div>
        {checkins.length ? <ul className={styles.list}>
          {checkins.map(check => <li key={check.id} className={styles.row}>
            <div><strong>{check.team}</strong><br /><small data-agent-hidden>Mobile ending {check.phoneEnd}</small></div>
            <ConfirmAction label="Reverse check-in" title="Reverse this check-in?" description="Remove this door attendance and recalculate the guest’s standing."
              confirmLabel="Remove door attendance" disabled={busy} onConfirm={() => { void perform({ action: "reverse", id: check.id }, "Door check-in reversed."); }} />
          </li>)}
        </ul> : <p className={styles.meta}>No check-ins recorded.</p>}
      </section>
    </div>
  );
}

function EarlyAccess({ data, fixtures, today, perform, busy }: { data: ManagerDesk; fixtures: BookingFixture[]; today: string; perform: ProgramAction; busy: boolean }) {
  const eligibleFixtures = fixtures.filter(row => row.date > today && (!row.bookingMode || row.bookingMode === "reserve"));
  const [selected, select] = useState<string | null>(() => eligibleFixtures[0]?.id ?? null);
  const fixture = eligibleFixtures.find(row => row.id === selected);
  const hold = data.holds.find(row => row.fixtureId === selected);
  const fixtureById = new Map(fixtures.map(row => [row.id, row]));
  const sections = [{ title: "Pending requests", status: "pending" }, { title: "Fulfilled requests", status: "booked" }] as const;
  return (
    <div className={styles.panel}>
      <section className={styles.section} aria-label="Fixture release">
        <h3>Fixture release</h3>
        {eligibleFixtures.length ? <>
          <DeskSelect label="Fixture to schedule" value={selected} onChange={select} items={eligibleFixtures.map(row => ({ value: row.id, label: `${fixtureLabel(row)} · ${dateLabel(row.date)} · ${timeLabel(row.time)}` }))} disabled={busy} />
          {fixture && <ReleaseForm key={`${fixture.id}/${hold?.opensOn ?? ""}/${hold?.minLevel ?? ""}`} fixture={fixture} hold={hold} today={today} perform={perform} busy={busy} />}
        </> : <p className={styles.meta}>No fixtures are available to schedule.</p>}
      </section>
      {sections.map(section => {
        const requests = data.requests.filter(request => request.status === section.status);
        return <section key={section.status} className={styles.section} aria-label={section.title}>
          <div className={styles.cardHeader}><h3>{section.title}</h3><span className={styles.meta}>{requests.length}</span></div>
          {section.status === "pending" && <p className={styles.meta}>A pending request does not reserve a table.</p>}
          {requests.length ? <ul className={styles.list}>
            {requests.map(request => {
              const match = fixtureById.get(request.fixtureId);
              return <li key={request.id} className={styles.stack}>
                <div><strong data-agent-hidden>{request.name}</strong> · {request.team} · {request.partySize} guests<br />
                  <small>{dateLabel(request.date)}{match && ` · ${fixtureLabel(match)}`}</small></div>
                {section.status === "pending" && <FulfillForm request={request} perform={perform} busy={busy} />}
              </li>;
            })}
          </ul> : <p className={styles.meta}>No {section.status === "pending" ? "pending" : "fulfilled"} requests.</p>}
        </section>;
      })}
    </div>
  );
}

function ReleaseForm({ fixture, hold, today, perform, busy }: { fixture: BookingFixture; hold: ManagerDesk["holds"][number] | undefined; today: string; perform: ProgramAction; busy: boolean }) {
  const [opensOn, setOpensOn] = useState(hold?.opensOn ?? "");
  const [level, setLevel] = useState<string | null>(String(hold?.minLevel ?? 1));
  const levels = venue.supporters?.levels.map((matches, index) => ({ value: String(index + 1), label: `Level ${index + 1} · ${matches} matches` })) ?? [];
  const canSchedule = Boolean(venue.program?.enrollment && levels.length);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !canSchedule || !level || opensOn <= today || opensOn > fixture.date) return;
    void perform({ action: "hold", fixtureId: fixture.id, opensOn, minLevel: Number(level) }, "Public release updated.");
  }
  return (
    <form className={styles.stack} onSubmit={submit}>
      <p className={styles.meta}>{hold ? `Public booking opens ${dateLabel(hold.opensOn)} in the venue’s time zone.` : "This fixture has no early access hold."}</p>
      {canSchedule ? <div className={styles.fields}>
        <DeskInput label="Public release date" type="date" required min={addDays(today, 1)} max={fixture.date} name="opensOn" value={opensOn} onValueChange={setOpensOn} disabled={busy} />
        <DeskSelect label="Minimum supporter level" value={level} onChange={setLevel} items={levels} disabled={busy} />
      </div> : <p className={styles.meta}>Early access scheduling is unavailable while supporter enrollment or levels are disabled.</p>}
      <div className={styles.actions}>
        {canSchedule && <Button className={styles.button} type="submit" data-primary disabled={busy || !opensOn || !level}
          data-agent-confirm="Change when public booking opens for this fixture.">Save release date</Button>}
        {hold && <ConfirmAction label="Clear hold" title="Clear this early access hold?" description="Open this fixture for public booking under the venue’s normal booking rules."
          confirmLabel="Clear early access hold" disabled={busy} onConfirm={() => { void perform({ action: "hold", fixtureId: fixture.id, opensOn: "", minLevel: hold.minLevel }, "Early access hold cleared."); }} />}
      </div>
    </form>
  );
}

function FulfillForm({ request, perform, busy }: { request: ManagerDesk["requests"][number]; perform: ProgramAction; busy: boolean }) {
  const external = Boolean(venue.program?.checkoutUrl);
  const [booking, setBooking] = useState("");
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !booking.trim()) return;
    void perform(external ? { action: "fulfill", id: request.id, externalId: booking.trim() }
      : { action: "fulfill", id: request.id, time: booking }, "Early access request fulfilled.");
  }
  return (
    <form onSubmit={submit} className={styles.fields}>
      <DeskInput label={external ? "Confirmed external booking reference" : "Arrival time"} type={external ? "text" : "time"}
        name="booking" maxLength={external ? 200 : undefined} required value={booking} onValueChange={setBooking} autoComplete="off" data-agent-secret={external || undefined} disabled={busy} />
      <div className={styles.formAction}>
        <Button className={styles.button} data-primary type="submit" disabled={busy || !booking.trim()}
          data-agent-confirm={external ? "Link the confirmed booking to this request." : "Allocate a table for this early access request."}>
          {external ? "Link confirmed booking" : "Confirm reservation"}
        </Button>
      </div>
    </form>
  );
}

function StandingMail({ data, perform, busy }: { data: ManagerDesk; perform: ProgramAction; busy: boolean }) {
  return (
    <section className={styles.section} aria-label="Standing mail">
      <div className={styles.cardHeader}><h3>Standing mail</h3><span className={styles.meta}>{data.mailing ? "Sending enabled" : "Sending paused"}</span></div>
      <p className={styles.meta}>Includes eligible members who opted into standing updates. A dry run only counts messages due.</p>
      {!data.deliveryConfigured && <p className={styles.meta}>Email delivery is unavailable for this venue.</p>}
      <div className={styles.actions}>
        <Button className={styles.button} disabled={busy} onClick={() => perform({ action: "mail", send: false }, result => {
          const due = result.due ?? 0;
          return `${due} standing ${due === 1 ? "message is" : "messages are"} due.`;
        })}>Run dry preview</Button>
        <ConfirmAction label={data.mailing ? "Pause sending" : "Enable sending"} title={data.mailing ? "Pause standing email?" : "Enable standing email?"}
          description={data.mailing ? "Pause standing email delivery for the venue." : "Allow managers to send standing email for the venue."}
          confirmLabel={data.mailing ? "Pause standing mail" : "Enable standing mail"}
          disabled={busy || (!data.mailing && !data.deliveryConfigured)}
          onConfirm={() => { void perform({ action: "mailing", enabled: !data.mailing }, data.mailing ? "Standing email paused." : "Standing email enabled."); }} />
        <ConfirmAction label="Send standing updates" title="Send standing updates?" description="Send the standing emails currently due to eligible members."
          confirmLabel="Deliver standing email" disabled={busy || !data.mailing || !data.deliveryConfigured}
          onConfirm={() => { void perform({ action: "mail", send: true }, result => `${result.sent ?? 0} sent · ${result.failed ?? 0} failed.`); }} />
      </div>
    </section>
  );
}
