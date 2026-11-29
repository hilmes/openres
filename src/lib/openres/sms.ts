import "server-only";
import { smsAdapter, smsReminderHours } from "@/config/sms";
import { venue } from "@/config/venue";
import { suppressOutboundIntegrations } from "./demo-mode";
import { dateLabel, timeLabel, venueNow } from "./model";
import { smsNumber } from "./sms-phone";
import { readReservation, readUpcomingSmsReservations, withInventory } from "./store";
import { wallTimeToISO } from "./time";

export interface SmsAdapter {
  /**
   * Resolve once the provider accepts the message or suppresses it for a recipient who opted out.
   * Reject a retryable failure. The provider must enforce STOP and deduplicate by idempotencyKey,
   * including when a response is lost.
   */
  send(message: { to: string; text: string; idempotencyKey: string }): Promise<void>;
}

type SmsKind = "confirmation" | "reminder";

export function smsEnabled() {
  return !suppressOutboundIntegrations() && !!smsAdapter &&
    Number.isFinite(smsReminderHours) && smsReminderHours > 0;
}

async function sendSms(id: string, kind: SmsKind, now: Date) {
  if (!smsAdapter || !smsEnabled()) return false;
  const reservation = await readReservation(id);
  const consent = reservation?.smsConsent;
  if (!consent || consent[kind] || reservation.anonymizedAt ||
      reservation.status !== "confirmed" || (reservation.payment && reservation.payment.status !== "paid")) return false;
  const to = smsNumber(reservation.phone);
  if (!to) return false;
  const start = Date.parse(wallTimeToISO(reservation.date, reservation.time, venue.timeZone));
  if (start <= now.getTime()) return false;
  if (kind === "reminder" && start - now.getTime() > smsReminderHours * 3600000) return false;
  const heading = kind === "confirmation" ? "Your reservation is confirmed" : "Reservation reminder";
  await smsAdapter.send({
    to,
    text: `${venue.name}: ${heading} for ${dateLabel(reservation.date)} at ${timeLabel(reservation.time)} (${venue.timeZone}). Reply STOP to opt out.`,
    idempotencyKey: `openres/${id}/sms/${kind}`,
  });
  await withInventory(reservation.date, id, (inventory) => {
    const current = inventory.reservations.find((item) => item.id === id);
    const currentConsent = current?.smsConsent;
    if (currentConsent?.at === consent.at && !currentConsent[kind]) currentConsent[kind] = now.toISOString();
  });
  return true;
}

export async function trySmsConfirmation(id: string) {
  await sendSms(id, "confirmation", new Date()).catch(() => {
    console.error("[openres] SMS confirmation failed");
  });
}

export async function deliverDueSms(now = new Date()) {
  let accepted = 0;
  let failed = 0;
  if (!smsEnabled()) return { accepted, failed };
  for (const id of await readUpcomingSmsReservations(venueNow(now).date)) {
    for (const kind of ["confirmation", "reminder"] as const) {
      try {
        if (await sendSms(id, kind, now)) accepted++;
      } catch {
        failed++;
        break;
      }
    }
  }
  return { accepted, failed };
}
