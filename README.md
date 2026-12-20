# OpenRes

Self-hosted reservations and a tablet-friendly floor desk for independent venues.

OpenRes keeps the guest flow compact and gives hosts a floor plan, service list, waitlist, walk-ins, table assignments, party moves and visit history. Each installation serves one configurable venue. It is an independent project; it is not affiliated with Resy and contains no Resy code or assets.

## Try it locally

Requires Node.js 24 LTS (minimum 22.14) and npm.

```sh
npm ci
npm run demo
```

- Guest booking: http://127.0.0.1:4020/book
- Staff desk: http://127.0.0.1:4020/staff

Demo mode uses synthetic reservations in an ignored SQLite file, binds to loopback, grants demo manager access and sends no email. It is disabled in production builds and on Vercel. Use a date with available service hours. After booking, save the private management link; it is the way to test editing/cancellation without email. Select the booking's date in the staff desk.

## Make it your venue

Edit [`src/config/venue.ts`](src/config/venue.ts): venue name/contact details, IANA timezone, public links, seating areas and tables. Table positions are normalized coordinates between 0 and 1. The included floor is an original generic example, not a real venue's drawing. Configuration validation catches duplicate table IDs and invalid zones/areas. Rebuild after configuration changes; review active reservations before changing table IDs or capacities.

Ordinary reservations go straight to date, party size and time. Sports-oriented venues can enable `features.fixtures` and populate [`src/config/fixtures.ts`](src/config/fixtures.ts). Then guests choose a fixture, **+ OTHER** or **SKIP**, with Other/Skip below the fixture list. `BookingWidget` also accepts `fixtures`, `initialMatch`, date/party/time prefills and `onBooked` for calendar integration. A host site that mounts the components under its own routes wraps them in `OpenResPathsProvider` (`src/components/openres/paths.tsx`) to set the booking, management, staff and API paths; a standalone installation needs nothing.

## Visual theme

The default skin uses warm near-black paper, bone text, restrained teal accents, Archivo body/display type and Fragment Mono labels. Fonts are served locally with their OFL notices; browsers make no font-provider requests. Theme tokens live in `src/app/globals.css`, while booking and desk layouts live in `src/components/openres/openres.module.css`.

## Deploy your own installation

Use a separate PostgreSQL database for each venue. The application is portable across Node hosts and uses the standard `pg` client; no hosting vendor account is required.

1. Copy `.env.example` to `.env.local` and configure `DATABASE_URL`, `OPENRES_BASE_URL` and a unique `OPENRES_TOKEN_SECRET` of at least 32 random characters. In production use an HTTPS base URL. Keep the token secret stable: changing it invalidates private booking links.
2. Run `npm run staff:create` to generate a salted password hash. Put the resulting object(s) in the private `OPENRES_STAFF_USERS` JSON array. Each user has a `staff` or `manager` role. Password input is hidden and plaintext passwords are not saved. Do not commit your account configuration.
3. Optionally configure `RESEND_API_KEY` and `OPENRES_EMAIL_FROM` using your own verified sender. No email provider is enabled by default. Guest receipts also provide the private management link directly.
4. Run the schema migration and build:

   ```sh
   npm run db:migrate
   npm run check
   npm run build
   npm start
   ```

5. Sign in at `/staff`, review Settings, then enable online reservations. Intake starts **off** outside demo mode. Allocate tables exclusively if another booking system is in use; OpenRes does not synchronize external inventory.

For self-hosting, terminate HTTPS at a trusted reverse proxy. Keep the Node port private. Set `OPENRES_TRUST_PROXY=1` only when the proxy overwrites `X-Forwarded-For`; otherwise callers cannot supply their own rate-limit identity and requests share a conservative fallback bucket. No production data or credentials are needed for the demo.

## Supporters

For venues with fixtures switched on. A guest who books a fixture can say which team they are with (or stay neutral), and can tick a box to be emailed when that team is showing again. The box is never ticked for them.

