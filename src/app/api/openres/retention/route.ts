import { z } from "zod";
import { body, handle, json, staffAccess } from "@/lib/openres/http";
import { bookingSchema, BookingError, venueNow } from "@/lib/openres/model";
import { choiceTag, digits, suppressionKeys } from "@/lib/openres/program-rules";
import { eraseHost, reconcile } from "@/lib/openres/host-evidence";
import { withProgram } from "@/lib/openres/store";
import { removeCreditReview } from "@/lib/openres/program-review";
import { eraseGuest, purgeExpired } from "@/lib/openres/service";
const requestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("purge") }),
  z.strictObject({ action: z.literal("eraseHandoff"), email: bookingSchema.shape.email, phone: bookingSchema.shape.phone }),
  z.object({ action: z.literal("erase"), id: z.string().uuid() }),
]);
/** Manager only: run the retention pass now, or erase one guest's details on request. */
export async function POST(request: Request) {
  return handle(async () => {
    const access = await staffAccess(request, true);
    if (access instanceof Response) return access;
    const input = requestSchema.parse(await body(request));
    if (input.action === "eraseHandoff") {
      return json(await withProgram(({ program, audit }) => {
        const matches = program.host.intents.filter(i => i.email === input.email && i.phone === digits(input.phone));
        const evidence = reconcile(program.host, venueNow().date, choiceTag);
        if (matches.some(i => i.visitId || evidence.linked[i.id] || program.host.visits.some(v => v.intentId === i.id)))
          throw new BookingError("Use the linked guest profile for erasure.", 409);
        const ids = new Set(matches.map(i => i.id));
        for (const intent of matches) program.suppressed.push(...suppressionKeys({}, { intent: intent.id }));
        program.challenges = program.challenges.filter(c => !matches.some(i => c.key === "handoff:" + i.id));
        removeCreditReview(program, [...ids].map(id => ({ source: "Host", id })));
        eraseHost(program.host, [...ids], []);
        audit.push({ actor: access.actor, action: "handoff_erasure", scope: "records=" + ids.size });
        return { erased: ids.size };
      }, false));
    }
    return json(input.action === "purge" ? await purgeExpired(access.actor) : await eraseGuest(input.id, access.actor));
  });
}
