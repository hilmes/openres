import { z } from "zod";
import { depositProvider } from "@/lib/openres/payment-provider";
import {
  availability,
  areaSchema,
  dateSchema,
  ONLINE_PARTY_LIMIT,
  venueNow,
} from "@/lib/openres/model";
import { smsEnabled } from "@/lib/openres/sms";
import { handle, json } from "@/lib/openres/http";
import { localMode, readAvailabilityInventory } from "@/lib/openres/store";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  return handle(async () => {
    const params = new URL(request.url).searchParams;
    const date = dateSchema.parse(params.get("date") || venueNow().date);
    const partySize = z.coerce
      .number()
      .int()
      .min(1)
      .max(ONLINE_PARTY_LIMIT)
      .parse(params.get("partySize") || 2);
    const area = areaSchema.parse(params.get("area") || "any");
    const { settings, reservations } = await readAvailabilityInventory(date);
    const paymentAdapter = depositProvider();
    const data = {
      slots: availability(date, partySize, area, reservations, settings),
      enabled: settings.enabled,
      advanceDays: settings.advanceDays,
      duration: settings.duration,
      ...(smsEnabled() ? { smsEnabled: true } : {}),
      // The rule, so the guest sees the deposit before entering their details.
      ...(settings.deposit?.enabled && paymentAdapter ? { deposit: { ...settings.deposit, currency: paymentAdapter.currency } } : {}),
    };
    return json({ ...data, date, partySize, local: localMode() });
  });
}