- The side shows on the reservation everywhere staff see it, and the desk counts the guests booked for each side of each fixture.
- A guest can change their team or stop the emails from a native reservation’s private link. For external checkout, use the unsubscribe link in the announcement. The request ends when the guest changes team or goes neutral. In program mode a change of mapped squad also ends the old request. Staff can stop emails for a guest but cannot start them.
- In the guest book a manager sees how many guests have booked with each team, can filter the book by team, and can download a CSV of the guests who asked to hear about a team (name, email, when they asked, last booking, completed visits). Guests who did not ask are counted, never listed. Each list is recorded in the access audit.
- A guest is on a team's list if their most recent booking with that team carries the request. Retention and erasure remove them.
- OpenRes does not send these emails. The CSV is for the venue's own email tool, and the venue is responsible for an unsubscribe link and for its local marketing rules.

### Team tags and seasonal attendance

In **Guest book**, open a guest to see their team tags and progress toward the next level. A tag comes from a side chosen on a signed catalog fixture. A visit earns credit when staff mark it completed. A party of six earns one match for the booking contact. Duplicate bookings for the same fixture count once.

The example in [venue.ts](src/config/venue.ts) starts each season on July 1 and sets levels at 3, 8, and 15 matches per team. Edit `supporters.seasonStartMonth` and `supporters.levels` to change the rules. Disable the program and remove `supporters` to disable the standing view. Rebuild after a change. The new rules apply to retained visits.

An empty `supporters.teams` list uses the catalog's exact team names. To group aliases or distinguish squads, supply a list of rules. For example, `{ name: "City", competition: "Women's Cup", tag: "City Women" }` names a squad for one competition. A competition rule takes precedence over a rule for the same name alone. Once you add rules, only matching sides receive tags. If two squads share a name, give each one a competition rule and omit the general rule for that name.

Managers see these counts for recognition. A shared contact can represent several people. Conflicting phone numbers suppress the profile, and conflicting completed sides exclude that fixture from credit. No one joins a program, receives a benefit, or opts into email by choosing a team. See the [supporter parity assessment](docs/supporter-parity.md) for the remaining work.

### Optional match booking and supporter program

Run `npm run db:migrate` on existing installations before starting this version. The migration adds a private `openres_program` table. Existing booking pages keep their ordinary flow until you change [venue.ts](src/config/venue.ts) and rebuild.

1. Set `features.fixtures` and `program.enabled` to true. Keep a `supporters` policy. Populate [fixtures.ts](src/config/fixtures.ts) with stable, unique IDs and venue-local dates and kickoff times. Set `screening` to `confirmed` or `expected`, use `arrivalNote` for instructions and choose `bookingMode` from `reserve`, `walk_in` or `inquiry`. The default is reserve. Demo mode supplies sample fixtures if the catalog is empty.
2. Set the venue's `privacyUrl` and `inquiryUrl`. Match bookings require a mobile by default. Set `requireMobile` to false to make it optional except for membership and requests. The default window includes today and the next 13 days. `maxParty` routes larger groups to inquiries.
3. Leave `checkoutUrl` empty for native inventory. For an external host, supply its public booking URL. Diners go directly to that site. On the match path, Continue opens a new tab and submits the choice to OpenRes. Only date, seats and optional arrival are added to the URL. For time suggestions, `OPENRES_HOST_TIMES_URL` can point at a trusted HTTPS endpoint accepting `date` and `partySize` and returning `{"times":["17:30","18:00"]}`. An outage leaves checkout available. Follow the [host import guide](docs/host-import.md) to link confirmed visits, review contradictions and verify provider writes.
4. To offer membership, configure HTTPS, `OPENRES_BASE_URL`, `OPENRES_EMAIL_FROM` and `RESEND_API_KEY`, set `program.enrollment` to true and record the current `policyVersion`. Guests can join multiple clubs. Each club requires a separate email confirmation within 30 minutes. A policy version change requires fresh enrollment before benefits resume. Membership, team mail, standing emails and imported account status have separate controls. A guest who joins can leave from the confirmation screen or a standing email. Even with enrollment disabled, set an HTTPS `OPENRES_BASE_URL` for team mail. Otherwise the unsubscribe column in the program CSV is empty. Include each recipient’s unsubscribe link in their announcement. Keep the email tool's suppression list up to date.
5. Enable `program.measure` only if you want anonymous booking step counts. Each mounted widget reports a step once. Reloads can repeat a step. A handoff measures a checkout attempt. Booking and attendance counts require booking evidence.
6. For native bookings, set `program.directOffers` to true only after testing the service hours, table allocation and any deposit form. Leave it false for staff fulfillment. External checkout always uses staff fulfillment.

