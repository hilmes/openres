"use client";
import { venue } from "@/config/venue";
import { useEffect, useState, type FormEvent } from "react";
import { ArrowLeft, CalendarDays, Check, MapPin } from "lucide-react";
import {
  addDays,
  dateLabel,
  editedMatchPreference,
  matchLabel,
  moneyLabel,
  matchRequestValue,
  ONLINE_PARTY_LIMIT,
  STATUS_LABEL,
  supportedTeam,
  timeLabel,
  venueNow,
  type GuestReservation,
} from "@/lib/openres/model";
import { api, Brand, downloadCalendar, ErrorMessage, Modal } from "./shared";
import { usePaths } from "./paths";
import { usePublicDemo } from "./PublicDemo";
import { PaymentSlot } from "./payment";
import styles from "./openres.module.css";

type DepositForm = { clientSecret: string; amount: number; currency: string; expiresAt?: string };
type ReservationView = { reservation: GuestReservation; depositPayable?: boolean };

function paidNotice(emailed: boolean) {
  return emailed
    ? "Deposit paid. Your reservation is confirmed and we’ve emailed the details."
    : "Deposit paid. Your reservation is confirmed. Email was not sent; keep this link for your records.";
}
export function ManagePage() {
  const paths = usePaths();
  const publicDemo = usePublicDemo();
  const [key, setKey] = useState({ id: "", token: "" });
  const [reservation, setReservation] = useState<GuestReservation | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<"edit" | "cancel" | null>(null);
  // The server says whether an unpaid deposit can still be paid here; the card form, once it is.
  const [payable, setPayable] = useState(false);
  const [paying, setPaying] = useState<DepositForm | null>(null);
  const [editTeam, setEditTeam] = useState<string | undefined>();
  const [loadedAt] = useState(() => Date.now());
  useEffect(() => {
    const [id, token] = window.location.hash.slice(1).split(".");
    if (!id || !token) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- The private URL fragment is only available after the browser mounts.
      setError(
        "Open the complete private link from your reservation confirmation.",
      );
      setLoading(false);
      return;
    }
    setKey({ id, token });
    const controller = new AbortController();
    api<ReservationView>(
      `${paths.api}/reservations/${id}`,
      {
        headers: { Authorization: `Bearer ${token}` },
        signal: controller.signal,
      },
    )
      .then((data) => {
        setReservation(data.reservation);
        setPayable(!!data.depositPayable);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [paths.api]);
  async function update(changes: Record<string, unknown>, successMessage?: string) {
    if (!reservation || busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const data = await api<ReservationView & { emailed: boolean }>(`${paths.api}/reservations/${key.id}`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${key.token}` },
        body: JSON.stringify({ ...changes, version: reservation.version }),
      });
      setReservation(data.reservation);
      setPayable(!!data.depositPayable);
      setDialog(null);
      setNotice(
        successMessage ?? (data.emailed
          ? "Your reservation is updated. We’ve emailed the details."
          : "Your reservation is updated. Email was not sent; keep this link for your records."),
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function refresh() {
    setPaying(null);
    setPayable(false);
    const fresh = await api<ReservationView>(`${paths.api}/reservations/${key.id}`, { headers: { Authorization: `Bearer ${key.token}` } }).catch(() => null);
    if (fresh) {
      setReservation(fresh.reservation);
      setPayable(!!fresh.depositPayable);
    }
  }
  /** Ask for the unfinished payment back. If it went through meanwhile, the booking is simply confirmed. */
  async function resumeDeposit() {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const data = await api<{ reservation: GuestReservation; emailed: boolean; payment?: DepositForm }>(`${paths.api}/reservations/${key.id}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${key.token}` },
        body: JSON.stringify({ resume: true }),
      });
      setReservation(data.reservation);
      if (data.payment) setPaying(data.payment);
      else {
        setPayable(false);
        if (data.reservation.status === "confirmed" && data.reservation.payment?.status === "paid") setNotice(paidNotice(data.emailed));
      }
    } catch (e) {
      setError((e as Error).message);
      // The time ran out or the provider cannot resume.
      if ((e as { status?: number }).status === 409) await refresh();
    } finally {
      setBusy(false);
    }
  }
  /** The provider's form finished. The server asks the provider before confirming anything. */
  async function depositPaid() {
    setBusy(true);
    setError("");
    try {
      const data = await api<{ reservation: GuestReservation; emailed: boolean }>(`${paths.api}/reservations/${key.id}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${key.token}` },
        body: "{}",
      });
      setReservation(data.reservation);
      setPaying(null);
      setPayable(false);
      setNotice(paidNotice(data.emailed));
    } catch (e) {
      setError((e as Error).message);
      if ((e as { status?: number }).status === 409) await refresh();
    } finally {
      setBusy(false);
    }
  }
  function edit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    void update({
      date: form.get("date"),
      time: form.get("time"),
      partySize: Number(form.get("partySize")),
      notes: form.get("notes"),
      match: form.has("match") ? editedMatchPreference(
        reservation?.match,
        String(form.get("match") || ""),
        form.get("side") ?? undefined,
      ) : reservation?.match,
      ...(form.has("side") ? { teamUpdates: form.get("teamUpdates") === "on" } : {}),
    });
  }
  // Shown only while the hold is live; the server decides again when the guest confirms.
  const offerUntil = reservation?.offer && Date.parse(reservation.offer.expiresAt) > loadedAt
    ? new Date(reservation.offer.expiresAt).toLocaleTimeString(venue.locale, { hour: "numeric", minute: "2-digit", timeZone: venue.timeZone })
    : "";
  const clock = (iso?: string) => (iso ? new Date(iso).toLocaleTimeString(venue.locale, { hour: "numeric", minute: "2-digit", timeZone: venue.timeZone }) : "");
  const refundCutoff = (iso: string) => new Date(iso).toLocaleString(venue.locale, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: venue.timeZone });
  const depositPending = reservation?.payment?.status === "pending";
  const awaitingDeposit = reservation?.status === "confirmed" && depositPending;
  const payUntil = payable && awaitingDeposit ? clock(reservation.payment?.expiresAt) : "";
  return (
    <div className={styles.guest} data-openres-private>
      <header className={styles.guestHeader}>
        <Brand />
        <a href={paths.book}>
          <ArrowLeft size={16} /> Back to {venue.name}
        </a>
      </header>
      <main className={styles.manage}>
        <span className={styles.eyebrow}>YOUR RESERVATION</span>
        <h1>Your reservation</h1>
        <ErrorMessage error={dialog || paying ? "" : error} />
        {loading && <p>Finding your reservation…</p>}
        {reservation && (
          <div className={styles.manageCard}>
            <span className={styles.status} data-status={awaitingDeposit ? undefined : reservation.status}>
              {awaitingDeposit ? "Awaiting deposit" : STATUS_LABEL[reservation.status]}
            </span>
            <h2>{reservation.name}</h2>
            <p className={styles.manageDate}>
              {dateLabel(reservation.date)}
              <br />
              {timeLabel(reservation.time)} · {reservation.partySize} guests
            </p>
            {(venue.features.fixtures || reservation.match?.kind !== "none") && <p>{matchLabel(reservation.match)}</p>}
            {reservation.teamUpdates && (
              <p>
                You asked to hear when {reservation.teamUpdates.team} are showing again.{" "}
                <button type="button" className={styles.secondaryButton} disabled={busy} onClick={() => update({ teamUpdates: false }, "Team emails stopped.")}>Stop team emails</button>
              </p>
            )}
            {reservation.smsConsent && (
              <p>
                You requested texts for this reservation.{" "}
                <button type="button" className={styles.secondaryButton} disabled={busy} onClick={() => update({ smsConsent: false }, "Reservation texts stopped.")}>Stop reservation texts</button>
              </p>
            )}
            <p>{venue.timeZone} · {reservation.duration} minute visit</p>
            <p>
              <MapPin size={16} /> {venue.address}
            </p>
            {reservation.status === "waitlisted" && (offerUntil ? (
              <div className={styles.success} role="status">
                <span>
                  <strong>A table is ready for you.</strong> We are holding it until {offerUntil}. After that it goes to the next party.
                </span>
                <button className={styles.primaryButton} disabled={busy} onClick={() => update({ status: "confirmed" })}>
                  {busy ? "Confirming…" : "Confirm my table"}
                </button>
              </div>
            ) : (
              <p className={styles.error}>
                You’re on the waitlist. A table is not yet confirmed.
              </p>
            ))}
            {reservation.payment && (
              <p>
                {moneyLabel(reservation.payment.amount, reservation.payment.currency)} deposit:{" "}
                {({
                  pending: reservation.status === "cancelled"
                    ? "cancellation is pending with the payment provider."
                    : payUntil
                      ? `not paid yet. Your table is held until ${payUntil}; after that it is released.`
                      : "not completed. This booking is released if it is not paid. Book again to pay.",
                  paid: reservation.status === "cancelled"
                    ? "paid. Contact the venue about your refund."
                    : `paid. It comes off your bill. Refunded if you cancel before ${refundCutoff(reservation.payment.refundableUntil)}.`,
                  applied: "applied to your bill.",
                  refunded: "refunded.",
                  forfeited: "kept under the cancellation policy.",
                  void: "not taken.",
                })[reservation.payment.status]}
              </p>
            )}
            {payUntil && (
              <div className={styles.success} role="status">
                <span>
                  <strong>Finish paying to keep this table.</strong>
                </span>
                <button className={styles.primaryButton} disabled={busy} onClick={() => void resumeDeposit()}>
                  {busy && !paying ? "Opening payment…" : "Pay the deposit"}
                </button>
              </div>
            )}
            {reservation.notes && (
              <div className={styles.guestNote}>
                <strong>Your notes</strong>
                <p>{reservation.notes}</p>
              </div>
            )}
            <div className={styles.actions}>
              {["confirmed", "waitlisted"].includes(reservation.status) && (
                <>
                    <button
                    className={styles.primaryButton}
                    onClick={() => {
                      setError("");
                      setEditTeam(supportedTeam(reservation.match) ?? undefined);
                      setDialog("edit");
                    }}
                  >
                    Change reservation
                  </button>
                  <button
                    className={styles.secondaryButton}
                    onClick={() => {
                      setError("");
                      setDialog("cancel");
                    }}
                  >
                    Cancel reservation
                  </button>
                </>
              )}
              {!depositPending && ["confirmed", "arrived"].includes(reservation.status) && (
                <button
                  className={styles.textButton}
                  onClick={() => downloadCalendar(reservation)}
                >
                  <CalendarDays size={16} /> Add to calendar
                </button>
              )}
            </div>
            <p className={styles.finePrint}>
              Keep this link private. Anyone with it can manage this
              reservation.
              {publicDemo ? " Your link expires at the next hourly reset." : <>
                <br />
                Need a hand?{" "}
                <a href={`mailto:${venue.contactEmail}`}>{venue.contactEmail}</a>
              </>}
            </p>
          </div>
        )}
        {notice && (
          <p className={styles.success} role="status">
            <Check size={16} />
            {notice}
          </p>
        )}
        {paying && reservation && (
          <Modal busy={busy} title="Pay your deposit" onClose={() => { if (!busy) setPaying(null); }}>
            <div className={styles.bookingForm}>
              <div className={styles.bookingSummary}>
                <strong>{moneyLabel(paying.amount, paying.currency)} deposit</strong>
                <span>{dateLabel(reservation.date)} · {timeLabel(reservation.time)} · {reservation.partySize} guests</span>
                <small>Your table is held until {clock(paying.expiresAt)}. The deposit comes off your bill.</small>
                {reservation.payment && <small>Cancel before {refundCutoff(reservation.payment.refundableUntil)} for a refund.</small>}
              </div>
              <ErrorMessage error={error} />
              <PaymentSlot clientSecret={paying.clientSecret} amount={paying.amount} currency={paying.currency} onPaid={() => void depositPaid()} onError={setError}
                fallback={<p role="alert" className={styles.error}>Card payment is not set up here. Please contact the venue.</p>} />
            </div>
          </Modal>
        )}
        {dialog && reservation && (
          <Modal
            busy={busy}
            title={
              dialog === "edit"
                ? "Change your reservation"
                : "Cancel your reservation?"
            }
            onClose={() => {
              if (!busy) setDialog(null);
            }}
          >
            <ErrorMessage error={error} />
            {dialog === "cancel" ? (
              <div className={styles.bookingForm}>
                <p>
                  Your table for {reservation.partySize} on{" "}
                  {dateLabel(reservation.date)} at {timeLabel(reservation.time)}{" "}
                  will be released.
                </p>
                <button
                  disabled={busy}
                  className={styles.dangerButton}
                  onClick={() => update({ status: "cancelled" })}
                >
                  {busy ? "Cancelling…" : "Yes, cancel reservation"}
                </button>
                <button
                  className={styles.secondaryButton}
                  disabled={busy}
                  onClick={() => setDialog(null)}
                >
                  Keep my reservation
                </button>
              </div>
            ) : (
              <form onSubmit={edit} className={styles.bookingForm}>
                <p>
                  We’ll check availability before saving. Your existing table
                  stays reserved if the new time isn’t available.
                </p>
                <div className={styles.formGrid}>
                  <label>
                    Date
                    <input
                      name="date"
                      type="date"
                      defaultValue={reservation.date}
                      min={venueNow().date}
                      max={addDays(venueNow().date, 90)}
                      required
                    />
                  </label>
                  <label>
                    Time
                    <input
                      name="time"
                      type="time"
                      step={900}
                      defaultValue={reservation.time}
                      required
                    />
                  </label>
                </div>
                <label>
                  Guests
                  <select name="partySize" defaultValue={reservation.partySize}>
                    {/* A party staff booked above the online limit keeps its size as an option. */}
                    {Array.from({ length: Math.max(ONLINE_PARTY_LIMIT, reservation.partySize) }, (_, i) => (
                      <option key={i} value={i + 1}>
                        {i + 1} guests
                      </option>
                    ))}
                  </select>
                </label>
                {(venue.features.fixtures || reservation.match?.kind !== "none") && <label>
                  Match preference (blank = no preference)
                  <input
                    name="match"
                    defaultValue={matchRequestValue(reservation.match)}
                    maxLength={240}
                  />
                </label>}
                {reservation.match?.kind === "fixture" && <label>
                  Supporting
                  <select name="side" defaultValue={reservation.match.side || "neutral"} onChange={(event) => {
                    const side = event.currentTarget.value;
                    const match = reservation.match;
                    setEditTeam(match?.kind === "fixture" && (side === "home" || side === "away") ? match.fixture[side] : undefined);
                  }}>
                    <option value="home">{reservation.match.fixture.home}</option>
                    <option value="away">{reservation.match.fixture.away}</option>
                    <option value="neutral">Neutral</option>
                  </select>
                </label>}
                {editTeam && <label key={editTeam} className={styles.checkRow}>
                  <input type="checkbox" name="teamUpdates" defaultChecked={reservation.teamUpdates?.team === editTeam} />
                  <span>Email me when {editTeam} are showing at {venue.name} again.</span>
                </label>}
                {!publicDemo && <label>
                  Your notes
                  <textarea
                    name="notes"
                    maxLength={1000}
                    rows={3}
                    defaultValue={reservation.notes}
                  />
                </label>}
                <button className={styles.primaryButton} disabled={busy}>
                  {busy ? "Checking your table…" : "Save changes"}
                </button>
              </form>
            )}
          </Modal>
        )}
      </main>
    </div>
  );
}
