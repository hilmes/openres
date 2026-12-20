"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@ui-sdk/react/button";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { ArrowLeft } from "lucide-react";
import { venue } from "@/config/venue";
import { dateLabel, timeLabel } from "@/lib/openres/model";
import type { AccountFixture, SupporterAccount, SupporterClub } from "@/lib/openres/program-account-types";
import type { ReviewReason, ReviewOutcome } from "@/lib/openres/program-review-types";
import { api, Brand, ErrorMessage } from "./shared";
import { usePaths } from "./paths";
import { SupporterOffer } from "./SupporterOffer";
import styles from "./openres.module.css";
import accountStyles from "./supporter-account.module.css";

type Command =
  | { action: "request"; email: string; phone: string }
  | { action: "verify"; code: string; phone: string }
  | { action: "host" | "logout" }
  | { action: "leave"; tag: string }
  | { action: "preference"; tag: string; kind: "standing" | "team"; enabled: boolean }
  | { action: "correction"; tag: string; fixtureId: string; date: string; issue: "missing" | "wrong_team" | "duplicate" };

type Update = (command: Command) => Promise<void>;
type AccountResponse = { account: SupporterAccount | null };

const reasons: Record<ReviewReason, string> = {
  unmatched_visit: "Visit could not be matched",
  opposing_squads: "Conflicting team choices",
  duplicate_checkin: "Duplicate check-in",
  overdue_status: "Visit status needed review",
  lost_credit: "Attendance credit changed",
  member_request: "Supporter correction request",
};
const outcomes: Record<ReviewOutcome | "pending", string> = {
  credited: "Credit awarded",
  withheld: "Credit withheld",
  reviewed: "Reviewed",
  pending: "Awaiting review",
};
const issues = {
  missing: "Missing attendance credit",
  wrong_team: "Wrong team",
  duplicate: "Duplicate attendance",
} as const;

function accessCode(hash: string) {
  return /^#access\.([A-Za-z0-9_-]{43})$/.exec(hash)?.[1] ?? "";
}

function fixtureName(fixture: AccountFixture) {
  return `${fixture.home} vs ${fixture.away}`;
}

function fixtureDate(fixture: AccountFixture) {
  return `${dateLabel(fixture.date)} · ${timeLabel(fixture.time)}`;
}

function liveAccount(account: SupporterAccount | null) {
  return account && Date.parse(account.expiresAt) > Date.now() ? account : null;
}

