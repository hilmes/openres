# Match booking and supporter parity

As of December 12, 2026, OpenRes can recognize a returning supporter on a native booking. It cannot yet carry an external handoff through check-in, enrollment, and early access. The first two independent tasks are the booking paths in `openres-43v.2` and identity resolution in `openres-43v.5`.

This comparison starts at OpenRes `643b52d`. The manager standing view in `openres-43v.1` is the change on this branch. The reference is the venue's public booking flow and deployed source at `54ed2dd0`. Preview features remain targets even where the venue has yet to enable them. Beads epic `openres-43v` tracks delivery.

## Where the flows differ

| Step | Reference behavior | OpenRes and remaining work |
| --- | --- | --- |
| Choose a visit | Diners go straight to external booking. Match guests select a fixture, side or neutral, party size, and arrival near kickoff. | Partial. The widget supports fixtures, Other, Skip, side, and prefills. Add direct dining, venue offer rules, arrival guidance, and large-party routing in `.2`. |
| Continue to checkout | The match path asks for email and mobile. Continue submits the date, kickoff, competition, teams, side, seats, contacts, and team email choice. A new tab opens with date, party size, and arrival when available, even if capture fails. Only the preview dialog prefills contact details. | Native bookings already bind the side to a reservation ID. Keep phone optional for ordinary bookings. Capture external intent once and reconcile delayed bookings in `.4`. |
| Link a visit | Same-day email or mobile can find a candidate. The closest booking to kickoff wins. An unmatched request can also mean different contact details. | Keep ambiguous links pending. Resolve shared contacts, changes, and bookings made for someone else in `.5`. |
| Record a team | An agent signed in to Resy OS handles a queued visit note and optional profile tag. One acknowledgment covers both. A tag needs an approved side, exact booking, and agreement on available contacts. Competition and team aliases distinguish men's and women's squads. Live tag readback still needs confirmation. | Native tags and season counts in `.1` use signed fixtures and optional competition rules. Add stable squad IDs and independent retries for the host's note and tag in `.6`. |
| Open a profile | The match roster combines bookings with club choices, attendance, visits, spend, and subscription state. The wider guest book includes imported tags, notes, and segments. Invite-only paid accounts are separate. | Partial. Name search, history, team filters, and manager standing exist. Connect source-labeled records and segments in `.9`. Keep unverified guesses out of tags and permissions. |
| Recognize a supporter | The reference counts distinct completed matches and staff door check-ins per club. Staff can see prior standing beside a reservation. | Managers see native match counts. Add mobile-only check-in and cross-source deduplication in `.8`, then show the selected club's prior standing on the service desk in `.10`. |
| Join and hear back | The public page offers team updates. Supporter enrollment was off on the public page. The preview has a separate join choice. Standing email has its own send switch. | Per-team opt-in, withdrawal, and audited CSV exist. Add verified enrollment and leave in `.7`, then post-visit and monthly progress mail in `.12`. Review the existing adapter work in `fc52c68` before building another integration. |
| Request early access | The preview requires active membership, matching email and mobile, and level one for a participating club. Staff fulfill the request. | Add release dates, eligibility, pending requests, and staff fulfillment in `.11`. The example thresholds remain provisional. |
| Measure results | The venue separates step counts, choices, matched bookings, actual covers, club totals, and past visits left open. | Existing service tallies include waitlisted parties. Separate intent, inventory, and attendance totals in `.13`. |
| Switch providers | The host still controls external inventory. | Prove deletion and access across all linked data in `.14`. Rehearse import, reconciliation, role checks, and rollback in `.15`. Keep one booking authority per table and service interval. |

## Parity checks

Use synthetic records in both native and embedded builds. Keep external providers in test mode. Record the expected and observed counts at each step.

| Scenario | Required outcome |
| --- | --- |
| A diner skips fixtures. Another guest chooses neutral. | Neither acquires a team tag, attendance credit, enrollment, or team mail. |
| A guest selects a team and leaves before confirmation. A second attempt books four seats. | One booking holds four seats. The first attempt holds none. A tag can appear after booking. Attendance stays at zero until completion. |
| The booking completes, a door check-in arrives late, and an import repeats twice. | One contact earns one match for the club. Another club starts its own count. A cancellation, no-show, or unclaimed offer earns zero. |
| Two records disagree on contact or side. A manager resolves the discrepancy. | Withhold disputed credit. A correction recomputes the level once and preserves an audit trail. No marketing permission changes. |
| A guest reaches 3, 8, and 15 matches, then crosses July 1 under the sample policy. | Levels reach 1, 2, and 3. The new season starts at zero. Only verified active members can claim configured benefits. |
| A member follows two clubs, opts into mail for one, then leaves the program. | Only the chosen club may send team updates. Leaving stops member messages and early access. Erasure removes the contact and suppresses retries. |
| Two eligible members request the last table during a hold. | Requests hold no inventory. Only one confirmation can allocate that table. A provider outage or rollback cannot create a second booking. |

## Beyond parity

Measure improvements against the staff-assisted flow. A verified guest can review and dispute their own progress in `.16`. Direct early offers in `.17` should reduce time to confirmation without increasing double bookings. The reconciliation queue in `.18` must recover seeded missing credits exactly once and explain every adjustment.
