# Run the public demo

Use the bundled example venue and a separate Node process.

```sh
npm ci
npm run build
OPENRES_BASE_URL=http://127.0.0.1:4020 OPENRES_PUBLIC_DEMO=1 npm start -- --hostname 127.0.0.1
```

1. Open [guest booking](http://127.0.0.1:4020/book?partySize=12&time=18%3A00). Choose tomorrow in New York, **12 guests**, and **6:00 PM**. Confirm with the sample guest.
2. Open [the staff desk](http://127.0.0.1:4020/staff). Select the booking date and set **Floor plan time** to **18:00**. The sample guest appears on tables **15** and **16**.
3. Open **Manage your reservation** from the confirmation to change or cancel the booking.

The staff desk is shared and open to every visitor. The demo generates reservation IDs and contact details. It discards submitted names, contact details, notes, occasions, match preferences, and notification consent. It disables outbound integrations, deposits, and real staff sign-in.

The first database operation at or after the next UTC hour starts a fresh in-memory SQLite database. It restores six sample reservations for the current venue date and clears changes, settings, and rate counters. A process restart has the same effect. Private links expire at the hour boundary or restart.

## Verify on loopback

After the build, run the production HTTP check.

```sh
npm run demo:public:check
```

The check starts the same build twice on temporary loopback ports. It checks public pages, staff access, synthetic guest and staff mutations, booking conflicts, and reset at a UTC hour boundary. It repeats the staff access check with the public demo off. A failed assertion prints `FAIL` and exits with a nonzero status.

## Host the demo

Use one Node process and a dedicated HTTPS hostname. The app uses process memory for demo state. Set `OPENRES_PUBLIC_DEMO=1` and set `OPENRES_BASE_URL` to the demo's HTTPS origin. Serve the Node listener through a reverse proxy. Set `OPENRES_TRUST_PROXY=1` only if the proxy overwrites `X-Forwarded-For` with the client address.

Keep the mode flag on the demo process only. The demo uses the bundled example venue and does not need a database URL, staff accounts, a token secret, or provider credentials. Serve the normal deployment separately with its own URL and environment.
