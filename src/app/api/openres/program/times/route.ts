import { z } from "zod";
import { venue } from "@/config/venue";
import { handle, json } from "@/lib/openres/http";
import { dateSchema, timeSchema, venueNow } from "@/lib/openres/model";
import { requireProgram, withinWindow } from "@/lib/openres/program-rules";
import { localMode } from "@/lib/openres/store";

export async function GET(request: Request) {
  return handle(async () => {
    requireProgram();
    const params = new URL(request.url).searchParams;
    const date = dateSchema.parse(params.get("date"));
    const party = z.coerce.number().int().min(1).max(venue.program.maxParty).parse(params.get("partySize"));
    const endpoint = process.env.OPENRES_HOST_TIMES_URL;
    if (!endpoint || localMode() || !venue.program.checkoutUrl || !withinWindow(date, venueNow().date)) return json({ times: null });
    try {
      const url = new URL(endpoint);
      if (url.protocol !== "https:") return json({ times: null });
      url.searchParams.set("date", date);
      url.searchParams.set("partySize", String(party));
      const response = await fetch(url, { redirect: "error", cache: "no-store", signal: AbortSignal.timeout(2500) });
      if (!response.ok) return json({ times: null });
      const data = z.object({ times: z.array(timeSchema).max(144) }).parse(await response.json());
      return json({ times: [...new Set(data.times)].sort() });
    } catch { return json({ times: null }); }
  });
}
