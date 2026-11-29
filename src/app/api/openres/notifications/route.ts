import { createHash, timingSafeEqual } from "node:crypto";
import { handle, json } from "@/lib/openres/http";
import { deliverDueSms } from "@/lib/openres/sms";
import { purgeIfDue } from "@/lib/openres/service";
import { supporterSyncEnabled, syncSupporterAudience } from "@/lib/openres/supporter-audience";

function digest(value: string) {
  return createHash("sha256").update(value).digest();
}

export async function POST(request: Request) {
  return handle(async () => {
    const secret = process.env.OPENRES_NOTIFICATION_SECRET;
    if (!secret || secret.length < 32) return json({ error: "Notification scheduling is disabled." }, 404);
    if (!timingSafeEqual(digest(request.headers.get("authorization") || ""), digest(`Bearer ${secret}`)))
      return json({ error: "Scheduler authorization is required." }, 401);
    const sms = await deliverDueSms();
    if (supporterSyncEnabled()) await purgeIfDue();
    const supporters = await syncSupporterAudience("Notification scheduler");
    return json({ sms, supporters }, sms.failed || supporters.status === "failed" ? 503 : 200);
  });
}
