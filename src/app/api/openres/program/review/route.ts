import { z } from "zod";
import { body, handle, json, staffAccess } from "@/lib/openres/http";
import { venueNow } from "@/lib/openres/model";
import { buildBook } from "@/lib/openres/program-book";
import { requireProgram } from "@/lib/openres/program-rules";
import { withProgram } from "@/lib/openres/store";
import { purgeIfDue } from "@/lib/openres/service";

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const fields = { id: digest, proof: digest, revision: z.number().int().nonnegative() };
const command = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("resolve"), ...fields, option: z.union([digest, z.literal("reviewed")]) }),
  z.strictObject({ action: z.literal("undo"), ...fields }),
]);
export async function GET(request: Request) {
  return handle(async () => {
    const access = await staffAccess(request, true);
    if (access instanceof Response) return access;
    requireProgram();
    await purgeIfDue();
    return json(await withProgram(inv => {
      const review = buildBook(inv, venueNow().date).review;
      const queue = review.queue();
      if (review.observe()) queue.revision++;
      inv.audit.push({ actor: access.actor, action: "supporter_credit_review_view", scope: `records=${queue.items.length}` });
      return queue;
    }));
  });
}
export async function POST(request: Request) {
  return handle(async () => {
    const access = await staffAccess(request, true);
    if (access instanceof Response) return access;
    requireProgram();
    const input = command.parse(await body(request));
    const now = new Date(), today = venueNow(now).date;
    return json(await withProgram(inv => {
      const { code, outcome, creditDelta } = buildBook(inv, today).review.decide(input, access.actor, now);
      const review = buildBook(inv, today).review;
      review.observe();
      const queue = review.queue();
      queue.revision++;
      inv.audit.push({ actor: access.actor, action: `supporter_credit_review_${input.action}`, scope: `reason=${code}; outcome=${outcome}; creditDelta=${creditDelta}; records=1` });
      return queue;
    }));
  });
}
