# Import host booking evidence

OpenRes can reconcile a checkout handoff with booking evidence from a trusted host adapter. Setting `program.checkoutUrl` switches guest checkout for the entire installation. Keep exactly one inventory owner for each service during cutover. The manager endpoint does not allocate tables, create native bookings, contact guests or poll a provider. Configure the host adapter separately using synthetic data before going live.

## Preview and commit

Use the manager session for `/api/openres/program/host`. Send JSON from the OpenRes origin. Each request is limited to 16 KB and up to 100 visits and 100 historical handoffs.

1. Send `POST` with `action` set to `preview` and the `visits` and/or `intents` arrays. The response gives the current program revision, projected changes, count of skipped and conflicting records, pending choices and work counts. The preview writes only an access audit.
2. Inspect the counts and send the same batch with `action` set to `commit` and the preview’s `revision`. A stale revision that would change data returns 409. Preview the batch again before retrying. Replaying an unchanged batch returns the current revision without writing new evidence. A rejected transaction rolls back the entire batch.
3. Use `GET` to read the current revision, latest changed import time and pending review or write work. Reviews identify affected source records and the reason. The queue does not expose raw contacts, imported notes or profile history.

Checkout passes date, party size and optionally arrival to the host. OpenRes retains the intent ID locally. A contact and kickoff match can support local recognition. The manager queue lists candidate visit, intent and fixture IDs for independent verification. A candidate alone cannot authorize a write. Verify the newest selection even if a previous choice already had an exact link. After corroborating the booking against trusted host evidence, import the visit again with its exact `intentId` and a newer `updatedAt`. If the adapter cannot verify that link, leave it unconfirmed. No automatic external write occurs.

Each visit requires the stable host `id`, venue-local `date` and `time`, `partySize`, OpenRes `status` and source `updatedAt` as an ISO timestamp with offset. Use the same ID for corrections, moves and cancellations. Set `intentId` when the host can prove the exact checkout handoff. Set `nativeReservationId` only when this visit is already represented by that exact native booking. Include the named booker and available contact evidence. Use `booker: "verified"` only when the source confirms that the profile is the actual booker. Use `"proxy"` for someone else’s booking. Missing booker information is treated as unknown.

A visit can include a versioned `profile` with its stable `id` and `updatedAt`. It may carry observed visit count, last visit date, stay length in minutes, spend in minor units with currency, flags, notes, tags, account membership and newsletter status. These fields describe the host’s records. They confer no local enrollment, consent or privileges.

Historical handoffs require a stable `id`, fixture preference and side, booked-for time, party size, capture timestamp and one contact channel. Neutral handoffs omit the side. Use `visitId` only for a verified exact source link. Supply `teamUpdates: false` or omit it. Imported handoffs grant no marketing permission.

## Verify each provider write

Configure approved squad-specific provider tags in the venue’s supporter teams before enabling a provider write queue. Only verified, directly corroborated visits can produce work. The host adapter uses the exact visit ID, and the exact profile ID for a profile tag.

- For `visit_note` work, use the returned `marker` to replace the OpenRes line in the host’s private visit notes, or append `note` if no line has that marker. Preserve other notes. Read the notes back from the same visit. Send `PATCH` with the work `id`, `visitId`, `kind` and the observed `notes` string.
- For `profile_tag` work, look for the exact approved `tag` and add it if missing. Preserve other tags. Read the tags back from the same profile. Send `PATCH` with the work `id`, `visitId`, `profileId`, `kind` and the observed `tags` array.

Corrections recompute local standing. A changed choice can generate a new note and tag. Review the provider separately to remove stale tags or notes as appropriate. OpenRes never removes unrelated host data.

A readback is accepted only for the current work and the specific target, and the exact note line or tag must be present. Reading back one operation leaves the other eligible for retry. An import uses only the latest source revision for the booking’s outcome, so an out-of-order replay cannot reinstate a previous status or side.

## Migrate supporter enrollment and door history

Use the manager-only `POST /api/openres/program/migration` endpoint once on a clean store. Start with no memberships, check-ins, verification challenges, table requests, delivery claims, account links or sessions, corrections, review decisions or direct offers. Configure explicit approved squad mappings first. An empty `supporters.teams` cannot approve a migration. Keep the synthetic event export in the adapter while rehearsing. The endpoint accepts one batch of up to 100 events within the 16 KB request limit.

Every event carries a stable `id`, an ISO timestamp `at` with an offset, and a `proof` object with a `kind`, stable adapter `source` and source record `reference`. Only send evidence backed by the operator’s verified records. Keep raw source records with the host. Historical fixture snapshots accept exactly `id`, `date`, `time`, `home`, `away` and `competition`. Omit proof and display fields on the fixture itself. A door event’s timestamp must fall on that fixture date in the venue time zone.

| Event `kind` | Additional fields | Required `proof.kind` |
| --- | --- | --- |
| `join` | `email`, `phone`, approved `tag`, current `policy`, and `source` of `booking`, `handoff` or `import` | `verified_enrollment` |
| `leave` | `memberId` matching the original join event’s `id` | `withdrawal` |
| `checkin` | `phone` and `match` with `kind: "fixture"`, selected `side` and the venue-local fixture snapshot | `verified_door` |
| `reverse_checkin` | `checkinId` matching the original check-in event’s `id` | `staff_reversal` |

1. Send `{ "action": "preview", "events": […] }` and review projected membership, check-ins, withdrawals, reversals, suppressions and aggregate conflicts. Verify the squad mapping and earlier corrections against the host’s records before committing.
2. Resolve conflicts at the source and preview again. Commit only when the preview reports `canCommit: true`. Repeat the batch with `"action": "commit"` and the preview’s `revision`. Test two replays. Existing withdrawals and reversed check-ins produce no active enrollment or credit. The commit stores no email subscription or standing mail preference and creates no booking.
3. To rehearse rollback, send the same events with `"action": "rollback"` and the commit’s returned revision. Rollback removes only the imported additions and is available until the supporter state changes. OpenRes retains a keyed batch digest and outcome to protect against replay. It does not retain the original event export or a backup of guest details. A rollback consumes the one migration slot. Rehearse in a disposable installation. A second batch cannot be applied there.

While rollback remains available, the import keeps a temporary copy of prior attendance observations, including keyed identity, squad, fixture and source references. Inspecting the unchanged imported roster preserves the rollback revision. Rollback restores the original observations. A later program change, erasure of referenced evidence or expiry under retention discards the copy and invalidates rollback. Check the revision again before attempting a rollback.

The source handoff and visit import above is independent. Verify the expected inventory writer, guest permissions and physical device checks before using either endpoint with live records.
