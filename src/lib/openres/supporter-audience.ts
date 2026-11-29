import "server-only";
import { supporterAudienceAdapter } from "@/config/supporter-audience";
import { suppressOutboundIntegrations } from "./demo-mode";
import { supporterContacts } from "./service";
import { readSupporterRecords, recordAccessAudit, withSupporterSyncLock } from "./store";

export interface SupporterAudienceAdapter {
  /**
   * Replace the membership of a dedicated OpenRes audience, including removals.
   * An empty list clears that audience. Respect provider unsubscribes and never send email.
   * Repeating a replacement must converge after partial failure.
   */
  replace(members: ReadonlyArray<{ email: string; team: string }>): Promise<void>;
}

export function supporterSyncEnabled() {
  return !suppressOutboundIntegrations() && !!supporterAudienceAdapter;
}

export async function syncSupporterAudience(actor: string) {
  if (!supporterAudienceAdapter || !supporterSyncEnabled()) return { status: "disabled" as const };
  const adapter = supporterAudienceAdapter;
  return await withSupporterSyncLock(async () => {
    const members = supporterContacts(await readSupporterRecords())
      .map(({ email, team }) => ({ email, team }))
      .sort((a, b) => a.email.localeCompare(b.email) || a.team.localeCompare(b.team));
    await recordAccessAudit(actor, "supporter_audience_sync", `records=${members.length}`);
    try {
      await adapter.replace(members);
      return { status: "synced" as const, count: members.length };
    } catch {
      await recordAccessAudit(actor, "supporter_audience_sync_failed", `records=${members.length}`);
      return { status: "failed" as const };
    }
  }) ?? { status: "busy" as const };
}
