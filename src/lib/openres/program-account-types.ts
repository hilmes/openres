import type { CreditAdjustment, ReviewOutcome } from "./program-review-types";

export type AccountFixture = {
  fixtureId: string; date: string; time: string; home: string; away: string;
};
export type SupporterClub = {
  tag: string; level: number; attended: number; toNext: number | null; onHold: boolean;
  standingEmails: boolean; teamEmails: boolean; canRequestTeam: boolean;
  matches: (AccountFixture & { status: "confirmed" | "completed"; credited: boolean })[];
  upcoming: (AccountFixture & { minLevel: number; opensOn: string; eligible: boolean; direct?: { maxParty: number } })[];
  adjustments: CreditAdjustment[];
  reviewable: AccountFixture[];
  corrections: { date: string; fixtureId: string; issue: "missing" | "wrong_team" | "duplicate";
    outcome: ReviewOutcome | "pending" }[];
};
export type SupporterAccount = {
  expiresAt: string; through: string; seasonStart: string; clubs: SupporterClub[];
};
