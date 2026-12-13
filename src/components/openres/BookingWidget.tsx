"use client";
import { venue } from "@/config/venue";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { Button } from "@ui-sdk/react/button";
import { Input } from "@ui-sdk/react/input";
import { Textarea } from "@ui-sdk/react/textarea";
import { ArrowUpRight, CalendarDays, ChevronRight, Users } from "lucide-react";
import {
  addDays,
  AREAS,
  depositDue,
  moneyLabel,
  dateLabel,
  matchLabel,
  supportedTeam,
  minutes,
  timeLabel,
  timeSchema,
  timeString,
  venueNow,
  type Area,
  type GuestReservation,
  type BookingFixture,
  type MatchPreference,
  type Settings,
} from "@/lib/openres/model";
import { api, downloadCalendar, ErrorMessage, Modal } from "./shared";
import { MatchPicker } from "./MatchPicker";
import { usePaths } from "./paths";
import { PaymentSlot } from "./payment";
import { checkoutLink, inquiryLink, SupporterConsent, SupporterSide, VisitChoice, type FixtureSide } from "./ProgramBooking";
import styles from "./openres.module.css";
import programStyles from "./program-booking.module.css";

type Availability = {
  slots: { time: string; areas: Area[] }[];
  enabled: boolean;
  advanceDays: number;
  duration: number;
  local: boolean;
  deposit?: Settings["deposit"] & { currency: string };
};
type PaymentStep = Receipt & { payment: { clientSecret: string; amount: number; currency: string; expiresAt?: string } };
type Receipt = {
  reservation: GuestReservation;
  token: string;
  emailed: boolean;
};
type BookingRoute = "native" | "external" | "request" | "inquiry" | "walk_in";
type BookingStep = "entry" | "dining" | "match" | "fixture" | "side" | "details" | "handoff";
export type BookingWidgetProps = {
  initialDate?: string;
  initialPartySize?: number;
  initialTime?: string;
  initialNotes?: string;
  className?: string;
  fixtures?: BookingFixture[];
  initialMatch?: MatchPreference;
  initialFixtureId?: string;
  onBooked?: (reservation: GuestReservation) => void;
};

