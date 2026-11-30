"use client";
import { venue } from "@/config/venue";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { ArrowUpRight, CalendarDays, ChevronRight, Users } from "lucide-react";
import {
  addDays,
  AREAS,
  ONLINE_PARTY_LIMIT,
  depositDue,
  moneyLabel,
  dateLabel,
  matchLabel,
  supportedTeam,
  minutes,
  timeLabel,
  venueNow,
  type Area,
  type GuestReservation,
  type BookingFixture,
  type MatchPreference,
  type Settings,
} from "@/lib/openres/model";
import { smsNumber } from "@/lib/openres/sms-phone";
import { api, downloadCalendar, ErrorMessage, Modal } from "./shared";
import { MatchPicker } from "./MatchPicker";
import { usePaths } from "./paths";
import { usePublicDemo } from "./PublicDemo";
import { PaymentSlot } from "./payment";
import styles from "./openres.module.css";

type Availability = {
  slots: { time: string; areas: Area[] }[];
  enabled: boolean;
  advanceDays: number;
  duration: number;
  local: boolean;
  smsEnabled?: boolean;
  deposit?: Settings["deposit"] & { currency: string };
};
type PaymentStep = Receipt & { payment: { clientSecret: string; amount: number; currency: string; expiresAt?: string; resumable?: boolean } };
type Receipt = {
  reservation: GuestReservation;
  token: string;
  emailed: boolean;
};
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
  const publicDemo = usePublicDemo();
  const [match, setMatch] = useState<MatchPreference | null>(
    initialMatch || (venue.features.fixtures || fixtures || initialFixtureId ? null : { kind: "none" }),
  );
  const [allowPrefill, setAllowPrefill] = useState(true);
  const [today] = useState(() => venueNow().date);
  const [date, setDate] = useState(
    initialMatch?.kind === "fixture"
      ? initialMatch.fixture.date
      : initialDate || today,
  );
  // A host site may prefill a size larger than guests can book online; offer the largest that is.
  const [partySize, setPartySize] = useState(Math.min(Math.max(1, initialPartySize), ONLINE_PARTY_LIMIT));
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
  const [paymentClosed, setPaymentClosed] = useState(false);
  // A guest who closed the card form while the provider can resume it: their table is still held.
  const [held, setHeld] = useState<PaymentStep | null>(null);
  const [busy, setBusy] = useState(false);
  const [wantsSms, setWantsSms] = useState(false);
  const [bookingError, setBookingError] = useState("");
  const [conflict, setConflict] = useState<{ time: string; availability: Availability | null } | null>(null);
  const [notice, setNotice] = useState("");
  const [showAll, setShowAll] = useState(false);
  const requestId = useRef("");
  const requestKey = useRef("");
  const [refresh, setRefresh] = useState(0);
  const chooseMatch = useCallback((choice: MatchPreference) => {
    setMatch(choice);
    if (choice.kind === "fixture") {
      setDate(choice.fixture.date);
      setTimePreference(choice.fixture.time);
    }
    setShowAll(false);
  }, []);
  useEffect(() => {
    if (!match) return;
    const abort = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Clear old availability before fetching the newly selected date/party.
    setLoading(true);
    setError("");
    setData(null);
    api<Availability>(
      `${paths.api}/availability?date=${date}&partySize=${partySize}&area=${area}`,
      { signal: abort.signal },
    )
      .then((availability) => {
        if (!abort.signal.aborted) setData(availability);
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [date, partySize, area, refresh, match, paths.api]);
  const changeBookingIntent = (time: string, waitlist: boolean) => {
    requestId.current = crypto.randomUUID();
    requestKey.current = crypto.randomUUID();
    setBookingError("");
    setSelection({ time, waitlist });
  };
  const select = (time: string, waitlist = false) => {
    setConflict(null);
    setWantsSms(false);
    changeBookingIntent(time, waitlist);
  };
  const refreshAvailability = () => {
    setLoading(true);
    setError("");
    setRefresh((v) => v + 1);
  };
  const alternatives = conflict && !loading && !error && data?.enabled
    ? data.slots.filter((slot) => slot.time !== conflict.time)
    : [];
  const needsAlternate = Boolean(conflict && !selection?.waitlist &&
    !alternatives.some((slot) => slot.time === selection?.time));
  const book = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selection || busy || needsAlternate) return;
    setBookingError("");
    const form = new FormData(event.currentTarget);
    if (wantsSms && !smsNumber(String(form.get("phone") || "").trim())) {
      setBookingError("Enter a phone number with its country code to receive texts.");
      return;
    }
    setBusy(true);
    // A lost response can still mean the booking succeeded. Retry this choice with its original key.
    setConflict(null);
    try {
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
          phone: form.get("phone"),
          ...(wantsSms ? { smsConsent: true } : {}),
          notes: form.get("notes"),
          website: form.get("website"),
          match,
          teamUpdates: form.get("teamUpdates") === "on",
          waitlist: selection.waitlist,
        }),
      });
      setSelection(null);
      setRefresh((v) => v + 1);
      // With a deposit due, the booking is only held until the card form completes.
      if (result.payment) {
        setPaymentClosed(false);
        setPaying(result as PaymentStep);
        return;
      }
      setReceipt(result);
      onBooked?.(result.reservation);
    } catch (e) {
      const failure = e as Error & { status?: number; code?: string };
      setBookingError(failure.message);
      if (failure.status === 409 && failure.code === "slot_unavailable") {
        setConflict({ time: selection.time, availability: data });
        refreshAvailability();
      }
    } finally {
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
      if ((e as { status?: number }).status === 409) {
        setPaymentClosed(true);
        setRefresh((v) => v + 1);
      }
    } finally {
      setBusy(false);
    }
  };
  const formAvailability = data ?? conflict?.availability;
  const due = match && !selection?.waitlist && formAvailability?.deposit
    ? depositDue({ partySize, match }, { deposit: formAvailability.deposit })
    : 0;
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
  const linkTo = (step: Receipt | null) =>
    step
      ? `${typeof window !== "undefined" ? window.location.origin : ""}${paths.manage}#${step.reservation.id}.${step.token}`
      : "";
  const managementLink = linkTo(receipt);
  const heldUntil = held?.payment.expiresAt
    ? new Date(held.payment.expiresAt).toLocaleTimeString(venue.locale, { hour: "numeric", minute: "2-digit", timeZone: venue.timeZone })
    : "";
  return (
    <div
      className={`${styles.guest} ${styles.widget} ${className}`}
      data-openres-private
    >
      {!match ? (
        <MatchPicker
          fixtures={fixtures}
          initialFixtureId={allowPrefill ? initialFixtureId : undefined}
          onSelect={chooseMatch}
        />
      ) : (
        <>
          {(venue.features.fixtures || fixtures || initialMatch || initialFixtureId) && <div className={styles.chosenMatch}>
            <div>
              <small>MATCH PREFERENCE</small>
              <strong>{matchLabel(match)}</strong>
              {match.kind === "fixture" && (
                <small>
                  {dateLabel(match.fixture.date)} ·{" "}
                  {timeLabel(match.fixture.time)} kickoff
                </small>
              )}
            </div>
            {match.kind === "fixture" && (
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
            <button
              className={styles.textButton}
              onClick={() => {
                setAllowPrefill(false);
                setMatch(null);
                setData(null);
              }}
            >
              Change
            </button>
          </div>}
          <section aria-label={`Reserve at ${venue.name}`} className={styles.booking}>
            <div className={styles.formGrid}>
              <label>
                <span>
                  <Users size={14} /> Guests
                </span>
                <select
                  value={partySize}
                  onChange={(e) => setPartySize(Number(e.target.value))}
                >
                  {Array.from({ length: ONLINE_PARTY_LIMIT }, (_, i) => (
                    <option key={i} value={i + 1}>
                      {i + 1} {i ? "guests" : "guest"}
                    </option>
                  ))}
                </select>
              </label>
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
                <span>Near</span>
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
                  {!publicDemo && <>
                    <p>Contact the venue for assistance.</p>
                    <a
                      href={`mailto:${venue.contactEmail}`}
                      className={styles.primaryButton}
                    >
                      Contact the venue <ArrowUpRight size={15} />
                    </a>
                  </>}
                </div>
              ) : data && slots.length ? (
                <>
                  <div className={styles.slots}>
                    {slots.map((slot) => (
                      <button
                        key={slot.time}
                        aria-label={`Reserve at ${timeLabel(slot.time)}`}
                        onClick={() => select(slot.time)}
                      >
                        <strong>{timeLabel(slot.time)}</strong>
                        <span>{area === "any" ? "Table" : AREAS[area]}</span>
                      </button>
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
                <button
                  className={styles.secondaryButton}
                  onClick={() => select(timePreference, true)}
                >
                  Join waitlist
                </button>
              </div>
            )}
            {!publicDemo && <p className={styles.bookingFoot}>
              For parties of more than {ONLINE_PARTY_LIMIT}, <a href={`mailto:${venue.contactEmail}`}>contact the venue</a>.{" "}
              <a href={`mailto:${venue.contactEmail}`}>Need help?</a>
            </p>}
          </section>
        </>
      )}
      <span className={styles.notice} role="status">
        {notice}
      </span>
      {selection && (
        <Modal
          busy={busy}
          title={
            selection.waitlist ? "Join the waitlist" : `Reserve at ${venue.name}`
          }
          onClose={() => {
            if (!busy) setSelection(null);
          }}
        >
          <form onSubmit={book} className={styles.bookingForm}>
            <div className={styles.bookingSummary}>
              <strong>{venue.name}</strong>
              <span>
                {dateLabel(date)} · {timeLabel(selection.time)} · {partySize}{" "}
                guests
              </span>
              {(venue.features.fixtures || (match && match.kind !== "none")) && <small>{matchLabel(match || undefined)}</small>}
              <small>
                {selection.waitlist
                  ? "A waitlist request is not a confirmed reservation."
                  : `${formAvailability?.duration || 90} minute visit · ${venue.timeZone}`}
              </small>
              {due > 0 && formAvailability?.deposit && (
                <small>
                  <strong>{moneyLabel(due, formAvailability.deposit.currency)} deposit today</strong> ({moneyLabel(formAvailability.deposit.perGuest, formAvailability.deposit.currency)} per guest). It comes off your bill.{" "}
                  {formAvailability.deposit.refundHours > 0 ? `Refunded if you cancel at least ${formAvailability.deposit.refundHours} hours before.` : "Refunded if you cancel before your visit."}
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
                  disabled={busy}
                  onChange={(e) => setSelection({ ...selection, time: e.target.value })}
                  required
                />
              </label>
            )}
            {!publicDemo && <>
              <label>
                Full name
                <input
                  name="name"
                  autoComplete="name"
                  required
                  minLength={2}
                  maxLength={100}
                  placeholder="Your first and last name"
                />
              </label>
              <div className={styles.formGrid}>
                <label>
                  Email
                  <input
                    name="email"
                    type="email"
                    autoComplete="email"
                    required
                    maxLength={254}
                    placeholder="you@example.com"
                  />
                </label>
                <label>
                  {wantsSms ? "Phone with country code" : "Phone (optional)"}
                  <input
                    name="phone"
                    type="tel"
                    autoComplete="tel"
                    minLength={7}
                    maxLength={32}
                    required={wantsSms}
                    placeholder={wantsSms ? "+1 212 555 0100" : "(212) 555-0100"}
                  />
                </label>
              </div>
              {(formAvailability?.smsEnabled || wantsSms) && (
                <label className={styles.checkRow}>
                  <input type="checkbox" checked={wantsSms} onChange={(event) => setWantsSms(event.currentTarget.checked)} />
                  <span>Text me a confirmation and reminder for this reservation from {venue.name}. Optional. Message and data rates may apply. Reply STOP to opt out.</span>
                </label>
              )}
              <label>
                Seating requests (optional)
                <textarea
                  name="notes"
                  defaultValue={initialNotes}
                  maxLength={1000}
                  rows={3}
                  placeholder="Anything we need to arrange for this visit?"
                />
              </label>
              {supportedTeam(match) && (
                <label className={styles.checkRow}>
                  <input type="checkbox" name="teamUpdates" />
                  <span>Email me when {supportedTeam(match)} are showing at {venue.name} again. Optional; you can stop it from your reservation link.</span>
                </label>
              )}
            </>}
            <label className={styles.honeypot} aria-hidden="true">
              Website
              <input name="website" tabIndex={-1} autoComplete="off" />
            </label>
            <ErrorMessage error={bookingError} />
            {conflict && !selection.waitlist && (
              <>
                {loading && <p role="status">Checking for other times…</p>}
                {error && (
                  <>
                    <ErrorMessage error={error} />
                    <button type="button" className={styles.secondaryButton} onClick={refreshAvailability}>
                      Try again
                    </button>
                  </>
                )}
                {alternatives.length > 0 && (
                  <label>
                    Choose another time
                    <select
                      required
                      disabled={busy}
                      value={needsAlternate ? "" : selection.time}
                      onChange={(event) => changeBookingIntent(event.target.value, false)}
                    >
                      <option value="" disabled>Select a time</option>
                      {alternatives.map((slot) => (
                        <option key={slot.time} value={slot.time}>{timeLabel(slot.time)}</option>
                      ))}
                    </select>
                  </label>
                )}
                {!loading && !error && alternatives.length === 0 && (
                  data?.enabled ? (
                    <>
                      <p role="status">No other times are available.</p>
                      <button
                        type="button"
                        className={styles.secondaryButton}
                        onClick={() => changeBookingIntent(conflict.time, true)}
                      >
                        Join waitlist
                      </button>
                    </>
                  ) : <p role="status">Online booking is closed.</p>
                )}
              </>
            )}
            <p className={styles.finePrint}>
              {publicDemo
                ? "This reservation uses a sample guest. The private link expires at the next hourly reset."
                : `Contact details are used to manage your reservation. ${venue.name} keeps venue-only visit history. You can change or cancel using your private confirmation link.`}
            </p>
            <button className={styles.primaryButton} disabled={busy || needsAlternate}>
              {busy
                ? "Saving your spot…"
                : selection.waitlist
                  ? "Join the waitlist"
                  : due > 0 ? "Continue to deposit" : "Confirm reservation"}
              <ChevronRight size={16} />
            </button>
          </form>
        </Modal>
      )}
      {paying && (
        <Modal busy={busy} title={paymentClosed ? "Check your reservation" : "Pay your deposit"} onClose={() => {
          if (busy) return;
          if (!paymentClosed) {
            if (paying.payment.resumable) setHeld(paying);
            else setNotice("Your table is held for a few minutes. Book again to pay the deposit.");
          }
          setPaying(null);
        }}>
          <div className={styles.bookingForm}>
            {paymentClosed ? (
              <>
                <ErrorMessage error={bookingError} />
                <a href={linkTo(paying)} className={styles.textButton}>Open your reservation <ArrowUpRight size={16} /></a>
              </>
            ) : (
              <>
                <div className={styles.bookingSummary}>
                  <strong>{moneyLabel(paying.payment.amount, paying.payment.currency)} deposit</strong>
                  <span>{dateLabel(paying.reservation.date)} · {timeLabel(paying.reservation.time)} · {paying.reservation.partySize} guests</span>
                  <small>Your table is held while you pay. The deposit comes off your bill.</small>
                </div>
                <ErrorMessage error={bookingError} />
                <PaymentSlot clientSecret={paying.payment.clientSecret} amount={paying.payment.amount} currency={paying.payment.currency} onPaid={paid} onError={setBookingError}
                  fallback={<p role="alert" className={styles.error}>Card payment is not set up here. Please contact the venue.</p>} />
              </>
            )}
          </div>
        </Modal>
      )}
      {held && (
        <Modal title="Your table is held" onClose={() => setHeld(null)}>
          <div className={styles.receipt}>
            <h3>Deposit not paid yet</h3>
            <p>
              {dateLabel(held.reservation.date)} · {timeLabel(held.reservation.time)}
              <br />
              {held.reservation.partySize} guests · {venue.name}
            </p>
            <p>We are holding your table until {heldUntil}. You have not been charged. After that the table is released.</p>
            <p className={styles.finePrint}>
              To pay later, keep your private link: it is the way back to this booking, and no email is sent until the deposit is paid.
            </p>
            <button className={styles.primaryButton} onClick={() => { setPaying(held); setHeld(null); }}>
              Pay the deposit now
            </button>
            <button className={styles.secondaryButton} onClick={() => copyLink(linkTo(held))}>
              Copy private reservation link
            </button>
            <a href={linkTo(held)} className={styles.textButton}>
              Open your reservation <ArrowUpRight size={16} />
            </a>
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
            <a href={managementLink} className={styles.primaryButton}>
              Manage your reservation <ArrowUpRight size={16} />
            </a>
            <button
              className={styles.secondaryButton}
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