Open **Supporter desk** during service. Staff can record a same-day mobile check-in or reverse it. A completed booking and a door check-in for the same supporter and fixture earn one credit. Today's service views show the selected club's prior progress for matching members. Managers can search the roster by name or source ID, filter segments, inspect imported history, link or split profiles, erase a guest, review totals and set early release dates. A manual link changes the roster view only.

A verified early request holds no table. The manager checks availability again at fulfillment. Choose an arrival within two hours of kickoff. Native fulfillment uses the reservation transaction and refuses a required deposit. For external fulfillment, import a confirmed booking for the verified booker first. Its date, party size, email and mobile must match the request and its time must be within two hours of kickoff. Enter the unused host booking ID. Conflicting, already linked and native bookings cannot be claimed. Configure the same hold with the inventory owner before offering priority access. OpenRes cannot block bookings made directly at a provider.

**Standing mail** starts paused. Preview the due count, set `OPENRES_STANDING_MAIL=1` and enable sending in the manager desk to allow delivery. Run it there or schedule a daily POST to `/api/openres/program/delivery` with a Bearer token matching `OPENRES_SCHEDULE_SECRET` (a separate random secret of at least 32 characters). A prior match within seven days takes precedence over the monthly summary on the first. Delivery selects one club per email address per venue day, up to 100 recipients. Demo mode never delivers email.

Link directly to a match at `/book?fixture=<catalog-id>` or pass `initialFixtureId` to `BookingWidget`. The booking page also accepts `date`, `time` and `partySize` query parameters.

Embedded installations must mount the program API routes under their configured API base and serve `SupporterLinkPage` at `/supporters` on the public origin. With enrollment enabled, also serve `SupporterAccountPage` at `/supporters/account` on the same origin. Use the signed fixture endpoint to supply current holds, booking rules and proof to an embedded widget. Rebuild both host and server after config changes.

### How members check attendance

Open **Supporter account**, enter the enrolled email and mobile number and choose **Email me an access link**. Open the link within 15 minutes and enter the mobile again. Each link permits one attempt. The account signs out after 30 minutes. A new sign-in replaces the previous session for that contact. Ordinary guest checkout remains available without an account.

To use an existing venue sign-in, implement the server resolver in [supporter-host.ts](src/config/supporter-host.ts) and pass `hostAvailable` to the embedded account page. Return a stable subject, current session ID and both verified contacts. Recheck revocation on every request. A guest still needs a confirmed club enrollment. Leave the resolver unset if the host cannot verify both contacts.

Members can see their confirmed and completed matches, attendance through yesterday, progress, upcoming eligibility and review outcomes. Under **Request an attendance correction**, select the match and issue. The list covers the current season through today, using the catalog and the member’s verified match history. Each club accepts one request per fixture.

**Email preferences** controls standing emails and team announcements separately. To start team announcements here, the latest choice for the club must be a verified native booking that is confirmed, arrived, seated or completed. Other guests can withdraw a previous choice and opt in again on their next verified booking. Leaving a club ends its benefits and standing emails, removes its requests and signs the member out. Turn off team announcements separately to stop those too.

### How managers review credit

Open **Supporter desk → Credit review**. Check unresolved counts and the oldest case per source. Compare the match, squad, source records and status with the original book. Preview the change in credits and confirm the decision. For a conflicting side, retain only the choice supported by the evidence. For an unmatched visit, use a verified completed visit only if the records establish a match. If the evidence is insufficient, withhold credit and correct the original source. Reviewing an overdue visit never marks it completed.