/** Embeddable guest flow; the host calendar supplies the surrounding UI and prefills. */
export function BookingWidget({
  initialDate,
  initialPartySize = 2,
  initialTime = "18:00",
  initialNotes = "",
  className = "",
  fixtures,
  initialMatch,
  initialFixtureId,
  onBooked,
}: BookingWidgetProps) {
  const paths = usePaths();
  const program = venue.program.enabled;
  const [visit, setVisit] = useState<"dining" | "match" | null>(
    initialMatch?.kind === "none" ? "dining" : initialMatch || initialFixtureId ? "match" : null,
  );
  const [match, setMatch] = useState<MatchPreference | null>(
    initialMatch || (program || venue.features.fixtures || fixtures || initialFixtureId ? null : { kind: "none" }),
  );
  const [side, setSide] = useState<FixtureSide | null>(
    initialMatch?.kind === "fixture" ? initialMatch.side ?? null : null,
  );
  const [allowPrefill, setAllowPrefill] = useState(true);
  const [today] = useState(() => venueNow().date);
  const [date, setDate] = useState(
    initialMatch?.kind === "fixture"
      ? initialMatch.fixture.date
      : initialDate || today,
  );
  const [partySize, setPartySize] = useState(initialPartySize);
  const [area, setArea] = useState<Area | "any">("any");
  const [timePreference, setTimePreference] = useState(
    initialMatch?.kind === "fixture" ? initialMatch.fixture.time : initialTime,
  );
  const [data, setData] = useState<Availability | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selection, setSelection] = useState<{
    time: string;
    waitlist: boolean;
  } | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [paying, setPaying] = useState<PaymentStep | null>(null);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const [bookingError, setBookingError] = useState("");
  const [joining, setJoining] = useState(false);
  const [requestReceived, setRequestReceived] = useState(false);
  const [handoff, setHandoff] = useState("");
  const [notice, setNotice] = useState("");
  const [showAll, setShowAll] = useState(false);
  const requestId = useRef("");
  const requestKey = useRef("");
  const [refresh, setRefresh] = useState(0);
  const [providerTimes, setProviderTimes] = useState<{ key: string; times: string[] | null } | null>(null);
  const [arrivalChoice, setArrivalChoice] = useState<{ key: string; time: string } | null>(null);
  const measured = useRef(new Set<BookingStep>());
  const measure = useCallback((step: BookingStep) => {
    if (!venue.program.enabled || !venue.program.measure || measured.current.has(step)) return;
    measured.current.add(step);
    void api(`${paths.api}/program`, {
      method: "POST",
      keepalive: true,
      body: JSON.stringify({ action: "step", step }),
    }).catch(() => {});
  }, [paths.api]);
  useEffect(() => {
    if (visit) measure(visit);
    else measure("entry");
  }, [visit, measure]);
  const firstDate = initialDate || today;
  const clearSelection = useCallback(() => {
    setSelection(null);
    setArrivalChoice(null);
    setShowAll(false);
    setData(null);
    setLoading(true);
    setBookingError("");
    setRequestReceived(false);
    setHandoff("");
  }, []);
  const chooseMatch = useCallback((choice: MatchPreference) => {
    setMatch(choice);
    if (choice.kind === "fixture") {
      setDate(choice.fixture.date);
      const kickoff = minutes(choice.fixture.time);
      setTimePreference(program && kickoff >= 30 ? timeString(Math.floor((kickoff - 30) / 15) * 15) : choice.fixture.time);
    } else if (program) {
      setDate(firstDate);
      setTimePreference(initialTime);
    }
    if (program) {
      setSide(choice.kind === "fixture" ? choice.side ?? null : null);
      clearSelection();
    } else setShowAll(false);
  }, [program, firstDate, initialTime, clearSelection]);
  const fixture = match?.kind === "fixture" ? match.fixture : undefined;
  const team = supportedTeam(match);
  const maxParty = program ? venue.program.maxParty : 8;
  const largeParty = program && partySize > maxParty;
  const opensOn = program && fixture?.opensOn && fixture.opensOn > venueNow().date ? fixture.opensOn : null;
  const external = program && Boolean(venue.program.checkoutUrl);
  const route: BookingRoute = !program ? "native"
    : fixture?.bookingMode === "walk_in" ? "walk_in"
    : largeParty || fixture?.bookingMode === "inquiry" || (external && match?.kind === "other") ? "inquiry"
    : opensOn ? "request"
    : external ? "external"
    : "native";
  const sideReady = !program || !fixture || side !== null;
  const mobileRequired = program && (route === "request" || Boolean(fixture && venue.program.requireMobile));
  const showNative = route === "native" && sideReady;
  const nearKickoff = fixture && minutes(fixture.time) >= 30
    ? timeString(Math.floor((minutes(fixture.time) - 30) / 15) * 15)
    : undefined;
  const timesKey = route === "external" && fixture && sideReady ? `${date}:${partySize}:${refresh}:${fixture.id}` : "";
  const externalTimes = timesKey && providerTimes?.key === timesKey ? providerTimes.times : undefined;
  const nearbyTimes = Array.isArray(externalTimes) && fixture
    ? externalTimes.filter((time) => {
      const delta = minutes(time) - minutes(fixture.time);
      return delta >= -90 && delta <= 30;
    })
    : [];
  const arrivalTarget = minutes(nearKickoff ?? fixture?.time ?? "00:00");
  const nearestArrival = nearbyTimes.reduce<string | undefined>((nearest, time) => !nearest
    || Math.abs(minutes(time) - arrivalTarget) < Math.abs(minutes(nearest) - arrivalTarget)
    ? time : nearest, undefined);
  const preferredArrival = arrivalChoice?.key === timesKey && nearbyTimes.includes(arrivalChoice.time)
    ? arrivalChoice.time
    : nearestArrival;
  const handoffTime = preferredArrival ?? (externalTimes == null ? nearKickoff : undefined);
  useEffect(() => {
    if (fixture) measure("fixture");
    if (fixture && side) measure("side");
  }, [fixture, side, measure]);
  useEffect(() => {
    if (!timesKey) return;
    const controller = new AbortController();
    api<{ times: string[] | null }>(
      `${paths.api}/program/times?${new URLSearchParams({ date, partySize: String(partySize) })}`,
      { signal: controller.signal },
    ).then(({ times }) => {
      if (!controller.signal.aborted) setProviderTimes({
        key: timesKey,
        times: Array.isArray(times) ? times.filter((time) => timeSchema.safeParse(time).success) : null,
      });
    }).catch(() => {
      if (!controller.signal.aborted) setProviderTimes({ key: timesKey, times: null });
    });
    return () => controller.abort();
  }, [timesKey, date, partySize, paths.api]);
  useEffect(() => {
    if (!match || !showNative) return;
    const abort = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Clear old availability before fetching the newly selected date/party.
    setLoading(true);
    setError("");
    setData(null);
    api<Availability>(
      `${paths.api}/availability?date=${date}&partySize=${partySize}&area=${area}`,
      { signal: abort.signal },
    )
      .then((availability) => { if (!abort.signal.aborted) setData(availability); })
      .catch((e) => {
        if (!abort.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [date, partySize, area, refresh, match, paths.api, showNative]);
  const select = (time: string, waitlist = false) => {
    requestId.current = crypto.randomUUID();
    requestKey.current = crypto.randomUUID();
    setBookingError("");
    setJoining(false);
    setSelection({ time, waitlist });
    measure("details");
  };
  const book = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selection || !match || submitting.current) return;
    setBookingError("");
    const form = new FormData(event.currentTarget);
    const canConsent = Boolean(team && (!program || fixture?.proof));
    const consent = {
      teamUpdates: canConsent && form.get("teamUpdates") === "on",
      ...(program ? {
        join: canConsent && venue.program.enrollment && form.get("join") === "on",
        standingEmails: canConsent && venue.program.enrollment && form.get("standingEmails") === "on",
      } : {}),
    };
    const phone = String(form.get("phone") ?? "");
    if ((mobileRequired || ("join" in consent && consent.join)) && !/^\d{10,15}$/.test(phone.replace(/\D/g, ""))) {
      setBookingError("Enter a mobile number with 10 to 15 digits.");
      return;
    }
    submitting.current = true;
    if (route === "external") {
      const href = checkoutLink({ date, seats: partySize, time: handoffTime });
      setHandoff(href);
      setSelection(null);
      measure("handoff");
      window.open(href, "_blank", "noopener,noreferrer");
      void api(`${paths.api}/program`, {
        method: "POST",
        keepalive: true,
        body: JSON.stringify({
          action: "intent",
          id: requestId.current,
          match,
          partySize,
          time: handoffTime ?? selection.time,
          email: form.get("email"),
          phone,
          ...consent,
        }),
      }).catch(() => {});
      submitting.current = false;
      return;
    }
    setBusy(true);
    try {
      if (route === "request") {
        await api(`${paths.api}/program`, {
          method: "POST",
          body: JSON.stringify({
            action: "request",
            id: requestId.current,
            match,
            partySize,
            name: form.get("name"),
            email: form.get("email"),
            phone,
          }),
        });
        setSelection(null);
        setRequestReceived(true);
        return;
      }
      const result = await api<Receipt & Partial<PaymentStep>>(`${paths.api}/reservations`, {
        method: "POST",
        body: JSON.stringify({
          id: requestId.current,
          requestKey: requestKey.current,
          date,
          time: selection.time,
          partySize,
          area,
          name: form.get("name"),
          email: form.get("email"),
          phone,
          notes: form.get("notes"),
          website: form.get("website"),
          match,
          ...consent,
          waitlist: selection.waitlist,
        }),
      });
      setSelection(null);
      setRefresh((v) => v + 1);
      // With a deposit due, the booking is only held until the card form completes.
      if (result.payment) {
        setPaying(result as PaymentStep);
        return;
      }
      setReceipt(result);
      onBooked?.(result.reservation);
    } catch (e) {
      setBookingError((e as Error).message);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };
  /** The card form finished: ask the server, which asks the provider, before showing a confirmation. */
  const paid = async () => {
    if (!paying) return;
    setBusy(true);
    setBookingError("");
    try {
      const result = await api<Omit<Receipt, "token">>(`${paths.api}/reservations/${paying.reservation.id}`, {
        method: "POST", body: "{}", headers: { Authorization: `Bearer ${paying.token}` },
      });
      setReceipt({ ...result, token: paying.token });
      setPaying(null);
      setRefresh((v) => v + 1);
      onBooked?.(result.reservation);
    } catch (e) {
      setBookingError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const due = showNative && match && !selection?.waitlist && data?.deposit ? depositDue({ partySize, match }, { deposit: data.deposit }) : 0;
  const copyLink = useCallback(async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setNotice("Link copied.");
    } catch {
      setNotice("Copy the link from your browser or confirmation below.");
    }
  }, []);
  const slots = [...(data?.slots || [])]
    .sort(
      (a, b) =>
        Math.abs(minutes(a.time) - minutes(timePreference)) -
        Math.abs(minutes(b.time) - minutes(timePreference)),
    )
    .slice(0, showAll ? undefined : 9)
    .sort((a, b) => a.time.localeCompare(b.time));
  const managementLink = receipt
    ? `${typeof window !== "undefined" ? window.location.origin : ""}${paths.manage}#${receipt.reservation.id}.${receipt.token}`
    : "";
  const selectDining = () => {
    if (external && !largeParty) {
      measure("dining");
      return;
    }
    setVisit("dining");
    chooseMatch({ kind: "none" });
  };
  const resetVisit = () => {
    setVisit(null);
    setMatch(null);
    setSide(null);
    setAllowPrefill(false);
    setDate(firstDate);
    setTimePreference(initialTime);
    setPartySize(initialPartySize);
    setArea("any");
    clearSelection();
  };
  const updatePartySize = (value: number) => {
    setPartySize(value);
    if (program) clearSelection();
  };
  const guests = (
    <label>
      <span>
        <Users size={14} /> Guests
      </span>
      <select value={partySize} onChange={(event) => updatePartySize(Number(event.target.value))}>
        {Array.from({ length: maxParty }, (_, i) => (
          <option key={i + 1} value={i + 1}>
            {i + 1} {i ? "guests" : "guest"}
          </option>
        ))}
        {program && <option value={Math.max(partySize, maxParty + 1)}>{maxParty + 1} or more guests</option>}
      </select>
    </label>
  );
  const inquiryHref = program ? inquiryLink({ date, seats: partySize, time: fixture?.time }, fixture) : "";
  const needsPhone = mobileRequired || joining;
  const selectionTitle = route === "request" ? "Request early access"
    : route === "external" ? "Your contact details"
    : selection?.waitlist ? "Join the waitlist"
    : `Reserve at ${venue.name}`;
  return (
    <div
      className={`${styles.guest} ${styles.widget} ${className}`}
      data-openres-private
    >
      {program && !visit ? (
        <VisitChoice
          diningLink={external && !largeParty ? checkoutLink({ date: initialDate, seats: partySize }) : undefined}
          inquiryHref={inquiryLink({ date: initialDate, seats: initialPartySize > maxParty ? initialPartySize : undefined })}
          onDining={selectDining}
          onMatch={() => setVisit("match")}
        />
      ) : !match ? (
        <MatchPicker
          fixtures={fixtures}
          initialFixtureId={allowPrefill ? initialFixtureId : undefined}
          onSelect={chooseMatch}
          onBack={program ? resetVisit : undefined}
        />
      ) : (
        <>
          {(program || venue.features.fixtures || fixtures || initialMatch || initialFixtureId) && <div className={styles.chosenMatch}>
            <div>
              {(!program || match.kind !== "none") && <small>MATCH PREFERENCE</small>}
              <strong>{program && match.kind === "none" ? "Food and drinks" : matchLabel(match)}</strong>
              {match.kind === "fixture" && (
                <small>
                  {dateLabel(match.fixture.date)} ·{" "}
                  {timeLabel(match.fixture.time)} kickoff
                </small>
              )}
              {program && fixture?.screening && <small>{fixture.screening === "confirmed" ? "Screening confirmed" : "Screening expected, confirmation pending"}</small>}
              {program && fixture?.arrivalNote && <small>{fixture.arrivalNote}</small>}
            </div>
            {program && fixture && route !== "walk_in" && (
              <SupporterSide fixture={fixture} side={side} onChange={(choice) => {
                setSide(choice);
                setMatch(choice === "neutral" ? { kind: "fixture", fixture } : { kind: "fixture", fixture, side: choice });
                clearSelection();
              }} />
            )}
            {!program && match.kind === "fixture" && (
              <fieldset className={styles.sidePicker}>
                <legend>Who are you with?</legend>
                {([["home", match.fixture.home], ["away", match.fixture.away], [undefined, "Neutral"]] as const).map(([side, label]) => (
                  <button
                    key={label}
                    type="button"
                    aria-pressed={match.side === side}
                    onClick={() => setMatch(side ? { ...match, side } : { kind: "fixture", fixture: match.fixture })}
                  >
                    {label}
                  </button>
                ))}
                <small>Optional. It tells {venue.name} who to expect.</small>
              </fieldset>
            )}
            <Button
              className={styles.textButton}
              onClick={() => {
                setAllowPrefill(false);
                if (program) {
                  if (visit === "dining") resetVisit();
                  else {
                    setMatch(null);
                    setSide(null);
                    clearSelection();
                  }
                  return;
                }
                setMatch(null);
                setData(null);
              }}
            >
              Change
            </Button>
          </div>}
          {program && !showNative && (
            <section className={`${styles.booking} ${programStyles.offer}`} aria-label="Booking options">
              {route === "walk_in" ? (
                <p>Walk in for this match. Seating is first come, first served.</p>
              ) : (
                <>
                  {route === "request" && opensOn && <p>Supporters can request early access. Public booking opens on {dateLabel(opensOn)}.</p>}
                  {route !== "inquiry" && !sideReady ? (
                    <p>Choose a team or Neutral to continue.</p>
                  ) : (
                    <>
                      <div className={styles.formGrid}>{guests}</div>
                      {route === "inquiry" && <>
                        <p>{largeParty ? "Ask the venue about seating for your group." : "Contact the venue to arrange this viewing."}</p>
                        <Button className={styles.primaryButton} render={<a href={inquiryHref} />}>
                          {largeParty ? "Ask about a large party" : "Ask about this match"} <ArrowUpRight size={15} aria-hidden="true" />
                        </Button>
                      </>}
                      {route === "request" && (
                        requestReceived ? (
                          <p role="status">If eligible, check your email to verify this request. No table is reserved yet.</p>
                        ) : team && fixture?.proof ? (
                          <Button className={styles.primaryButton} onClick={() => select(fixture.time)}>
                            Request early access <ChevronRight size={15} aria-hidden="true" />
                          </Button>
                        ) : (
                          <p>Early access is for verified supporters of a team in this match.</p>
                        )
                      )}
                      {route === "external" && fixture && (
                        handoff ? (
                          <>
                            <p role="status">Finish your reservation on the booking provider’s site.</p>
                            <Button className={styles.secondaryButton} render={<a href={handoff} target="_blank" rel="noopener noreferrer" />}>
                              Open booking provider again <ArrowUpRight size={15} aria-hidden="true" />
                            </Button>
                          </>
                        ) : (
                          <>
                            <fieldset className={`${styles.sidePicker} ${programStyles.arrival}`}>
                              <legend>Arrival near kickoff</legend>
                              <div aria-live="polite">
                                {externalTimes === undefined && <p>Checking times around kickoff…</p>}
                                {externalTimes === null && <p>{nearKickoff ? `Suggested arrival is ${timeLabel(nearKickoff)}. ` : ""}Check available times with the booking provider.</p>}
                                {Array.isArray(externalTimes) && nearbyTimes.length === 0 && <p>No times are showing around kickoff. Check the booking provider for other times.</p>}
                              </div>
                              {nearbyTimes.sort().map((time) => (
                                <Button key={time} aria-pressed={time === handoffTime} onClick={() => setArrivalChoice({ key: timesKey, time })}>
                                  {timeLabel(time)}
                                </Button>
                              ))}
                              {externalTimes === null && (
                                <Button className={styles.textButton} onClick={() => setRefresh((value) => value + 1)}>Check times again</Button>
                              )}
                            </fieldset>
                            <Button
                              className={styles.primaryButton}
                              disabled={externalTimes === undefined}
                              onClick={() => select(handoffTime ?? fixture.time)}
                            >
                              Continue <ChevronRight size={15} aria-hidden="true" />
                            </Button>
                          </>
                        )
                      )}
                      {route === "external" && !fixture && (
                        <Button className={styles.primaryButton} onClick={() => measure("handoff")} render={<a href={checkoutLink({ date, seats: partySize })} target="_blank" rel="noopener noreferrer" />}>
                          Book food and drinks <ArrowUpRight size={15} aria-hidden="true" />
                        </Button>
                      )}
                    </>
                  )}
                  {route !== "inquiry" && <p className={styles.bookingFoot}>Bringing more than {maxParty} guests? <a href={inquiryHref}>Ask about a large party</a>.</p>}
                </>
              )}
            </section>
          )}
          {showNative && (
          <section aria-label={`Reserve at ${venue.name}`} className={styles.booking}>
            <div className={styles.formGrid}>
              {guests}
              <label>
                <span>
                  <CalendarDays size={14} /> Date
                </span>
                <input
                  type="date"
                  aria-label="Reservation date"
                  value={date}
                  disabled={match.kind === "fixture"}
                  min={today}
                  max={addDays(today, data?.advanceDays || 30)}
                  onChange={(e) => {
                    if (e.target.value) {
                      setDate(e.target.value);
                      setShowAll(false);
                    }
                  }}
                />
              </label>
            </div>
            <div className={styles.formGrid}>
              <label>
                <span>{program && fixture ? "Preferred arrival" : "Near"}</span>
                <input
                  type="time"
                  step={900}
                  value={timePreference}
                  onChange={(e) => setTimePreference(e.target.value)}
                />
              </label>
              <label>
                <span>Seating</span>
                <select
                  value={area}
                  onChange={(e) => setArea(e.target.value as Area | "any")}
                >
                  <option value="any">Anywhere</option>
                  {Object.entries(AREAS).map(([key, name]) => (
                    <option value={key} key={key}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {program && fixture && nearKickoff && <p className={programStyles.cue}>Suggested arrival is {timeLabel(nearKickoff)}. Kickoff is at {timeLabel(fixture.time)}.</p>}
            <div
              className={styles.availability}
              aria-live="polite"
              aria-busy={loading}
            >
              <div className={styles.availabilityLabel}>
                <span>{loading ? "Checking tables…" : "AVAILABLE TIMES"}</span>
                <span>{venue.timeZone}</span>
              </div>
              <ErrorMessage error={error} />
              {error && (
                <button
                  className={styles.secondaryButton}
                  onClick={() => setRefresh((v) => v + 1)}
                >
                  Try again
                </button>
              )}
              {loading ? (
                <div className={styles.skeletonSlots}>
                  {Array.from({ length: 6 }, (_, i) => (
                    <span key={i} />
                  ))}
                </div>
              ) : data && !data.enabled ? (
                <div className={styles.empty}>
                  <h3>Online booking is closed.</h3>
                  <p>Contact the venue for assistance.</p>
                  <a
                    href={`mailto:${venue.contactEmail}`}
                    className={styles.primaryButton}
                  >
                    Contact the venue <ArrowUpRight size={15} />
                  </a>
                </div>
              ) : data && slots.length ? (
                <>
                  <div className={styles.slots}>
                    {slots.map((slot) => (
                      <Button
                        key={slot.time}
                        aria-label={`Reserve at ${timeLabel(slot.time)}`}
                        onClick={() => select(slot.time)}
                      >
                        <strong>{timeLabel(slot.time)}</strong>
                        <span>{area === "any" ? "Table" : AREAS[area]}</span>
                      </Button>
                    ))}
                  </div>
                  {data.slots.length > 9 && (
                    <button
                      className={styles.textButton}
                      onClick={() => setShowAll(!showAll)}
                    >
                      {showAll
                        ? "Show fewer times"
                        : `See all ${data.slots.length} times`}{" "}
                      <ChevronRight size={14} />
                    </button>
                  )}
                </>
              ) : data ? (
                <div className={styles.empty}>
                  <h3>No tables available.</h3>
                  <p>Try another date, party size, or seating area.</p>
                </div>
              ) : null}
            </div>
            {data?.enabled && (
              <div className={styles.waitlist}>
                <div>
                  <strong>Need another time?</strong>
                  <p>Request a spot on the waitlist.</p>
                </div>
                <Button
                  className={styles.secondaryButton}
                  onClick={() => select(timePreference, true)}
                >
                  Join waitlist
                </Button>
              </div>
            )}
            <p className={styles.bookingFoot}>
              For parties of more than {maxParty}, <a href={program ? inquiryHref : `mailto:${venue.contactEmail}`}>{program ? "ask about a large party" : "contact the venue"}</a>.{" "}
              <a href={`mailto:${venue.contactEmail}`}>Need help?</a>
            </p>
          </section>
          )}
        </>
      )}
      <span className={styles.notice} role="status">
        {notice}
      </span>
      {selection && (
        <Modal
          busy={busy}
          title={selectionTitle}
          onClose={() => {
            if (!busy) setSelection(null);
          }}
        >
          <form onSubmit={book} className={styles.bookingForm}>
            <div className={styles.bookingSummary}>
              <strong>{venue.name}</strong>
              <span>
                {dateLabel(date)} · {route === "external" && !handoffTime ? "Choose a time at checkout" : timeLabel(selection.time)} · {partySize}{" "}
                {partySize === 1 ? "guest" : "guests"}
              </span>
              {(venue.features.fixtures || (match && match.kind !== "none")) && <small>{matchLabel(match || undefined)}</small>}
              <small>
                {route === "request" ? "If eligible, verify the request by email. Staff confirm tables separately."
                  : route === "external" ? "You’ll confirm your table on the booking provider’s site."
                  : selection.waitlist
                  ? "A waitlist request is not a confirmed reservation."
                  : `${data?.duration || 90} minute visit · ${venue.timeZone}`}
              </small>
              {due > 0 && data?.deposit && (
                <small>
                  <strong>{moneyLabel(due, data.deposit.currency)} deposit today</strong> ({moneyLabel(data.deposit.perGuest, data.deposit.currency)} per guest). It comes off your bill.{" "}
                  {data.deposit.refundHours > 0 ? `Refunded if you cancel at least ${data.deposit.refundHours} hours before.` : "Refunded if you cancel before your visit."}
                </small>
              )}
            </div>
            {selection.waitlist && (
              <label>
                Preferred time
                <input
                  type="time"
                  step={900}
                  value={selection.time}
                  onChange={(e) =>
                    setSelection({ ...selection, time: e.target.value })
                  }
                  required
                />
              </label>
            )}
            {route !== "external" && <label>
              Full name
              <Input
                name="name"
                autoComplete="name"
                data-agent-secret
                required
                minLength={2}
                maxLength={100}
                placeholder="Your first and last name"
              />
            </label>}
            <div className={styles.formGrid}>
              <label>
                Email
                <Input
                  name="email"
                  type="email"
                  autoComplete="email"
                  data-agent-secret
                  required
                  maxLength={254}
                  placeholder="you@example.com"
                />
              </label>
              <label>
                {needsPhone ? "Mobile number" : "Phone (optional)"}
                <Input
                  name="phone"
                  type="tel"
                  autoComplete="tel"
                  data-agent-secret
                  required={needsPhone}
                  minLength={7}
                  maxLength={32}
                  placeholder="(212) 555-0100"
                />
              </label>
            </div>
            {route === "native" && <label>
              Seating requests (optional)
              <Textarea
                name="notes"
                data-agent-secret
                defaultValue={initialNotes}
                maxLength={1000}
                rows={3}
                placeholder="Anything we need to arrange for this visit?"
              />
            </label>}
            {program && route !== "request" && team && fixture?.proof && <SupporterConsent key={`${fixture.id}:${side}`} team={team} onJoinChange={setJoining} />}
            {!program && team && (
              <label className={styles.checkRow}>
                <input type="checkbox" name="teamUpdates" />
                <span>Email me when {team} are showing at {venue.name} again. Optional; you can stop it from your reservation link.</span>
              </label>
            )}
            <label className={styles.honeypot} aria-hidden="true">
              Website
              <input name="website" tabIndex={-1} autoComplete="off" />
            </label>
            <ErrorMessage error={bookingError} />
            <p className={styles.finePrint}>
              {route === "external"
                ? `Use the same contact details at checkout so ${venue.name} can match your booking to your selection.`
                : route === "request" ? "We use your email and mobile number to verify your supporter standing."
                : `Contact details are used to manage your reservation. ${venue.name} keeps venue-only visit history. You can change or cancel using your private confirmation link.`}
              {program && fixture && route !== "request" && <> We record your selection on matched visits and count completed matches toward club standing. Joining and email updates are optional.</>}
              {program && venue.program.privacyUrl && <> <a href={venue.program.privacyUrl}>Privacy policy</a>.</>}
            </p>
            <Button
              type="submit"
              className={styles.primaryButton}
              disabled={busy}
              data-agent-confirm={
                route === "request" ? "Sends an early-access request to the venue"
                  : route === "external" ? "Sends your match and contact details to the venue and opens its booking provider"
                  : selection.waitlist ? "Sends your waitlist request"
                  : due > 0 ? "Holds your table and opens the deposit form" : "Confirms your reservation"
              }
            >
              {busy
                ? "Saving your spot…"
                : route === "request" ? "Send early-access request"
                : route === "external" ? "Continue to booking provider"
                : selection.waitlist
                  ? "Join the waitlist"
                  : due > 0 ? "Continue to deposit" : "Confirm reservation"}
              <ChevronRight size={16} aria-hidden="true" />
            </Button>
          </form>
        </Modal>
      )}
      {paying && (
        <Modal busy={busy} title="Pay your deposit" onClose={() => { if (!busy) { setPaying(null); setNotice("Your table is held for a few minutes. Book again to pay the deposit."); } }}>
          <div className={styles.bookingForm}>
            <div className={styles.bookingSummary}>
              <strong>{moneyLabel(paying.payment.amount, paying.payment.currency)} deposit</strong>
              <span>{dateLabel(paying.reservation.date)} · {timeLabel(paying.reservation.time)} · {paying.reservation.partySize} guests</span>
              <small>Your table is held while you pay. The deposit comes off your bill.</small>
            </div>
            <ErrorMessage error={bookingError} />
            <PaymentSlot clientSecret={paying.payment.clientSecret} amount={paying.payment.amount} currency={paying.payment.currency} onPaid={paid} onError={setBookingError}
              fallback={<p role="alert" className={styles.error}>Card payment is not set up here. Please contact the venue.</p>} />
          </div>
        </Modal>
      )}
      {receipt && (
        <Modal
          title={
            receipt.reservation.status === "waitlisted"
              ? "Waitlist request received"
              : "Reservation confirmed"
          }
          onClose={() => setReceipt(null)}
        >
          <div className={styles.receipt}>
            <h3>
              {receipt.reservation.status === "waitlisted"
                ? "Waitlist request received"
                : "Your reservation is confirmed"}
            </h3>
            <p>
              {dateLabel(receipt.reservation.date)} ·{" "}
              {timeLabel(receipt.reservation.time)}
              <br />
              {receipt.reservation.partySize} guests · {venue.name}
            </p>
            {receipt.reservation.payment?.status === "paid" && (
              <p>{moneyLabel(receipt.reservation.payment.amount, receipt.reservation.payment.currency)} deposit paid. It comes off your bill.</p>
            )}
            <p>
              {receipt.reservation.status === "waitlisted"
                ? "We’ll contact you if a table becomes available. Your table is not yet confirmed."
                : venue.address}
            </p>
            <p className={styles.finePrint}>
              {receipt.emailed
                ? "Your confirmation email is on its way."
                : "Email was not sent. Save your private link below to manage this reservation."}
            </p>
            <a href={managementLink} className={styles.primaryButton} data-agent-hidden>
              Manage your reservation <ArrowUpRight size={16} />
            </a>
            <button
              className={styles.secondaryButton}
              data-agent-hidden
              onClick={() => copyLink(managementLink)}
            >
              Copy private reservation link
            </button>
            {receipt.reservation.status !== "waitlisted" && (
              <button
                className={styles.textButton}
                onClick={() => downloadCalendar(receipt.reservation)}
              >
                Add to calendar <CalendarDays size={16} />
              </button>
            )}
          </div>
        </Modal>
      )}
    </div>
  );
}
