"use client";

import { useId, type ReactNode } from "react";
import { Button } from "@ui-sdk/react/button";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import { Radio, RadioGroup } from "@ui-sdk/react/radio";
import { ArrowUpRight, Check, ChevronRight, Utensils, CalendarDays } from "lucide-react";
import { venue } from "@/config/venue";
import { dateLabel, matchLabel, timeLabel, type BookingFixture } from "@/lib/openres/model";
import styles from "./openres.module.css";
import programStyles from "./program-booking.module.css";

export type FixtureSide = "home" | "away" | "neutral";
type Prefill = { date?: string; seats?: number; time?: string };

export function checkoutLink(prefill: Prefill) {
  const url = new URL(venue.program.checkoutUrl);
  if (prefill.date) url.searchParams.set("date", prefill.date);
  if (prefill.seats) url.searchParams.set("seats", String(prefill.seats));
  if (prefill.time) url.searchParams.set("time", prefill.time);
  return url.href;
}

export function inquiryLink(prefill: Prefill, fixture?: BookingFixture) {
  const { date, seats, time } = prefill;
  if (venue.program.inquiryUrl) {
    const url = new URL(venue.program.inquiryUrl);
    if (date) url.searchParams.set("date", date);
    if (seats) url.searchParams.set("seats", String(seats));
    if (time) url.searchParams.set("time", time);
    if (fixture) url.searchParams.set("match", fixture.id);
    return url.href;
  }
  const details = [
    fixture && matchLabel({ kind: "fixture", fixture }),
    date && dateLabel(date),
    time && timeLabel(time),
    seats && `Party of ${seats}`,
  ].filter(Boolean).join("\n");
  return `mailto:${venue.contactEmail}?${new URLSearchParams({ subject: "Table inquiry", body: details })}`;
}

export function VisitChoice({
  diningLink,
  inquiryHref,
  onDining,
  onMatch,
}: {
  diningLink?: string;
  inquiryHref: string;
  onDining: () => void;
  onMatch: () => void;
}) {
  const title = useId();
  return (
    <section aria-labelledby={title} className={programStyles.entry}>
      <h2 id={title}>What brings you in?</h2>
      <div className={programStyles.visitOptions}>
        <Button className={programStyles.visitOption} onClick={onMatch}>
          <CalendarDays size={20} aria-hidden="true" />
          <span>Watch a match</span>
          <ChevronRight size={16} aria-hidden="true" />
        </Button>
        <Button
          className={programStyles.visitOption}
          onClick={onDining}
          render={diningLink ? <a href={diningLink} target="_blank" rel="noopener noreferrer" /> : undefined}
        >
          <Utensils size={20} aria-hidden="true" />
          <span>Food and drinks</span>
          {diningLink ? <ArrowUpRight size={16} aria-hidden="true" /> : <ChevronRight size={16} aria-hidden="true" />}
        </Button>
      </div>
      <p className={styles.bookingFoot}>
        Bringing more than {venue.program.maxParty} guests?{" "}
        <a href={inquiryHref}>Ask about a large party</a>
      </p>
      {venue.program.enabled && venue.program.enrollment && <p className={styles.bookingFoot}><a href="/supporters/account">Already a supporter? Open your account</a></p>}
    </section>
  );
}

export function SupporterSide({
  fixture,
  side,
  onChange,
}: {
  fixture: BookingFixture;
  side: FixtureSide | null;
  onChange: (side: FixtureSide) => void;
}) {
  return (
    <RadioGroup
      className={`${styles.sidePicker} ${programStyles.sides}`}
      aria-label="Which side are you with?"
      value={side}
      onValueChange={(value) => { if (value) onChange(value); }}
    >
      <span className={programStyles.sideLabel}>Which side are you with?</span>
      {([["home", fixture.home], ["away", fixture.away], ["neutral", "Neutral"]] as const).map(([value, label]) => (
        <Radio key={value} value={value} render={<button type="button" />}>{label}</Radio>
      ))}
    </RadioGroup>
  );
}

export function SupporterConsent({ team, onJoinChange }: { team: string; onJoinChange: (checked: boolean) => void }) {
  return (
    <fieldset className={programStyles.consent}>
      <legend>Supporter options (optional)</legend>
      <ConsentOption name="teamUpdates">Email me when {team} are showing at {venue.name} again.</ConsentOption>
      {venue.program.enrollment && (
        <>
          <ConsentOption name="join" onChange={onJoinChange}>Join the supporter program for {team}. A mobile number is required. We’ll email a link to verify your membership.</ConsentOption>
          <ConsentOption name="standingEmails">Email me updates about my supporter standing if I join the program.</ConsentOption>
        </>
      )}
    </fieldset>
  );
}

function ConsentOption({ name, onChange, children }: { name: string; onChange?: (checked: boolean) => void; children: ReactNode }) {
  return (
    <label className={styles.checkRow}>
      <Checkbox name={name} className={programStyles.checkbox} onCheckedChange={onChange ? (checked) => onChange(checked === true) : undefined}>
        <CheckboxIndicator className={programStyles.checkboxIndicator}>
          <Check size={15} aria-hidden="true" />
        </CheckboxIndicator>
      </Checkbox>
      <span>{children}</span>
    </label>
  );
}