**Undo decision** reopens a case. When its evidence changes, review the new facts before deciding again. The roster and the member’s account recalculate from the current evidence. These actions do not change reservations or email permissions. Credit losses are detected from previously observed credits and retained booking history.

### Direct early offers

Set a release date and minimum level in the supporter desk. A qualifying member can hold a table at kickoff from **Upcoming matches**. The guest chooses a party size, sees the deadline and any deposit, then supplies a name to accept. A hold lasts up to the configured waitlist offer duration, ending no later than midnight on the public release date in the venue’s time zone. The guest can release it earlier. A required deposit must be verified before the earlier of the hold and payment deadlines. Supply both the payment adapter and the card form described below.

The hold blocks both guest and staff allocation. Only one direct offer or staff request is allowed for a contact and match, including members of both clubs. Release the current offer before using the ordinary staff request path. Expiry, withdrawal, lost eligibility or a change that invalidates the held service or deposit terms releases the claim. Signing out or closing a tab does not cancel a confirmed reservation. Use the private management link to cancel.

To turn off direct offers, set `program.directOffers` to false and rebuild. Unclaimed offers and unpaid early checkouts stop taking capacity. Confirmed bookings remain valid. Open the desk on the service date to run payment settlement. Check the provider for unresolved payments or refunds.

## Deposits

Deposits start disabled. Implement the four-function `PaymentAdapter` (`src/lib/openres/payments.ts`) in `src/config/payments.ts`. Supply the provider's card form through `OpenResPaymentProvider` (`src/components/openres/payment.tsx`). Wrap both `BookingWidget` and `SupporterAccountPage` when using direct offers. Card details go from the browser straight to the provider. OpenRes stores an amount, a status and the provider's payment ID.

With Settings → Deposits switched on, a manager sets the amount per guest, the smallest party that pays, whether only match bookings pay, the refund cutoff and the minutes allowed to pay.

- The guest sees the deposit and the refund rule before entering their details, then pays in the provider's form. The table is held meanwhile. The reservation is confirmed, and the confirmation sent, only once the server has asked the provider and found the full amount paid.
- Ordinary online bookings stop holding the table when payment time runs out. The server checks for payment again and can confirm a paid booking if the table is still available. Otherwise it refunds the late payment in full.
- Direct early offers have a strict verification deadline. If the server verifies payment too late, the booking is cancelled and a full refund is attempted even if the table remains free. Guests should stay on the page until they receive confirmation.
- A guest who cancels before the cutoff shown when they booked is refunded automatically. Later cancellations and no-shows keep the deposit; a manager can refund it anyway. A cancellation from the desk always refunds. A completed visit marks the deposit as applied to the bill.
- Reservations entered by staff and waitlist requests take no deposit. A deposit does not change if the party size is edited later.
- OpenRes does not write to your point of sale. The desk shows the amount to take off the bill.

## Waitlist offers

Off by default. With Settings → Waitlist switched on, a table freed by a cancellation, no-show, completed visit or move is held for the first waitlisted party it fits, and that party is emailed their private link to confirm within a set time (15 minutes by default). Guests cannot book a held table online; staff still can, and the offer then fails cleanly when the guest tries to confirm. An offer that is not confirmed passes to the next party, and the party that missed it keeps its place behind those who have missed fewer. Lapsed offers are passed on while a staff desk is open; no scheduler is required. This needs email delivery to be configured, and nothing is sent in demo mode.

## Privacy and provenance

