# Architecture

OpenRes is a Next.js/React application for one venue per installation. All UI branding, timezone, seating areas and floor coordinates come from `src/config/venue.ts`. The public config is bundled into browsers and must never contain secrets. The optional fixture catalog is a separate public configuration file.

## Layers

- `src/components/openres`: embeddable guest booking, guest management and staff operations. The default staff view pairs the floor with the service list. Other/Skip follow the fixture list when that feature is enabled.
- `src/lib/openres/model.ts`: input validation, availability, table fit, transition rules and guest response projection. `SEATINGS` lists each table and each configured combination as one seating.
- `src/lib/openres/service.ts`: private-key-authorized idempotent creation, optimistic version checks, atomic table allocation and source/change provenance.
- `src/lib/openres/store.ts`: SQLite demo storage and standard PostgreSQL persistence. Production mutations use `BEGIN`, a transaction-scoped advisory lock and `COMMIT`/`ROLLBACK` on the same connection.
- `src/lib/openres/auth.ts`: individual staff/manager accounts, hashed session tokens, expiry, revocation and distributed login limits. `password.ts` uses Node's asynchronous scrypt with random salts and constant-time comparison.
- `src/lib/openres/time.ts`: IANA timezone conversion that rejects missing/repeated wall-clock times and supports non-hour offsets.
- `src/app/api/openres`: authenticated/no-store HTTP boundary. Guest creation and management are separate from staff/manager operations. Mutations require JSON and reject cross-origin submissions. Request bodies are size-limited while streaming.

## Storage

`openres_reservations` stores the operational record plus application provenance; `openres_settings` stores current service/inventory policy; `openres_limits` stores expiring booking/login counters; `openres_sessions` stores hashed staff sessions; `openres_access_audit` records manager reads/exports, settings changes and sign-ins.

The service desk derives contact-based visit summaries directly from retained completed reservations using indexed aggregate queries. It returns only count, last visit date and match method; historical contacts and notes are not returned. Email takes precedence over phone, and a missing contact never falls back to name matching. The manager-only guest book remains a separate minimized view.

A reservation's `tableId` names a seating: a table (`"15"`) or a combination, whose ID is its member tables in floor order joined with `+` (`"14+15"`). `seatingTables` splits it, so a stored booking says which tables it holds without consulting the current configuration. `availableTables` gathers every table a booking, seated party or live offer holds during the visit, then returns the seatings whose tables are all free and enabled: single tables first, combinations only after them, so automatic allocation joins tables only when no single table fits. Every allocation still runs under the inventory lock, which is what keeps two parties off one member table. Guests are held to `venue.maxPartySize` when they book or raise a party; staff can book up to the largest seating.

Availability reads do not acquire the inventory write lock; they are advisory, and every mutation rechecks allocation atomically. A bounded cache stores timezone conversion results only, never guest data or booking availability.

A seated overstay continues blocking its table until staff complete the visit. Walk-ins use the actual current minute. Moving a seated party checks the remaining visit against other bookings. Waitlist entries hold no inventory, except a live offer: `advanceWaitlist` in `service.ts` holds a freed table for one waitlisted party until the offer expires, and `availableTables` counts that hold against guest bookings but not staff actions. There is no integration that silently imports external reservations or camera observations.

## Retention and erasure

`purgeExpired` and `eraseGuest` in `service.ts` anonymize records in place under the same transaction lock as bookings: the row keeps its ID, date, time, party, table, status and source, and loses everything that identifies the guest. `purgeIfDue` is called on staff desk reads and claims one run per venue day through `openres_limits`, so no scheduler is required and concurrent instances do not repeat the pass. Anonymized rows are excluded from repeat-visit matching because they no longer have a contact.

## Supporters

A fixture match preference may carry `side` (`home` or `away`); `supportedTeam` resolves it to the team's name as the fixture spells it. `teamUpdates: { team, at }` on a reservation is the guest's consent to be emailed about that team. `updateReservation` drops it whenever the guest's team stops matching it, and refuses a staff request to set it. `supporterTally` (model) counts a service's booked guests per side; `supporterContacts` and `supporterTeams` (service) derive the manager's list from the reservations themselves, taking a guest's most recent booking per team, so there is no second copy of guest contact data to retain or erase.

## Deposits

A reservation's `payment` moves from `pending` to `paid`, then to `applied`, `refunded`, `forfeited` or `void`. The provider is always the source of truth: `confirmPayment` reads success and amount from the adapter, never from the request. The adapter is called outside the inventory lock and the result is recorded under it, so a slow provider never blocks bookings. `depositLapsed` makes an unpaid, expired booking stop counting against availability immediately; `settleLapsedDeposits` (desk reads, once a minute per date) then confirms or cancels it. `settleDeposit` applies the cancellation policy stored on the payment when the guest booked. `resumePayment` hands an unfinished payment back to the guest's private link while `depositPayable` holds (confirmed, pending, not lapsed, and the adapter implements the optional `resume`). It asks the provider first, so a payment made meanwhile is recorded rather than reopened; it releases a lapsed booking on the spot, cancelling the provider's payment; and it never extends `expiresAt`.

## Adapters and extension points

Email delivery is optional and isolated in `email.ts`; the bundled adapter uses a venue-configured Resend sender. Fixtures default to an operator-managed catalog with no outbound feed request. Replace that adapter explicitly if a venue needs a licensed provider feed, preserving source IDs and capture timestamps. A fixture attestation is not a screening promise.

Staff authentication is portable and does not depend on the original venue's account system. SSO or passkeys can replace the adapter if role checks, revocation and server-enforced permissions remain intact. Production infrastructure and identity-provider setup are deployment responsibilities.

## Provenance and distribution

The initial reservation implementation was extracted from a privately developed venue-specific prototype into fresh Git history. Only the reservation source and synthetic tests were retained. Venue drawings, guest data, secrets, tracking integrations, proprietary fonts and private Git history were excluded. The sample floor geometry was authored for OpenRes. No Resy source code, logos or assets are included.

The application is MIT licensed. Dependency licenses remain their own and are recorded in package metadata/lockfiles. Icons come from Lucide; Archivo and Fragment Mono are self-hosted under their included SIL Open Font License notices. Operators supplying assets or fixture data are responsible for their provenance and distribution rights.

## Known first-release work

Individually expiring guest links, passkeys/SSO, multi-venue isolation, overnight service, notification channels beyond email, and writing deposits to a point of sale, are not implemented. A retention period and physical tablet acceptance testing must precede a live venue rollout. These limits are surfaced in the README rather than represented as completed features.
