"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@ui-sdk/react/button";
import { Field, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { ArrowUpRight } from "lucide-react";
import { dateLabel, moneyLabel, timeLabel, type GuestReservation } from "@/lib/openres/model";
import type { AccountFixture } from "@/lib/openres/program-account-types";
import { usePaths } from "./paths";
import { PaymentSlot } from "./payment";
import { api, ErrorMessage } from "./shared";
import styles from "./openres.module.css";
import accountStyles from "./supporter-account.module.css";

type Offer = {
  id: string;
  partySize: number;
  expiresAt: string;
  deposit: { amount: number; currency: string; refundHours: number } | null;
};
type Receipt = {
  reservation: GuestReservation;
  token: string;
  emailed: boolean;
  payment?: { clientSecret: string; amount: number; currency: string; expiresAt?: string };
};
type BookingDetails = Pick<GuestReservation, "id" | "date" | "time" | "partySize" | "status" | "payment">;
type Confirmed = { reservation: BookingDetails; token: string; emailed: boolean };
type Paying = {
  id: string; token: string;
  payment: NonNullable<Receipt["payment"]>;
  expiresAt: string;
};

function bookingDetails(reservation: GuestReservation): BookingDetails {
  const { id, date, time, partySize, status, payment } = reservation;
  return { id, date, time, partySize, status, payment };
}

function confirmed(reservation: GuestReservation) {
  return reservation.status === "confirmed" && (!reservation.payment || reservation.payment.status === "paid");
}

function durationLabel(expiresAt: string) {
  const milliseconds = Date.parse(expiresAt) - Date.now();
  const seconds = Math.ceil(Math.max(0, milliseconds) / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export function SupporterOffer({ fixture, tag, maxParty, disabled }: {
  fixture: AccountFixture;
  tag: string;
  maxParty: number;
  disabled: boolean;
}) {
  const paths = usePaths();
  const endpoint = `${paths.api}/program/offers`;
  const label = `${fixture.home} vs ${fixture.away}, ${dateLabel(fixture.date)}, ${tag}`;
  const [party, setParty] = useState(String(Math.min(2, maxParty)));
  const [name, setName] = useState("");
  const [offer, setOffer] = useState<Offer | null>(null);
  const [paying, setPaying] = useState<Paying | null>(null);
  const [receipt, setReceipt] = useState<Confirmed | null>(null);
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [remaining, setRemaining] = useState("");
  const [expired, setExpired] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const working = useRef(false);
  const mounted = useRef(false);
  const payingId = useRef<string | null>(null);
  const locked = disabled || busy;
  const expiresAt = paying?.expiresAt ?? offer?.expiresAt;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!expiresAt) return;
    function tick() {
      if (!expiresAt) return;
      setRemaining(durationLabel(expiresAt));
      if (Date.parse(expiresAt) <= Date.now()) {
        setExpired(true);
        setName("");
      }
    }
    const interval = window.setInterval(tick, 1000);
    const timeout = window.setTimeout(tick, Math.max(0, Date.parse(expiresAt) - Date.now()));
    return () => {
      window.clearInterval(interval);
      window.clearTimeout(timeout);
    };
  }, [expiresAt]);

  function clearAttempt() {
    payingId.current = null;
    setOffer(null);
    setPaying(null);
    setName("");
    setPaymentOpen(false);
    setExpired(false);
    setRemaining("");
  }

  async function run(action: () => Promise<void>) {
    if (!mounted.current || working.current || disabled || document.hidden) return;
    working.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (cause) {
      if (mounted.current) setError((cause as Error).message);
    } finally {
      if (mounted.current) setBusy(false);
      working.current = false;
    }
  }

  async function hold() {
    await run(async () => {
      const result = await api<{ offer: Offer }>(endpoint, {
        method: "POST",
        body: JSON.stringify({ action: "hold", tag, fixtureId: fixture.fixtureId, date: fixture.date, partySize: Number(party) }),
      });
      if (!mounted.current) return;
      setOffer(result.offer);
      setName("");
      setRemaining(durationLabel(result.offer.expiresAt));
      setExpired(Date.parse(result.offer.expiresAt) <= Date.now());
    });
  }

  async function release() {
    if (!offer) return;
    await run(async () => {
      const result = await api<{ ok: true }>(endpoint, {
        method: "POST",
        body: JSON.stringify({ action: "release", id: offer.id }),
      });
      if (!result.ok) throw new Error("Unable to release the table. Please try again.");
      if (!mounted.current) return;
      clearAttempt();
      setNotice("The table has been released.");
    });
  }

  async function accept() {
    if (!offer || expired || Date.parse(offer.expiresAt) <= Date.now()) return;
    await run(async () => {
      const result = await api<Receipt>(endpoint, {
        method: "POST",
        body: JSON.stringify({ action: "accept", id: offer.id, name: name.trim() }),
      });
      if (!mounted.current) return;
      setName("");
      if (result.payment) {
        const paymentExpires = result.payment.expiresAt ?? result.reservation.payment?.expiresAt ?? offer.expiresAt;
        payingId.current = result.reservation.id;
        setPaying({ id: result.reservation.id, token: result.token, payment: result.payment, expiresAt: paymentExpires });
        setRemaining(durationLabel(paymentExpires));
        setExpired(Date.parse(paymentExpires) <= Date.now());
        return;
      }
      if (!confirmed(result.reservation)) throw new Error("Your booking is still awaiting confirmation. Please contact the venue.");
      setReceipt({ reservation: bookingDetails(result.reservation), token: result.token, emailed: result.emailed });
      clearAttempt();
    });
  }

  async function paid() {
    if (!paying || payingId.current !== paying.id) return;
    await run(async () => {
      const result = await api<Pick<Receipt, "reservation" | "emailed">>(`${paths.api}/reservations/${paying.id}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${paying.token}` },
        body: "{}",
      });
      if (!mounted.current) return;
      if (result.reservation.status === "cancelled" || result.reservation.payment?.status === "void" ||
          result.reservation.payment?.status === "refunded") {
        clearAttempt();
        setNotice(result.reservation.payment?.status === "refunded"
          ? "Your table was released and the deposit was refunded."
          : "Your table was released. If you paid, contact the venue to check the refund.");
        return;
      }
      if (!confirmed(result.reservation) || result.reservation.payment?.status !== "paid") {
        throw new Error("Your deposit has not been confirmed yet. Check payment status again or contact the venue.");
      }
      setReceipt({ reservation: bookingDetails(result.reservation), token: paying.token, emailed: result.emailed });
      clearAttempt();
    });
  }

  return (
    <div className={accountStyles.offer}>
      <h4>Reserve at kickoff · {timeLabel(fixture.time)}</h4>
      <ErrorMessage error={error} />
      {notice && <p role="status" className={accountStyles.notice}>{notice}</p>}
      {receipt ? (
        <div className={accountStyles.form}>
          <strong role="status">Your reservation is confirmed</strong>
          <p>{dateLabel(receipt.reservation.date)} · {timeLabel(receipt.reservation.time)} · {receipt.reservation.partySize} guests</p>
          {receipt.reservation.payment?.status === "paid" && <p>{moneyLabel(receipt.reservation.payment.amount, receipt.reservation.payment.currency)} deposit paid. It comes off your bill.</p>}
          <p>{receipt.emailed ? "Your confirmation email is on its way." : "Save the private link below to manage your reservation."}</p>
          <a className={styles.primaryButton} href={`${paths.manage}#${receipt.reservation.id}.${receipt.token}`} data-agent-hidden>Manage your reservation <ArrowUpRight size={16} aria-hidden="true" /></a>
        </div>
      ) : paying ? (
        <div className={accountStyles.form}>
          <strong>{moneyLabel(paying.payment.amount, paying.payment.currency)} deposit required</strong>
          {expired
            ? <p role="status" className={accountStyles.warning}>The payment window has ended. If you already paid, check payment status.</p>
            : <p>Your table is held while you pay. <span className={accountStyles.meta}>Time remaining {remaining}</span></p>}
          {!expired && !paymentOpen && <Button className={styles.primaryButton} disabled={locked} data-agent-confirm="Continue to card payment for this reservation" onClick={() => setPaymentOpen(true)}>Continue to card payment</Button>}
          {!expired && paymentOpen && <div data-agent-hidden>
            <PaymentSlot clientSecret={paying.payment.clientSecret} amount={paying.payment.amount} currency={paying.payment.currency}
              onPaid={paid} onError={() => { if (mounted.current && payingId.current === paying.id) setError("Card payment could not be completed. Please try again or contact the venue."); }}
              fallback={<p role="alert" className={styles.error}>Card payment is unavailable here. Release this offer and use the booking options below, or contact the venue.</p>} />
          </div>}
          <Button className={styles.secondaryButton} disabled={locked} onClick={paid} data-agent-confirm="Check payment with the venue and confirm the booking if paid">Check payment status</Button>
          {expired && <Button className={styles.secondaryButton} disabled={locked} onClick={clearAttempt}>Return to offers</Button>}
          <Button className={styles.secondaryButton} disabled={locked} data-agent-confirm="Cancel this pending deposit booking and release the table" onClick={release}>Cancel and release table</Button>
        </div>
      ) : offer ? (
        <div className={accountStyles.form}>
          {expired ? <>
            <p role="status" className={accountStyles.warning}>Your timed offer has expired.</p>
            <Button className={styles.secondaryButton} disabled={locked} onClick={clearAttempt}>Choose another offer</Button>
          </> : <>
            <p>Table held for {offer.partySize} {offer.partySize === 1 ? "guest" : "guests"}. <span className={accountStyles.meta}>Time remaining {remaining}</span></p>
            {offer.deposit ? <p>{moneyLabel(offer.deposit.amount, offer.deposit.currency)} deposit required. It comes off your bill and is refundable if cancelled at least {offer.deposit.refundHours} hours before kickoff.</p> : <p>No deposit required.</p>}
            <form className={accountStyles.form} onSubmit={event => { event.preventDefault(); void accept(); }}>
              <Field className={accountStyles.field}>
                <FieldLabel>Name for the reservation<span className={accountStyles.srOnly}> for {label}</span></FieldLabel>
                <Input name="name" value={name} onValueChange={setName} minLength={2} maxLength={100} autoComplete="off" required data-agent-secret disabled={locked} />
              </Field>
              <Button type="submit" className={styles.primaryButton} disabled={locked || name.trim().length < 2} aria-label={`${offer.deposit ? "Accept and continue to deposit" : "Confirm reservation"} for ${label}`} data-agent-confirm={offer.deposit ? "Accept this table and continue to the required deposit" : "Accept this table and confirm your reservation"}>{offer.deposit ? "Accept and continue to deposit" : "Confirm reservation"}</Button>
            </form>
            <Button className={styles.secondaryButton} disabled={locked} data-agent-confirm="Release the held table" onClick={release}>Release table</Button>
          </>}
        </div>
      ) : (
        <form className={accountStyles.form} onSubmit={event => { event.preventDefault(); void hold(); }}>
          <p>Check for a table held for your party for a limited time.</p>
          <Field className={accountStyles.field}>
            <FieldLabel>Party size<span className={accountStyles.srOnly}> for {label}</span></FieldLabel>
            <Input name="partySize" type="number" min={1} max={maxParty} step={1} value={party} onValueChange={setParty} required disabled={locked} />
          </Field>
          <Button type="submit" className={styles.primaryButton} disabled={locked || !Number.isInteger(Number(party)) || Number(party) < 1 || Number(party) > maxParty} aria-label={`Hold a table for ${label}`} data-agent-confirm={`Hold a table for ${label}`}>Hold a table</Button>
        </form>
      )}
    </div>
  );
}
