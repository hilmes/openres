import type { BookingFixture, MatchPreference } from "./model";
import { emptyHost, type HostState } from "./host-evidence";
import type { CreditObservation, ReviewDecision } from "./program-review-types";

export type Choice = Extract<MatchPreference, { kind: "fixture" }>;
export type Hold = { fixtureId: string; date: string; time: string; opensOn: string; minLevel: number };
export type EarlyOffer = {
  id: string; memberId: string; match: Choice; partySize: number; duration: number;
  tableId: string; offeredAt: string; expiresAt: string; opensOn: string; minLevel: number;
  deposit: { amount: number; currency: string; refundHours: number } | null;
  reservationId?: string;
};
export type Member = {
  id: string; email: string; phone: string; tag: string; joinedAt: string; policy: string;
  source: "booking" | "handoff" | "import"; standingEmails: boolean;
};
export type Checkin = { id: string; phone: string; match: Choice; actor: string; at: string };
export type CorrectionRequest = {
  id: string; memberId: string; fixtureId: string; date: string; createdAt: string;
  issue: "missing" | "wrong_team" | "duplicate";
  decision?: { at: string; outcome: "credited" | "withheld" | "reviewed"; code: string };
};
export type AccountAccess = {
  kind: "link" | "session";
  digest: string;
  members: string[];
  contact: string;
  host?: string;
  expires: number;
};
export type TableRequest = {
  id: string; memberId: string; name: string; partySize: number; match: Choice;
  createdAt: string; booking?: { id: string; external: boolean };
};
export type Challenge = {
  id: string; key: string; phone: string; email: string; expires: number;
} & (
  | { kind: "join"; tag: string; source: "booking" | "handoff"; standingEmails: boolean; policy: string }
  | { kind: "request"; name: string; match: Choice; partySize: number; memberId: string }
);
export type ProgramState = {
  revision: number;
  creditReview?: { decisions: ReviewDecision[]; observed: CreditObservation[] };
  migration?: {
    digest: string; revision: number; status: "applied" | "rolled_back";
    priorObservations?: CreditObservation[];
  };
  members: Member[];
  corrections?: CorrectionRequest[];
  access?: AccountAccess[];
  earlyOffers?: EarlyOffer[];
  challenges: Challenge[];
  requests: TableRequest[];
  holds: Hold[];
  checkins: Checkin[];
  host: HostState;
  hostUpdatedAt: string | null;
  merges: string[][];
  suppressed: string[];
  steps: Record<string, number>;
  mailing: boolean;
  sends: { memberId: string; key: string; day: string; claimedAt: number; sent: boolean }[];
};
export function emptyProgram(): ProgramState {
  return {
    revision: 0, members: [], challenges: [], requests: [], holds: [], checkins: [],
    host: emptyHost(), hostUpdatedAt: null, merges: [], suppressed: [], steps: {}, mailing: false, sends: [],
  };
}

export function activeHold(holds: Hold[], f: BookingFixture, today: string) {
  return holds.find(h => h.fixtureId === f.id && h.date === f.date && h.opensOn > today);
}