- The optional funnel records aggregate counts. There is no third-party analytics, session replay, tracking font or automatic enrichment service.
- Phone is optional on ordinary bookings. Managers can see guest history with name, date, time, party size, status, team choice, and team email preference. Opening a guest also loads team tags and seasonal counts. Neither response includes contact details or notes. The optional supporter roster also uses retained host and membership records.
- The service desk marks returning guests with prior completed-visit counts and the most recent visit at this venue. Counts use all retained completed bookings before that reservation, not just the guest book’s 5,000-row display. Matching uses normalized email first, or digits-only phone when email is absent on both bookings; it never merges by name. Shared contacts can represent different people, and changed/missing contacts can undercount visits. These basic visit summaries use the reservation records directly.
- Staff work with the service book. Only managers can export or browse cross-visit history, and those accesses are audited. The reservation CSV excludes email, phone, and notes. The separate supporter CSV includes the email addresses of guests who requested updates for that team.
- Private guest links put their capability token in the URL fragment, not a query string. API responses are `no-store`. The shared desk clears when hidden; Lock desk revokes the server-side session.
- Booking changes carry actor, version, field names and seating state. Floor revisions are hashed. Signed fixture snapshots distinguish the operator's catalog from client-supplied details; this is source evidence, not a screening guarantee or a verified guest identity.

Operational records hold submitted contacts and notes until they are removed. Two controls do that, both manager-only and both audited with counts, never with the details removed:

- **Retention period** (Settings → Guest details, off by default). Once a day, finished visits (completed, cancelled, no-show) older than the period lose the guest's name, email, phone, notes, staff notes and any typed match request. Date, time, party size, table, status and source stay for reporting. Bookings still in progress are never touched. Managers can also run it on demand.
- **Erase one guest** (Guest book → a guest → Erase this guest's details). Removes the same fields from every retained visit sharing that contact, whatever its age. It is refused while the guest has a booking in progress.

Removal cannot be undone. It does not reach database backups, email already delivered by your provider, or infrastructure logs: set a policy for those, and validate it before real guest intake. Application audit records are not an independently immutable ledger. See [SECURITY.md](SECURITY.md) and [docs/architecture.md](docs/architecture.md).

## Development checks

```sh
npm run check
npm run build
npm audit --omit=dev
```

The suite covers booking races, idempotency, edit conflicts, waitlists, seating moves, private-link access, roles, session expiry/revocation, optional fixture selection and IANA timezone/DST behavior. For real PostgreSQL integration, create a disposable **loopback** database named `openres_test`, then run:

```sh
OPENRES_TEST_DATABASE_URL=postgres://postgres:openres-test-only@127.0.0.1:5432/openres_test npm test
```

Those tests truncate OpenRes tables and refuse any other host/database name. CI provisions its own PostgreSQL service. Test credentials are synthetic.

## Security and performance acceptance

Run the production HTTP suite against a disposable PostgreSQL database after `npm ci`:

```sh
OPENRES_TEST_DATABASE_URL=postgres://postgres:openres-test-only@127.0.0.1:5432/openres_test npm run test:audit
```

It refuses a non-loopback database or any database name other than `openres_test`, truncates its test tables, and starts a temporary production server on loopback port 4030. It covers staff roles, cookies, private-link/retry authorization, CSRF, validation, rate limits, exports, session revocation and concurrent table allocation. The load tests measure warm p50/p95 latency at eight concurrent requests (four for cross-visit history), including a synthetic book of 400 waiting parties and 5,000 total visits. They also measure initial JavaScript/CSS gzip size and font payloads. Local regression budgets are 1 second p95 for ordinary reads, 1.5 seconds for 5,000-visit history, 300 KiB JavaScript gzip and 250 KiB fonts. These are project test budgets, not production SLAs or browser Web Vitals.

Results go to the ignored `.openres/audit/results.json`; CI uploads that file. The runner stops its own app process but leaves the disposable database for the caller to remove. Never use guest records in this suite. Run independently from unit tests because both reset the same test tables.

Custom guest booking integrations must send an independently generated UUID `requestKey` alongside `id`, retain both for retries in memory, and never derive the key from guest details or the record ID. Only its hash is stored. Existing records without a retry hash remain manageable using their original private link and cannot recover a receipt by replaying creation.

## Current scope

This is an initial implementation, not full feature parity with a commercial reservation platform. Bookings support 1–8 guests and one table per party, with service windows that finish within the same venue date. SMS, combined tables, multi-venue tenancy and passkeys/SSO are not included. No offline guest-data cache is used; booking and table changes require a connection. Physical iPad/browser acceptance testing is required before venue rollout.

MIT licensed. Contributions are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md).
