# Security and privacy

OpenRes is an early self-hosted application. Do not enable real guest intake until the operator has verified access controls, HTTPS, backup/retention practices, notification delivery and inventory ownership.

## Reporting a vulnerability

Use the repository's private security advisory reporting feature when available. If it is unavailable, open an issue asking for a private reporting channel **without** including the exploit, tokens, account details or guest information. Never put live booking links, passwords, database dumps or personal data in public issues.

## Trust boundaries

- Guest management links are bearer capabilities. Anyone possessing one can read/manage that reservation. They have no independent email verification or automatic expiry yet; secret rotation invalidates all existing links.
- Creation retries require a separate random request key; public record IDs and contact details do not authorize receipt recovery. Only the retry-key hash is stored. Booking rate counters persist even when the inventory transaction rejects the request.
- Staff use individually configured accounts with scrypt password hashes and eight-hour opaque sessions. Only session-token hashes are stored. Password rotation or account removal invalidates access on the next request; Lock desk deletes the session in the database. Current roles are re-evaluated on every request.
- Demo authorization is available only in explicitly enabled development mode and on loopback API hosts. Production ignores demo mode. Never expose a development server or its demo routes to the internet.
- Booking and login limits use keyed hashes, not raw IP storage. Reverse-proxy headers are trusted only when the operator explicitly enables that configuration.
- Inventory writes and settings changes use a single-venue transaction lock in PostgreSQL. Every installation must have its own database. There is no tenant boundary for sharing one database among venues.
- Audit records share the application's database trust boundary. They are not immutable or tamper-proof. Fixture attestations identify snapshots that passed through the configured catalog, not independently verified events.

## Content Security Policy

Every page is rendered per request with a fresh nonce (`src/proxy.ts`, `src/lib/openres/csp.ts`). Scripts and stylesheets run only with that nonce; nothing is loaded from another origin; `eval` is not allowed in production; forms and `fetch` may only reach this installation. Style attributes are allowed because the floor plan positions tables with them. API responses carry a deny-all policy. If you add a third-party script, font or embed, you must extend the policy deliberately; do not add `'unsafe-inline'` or `'unsafe-eval'` to make an error go away. The acceptance suite checks the headers and that every shipped script carries the nonce; a browser walk of the production build found no violations.

## Supporter lists

The manager-only standing view uses the same contact matching as guest history. A tag records a choice on a catalog fixture. Neither the fixture signature nor matching contact details prove a person's identity. A tag or level alone cannot authorize access, benefits or messages. With the program enabled, service staff see only prior standing for the chosen club on a matching member’s visit today. Private booking links expose no supporter profile.

The supporter list requires opt-in per team. A guest can give that consent on the booking form, through their private booking link or in a verified supporter account with a qualifying native booking. Staff can only withdraw it. `GET /api/openres/supporters` is manager-only, lists a guest only for the team they asked about, and writes an access-audit entry with the number of records and no names. Removing a guest's details removes the consent with them.

## Deposits

No card data reaches OpenRes: the provider's form collects it in the browser. OpenRes never trusts the browser's report of a payment; it asks the provider and checks the amount. The provider's payment ID is staff-only and is not included in guest responses. Refunds outside the stored policy require a manager. Provider keys belong in the environment, and webhook endpoints an installation adds must verify the provider's signature.

## Data handling

No third-party analytics or replay SDK is included. Contact details and notes stay out of history projections, the reservation CSV, and audit snapshots. They remain in operational reservation records. Optional email delivery shares reservation details with the configured provider. A manager can set a retention period that removes guest details from finished visits once a day, and can erase one guest on request (see README, Privacy and provenance). Both run inside the inventory transaction and write an audit entry with counts only. They do not reach database backups, email already delivered or infrastructure logs; the operator must define procedures for those. An erased visit can no longer be matched to a returning guest or recovered by replaying its creation request.

Do not add logging of request bodies, tokens, passwords, connection strings or guest records. Do not cache guest data in localStorage, a service worker or public/CDN caches. Keep `.env.local`, `.openres`, backups and staff account configuration out of source control.

## Dependencies

Runtime dependencies are checked separately with `npm audit --omit=dev`. Development tooling can have different exposure: review full `npm audit` output as well. Do not force dependency overrides just to hide an advisory; update the supported upstream package or document the remaining issue. CI and Dependabot support ongoing maintenance.

Runtime audit reports no vulnerabilities. As of 2026-11-14 the full audit reports seven moderate development-only findings, all one advisory: typescript-eslint 8.72.2 (the latest release, pulled in by eslint-config-next) depends on minimatch ^10, and the fix is in minimatch 11. ESLint's own copy was updated. The rest clears when typescript-eslint moves to minimatch 11; recheck on dependency updates.

## Optional supporter program

The program holds additional personal data. Restrict access to the database, backups, manager sessions and downloaded lists. The manager roster includes private source notes, estimates and identifiers. Staff door check-ins show the last four digits only. Review shared contacts before correcting or erasing them. Split manual links before erasure. The provider must separately remove its guest records, tags and visit notes.

Portable sign-in requires a single-use email link and the enrolled mobile number. The mobile comparison uses digits and provides no SMS verification. Link requests return the same acknowledgment whether or not a member exists. A link expires after 15 minutes and is consumed on the first attempt. Only keyed digests persist. The 30-minute account cookie is HttpOnly, SameSite Strict and Secure outside the local preview. Sign-out revokes it on the server. A new sign-in invalidates earlier access for the same contact.

The optional host resolver must derive both verified contacts and a revocable session from the server's authenticated context. Reject unverified contacts, forwarded identity claims and revoked sessions. The account rechecks the host binding, membership, policy and conflicting contact evidence on access. A booking link, a staff session, a roster merge or an imported account flag grants no account access. The guest projection omits staff notes, other guests, contact data, source identifiers and internal review details.

Credit decisions require a manager, the current revision and matching evidence. Review data includes source references, the manager and the time. Audit summaries exclude contact details. Withdrawing membership removes its sessions, correction requests and associated request decisions. Retention removes expired account credentials and offers. Correction requests follow the configured cutoff or a 366-day fallback. Monitor unresolved provider payments and refund failures even after an offer stops holding a table.

Links to leave a club or stop a category of mail carry separate capabilities. Protect each link like a reservation link. Disable delivery in the desk before maintenance. Protect the optional scheduler secret separately from the stable token secret. Rotating the token secret invalidates previously issued links, contact hashes, manual links, review proofs and replay suppression keys. Plan a migration before rotation.

A retention pass removes expired challenges, old requests, aged attendance and finished host visits under the configured policy. The next pass removes unmatched handoffs whose fixture is more than 30 venue days in the past, or earlier if required by retention. Managers can remove pending handoffs before then by sending a same-origin JSON POST to `/api/openres/retention` with `action` set to `eraseHandoff` and the exact `email` and `phone` supplied at checkout. Use an empty string for an omitted phone. Linked visits require guest profile erasure. Old delivery claims and released holds are also pruned. The pass runs on desk access, scheduler calls or manual purge. Active membership persists until withdrawal or erasure. Erasure removes linked program data and keeps keyed hashes to reject stale imports. Do not restore erased contacts from a backup. Carry the suppression records forward and reconcile any changes after the backup before reopening intake.

The optional UI SDK bridge exposes supported controls to browser agents. Keep authentication and authorization on the server. A bridge confirmation never substitutes for those checks. Anonymous step counters have no contact, session identifier or free text. The optional times adapter receives the service date and party size.
