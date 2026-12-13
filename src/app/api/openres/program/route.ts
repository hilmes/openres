import { after } from "next/server";
import { z } from "zod";
import { venue } from "@/config/venue";
import { requestClientKey } from "@/lib/openres/auth";
import { body, handle, json } from "@/lib/openres/http";
import { BookingError, bookingSchema, fixtureSchema, timeSchema } from "@/lib/openres/model";
import { consumeAuthLimit, withProgram } from "@/lib/openres/store";
import { matchProvenance, requestRateKey } from "@/lib/openres/service";
import { join, redeem, requestChallenge } from "@/lib/openres/program-members";
import { sendChallenge } from "@/lib/openres/program-mail";
import { digits, mobile, offeredChoice, requireProgram, suppressed } from "@/lib/openres/program-rules";

const contact = { id: bookingSchema.shape.id, email: bookingSchema.shape.email, phone: bookingSchema.shape.phone,
  partySize: bookingSchema.shape.partySize, match: z.strictObject({
    kind: z.literal("fixture"), fixture: fixtureSchema, side: z.enum(["home","away"]).optional(),
  }) };
const command = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("step"), step: z.enum(["entry","dining","match","fixture","side","details","handoff"]) }),
  z.strictObject({ action: z.enum(["confirm","leave","stop","team"]), token: z.string().max(150) }),
  z.strictObject({ action: z.literal("intent"), ...contact, time: timeSchema,
    teamUpdates: z.boolean().default(false), join: z.boolean().default(false), standingEmails: z.boolean().default(false) }),
  z.strictObject({ action: z.literal("request"), ...contact, name: bookingSchema.shape.name }),
]);

export async function POST(request: Request) {
  return handle(async () => {
    const input = command.parse(await body(request));
    if (input.action !== "leave" && input.action !== "stop" && input.action !== "team") requireProgram();
    const now = new Date();
    const key = requestRateKey(requestClientKey(request));
    const metric = input.action === "step";
    await consumeAuthLimit("supporter:" + (metric ? "steps:" : "") + key, metric ? 240 : 30, now.getTime() + 900000, "Please try again later.");
    if (input.action === "step") {
      if (venue.program.measure) await withProgram(({program}) => {
        program.steps[input.step] = (program.steps[input.step] ?? 0) + 1;
      }, false);
      return json({ ok: true });
    }
    if ("token" in input) {
      return json(await withProgram(inv => {
        const result = redeem(inv, input.action, input.token, now);
        inv.audit.push({ actor: "Guest", action: "supporter_" + input.action, scope: "records=1" });
        return result;
      }));
    }
    if (matchProvenance(input.match, now).source === "supplied_fixture" ||
        ((input.action === "request" || venue.program.requireMobile) && !mobile(input.phone))) {
      throw new BookingError("Refresh the fixture list and enter a valid mobile number.");
    }
    const challenge = await withProgram(inventory => {
      const { program } = inventory;
      const match = offeredChoice(input.match, input.partySize, program, now);
      if (input.action === "request") return requestChallenge(inventory, { ...input, match }, now);
      if (!venue.program.checkoutUrl || match.fixture.opensOn) throw new BookingError("External checkout is unavailable.", 409);
      if (suppressed(program, {}, { intent: input.id }) || program.host.intents.some(i => i.id === input.id)) return;
      program.host.intents.push({
        id: input.id, match, partySize: input.partySize, time: input.time, email: input.email,
        phone: digits(input.phone), teamUpdates: !!match.side && input.teamUpdates, createdAt: now.toISOString(),
      });
      return join(program, "handoff", { ...input, match }, now);
    }, input.action === "request");
    // Always return the same response before any provider work, including ineligible requests.
    after(async () => { await sendChallenge(challenge); });
    return json({ ok: true });
  });
}
