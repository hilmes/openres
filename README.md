# OpenRes

Self-hosted reservations and a tablet-friendly floor desk for independent venues.

OpenRes keeps the guest flow compact and gives hosts a floor plan, service list, waitlist, walk-ins, table assignments, party moves and visit history. Each installation serves one configurable venue. It is an independent project; it is not affiliated with Resy and contains no Resy code or assets.

## Try it locally

Requires Node.js 24 LTS (minimum 22.14) and npm.

```sh
npm ci
npm run demo
```

The demo listens on loopback and grants local manager access. The first start seeds six synthetic reservations for the current venue date in `.openres/preview.sqlite`. Later starts reuse that file. Use synthetic names and addresses. The demo disables payment and point-of-sale providers, email, SMS, and supporter sync.

### Walk a booking from guest to staff

1. Open [guest booking](http://127.0.0.1:4020/book?partySize=12&time=18%3A00). With the example floor, choose tomorrow in the venue's New York time zone, **12 guests**, **Anywhere**, and **6:00 PM**. If you already booked that slot on a previous run, choose another open service date.
2. Enter **Demo Guest** and **demo-guest@example.com**, then select **Confirm reservation**. Open **Manage your reservation** and save the private link for the restart.
3. Open the [staff desk](http://127.0.0.1:4020/staff). Set **Service date** to the booking date and **Floor plan time** to **18:00**. Find **Demo Guest** in the service list. Tables **15** and **16** show the same party.
4. Stop the server with Ctrl-C. Run `npm run demo` again from this worktree. Reload the private link and select the same date and time on the desk. The guest and the assigned tables persist.

### Repeat the conflict and restart checks

```sh
npm run demo:check
```

You can run this check while the interactive demo is open. It starts a separate seeded SQLite demo on a temporary loopback port and checks four outcomes.

1. Two guests request the only combination that seats 12 at 18:00. One receives HTTP 201 and the other receives HTTP 409. The staff desk and the private link show the winning booking.
2. A new server opens the same file. The booking, table assignment, private link and six seed records survive the restart.
3. The guest cancels through the private link. The slot reappears, and the other guest books both tables.
4. Staff finish a seated party's visit. The manager guest book shows that visit as completed.

Each successful step prints `PASS`. A failed check prints `FAIL` and exits with a nonzero status. The command removes its temporary files when finished.

If another guest books the last table while your form is open, **Choose another time** lets you keep your details and confirm a different slot. To try this from two browser tabs and check both bookings on the staff desk, see the [last-table simulator walkthrough](docs/acceptance/2026-11-29-booking-conflict/README.md).

For the deposit workflow, run the bundled fake provider and guest-form tests. They cover deposit-free waitlist offers, reopening a hold, capture, cancellation, refunds and crediting a fake point-of-sale check. All payment data is synthetic. The command exits nonzero if any assertion fails.

```sh
npm test -- src/lib/openres/deposits.test.ts src/components/openres/BookingDeposit.test.tsx src/components/openres/ManagePage.test.tsx src/components/openres/StaffDesk.test.tsx
```

### Run the public demo locally

The public demo runs the bundled example venue in a separate production process. It opens the staff desk, generates sample guests, and resets at the top of every UTC hour. See [Run the public demo](docs/public-demo.md) for startup and verification.

## Make it your venue

Replace the example export in [`src/config/venue.ts`](src/config/venue.ts) with your venue definition. Copy [`src/config/example-venue.ts`](src/config/example-venue.ts) as a starting point and export the result as `venue`. Set the name, contact details, IANA timezone, public links, seating areas, and tables. Table positions are normalized coordinates between 0 and 1. The included floor is an original generic example, not a real venue's drawing. Configuration validation catches duplicate table IDs and invalid zones/areas. Rebuild after configuration changes; review active reservations before changing table IDs or capacities.

### Joined tables and large parties

List the tables your staff push together in `combinations`, with how many each set seats once joined, and set `maxPartySize` to the largest party guests may book online (8 if you leave it out). With no combinations, every party sits at one table, as before.

- A party gets joined tables only when no free single table can seat it; otherwise the smallest single table that fits, as before. A combination is free only while every one of its tables is, and booking it holds each of them until the party cancels or the visit is completed.
- Staff can book any party a table or combination seats. On the floor, tapping one table for a party too big for it picks the smallest combination that includes it. The Assigned table list names combinations (`T14+15 · 9 seats`), and a party is moved between seatings from there. Joined tables show the party on each table with a dashed outline.
- A booking stores the combination as its table, for example `14+15`, in the desk, history and CSV. Table IDs therefore cannot contain `+`. All tables in a combination must be in the same seating area, and the set must seat more than its largest table.
- A guest can keep a party size staff booked above the online limit, but cannot raise a party past it.

Ordinary reservations go straight to date, party size and time. Sports-oriented venues can enable `features.fixtures` and populate [`src/config/fixtures.ts`](src/config/fixtures.ts). Then guests choose a fixture, **+ OTHER** or **SKIP**, with Other/Skip below the fixture list. `BookingWidget` also accepts `fixtures`, `initialMatch`, date/party/time prefills and `onBooked` for calendar integration. A host site that mounts the components under its own routes wraps them in `OpenResPathsProvider` (`src/components/openres/paths.tsx`) to set the booking, management, staff and API paths; a standalone installation needs nothing.

### Add a private 3D room to the staff desk

Place a self-contained, Y-up GLB of the room at `.openres/staff-room.glb` in the app's working directory. For a separate asset volume, set `OPENRES_STAFF_ROOM_MODEL` to the file's absolute path. Keep the model outside `public/` and Git. A packaged installation needs access to the file at runtime.

Run `npm run demo` and open the [staff desk](http://127.0.0.1:4020/staff). The desk starts on the 2D seating plan. Tap **Floor plan** to see the 3D room, then drag to orbit or pinch to zoom. Tap **Floor plan** again to return to table availability and assignments. From **List** or **Timeline**, the first tap opens the 2D plan.

The model is a visual reference. The seating plan uses the table IDs and capacities in the venue configuration. The local preview and signed-in staff can open the model. The resetting public demo omits it.

## Visual theme

Guest booking uses warm near-black paper, bone text and teal actions. The staff desk follows Mesa's dark palette and typographic hierarchy. Booked covers is the lead figure in Archivo. Three ruled rows show seated guests, arriving parties and waiting parties, with their counts in Fragment Mono. Sandstone highlights actions and selection. On the floor, blue identifies reservations, a gold diamond marks arrivals, and green marks seated tables.

Archivo and Fragment Mono are served locally with their OFL notices. The base tokens live in `src/app/globals.css`. Staff palette overrides and the booking and desk layouts live in `src/components/openres/openres.module.css`.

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
- A guest can change their team from their private link and stop team emails even after the visit. Changing teams ends the prior request. Staff can withdraw consent through the desk API.
- In the guest book a manager sees how many guests have booked with each team, can filter the book by team, and can download a CSV of the guests who asked to hear about a team (name, email, when they asked, last booking, completed visits). Guests who did not ask are counted, never listed. Each list is recorded in the access audit.
- A guest is on a team's list if their most recent booking with that team carries the request. Retention and erasure remove them.
- Install an optional `SupporterAudienceAdapter` in `src/config/supporter-audience.ts` to enable **Sync email audience** in the manager guest book. A sync sends the guest's normalized email and team for each current membership. The adapter updates a dedicated OpenRes audience and removes absent memberships, including when the list is empty. It preserves provider unsubscribe records and leaves campaign sends to the operator.
- Configure the notification scheduler to apply withdrawals, erasures, and retention to the provider on each successful sync. Managers can also sync on demand. Audit records include the actor, outcome of a failed attempt, and membership count.

## Reservation texts

Install an optional `SmsAdapter` in `src/config/sms.ts` and set `smsReminderHours` there. The bundled value is 24 hours. Keep provider credentials in server environment variables, and configure STOP handling before accepting real guests.

Guests can check an optional box for reservation texts and enter their phone number with the country code. OpenRes sends one confirmation after the booking is confirmed, including after a required deposit is paid. It sends one reminder when the scheduled task first runs within the configured lead time. A late booking may receive its confirmation and reminder in the same window. A guest can stop texts from the private reservation link or reply STOP to the provider. The adapter must honor STOP and reuse the supplied idempotency key on retries.

### Schedule notifications

Set `OPENRES_NOTIFICATION_SECRET` to a separate random secret of at least 32 characters on the application and scheduler. Run this command every minute for SMS reminders, or at the interval you need for supporter audience updates. Set `OPENRES_BASE_URL` to the application's origin in the scheduler environment.

```sh
curl --fail --silent --show-error --request POST \
  --header "Authorization: Bearer ${OPENRES_NOTIFICATION_SECRET}" \
  "${OPENRES_BASE_URL}/api/openres/notifications"
```

The response contains counts and status. HTTP 503 means the run failed. Check that the scheduler retries. Use a scheduler that reports a nonzero curl exit. The server retries due SMS while the booking is still upcoming. Provider changes already in flight may finish after a withdrawal. Each successful audience sync replaces the prior snapshot.

## Deposits

Off by default, and unavailable until the installation supplies a payment provider. OpenRes bundles none: implement the four-function `PaymentAdapter` (`src/lib/openres/payments.ts`), plus its optional `resume`, in `src/config/payments.ts`, and give the booking widget the provider's card form through `OpenResPaymentProvider` (`src/components/openres/payment.tsx`). Card details go from the browser straight to the provider; OpenRes stores an amount, a status and the provider's payment ID.

With Settings → Deposits switched on, a manager sets the amount per guest, the smallest party that pays, whether only match bookings pay, the refund cutoff and the minutes allowed to pay.

- The guest sees the deposit and the refund rule before entering their details, then pays in the provider's form. The table is held meanwhile. The reservation is confirmed, and the confirmation sent, only once the server has asked the provider and found the full amount paid.
- A guest who closes the card form keeps the table until the time to pay runs out, if the adapter implements `resume`. The booking widget shows that deadline and the private link (no email goes out before payment), and the reservation page opens the provider's form again. Coming back does not extend the time. Without `resume`, the guest books again.
- An unpaid booking stops holding its table when its time runs out. OpenRes checks the provider and can confirm a paid booking if its table is still available. A capture after the table is released triggers a full refund. The desk shows unconfirmed cancellations and refunds and retries them while the service date is open. Managers can also retry a refund from the reservation detail.
- A guest who cancels before the cutoff shown when they booked is refunded automatically. Later cancellations and no-shows keep the deposit; a manager can refund it anyway. A cancellation from the desk always refunds. A completed visit marks the deposit as applied to the bill.
- The deposit policy applies to direct online bookings. Staff bookings, waitlist joins, and accepted waitlist offers take no deposit. Later edits to the party size leave the amount unchanged.

Send the stable key from `refund(id, idempotencyKey)` to your provider and resolve only after it confirms the full refund. Make `cancel` safe to retry and resolve only after final cancellation. If your provider distinguishes pending and final states, return `cancelled` and `refunded` from `status` so OpenRes can recover a lost response.

### Credit deposits on a check

By default, staff credit the deposit manually. To send a credit to your point of sale, implement `PointOfSaleAdapter` in `src/config/point-of-sale.ts`. Keep credentials in the environment. Verify that the check belongs to the reservation and use the supplied key to write the credit once. Return `recorded` when the point of sale confirms the credit. Return `not_recorded` only when the key has written no credit and cannot write one later. Throw if the outcome is uncertain.

With the adapter enabled, open a seated or completed reservation on the desk. Select **Record deposit on check** and enter the check reference from the point of sale. If the point of sale rejects the reference and confirms it wrote no credit, correct the reference and submit again. If the result is uncertain, select **Retry check credit** to use the same reference and key. OpenRes blocks refunds while the check credit is pending or recorded.

## Waitlist offers

Off by default. With Settings → Waitlist switched on, a table freed by a cancellation, no-show, completed visit or move is held for the first waitlisted party it fits, and that party is emailed their private link to confirm within a set time (15 minutes by default). Guests cannot book a held table online. Staff can take it, and acceptance fails if no suitable table remains. The guest confirms from the private link without a deposit. An unaccepted offer passes to the next party, and the party that missed it stays on the waitlist. Lapsed offers are passed on while a staff desk is open; no scheduler is required. This needs email delivery to be configured, and nothing is sent in demo mode.

## Privacy and provenance

- No analytics, session replay, tracking fonts, or enrichment are included. Supporter audience sync is optional.
- Phone is optional unless the guest requests reservation texts. Guest history is a manager-only server projection of name, visit date/time, party size and status. Contact details and notes are excluded from that response; there is no separate guest-profile database.
- The service desk marks returning guests with prior completed-visit counts and the most recent visit at this venue. Counts use all retained completed bookings before that reservation, not just the guest book’s 5,000-row display. Matching uses normalized email first, or digits-only phone when email is absent on both bookings; it never merges by name. Shared contacts can represent different people, and changed/missing contacts can undercount visits. No extra contact data or guest profile is saved.
- Staff work with the service book. Only managers can export or browse cross-visit history, and those accesses are audited. Service CSV exports exclude email, phone and notes. A manager can export opted-in email addresses from the supporter list.
- Private guest links put their capability token in the URL fragment, not a query string. API responses are `no-store`. The shared desk clears when hidden; Lock desk revokes the server-side session.
- Booking changes carry actor, version, field names and seating state. Floor revisions are hashed. Signed fixture snapshots distinguish the operator's catalog from client-supplied details; this is source evidence, not a screening guarantee or a verified guest identity.

Operational records hold submitted contacts and notes until they are removed. Two controls do that, both manager-only and both audited with counts, never with the details removed:

- **Retention period** (Settings → Guest details, off by default). Once a day, finished visits (completed, cancelled, no-show) older than the period lose the guest's name, email, phone, notes, staff notes, notification consent, and any typed match request. Date, time, party size, table, status and source stay for reporting. Active bookings keep their guest details. Retention clears superseded team consent on older bookings to prevent re-enrollment. Managers can also run it on demand.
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

This is an initial implementation, not full feature parity with a commercial reservation platform. Online bookings support up to the venue's `maxPartySize` (8 by default), at one table or at tables the venue lists as joinable, with service windows that finish within the same venue date. Multi-venue tenancy and passkeys/SSO are outside the current scope. No offline guest-data cache is used; booking and table changes require a connection. Physical iPad/browser acceptance testing is required before venue rollout.

MIT licensed. Contributions are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md).
