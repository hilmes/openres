import { z } from "zod";
import { BookingError, guestReservation } from "@/lib/openres/model";
import { body, guestAccess, handle, json } from "@/lib/openres/http";
import { readReservation } from "@/lib/openres/store";
import { advanceWaitlist, confirmPayment, depositPayable, resumePayment, settleDeposit, applyReservationChanges, parseReservationChanges, isConsentWithdrawal } from "@/lib/openres/service";
import { trySmsConfirmation } from "@/lib/openres/sms";
import { sendOfferEmail, sendReservationEmail } from "@/lib/openres/email";
type Context = { params: Promise<{ id: string }> };
export async function GET(request: Request, context: Context) {
  return handle(async () => {
    const { id } = await context.params;
    guestAccess(request, id);
    let reservation = await readReservation(id);
    // A guest who paid but never got back to the confirmation page is caught up here.
    if (reservation?.payment?.status === "pending") {
      reservation = await confirmPayment(id).catch((error) =>
        error instanceof BookingError && error.status === 409 ? readReservation(id) : reservation,
      );
    }
    if (!reservation) throw new BookingError("Reservation not found.", 404);
    return json({ reservation: guestReservation(reservation), depositPayable: depositPayable(reservation) });
  });
}
const paymentRequest = z.object({
  /** true: hand back the unfinished payment so the guest can pay now. Left out: the provider's form finished; check it. */
  resume: z.boolean().optional(),
});
/**
 * The guest's deposit. Without `resume`, the browser reports that the provider's form finished,
 * and the server asks the provider itself before believing it. With it, the guest is picking up
 * a payment they left unfinished.
 */
export async function POST(request: Request, context: Context) {
  return handle(async () => {
    const { id } = await context.params;
    guestAccess(request, id);
    const { resume } = paymentRequest.parse(await body(request));
    const before = await readReservation(id);
    const result = resume ? await resumePayment(id) : { reservation: await confirmPayment(id) };
    const { reservation } = result;
    if (!resume && (reservation.status !== "confirmed" || reservation.payment?.status !== "paid"))
      throw new BookingError("This reservation can no longer be confirmed by paying a deposit. Open your reservation for its current status.", 409);
    const confirmed = reservation.status === "confirmed" && reservation.payment?.status === "paid";
    const [emailed] = await Promise.all([
      before?.payment?.status === "pending" && confirmed ? sendReservationEmail(reservation) : false,
      confirmed && reservation.smsConsent && trySmsConfirmation(id),
    ]);
    return json({ reservation: guestReservation(reservation), emailed, ...(result.payment ? { payment: result.payment } : {}) });
  });
}
export async function PATCH(request: Request, context: Context) {
  return handle(async () => {
    const { id } = await context.params;
    guestAccess(request, id);
    const changes = parseReservationChanges(await body(request));
    const updated = await applyReservationChanges(id, changes);
    if (isConsentWithdrawal(changes)) return json({ reservation: guestReservation(updated), depositPayable: depositPayable(updated), emailed: false });
    // A cancellation refunds or keeps the deposit under the policy the guest was shown.
    const reservation = (updated.status === "cancelled" ? await settleDeposit(id) : null) ?? updated;
    const awaitingDeposit = reservation.status === "confirmed" && reservation.payment?.status === "pending";
    const [emailed] = await Promise.all([
      awaitingDeposit ? false : sendReservationEmail(reservation),
      reservation.smsConsent && !awaitingDeposit && trySmsConfirmation(id),
    ]);
    // A guest cancelling or moving may have freed a table for the waitlist.
    await Promise.all((await advanceWaitlist(reservation.date)).map(sendOfferEmail));
    return json({
      reservation: guestReservation(reservation),
      emailed,
      depositPayable: depositPayable(reservation),
    });
  });
}