export function SupporterAccountPage({ hostAvailable = false }: { hostAvailable?: boolean }) {
  const { api: base, book } = usePaths();
  const endpoint = `${base}/program/account`;
  const [account, setAccount] = useState<SupporterAccount | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [logoutFailed, setLogoutFailed] = useState(false);
  const generation = useRef(0);
  const pending = useRef<Promise<void> | null>(null);
  const blocked = useRef(false);

  const clear = useCallback(() => {
    generation.current += 1;
    setAccount(null);
    setEmail("");
    setPhone("");
    setError("");
    setNotice("");
  }, []);

  const refresh = useCallback(async () => {
    const current = ++generation.current;
    setLoading(true);
    await pending.current;
    if (current !== generation.current || document.hidden || blocked.current || window.location.hash) {
      if (current === generation.current) setLoading(false);
      return;
    }
    try {
      const result = await api<AccountResponse>(endpoint);
      if (current === generation.current && !document.hidden && !window.location.hash) {
        setAccount(liveAccount(result.account));
      }
    } catch {
      if (current === generation.current) setError("Unable to check your supporter account. Try again.");
    } finally {
      if (current === generation.current) setLoading(false);
    }
  }, [endpoint]);

  useEffect(() => {
    function check() {
      clear();
      const hash = window.location.hash;
      const nextCode = accessCode(hash);
      setCode(nextCode);
      if (hash) {
        blocked.current = true;
        setLoading(false);
        if (!nextCode) setError("Open the complete private access link from your email.");
        return;
      }
      if (document.hidden || blocked.current) {
        setLoading(false);
        return;
      }
      void refresh();
    }
    function hide() {
      clear();
      setLoading(false);
    }
    function visibility() {
      if (document.hidden) hide();
      else check();
    }
    function restored(event: PageTransitionEvent) {
      if (event.persisted) check();
    }
    check();
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("hashchange", check);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", restored);
    return () => {
      generation.current += 1;
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("hashchange", check);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", restored);
    };
  }, [clear, refresh]);

  useEffect(() => {
    if (!account) return;
    const timer = window.setTimeout(() => {
      clear();
      setLoading(false);
      setNotice("Your session has expired. Sign in again to view your account.");
    }, Math.max(0, Date.parse(account.expiresAt) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [account, clear]);

  async function update(command: Command) {
    if (pending.current || document.hidden) return;
    const action = command.action;
    const signingOut = action === "logout" || action === "leave";
    if (signingOut) {
      blocked.current = true;
      clear();
    }
    const current = ++generation.current;
    setError("");
    setNotice("");
    setBusy(true);
    let refreshAfter = false;
    const operation = (async () => {
      try {
        const result = await api<AccountResponse | { ok: true }>(endpoint, {
          method: "POST",
          body: JSON.stringify(command),
        });
        if (action === "verify" && window.location.hash === `#access.${command.code}`) {
          window.history.replaceState(null, "", window.location.pathname + window.location.search);
          setCode("");
        }
        if (signingOut) {
          const session = await api<AccountResponse>(endpoint);
          if (session.account) throw new Error("Unable to confirm sign out. Please retry.");
          setLogoutFailed(false);
        }
        if ((action === "verify" || action === "host") && !window.location.hash) {
          blocked.current = false;
          refreshAfter = current !== generation.current && !document.hidden;
        }
        if (current !== generation.current || document.hidden || window.location.hash && action !== "request") return;
        setEmail("");
        setPhone("");
        if (action === "request") {
          setNotice("If your details match a supporter membership, we’ll send an access link. It expires after 15 minutes.");
        } else if (signingOut) {
          setNotice(action === "leave" ? "You’ve left the club and signed out." : "You’ve signed out.");
        } else if ("account" in result) {
          setAccount(liveAccount(result.account));
        }
      } catch (cause) {
        if (action === "verify" && window.location.hash === `#access.${command.code}`) {
          window.history.replaceState(null, "", window.location.pathname + window.location.search);
          setCode("");
          setPhone("");
        }
        if (signingOut) setLogoutFailed(true);
        if (current === generation.current && !document.hidden) {
          setError((cause as Error).message);
          if ((cause as { status?: number }).status === 401) setAccount(null);
        }
      } finally {
        pending.current = null;
        setBusy(false);
      }
    })();
    pending.current = operation;
    await operation;
    if (refreshAfter && !blocked.current && !window.location.hash && !document.hidden) void refresh();
  }

  return (
    <div className={styles.guest} data-openres-private>
      <header className={styles.guestHeader}>
        <Brand />
        <a href={book}><ArrowLeft size={16} aria-hidden="true" /> Back to {venue.name}</a>
      </header>
      <main className={accountStyles.account}>
        <div className={accountStyles.heading}>
          <h1>Supporter account</h1>
          {account && <Button className={styles.secondaryButton} disabled={busy} data-agent-confirm="Sign out of your supporter account" onClick={() => update({ action: "logout" })}>Sign out</Button>}
        </div>
        <ErrorMessage error={error} />
        {notice && <p role="status" className={accountStyles.notice}>{notice}</p>}
        {loading ? <p role="status">Checking your account…</p>
          : logoutFailed ? <Button className={styles.secondaryButton} disabled={busy} data-agent-confirm="Sign out of your supporter account" onClick={() => update({ action: "logout" })}>Retry sign out</Button>
          : account ? <>
            <p className={accountStyles.meta}>Season since {dateLabel(account.seasonStart)} · Attendance through {dateLabel(account.through)}</p>
            {account.clubs.length ? account.clubs.map(club => <Club key={club.tag} club={club} busy={busy} update={update} book={book} />)
              : <p>You have no active supporter clubs.</p>}
            <a className={accountStyles.link} href={book}>Book a match</a>
          </> : (
            <section className={accountStyles.card}>
              <h2>{code ? "Verify your access link" : "Sign in to your account"}</h2>
              <p className={accountStyles.muted}>{code ? "Enter the mobile number connected to your membership to finish signing in." : "See your attendance, standing and early booking access using the email and mobile number connected to your membership."}</p>
              <form className={accountStyles.form} onSubmit={event => {
                event.preventDefault();
                void update(code ? { action: "verify", code, phone } : { action: "request", email, phone });
              }}>
                {!code && <Field className={accountStyles.field}>
                  <FieldLabel>Email address</FieldLabel>
                  <Input type="email" name="email" required value={email} onValueChange={setEmail} maxLength={254} autoComplete="off" data-agent-secret disabled={busy} />
                </Field>}
                <Field className={accountStyles.field}>
                  <FieldLabel>Mobile number</FieldLabel>
                  <Input type="tel" name="phone" required value={phone} onValueChange={setPhone} maxLength={32} autoComplete="off" data-agent-secret disabled={busy} />
                </Field>
                <Button type="submit" className={styles.primaryButton} disabled={busy}
                  data-agent-confirm={code ? "Verify the private access link and sign in" : "Send a private supporter account access email"}>
                  {code ? "Verify and sign in" : "Email me an access link"}
                </Button>
              </form>
              {!code && hostAvailable && <Button className={styles.secondaryButton} disabled={busy} data-agent-confirm="Sign in with your existing venue account" onClick={() => update({ action: "host" })}>Sign in with your venue account</Button>}
            </section>
          )}
      </main>
    </div>
  );
}

function Club({ club, busy, update, book }: { club: SupporterClub; busy: boolean; update: Update; book: string }) {
  const [leaving, setLeaving] = useState(false);
  const { tag } = club;
  function matchName(fixtureId: string, date: string) {
    const fixture = [...club.matches, ...club.reviewable].find(item => item.fixtureId === fixtureId && item.date === date);
    return fixture ? fixtureName(fixture) : dateLabel(date);
  }
  return (
    <article className={accountStyles.card} aria-label={tag}>
      <div className={accountStyles.clubHead}>
        <h2>{tag}</h2>
        <span className={accountStyles.level}>Level {club.level}</span>
      </div>
      <div className={accountStyles.standing}>
        <div><strong>{club.attended}</strong><span>{club.attended === 1 ? "Match credited" : "Matches credited"}</span></div>
        <p>{club.toNext === null ? "Highest level reached" : `${club.toNext} more ${club.toNext === 1 ? "match" : "matches"} to the next level`}</p>
      </div>
      {club.onHold && <p className={accountStyles.warning}>Your benefits are currently on hold. Contact the venue for help.</p>}
      <section className={accountStyles.section}>
        <h3>Upcoming matches</h3>
        {club.upcoming.length ? <ul className={accountStyles.list}>{club.upcoming.map(fixture => (
          <li key={`${fixture.date}:${fixture.fixtureId}`}>
            <strong>{fixtureName(fixture)}</strong><span className={accountStyles.meta}>{fixtureDate(fixture)}</span>
            <p>{fixture.eligible ? "Eligible for early booking" : `Early access requires level ${fixture.minLevel}`} · Public booking opens {dateLabel(fixture.opensOn)}</p>
            {fixture.eligible && !club.onHold && fixture.direct && <SupporterOffer fixture={fixture} tag={tag} maxParty={fixture.direct.maxParty} disabled={busy} />}
            <a className={accountStyles.link} href={`${book}?fixture=${encodeURIComponent(fixture.fixtureId)}`}>View booking options</a>
          </li>
        ))}</ul> : <p className={accountStyles.muted}>No upcoming early booking matches.</p>}
      </section>
      <section className={accountStyles.section}>
        <h3>Match history</h3>
        {club.matches.length ? <ul className={accountStyles.list}>{club.matches.map(fixture => (
          <li key={`${fixture.date}:${fixture.fixtureId}`}>
            <strong>{fixtureName(fixture)}</strong><span className={accountStyles.meta}>{fixtureDate(fixture)}</span>
            <p>{fixture.status === "confirmed" ? "Confirmed booking" : fixture.credited ? "Attendance credited" : "Completed · awaiting or withheld credit"}</p>
          </li>
        ))}</ul> : <p className={accountStyles.muted}>No match history yet.</p>}
      </section>
      {(club.adjustments.length > 0 || club.corrections.length > 0) && <section className={accountStyles.section}>
        <h3>Attendance reviews</h3>
        <ul className={accountStyles.list}>
          {club.adjustments.map(item => <li key={`${item.date}:${item.fixtureId}:${item.code}`}><strong>{matchName(item.fixtureId, item.date)}</strong><span>{reasons[item.code]} · {outcomes[item.outcome]}</span></li>)}
          {club.corrections.map(item => <li key={`${item.date}:${item.fixtureId}:${item.issue}`}><strong>{matchName(item.fixtureId, item.date)}</strong><span>{issues[item.issue]} · {outcomes[item.outcome]}</span></li>)}
        </ul>
      </section>}
      {club.reviewable.length > 0 && <section className={accountStyles.section}>
        <h3>Request an attendance correction</h3>
        <p className={accountStyles.muted}>Choose the match and the issue for the venue to review.</p>
        {club.reviewable.map(fixture => <details key={`${fixture.date}:${fixture.fixtureId}`} className={accountStyles.details}>
          <summary>{fixtureName(fixture)} <span className={accountStyles.meta}>{dateLabel(fixture.date)}</span></summary>
          <div className={accountStyles.choices}>
            {(Object.entries(issues) as [keyof typeof issues, string][]).map(([issue, label]) => <Button key={issue} className={styles.secondaryButton}
              disabled={busy || club.corrections.some(item => item.date === fixture.date && item.fixtureId === fixture.fixtureId)}
              aria-label={`${label} for ${fixtureName(fixture)}, ${dateLabel(fixture.date)}, ${tag}`}
              data-agent-confirm={`Request an attendance correction for ${fixtureName(fixture)}`}
              onClick={() => update({ action: "correction", tag, fixtureId: fixture.fixtureId, date: fixture.date, issue })}>{label}</Button>)}
          </div>
        </details>)}
      </section>}
      <section className={accountStyles.section}>
        <h3>Email preferences</h3>
        <div className={accountStyles.preference}>
          <div><strong>Standing emails</strong><p>{club.standingEmails ? "On" : "Off"}</p></div>
          <Button className={styles.secondaryButton} disabled={busy} data-agent-confirm={`Change standing emails for ${tag}`}
            onClick={() => update({ action: "preference", tag, kind: "standing", enabled: !club.standingEmails })}>{club.standingEmails ? "Stop" : "Start"} standing emails for {tag}</Button>
        </div>
        <div className={accountStyles.preference}>
          <div><strong>Team announcements</strong><p>{club.teamEmails ? "On" : "Off"}</p></div>
          {(club.teamEmails || club.canRequestTeam) && <Button className={styles.secondaryButton} disabled={busy} data-agent-confirm={`Change team announcements for ${tag}`}
            onClick={() => update({ action: "preference", tag, kind: "team", enabled: !club.teamEmails })}>{club.teamEmails ? "Stop" : "Start"} team emails for {tag}</Button>}
        </div>
      </section>
      <section className={accountStyles.section}>
        {leaving ? <>
          <p>Leaving {tag} ends this club’s membership, benefits and standing emails and signs you out. Any separate team announcements continue according to your email preference.</p>
          <div className={accountStyles.choices}>
            <Button className={styles.secondaryButton} disabled={busy} onClick={() => setLeaving(false)}>Cancel</Button>
            <Button className={styles.dangerButton} disabled={busy} data-agent-confirm={`End membership and benefits for ${tag} and sign out`} onClick={() => update({ action: "leave", tag })}>Confirm leave {tag}</Button>
          </div>
        </> : <Button className={styles.secondaryButton} disabled={busy} onClick={() => setLeaving(true)}>Leave {tag}</Button>}
      </section>
    </article>
  );
}
