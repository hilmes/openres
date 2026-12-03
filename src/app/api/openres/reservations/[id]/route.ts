import { z } from "zod";
import { BookingError, guestReservation } from "@/lib/openres/model";
import { body, guestAccess, handle, json } from "@/lib/openres/http";
import { readReservation } from "@/lib/openres/store";
import { advanceWaitlist, confirmPayment, depositPayable, reconcileGuestDeposit, resumePayment, settleDeposit, updateReservation } from "@/lib/openres/service";
import { sendOfferEmail, sendReservationEmail } from "@/lib/openres/email";
type Context = { params: Promise<{ id: string }> };
export async function GET(request: Request, context: Context) {
  return handle(async () => {
    const { id } = await context.params;
    guestAccess(request, id);
    const found = await readReservation(id);
    if (!found) throw new BookingError("Reservation not found.", 404);
    let reservation = found;
    // A guest who paid but never got back to the confirmation page is caught up here.
    if (reservation.payment?.status === "pending") {
      reservation = await reconcileGuestDeposit(reservation, undefined, sendReservationEmail).catch(async () => (await readReservation(id)) ?? found);
    }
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
    let emailed = false;
    const onPaid = async (reservation: Parameters<typeof sendReservationEmail>[0]) => {
      emailed = await sendReservationEmail(reservation);
    };
    const result = resume ? await resumePayment(id, undefined, onPaid) : { reservation: await confirmPayment(id, undefined, { onPaid }) };
    return json({ reservation: guestReservation(result.reservation), emailed, ...("payment" in result && result.payment ? { payment: result.payment } : {}) });
  });
}
export async function PATCH(request: Request, context: Context) {
  return handle(async () => {
    const { id } = await context.params;
    guestAccess(request, id);
    const updated = await updateReservation(id, await body(request));
    // A cancellation refunds or keeps the deposit under the policy the guest was shown.
    const reservation = (updated.status === "cancelled" ? await settleDeposit(id) : null) || updated;
    const emailed = await sendReservationEmail(reservation);
    // A guest cancelling or moving may have freed a table for the waitlist.
    await Promise.all((await advanceWaitlist(reservation.date)).map(sendOfferEmail));
    return json({ reservation: guestReservation(reservation), emailed });
  });
}
