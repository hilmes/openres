import type { BookingFixture, MatchPreference } from "./model";
import { emptyHost, type HostState } from "./host-evidence";

export type Choice = Extract<MatchPreference, { kind: "fixture" }>;
export type Hold = { fixtureId: string; date: string; time: string; opensOn: string; minLevel: number };
export type Member = {
  id: string; email: string; phone: string; tag: string; joinedAt: string; policy: string;
  source: "booking" | "handoff" | "import"; standingEmails: boolean;
};
export type Checkin = { id: string; phone: string; match: Choice; actor: string; at: string };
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
  migration?: { digest: string; revision: number; status: "applied" | "rolled_back" };
  members: Member[];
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
