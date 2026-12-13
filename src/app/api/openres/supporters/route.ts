import { z } from "zod";
import { handle, json, staffAccess } from "@/lib/openres/http";
import { venueNow } from "@/lib/openres/model";
import { supporterContacts, supporterTeams } from "@/lib/openres/service";
import { venue } from "@/config/venue";
import { teamPermission, tokenFor } from "@/lib/openres/program-members";
import { buildBook } from "@/lib/openres/program-book";
import { withProgram, readGuestReservations, readReservations, recordAccessAudit } from "@/lib/openres/store";
import { supporterProfile } from "@/lib/openres/supporter-profile";
/**
 * Manager only. Without a team: how many guests are with each team, and how many asked to hear
 * about it. With one: the guests who asked, as JSON or (format=csv) a file for the venue's
 * email tool. Guests who did not ask are counted but never listed.
 */
export async function GET(request: Request) {
  return handle(async () => {
    const access = await staffAccess(request, true);
    if (access instanceof Response) return access;
    const params = new URL(request.url).searchParams;
    if (params.has("profile")) {
      const id = z.string().uuid().parse(params.get("profile"));
      const records = await readGuestReservations(id);
      const profile = venue.program.enabled && records.length ? await withProgram(inventory => {
        const book = buildBook(inventory, venueNow().date);
        return book.profile(book.groupId(records[0]));
      }) : supporterProfile(records, venueNow().date);
      await recordAccessAudit(access.actor, "supporter_profile_view", `records=${records.length}`);
      return json({ profile });
    }
    const team = (params.get("team") || "").trim().slice(0, 120);
    const records = venue.program.enabled ? await withProgram(inventory => {
      const book = buildBook(inventory, venueNow().date);
      return book.rows.filter(row => book.source.get(row) !== "Door" && !book.ambiguous(row));
    }) : await readReservations();
    if (!team) return json({ teams: supporterTeams(records) });
    const contacts = supporterContacts(records).filter((c) => c.team === team).map(c => {
      const base = process.env.OPENRES_BASE_URL;
      if (!venue.program.enabled || !base || !URL.canParse(base) || new URL(base).protocol !== "https:") return { ...c, unsubscribe: undefined };
      const token = tokenFor("team", teamPermission(c.email, c.team, c.askedAt));
      return { ...c, unsubscribe: new URL(base).origin + "/supporters#team." + token };
    });
    await recordAccessAudit(access.actor, "supporter_list_export", `records=${contacts.length}`);
    if (params.get("format") !== "csv") return json({ team, contacts });
    const cell = (value: unknown) => {
      let text = String(value ?? "");
      if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
      return `"${text.replaceAll('"', '""')}"`;
    };
    const rows = [
      ["Name", "Email", "Team", "Asked for updates", "Last booked", "Completed visits", ...(venue.program.enabled ? ["Unsubscribe link"] : [])],
      ...contacts.map((c) => [c.name, c.email, c.team, c.askedAt.slice(0, 10), c.lastBooked, c.visits, ...(venue.program.enabled ? [c.unsubscribe] : [])]),
    ];
    const slug = team.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "team";
    return new Response(rows.map((row) => row.map(cell).join(",")).join("\r\n"), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="supporters-${slug}.csv"`,
        "Cache-Control": "private, no-store",
        "X-Robots-Tag": "noindex, nofollow",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
      },
    });
  });
}
