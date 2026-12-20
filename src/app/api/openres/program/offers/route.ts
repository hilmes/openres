import { z } from "zod";
import { requestClientKey } from "@/lib/openres/auth";
import { sendReservationEmail } from "@/lib/openres/email";
import { body, handle, json } from "@/lib/openres/http";
import { bookingSchema, dateSchema, guestReservation } from "@/lib/openres/model";
import { invalidAccount } from "@/lib/openres/program-access";
import { accountProof } from "@/lib/openres/program-access-http";
import { holdOffer, releaseOffer } from "@/lib/openres/program-offers";
import { fingerprint, requireProgram } from "@/lib/openres/program-rules";
import { acceptOffer, settleLapsedDeposits } from "@/lib/openres/service";
import { consumeAuthLimit, withProgram } from "@/lib/openres/store";

const id = z.string().uuid();
const command = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("hold"), tag: z.string().min(1).max(120),
    fixtureId: z.string().min(1).max(300), date: dateSchema, partySize: bookingSchema.shape.partySize }),
  z.strictObject({ action: z.literal("accept"), id, name: bookingSchema.shape.name }),
  z.strictObject({ action: z.literal("release"), id }),
]);

export async function POST(request: Request) {
  return handle(async () => {
    requireProgram();
    const input = command.parse(await body(request));
    const proof = await accountProof(request);
    if (!proof.token) throw invalidAccount();
    const bucket = fingerprint("offer-client", requestClientKey(request));
    await consumeAuthLimit("offer:" + bucket, 30, Date.now() + 15 * 60_000);
    if (input.action === "hold") {
      const offer = await withProgram(inv => holdOffer(inv, proof, input, new Date()));
      return json({ offer });
    }
    if (input.action === "release") {
      const date = await withProgram(inv => releaseOffer(inv, proof, input.id, new Date()));
      if (date) await settleLapsedDeposits(date, new Date(), true);
      return json({ ok: true });
    }
    const result = await acceptOffer(proof, input.id, input.name);
    const payment = "payment" in result ? result.payment : undefined;
    const emailed = result.created && !payment ? await sendReservationEmail(result.reservation) : false;
    return json({ reservation: guestReservation(result.reservation), token: result.token, emailed,
      ...(payment ? { payment } : {}) }, result.created ? 201 : 200);
  });
}
