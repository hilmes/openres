import { timingSafeEqual } from "node:crypto";
import { handle, json } from "@/lib/openres/http";
import { standingMail } from "@/lib/openres/program-mail";
import { requireProgram } from "@/lib/openres/program-rules";
import { purgeIfDue } from "@/lib/openres/service";
import { readProgram } from "@/lib/openres/store";

/** Optional daily scheduler. No caller-controlled recipients or content. */
export async function POST(request: Request) {
  return handle(async () => {
    const key = process.env.OPENRES_SCHEDULE_SECRET;
    const expected = Buffer.from("Bearer " + key);
    const actual = Buffer.from(request.headers.get("authorization") ?? "");
    if (!key || key.length < 32 || actual.length !== expected.length || !timingSafeEqual(actual, expected))
      return json({ error: "Scheduler access is required." }, 401);
    requireProgram();
    await purgeIfDue();
    if (!(await readProgram()).mailing) return json({ paused: true });
    return json(await standingMail(true, "Scheduler"));
  });
}
