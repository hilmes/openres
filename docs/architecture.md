# Architecture

OpenRes is a Next.js/React application for one venue per installation. All UI branding, timezone, seating areas and floor coordinates come from `src/config/venue.ts`. The public config is bundled into browsers and must never contain secrets. The optional fixture catalog is a separate public configuration file.

## Layers

- `src/components/openres`: embeddable guest booking, guest management and staff operations. The default staff view pairs the floor with the service list. Other/Skip follow the fixture list when that feature is enabled.
- `src/lib/openres/model.ts`: input validation, availability, table fit, transition rules and guest response projection. `SEATINGS` lists each table and each configured combination as one seating.
- `src/lib/openres/service.ts`: private-key-authorized idempotent creation, optimistic version checks, atomic table allocation and source/change provenance.
- `src/lib/openres/store.ts`: SQLite storage for the two demos and standard PostgreSQL persistence for venue installations. Production mutations use `BEGIN`, a transaction-scoped advisory lock and `COMMIT`/`ROLLBACK` on the same connection.
- `src/lib/openres/auth.ts`: individual staff/manager accounts, hashed session tokens, expiry, revocation and distributed login limits. `password.ts` uses Node's asynchronous scrypt with random salts and constant-time comparison.
- `src/lib/openres/time.ts`: IANA timezone conversion that rejects missing/repeated wall-clock times and supports non-hour offsets.
- `src/app/api/openres`: authenticated/no-store HTTP boundary. Guest creation and management are separate from staff/manager operations. Mutations require JSON and reject cross-origin submissions. Request bodies are size-limited while streaming.

## Storage

`openres_reservations` stores the operational record plus application provenance; `openres_settings` stores current service/inventory policy; `openres_limits` stores expiring booking/login counters; `openres_sessions` stores hashed staff sessions; `openres_access_audit` records manager reads/exports, settings changes and sign-ins.

The service desk derives contact-based visit summaries directly from retained completed reservations using indexed aggregate queries. It returns only count, last visit date and match method; historical contacts and notes are not returned. Email takes precedence over phone, and a missing contact never falls back to name matching. The manager-only guest book remains a separate minimized view.

A reservation's `tableId` names a seating: a table (`"15"`) or a combination, whose ID is its member tables in floor order joined with `+` (`"14+15"`). `seatingTables` splits it, so a stored booking says which tables it holds without consulting the current configuration. `availableTables` gathers every table a booking, seated party or live offer holds during the visit, then returns the seatings whose tables are all free and enabled: single tables first, combinations only after them, so automatic allocation joins tables only when no single table fits. Every allocation still runs under the inventory lock, which is what keeps two parties off one member table. Guests are held to `venue.maxPartySize` when they book or raise a party; staff can book up to the largest seating.

Availability reads do not acquire the inventory write lock; they are advisory, and every mutation rechecks allocation atomically. A bounded cache stores timezone conversion results only, never guest data or booking availability.

A seated overstay continues blocking its table until staff complete the visit. Walk-ins use the actual current minute. Moving a seated party checks the remaining visit against other bookings. Waitlist entries hold no inventory, except a live offer: `advanceWaitlist` in `service.ts` holds a freed table for one waitlisted party until the offer expires, and `availableTables` counts that hold against guest bookings but not staff actions. There is no integration that silently imports external reservations or camera observations.

## Public demo

`OPENRES_PUBLIC_DEMO=1` selects a separate in-memory SQLite store before any venue database connection. The first database operation in each UTC hour replaces the store with seeded inventory. One process shares the store across its routes and serializes connections through rollover. The service accepts allowlisted booking fields and derives synthetic identities and private links from an hourly signing key. Email, deposits, and external integrations are disabled. The [public demo runbook](public-demo.md) covers operation and local verification.

## Retention and erasure

