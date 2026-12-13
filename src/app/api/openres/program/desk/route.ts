import { body, handle, json, staffAccess } from "@/lib/openres/http";
import { deskCommand, operate, programDesk } from "@/lib/openres/program-desk";
import { requireProgram } from "@/lib/openres/program-rules";
import { purgeIfDue } from "@/lib/openres/service";

export async function GET(request: Request) {
  return handle(async () => {
    const access = await staffAccess(request);
    if (access instanceof Response) return access;
    requireProgram();
    await purgeIfDue();
    return json(await programDesk(access.actor, access.manager));
  });
}
export async function POST(request: Request) {
  return handle(async () => {
    const access = await staffAccess(request);
    if (access instanceof Response) return access;
    requireProgram();
    const input = deskCommand.parse(await body(request));
    if (!access.manager && input.action !== "checkin" && input.action !== "reverse")
      return json({ error: "Manager access is required." }, 403);
    return json({ ok: true, ...await operate(input, access.actor) });
  });
}
