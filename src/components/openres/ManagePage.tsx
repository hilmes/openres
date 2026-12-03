"use client";
import { venue } from "@/config/venue";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { ArrowLeft, CalendarDays, Check, MapPin } from "lucide-react";
import {
  addDays,
  dateLabel,
  editedMatchPreference,
  matchLabel,
  moneyLabel,
  matchRequestValue,
  STATUS_LABEL,
  timeLabel,
  venueNow,
  type GuestReservation,
} from "@/lib/openres/model";
import { api, Brand, downloadCalendar, ErrorMessage, Modal } from "./shared";
import { usePaths } from "./paths";
import { PaymentSlot } from "./payment";
import styles from "./openres.module.css";

function paidNotice(emailed: boolean) {
  return emailed
    ? "Deposit paid. Your reservation is confirmed and we’ve emailed the details."
    : "Deposit paid. Your reservation is confirmed. Keep this private link for your records.";
}
export function ManagePage() {
  const paths = usePaths();
  const [key, setKey] = useState({ id: "", token: "" });
  const [reservation, setReservation] = useState<GuestReservation | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<"edit" | "cancel" | null>(null);
  const [payable, setPayable] = useState(false);
  const [paying, setPaying] = useState<{ clientSecret: string; amount: number; currency: string; expiresAt?: string } | null>(null);
  const [now, setNow] = useState(0);
  const pendingRead = useRef<AbortController | null>(null);
  const mutating = useRef(false);
  const refresh = useCallback(async (id: string, token: string) => {
    setNow(Date.now());
    if (mutating.current) return;
    pendingRead.current?.abort();
    const controller = new AbortController();
    pendingRead.current = controller;
    try {
      const data = await api<{ reservation: GuestReservation; depositPayable?: boolean }>(`${paths.api}/reservations/${id}`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setNow(Date.now());
      setReservation(data.reservation);
      setPayable(!!data.depositPayable);
      if (!data.depositPayable) setPaying(null);
    } catch (e) {
      if (!controller.signal.aborted) setError((e as Error).message);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [paths.api]);
  useEffect(() => {
    const [id, token] = window.location.hash.slice(1).split(".");
    if (!id || !token) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- The private link fragment is only available after mount.
      setError("Open the complete private link from your reservation confirmation.");
      setLoading(false);
      return;
    }
    setKey({ id, token });
    const read = () => void refresh(id, token);
    const visible = () => {
      if (document.visibilityState === "visible") read();
    };
    read();
    window.addEventListener("focus", read);
    document.addEventListener("visibilitychange", visible);
    return () => {
      pendingRead.current?.abort();
      window.removeEventListener("focus", read);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [refresh]);
  const offerDeadline = Date.parse(reservation?.offer?.expiresAt || "");
  const payDeadline = Date.parse(reservation?.payment?.expiresAt || "");
  const deadline = reservation?.status === "waitlisted" ? offerDeadline
    : reservation?.status === "confirmed" && reservation.payment?.status === "pending" ? payDeadline : NaN;
  useEffect(() => {
    if (!key.id || !Number.isFinite(deadline)) return;
    const timer = window.setTimeout(() => void refresh(key.id, key.token), Math.max(0, deadline - Date.now()));
    return () => window.clearTimeout(timer);
  }, [deadline, key, refresh]);
  function beginMutation() {
    if (mutating.current) return false;
    mutating.current = true;
    pendingRead.current?.abort();
    setBusy(true);
    setError("");
    setNotice("");
    return true;
  }
  function endMutation() {
    mutating.current = false;
    setBusy(false);
    setNow(Date.now());
  }
  async function update(changes: Record<string, unknown>) {
    if (!reservation || !beginMutation()) return;
    try {
      const data = await api<{
        reservation: GuestReservation;
        emailed: boolean;
      }>(`${paths.api}/reservations/${key.id}`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${key.token}` },
        body: JSON.stringify({ ...changes, version: reservation.version }),
      });
      setReservation(data.reservation);
      setDialog(null);
      setNotice(
        data.emailed
          ? "Your reservation is updated. We’ve emailed the details."
          : "Your reservation is updated. Email was not sent; keep this link for your records.",
      );
    } catch (e) {
      setError((e as Error).message);
      endMutation();
      if (changes.status === "confirmed") void refresh(key.id, key.token);
      return;
    }
    endMutation();
  }
  async function deposit(resume: boolean) {
    if (resume && Date.now() >= payDeadline) {
      void refresh(key.id, key.token);
      return;
    }
    if (!beginMutation()) return;
    try {
      const data = await api<{ reservation: GuestReservation; emailed: boolean; payment?: NonNullable<typeof paying> }>(`${paths.api}/reservations/${key.id}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${key.token}` },
        body: JSON.stringify(resume ? { resume: true } : {}),
      });
      setReservation(data.reservation);
      setPaying(data.payment ?? null);
      if (!data.payment) setPayable(false);
      if (data.reservation.status === "confirmed" && data.reservation.payment?.status === "paid") setNotice(paidNotice(data.emailed));
    } catch (e) {
      setError((e as Error).message);
      endMutation();
      if ((e as { status?: number }).status === 409) void refresh(key.id, key.token);
      return;
    }
    endMutation();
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
  const clock = (iso: string) => new Date(iso).toLocaleTimeString(venue.locale, {
    hour: "numeric", minute: "2-digit", timeZone: venue.timeZone, timeZoneName: "short",
  });
  const offerUntil = reservation?.offer && offerDeadline > now ? clock(reservation.offer.expiresAt) : "";
  const pendingDeposit = reservation?.payment?.status === "pending";
  const expiredUnpaid = reservation?.status === "cancelled" &&
    reservation.payment?.status === "void" && !!reservation.payment.expiresAt;
  const payUntil = pendingDeposit && reservation.status === "confirmed" && reservation.payment?.expiresAt && payDeadline > now
    ? clock(reservation.payment.expiresAt)
    : "";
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
        <ErrorMessage error={dialog || (paying && payUntil) ? "" : error} />
        {loading && <p>Finding your reservation…</p>}
        {reservation && (
          <div className={styles.manageCard}>
            <span className={styles.status} data-status={reservation.status}>
              {pendingDeposit && reservation.status === "confirmed" ? "Deposit pending" : STATUS_LABEL[reservation.status]}
            </span>
            <h2>{reservation.name}</h2>
            <p className={styles.manageDate}>
              {dateLabel(reservation.date)}
              <br />
              {timeLabel(reservation.time)} · {reservation.partySize} guests
            </p>
            {(venue.features.fixtures || reservation.match?.kind !== "none") && <p>{matchLabel(reservation.match)}</p>}
            {reservation.teamUpdates && <p>We will email you when {reservation.teamUpdates.team} are showing here again. Untick it under Change reservation to stop.</p>}
            <p>{venue.timeZone} · {reservation.duration} minute visit</p>
            <p>
              <MapPin size={16} /> {venue.address}
            </p>
            {reservation.status === "waitlisted" && (offerUntil ? (
              <div className={styles.success} role="status">
                <span>
                  <strong>A table is ready for you.</strong> We are holding it until {offerUntil}. After that it goes to the next party.
                </span>
                <button className={styles.primaryButton} disabled={busy} onClick={() => {
                  if (Date.now() < offerDeadline) void update({ status: "confirmed" });
                  else void refresh(key.id, key.token);
                }}>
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
                  pending: payUntil
                    ? `not paid yet. Your table is held until ${payUntil}; after that it is released.`
                    : reservation.status === "cancelled"
                      ? "Payment resolution is pending. Contact the venue for help."
                      : "The payment deadline has passed. Check this page for the final status of your reservation.",
                  paid: `paid. It comes off your bill. Refunded if you cancel before ${new Date(reservation.payment.refundableUntil).toLocaleString(venue.locale, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: venue.timeZone })}.`,
                  applied: "applied to your bill.",
                  refunded: "refunded.",
                  forfeited: "kept under the cancellation policy.",
                  void: "not taken.",
                })[reservation.payment.status]}
              </p>
            )}
            {payUntil && payable && (
              <div className={styles.success} role="status">
                <span>
                  <strong>Finish paying to keep this table.</strong>
                </span>
                <button className={styles.primaryButton} disabled={busy} onClick={() => void deposit(true)}>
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
            {expiredUnpaid && <p>Your payment deadline passed and the table was released.</p>}
            <div className={styles.actions}>
              {expiredUnpaid && <a href={paths.book} className={styles.primaryButton}>Find another table</a>}
              {["confirmed", "waitlisted"].includes(reservation.status) && (
                <>
                  {!pendingDeposit && (
                    <button
                      className={styles.primaryButton}
                      onClick={() => {
                        setError("");
                        setDialog("edit");
                      }}
                    >
                      Change reservation
                    </button>
                  )}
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
              {!pendingDeposit && ["confirmed", "arrived"].includes(reservation.status) && (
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
              <br />
              Need a hand?{" "}
              <a href={`mailto:${venue.contactEmail}`}>{venue.contactEmail}</a>
            </p>
          </div>
        )}
        {notice && (
          <p className={styles.success} role="status">
            <Check size={16} />
            {notice}
          </p>
        )}
        {paying && reservation && payUntil && (
          <Modal busy={busy} title="Pay your deposit" onClose={() => { if (!busy) setPaying(null); }}>
            <div className={styles.bookingForm}>
              <div className={styles.bookingSummary}>
                <strong>{moneyLabel(paying.amount, paying.currency)} deposit</strong>
                <span>{dateLabel(reservation.date)} · {timeLabel(reservation.time)} · {reservation.partySize} guests</span>
                <small>Your table is held until {payUntil}. The deposit comes off your bill.</small>
              </div>
              <ErrorMessage error={error} />
              <PaymentSlot clientSecret={paying.clientSecret} amount={paying.amount} currency={paying.currency} onPaid={() => void deposit(false)} onError={setError}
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
                    {Array.from({ length: 8 }, (_, i) => (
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
                  <select name="side" defaultValue={reservation.match.side || "neutral"}>
                    <option value="home">{reservation.match.fixture.home}</option>
                    <option value="away">{reservation.match.fixture.away}</option>
                    <option value="neutral">Neutral</option>
                  </select>
                </label>}
                {reservation.match?.kind === "fixture" && <label className={styles.checkRow}>
                  <input type="checkbox" name="teamUpdates" defaultChecked={!!reservation.teamUpdates} />
                  <span>Email me when my team is showing at {venue.name} again. Needs a team chosen above.</span>
                </label>}
                <label>
                  Your notes
                  <textarea
                    name="notes"
                    maxLength={1000}
                    rows={3}
                    defaultValue={reservation.notes}
                  />
                </label>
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
