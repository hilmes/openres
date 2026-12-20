export type ReviewSource = "Booking" | "Host" | "Door" | "Member";
export type ReviewReason = "unmatched_visit" | "opposing_squads" | "duplicate_checkin" | "overdue_status" | "lost_credit" | "member_request";
export type ReviewOutcome = "credited" | "withheld" | "reviewed";
export type CreditAdjustment = { fixtureId: string; date: string; code: ReviewReason; outcome: ReviewOutcome };
export type ReviewRef = { source: ReviewSource; id: string };
export type ReviewDecision = {
  id: string; proof: string; option: string; code: ReviewReason; outcome: ReviewOutcome;
  refs: ReviewRef[]; identity: string; fixtureId: string; date: string; actor: string; at: string;
};
export type CreditObservation = {
  id: string; identity: string; fixtureId: string; date: string; tag: string; refs: ReviewRef[];
};
export type ReviewItem = {
  id: string; proof: string; code: ReviewReason; fixtureId: string; date: string; ageDays: number;
  evidence: (ReviewRef & { team?: string | null; status?: string })[];
  options: { id: string; label: string; sourceRef?: string; creditDelta: number; outcome: ReviewOutcome }[];
  decision?: { option: string; outcome: ReviewOutcome; at: string };
};
export type CreditReview = {
  revision: number; unresolved: number; sources: { source: ReviewSource; count: number; oldestDays: number }[];
  items: ReviewItem[];
};
export type ReviewCommand = { action: "resolve" | "undo"; id: string; proof: string; revision: number; option?: string };