`purgeExpired` and `eraseGuest` in `service.ts` anonymize records in place under the same transaction lock as bookings: the row keeps its ID, date, time, party, table, status and source, and loses everything that identifies the guest. `purgeIfDue` runs on staff desk reads and before scheduled audience sync. It claims one run per venue day through `openres_limits`, so no scheduler is required and concurrent instances do not repeat the pass. Anonymized rows are excluded from repeat-visit matching because they no longer have a contact.

## Supporters

A fixture match preference may carry `side` (`home` or `away`); `supportedTeam` resolves it to the team's name as the fixture spells it. `teamUpdates: { team, at }` on a reservation is the guest's consent to be emailed about that team. `updateReservation` drops it whenever the guest's team stops matching it, and refuses a staff request to set it. `supporterTally` (model) counts a service's booked guests per side; `supporterContacts` and `supporterTeams` (service) derive the manager's list from the reservations themselves, taking a guest's most recent booking per team, so OpenRes keeps one copy of guest contact data. Withdrawal clears the team's consent for that email across retained bookings under the inventory lock. The optional audience adapter receives the full retained membership snapshot. A separate advisory lock serializes replacements across workers while inventory writes continue. The next successful sync applies changes committed during an earlier run.

## Deposits

The venue deposit rule applies to direct online bookings. Accepting a waitlist offer assigns a table under the inventory lock and confirms the booking without a deposit. When a deposit is due, the reservation holds the table while payment is pending. The private link reuses the same provider payment without extending the deadline.

Payment reconciliation lives in the reservation payload. Releasing an unpaid table records a pending cancellation, and cancelling a paid booking records any policy refund due. The provider call runs outside the inventory lock. Provider-confirmed cancellation changes the payment to `void`. A late capture on a released table queues a full refund. The desk retries pending work for the service date as well as checking expired holds. Automatic and manager refunds use the same provider key. Final writes check the stored operation so a stale response cannot overwrite a confirmed result.

A staff action can record a paid deposit on a point-of-sale check when the optional adapter is set. The inventory transaction binds the check and an idempotency key to the deposit before the adapter call. An uncertain outcome leaves that attempt pending. A definitive rejection clears only the pending attempt with the matching key so staff can correct the reference. The two claims for a refund and a check credit exclude each other. The desk shows pending and confirmed credit, and the guest projection excludes both the check and the payment provider ID.

## Adapters and extension points

Email delivery is optional and isolated in `email.ts`; the bundled adapter uses a venue-configured Resend sender. The optional `SmsAdapter` receives confirmed bookings with current consent. Acknowledged confirmations and reminders are recorded in the reservation without changing its edit version. Each provider call runs outside the inventory lock and uses a stable idempotency key. The authenticated notification route retries pending sends and checks the reminder window in the venue's timezone. Fixtures default to an operator-managed catalog with no outbound feed request. Replace that adapter explicitly if a venue needs a licensed provider feed, preserving source IDs and capture timestamps. A fixture attestation is not a screening promise.

Staff authentication is portable and does not depend on the original venue's account system. SSO or passkeys can replace the adapter if role checks, revocation and server-enforced permissions remain intact. Production infrastructure and identity-provider setup are deployment responsibilities.

## Provenance and distribution

The initial reservation implementation was extracted from a privately developed venue-specific prototype into fresh Git history. Only the reservation source and synthetic tests were retained. Venue drawings, guest data, secrets, tracking integrations, proprietary fonts and private Git history were excluded. The sample floor geometry was authored for OpenRes. No Resy source code, logos or assets are included.

The application is MIT licensed. Dependency licenses remain their own and are recorded in package metadata/lockfiles. Icons come from Lucide; Archivo and Fragment Mono are self-hosted under their included SIL Open Font License notices. Operators supplying assets or fixture data are responsible for their provenance and distribution rights.

## Known first-release work

The first release supports one venue and service windows within one calendar day. Choose a retention period and complete physical iPad acceptance before venue rollout.
