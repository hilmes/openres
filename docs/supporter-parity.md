# Match booking and supporter parity

OpenRes now supports a native reservation or an external checkout, with a common supporter roster. The feature is off in the sample installation. Follow the [setup instructions](../README.md#optional-match-booking-and-supporter-program) to enable it.

The comparison uses the public venue flow and the deployed application at `54ed2dd0` on December 12, 2026. The OpenRes baseline was `643b52d`. Enrollment and early access were preview features in the reference. The implementation keeps them optional. Beads epic `openres-43v` tracks acceptance.

## Scope and remaining boundaries

| Stage | What OpenRes implements | Operator dependency |
| --- | --- | --- |
| Entry and match selection | Direct dining path, fixture deep link, side or neutral, near-kickoff arrival, offer rules and inquiries. | Supply the catalog and any host time lookup. |
| Before checkout | Continue submits the fixture snapshot, side, seats, arrival, email, mobile and separate choices. The provider opens even on failed capture. | An external checkout stays authoritative for the reservation. |
| Link and tag | Prefer stable source links. Review ambiguous or contradictory evidence. Recognize verified bookings locally and queue a provider note and approved profile tag separately. | A trusted [host adapter](host-import.md) supplies booking evidence and performs and verifies external writes. |
| Guest profiles | Masked contact, search by name or source ID, team history, outcomes, segments, host estimates, notes, tags, account and subscription flags. | Host membership and newsletter status are descriptive. Billing, paid invitations and third-party enrichment remain outside OpenRes. |
| Check-in and loyalty | Staff can check in a supporter by mobile and reverse mistakes. Completed matches and door evidence count once per fixture. Today's matching reservation shows prior club standing. | Staff must record accurate outcomes and resolve shared contacts. |
| Permission and email | Independent team, membership and standing choices. Confirmation, withdrawal, rejoin, team unsubscribe, delivery preview, daily limits and repeat protection. | Configure the mail provider and daily trigger. Use the team export with the venue's announcement tool. |
| Member account | Single-use sign-in, optional verified host session, match history, standing, preferences, upcoming eligibility and correction requests. | Configure email delivery or a host resolver that verifies both contacts. |
| Credit review | Managers see discrepancies by source and age, preview credit changes, review member requests and undo decisions. | Verify completed visits against the source. A request or handoff alone earns no credit. |
| Early access | Release dates, level rules, contact checks, editable requests and manager fulfillment. Eligible members can claim timed native offers when enabled. | External holds require the provider's own controls. Native direct deposits require the provider adapter and form. Staff fulfillment cannot take a deposit. |
| Reporting | Optional aggregate steps, distinct choices, linked bookings, party covers, completed visits, club levels and missed outcomes. | Anonymous step counts are approximate. Missing provider evidence cannot establish a cancellation or abandonment. |
| Migration and privacy | Rehearsable imports, role checks, expiration, erasure and suppression of delayed evidence. | Reconcile the source, provider, backups and existing consent records before rollout. A clean membership migration accepts one bounded batch. |

## Verification boundary

Automated coverage uses synthetic SQLite and loopback PostgreSQL. Browser rehearsal covers a standalone guest flow, embedded checkout and the supporter desk. Final actions guarded by browser confirmation are exercised at the API and component level. Production credentials, live provider writes, real email delivery and physical iPad acceptance are outside the rehearsal.

## Parity checks

Use synthetic records in both native and embedded builds. Keep external providers in test mode. Record the expected and observed counts at each step.

| Scenario | Required outcome |
| --- | --- |
| A diner skips fixtures. Another guest chooses neutral. | Neither acquires a team tag, attendance credit, enrollment, or team mail. |
| A guest selects a team and leaves before submitting a booking. A second attempt books four seats. | One booking holds four seats. The first attempt holds none. A tag can appear after booking. Attendance stays at zero until completion. |
| The booking completes, a door check-in arrives late, and an import repeats twice. | One contact earns one match for the club. Another club starts its own count. A cancellation, no-show or unclaimed offer earns zero by itself. Independent door evidence can still qualify. |
| Two records disagree on contact or side. A manager resolves the discrepancy. | Withhold disputed credit. A correction recomputes the level once and preserves an audit trail. No marketing permission changes. |
| A guest reaches 3, 8, and 15 matches, then crosses July 1 under the sample policy. | Levels reach 1, 2, and 3. The new season starts at zero. Only verified active members can claim configured benefits. |
| A member follows two clubs, opts into mail for one, then leaves the program. | Only the chosen club may send team updates. Leaving stops member messages and early access. Erasure removes the contact and suppresses retries. |
| Two eligible members request the last native table during a hold. | Requests hold no inventory. Only one confirmation can allocate that table. For external checkout, the host allocates the table before staff import and verify the booking. |

## Additional acceptance checks

| Check | Synthetic result |
| --- | --- |
| [Account and correction](../src/lib/openres/program-account.test.ts) | A disputed match withheld standing. The manager's supported choice restored one credit, level one and access. Undo withheld all three again. Replayed, expired and mismatched links failed. A changed host session lost access. |
| [Credit review](../src/lib/openres/program-review.test.ts) | Five seeded discrepancies covered unmatched attendance, conflicting sides, duplicate door visits, overdue status and lost credit. Review reduced the unresolved count to zero. Rebuilding preserved one credit per supported fixture. |
| [Last native table](../src/lib/openres/postgres.test.ts) | Two independently signed-in members competed. One hold succeeded. The other member could not use it. Three acceptance attempts returned one reservation. |
| [Payment and release](../src/lib/openres/program-account.test.ts) | Expiry, loss of standing, withdrawal, cancellation, release and disabling direct offers restored capacity. A late payment triggered one refund. A delayed checkout could not return payment credentials after release. |

### Scripted timing comparison

The [account test](../src/lib/openres/program-account.test.ts) advances a synthetic clock. It allows 30 seconds for the member to act and adds five minutes for staff to pick up a verified request. The recorded time from request to confirmation is 30 seconds for the direct case and 330 seconds for the staff case. Those timings reflect the scripted delays. They do not predict a venue's actual response time.

One abandoned direct offer occupied the table for 15 minutes before a new claim succeeded. A pending staff request held no table. Neither case left a stranded hold. Before enabling direct offers, compare real pickup delays and unused hold time at the venue. See [the operating instructions](../README.md#direct-early-offers) for the switch and fallback.
