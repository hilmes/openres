import type { CreditReview } from "./program-review-types";
import type { BookingFixture, Status } from "./model";
import type { SupporterProfile } from "./supporter-profile";

export type Person = {
  id: string;
  name: string;
  phoneEnd: string;
  merged: boolean;
  conflict: boolean;
  member: boolean;
  standingEmails: boolean;
  teamEmails: string[];
  newsletter: boolean | null;
  accountMember: boolean | null;
  visits: number;
  cancellations: number;
  noShows: number;
  lastVisit: string | null;
  neutral: number;
  teams: SupporterProfile["teams"];
  segments: string[];
  sources: string[];
  sourceIds?: string[];
  importedTags: string[];
  importedNotes: string[];
  spend: number | null;
  currency: string;
  stayMinutes: number | null;
  history: { id?: string; fixtureId?: string; date: string; time: string; team: string | null; status: Status; partySize: number; source: string }[];
};
export type Report = {
  hostUpdatedAt: string | null;
  steps: Record<string, number>;
  intents: number;
  linked: number;
  pending: number;
  clubs: { tag: string; followers: number; members: number; attendees: number; matches: number; levels: number[]; doorOnly: number; emailable: number }[];
  matches: { id: string; label: string; date: string; choices: number; booked: number; covers: number; completed: number; home: number; away: number; neutral: number }[];
  weekdays: { day: string; completed: number; cancelled: number; noShow: number; leftOpen: number }[];
};
export type ProgramDesk = {
  today: string;
  fixtures: BookingFixture[];
  checkins: { id: string; team: string; phoneEnd: string; fixtureId: string }[];
  manager?: {
    people: Person[];
    requests: { id: string; name: string; team: string; fixtureId: string; partySize: number; status: "pending" | "booked"; date: string }[];
    report: Report;
    revision: number;
    review?: CreditReview;
    mailing: boolean;
    deliveryConfigured: boolean;
    holds: { fixtureId: string; opensOn: string; minLevel: number }[];
  };
};
