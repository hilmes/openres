import { venue } from "@/config/venue";
import type { Reservation } from "./model";
import { visitorContact } from "./visitors";

export type SupporterProfile = {
  seasonStart: string;
  conflict: boolean;
  teams: { tag: string; attended: number; level: number; toNext: number | null }[];
};

type Policy = NonNullable<typeof venue.supporters>;

export function teamTag(name: string, competition: string, policy: Policy) {
  if (!policy.teams.length) return name;
  const rules = policy.teams.filter(rule => rule.name === name);
  return rules.find(rule => rule.competition === competition)?.tag
    ?? rules.find(rule => !rule.competition)?.tag ?? null;
}

/** Manager recognition only. The caller supplies retained records for one contact. */
export function supporterProfile(records: Reservation[], today: string, policy = venue.supporters): SupporterProfile | null {
  if (!policy) return null;
  const month = String(policy.seasonStartMonth).padStart(2, "0");
  const year = Number(today.slice(0, 4)) - (today.slice(5, 7) < month ? 1 : 0);
  const seasonStart = `${year}-${month}-01`;
  const phones = new Set<string>();
  const teams = new Map<string, number>();
  const byFixture = new Map<string, { side: "home" | "away"; tag: string | null }>();
  let conflict = false;
  for (const record of records) {
    if (record.anonymizedAt || !visitorContact(record)) continue;
    const phone = record.phone.replace(/\D/g, "");
    if (phone) phones.add(phone);
    if (!["confirmed", "arrived", "seated", "completed"].includes(record.status) ||
        record.payment?.status === "pending" || record.payment?.status === "void") continue;
    const { match, provenance } = record;
    if (match?.kind !== "fixture" || !match.side || !provenance) continue;
    const { fixture, side } = match;
    const expectedSource = provenance.environment === "live" ? "calendar_feed" : "sample_fixture";
    if (provenance.match.source !== expectedSource || provenance.match.sourceId !== fixture.id || fixture.date !== record.date) continue;
    const tag = teamTag(fixture[side], fixture.competition, policy);
    if (tag && !teams.has(tag)) teams.set(tag, 0);
    if (record.status !== "completed" || record.date < seasonStart || record.date > today) continue;
    // Compare the actual sides even if a tag is unavailable or two aliases coincide.
    const key = JSON.stringify([record.date, fixture.id]);
    const previous = byFixture.get(key);
    if (!previous) byFixture.set(key, { side, tag });
    else if (previous.side !== side || previous.tag !== tag) {
      previous.tag = null;
      conflict = true;
    }
  }
  // A shared email or two conflicting completed sides should never award speculative credit.
  if (phones.size > 1 && teams.size) return { seasonStart, conflict: true, teams: [] };
  for (const { tag } of byFixture.values()) {
    if (tag) teams.set(tag, (teams.get(tag) ?? 0) + 1);
  }
  const standings = [...teams].map(([tag, attended]) => {
    const level = policy.levels.filter(threshold => attended >= threshold).length;
    const next = policy.levels[level];
    return { tag, attended, level, toNext: next === undefined ? null : next - attended };
  });
  return { seasonStart, conflict, teams: standings.sort((a, b) => b.attended - a.attended || a.tag.localeCompare(b.tag)) };
}
