import { sendBookingChallenge } from "@/lib/openres/program-mail";
import { createReservation, requestRateKey } from "@/lib/openres/service";
import { guestReservation } from "@/lib/openres/model";
import { body, handle, json } from "@/lib/openres/http";
import { sendReservationEmail } from "@/lib/openres/email";
import { requestClientKey } from '@/lib/openres/auth';
export async function POST(request: Request) {
  return handle(async () => {
    const raw = await body(request);
    const ip = requestClientKey(request);
    const result = await createReservation(raw, undefined, requestRateKey(ip));
    if (result.created) await sendBookingChallenge(result.reservation.id).catch(() => {});
    const emailed = result.created
      ? await sendReservationEmail(result.reservation)
      : false;
    return json(
      {
        reservation: guestReservation(result.reservation),
        token: result.token,
        emailed,
        // Present when a deposit is due: the provider's form completes it in the browser.
        ...("payment" in result && result.payment ? { payment: result.payment } : {}),
      },
      result.created ? 201 : 200,
    );
  });
}
