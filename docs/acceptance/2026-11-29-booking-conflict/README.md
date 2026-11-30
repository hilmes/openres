# When two guests choose the last table

The [earlier iPad report](../2026-11-29-ipad/simulator-checks.txt) verified that a competing request for the joined tables received HTTP 409. This run followed the second guest from that conflict to a confirmed reservation, then checked the service book.

## Repeat in the local demo

1. Run `npm run demo`. Open [guest booking](http://127.0.0.1:4020/book?partySize=12&time=18%3A00) in two tabs. In both, choose the same future service date, **12 guests**, **Dining room**, and **6:00 PM**. Use a date that offers both 6:00 PM and 8:00 PM.
2. Open the 6:00 PM form in both tabs before submitting either one. Enter a different synthetic name, email ending in `@example.invalid`, and seating request for each party.
3. Confirm the first booking, then submit the second form. The second guest should see the conflict. Choose **8:00 PM** under **Choose another time**. Verify the guest details and seating request are still filled in, then confirm. Each guest's receipt should show their chosen time and a party of 12.
4. Open the [staff desk](http://127.0.0.1:4020/staff) and choose the same **Service date**. Check the two guests in the service list. Both should be confirmed on tables **15+16**, one at 6:00 PM and one at 8:00 PM. Open each guest's details and verify the seating request.

## Before the fix

On `9976f80`, Chrome at an 820 × 1180 tablet viewport showed the conflict, then offered the unavailable 6:00 PM time again when the guest closed the dialog. Opening the 8:00 PM form cleared the guest's name, email and seating request.

## Repeat results

- **Mobile Safari 26.5 on the iPad A16 Simulator.** For the December 14 service, the two tabs submitted the 6:00 PM booking and received HTTP 201 and 409. The second tab kept the guest's name, email and seating request. The form offered fresh times, omitted 6:00 PM, and required the guest to choose a time and confirm. The 8:00 PM submission received HTTP 201. The guest's private reservation showed the same details. The staff desk showed exactly two confirmed parties of 12 on tables 15+16, one at each time, and the second guest's seating request. Safari WebDriver activated rendered controls through DOM events.
- **Desktop Chrome 158, 820 × 1180 touch-enabled viewport.** For the December 4 service, both private reservations showed the expected times and notes. The staff desk showed exactly two confirmed parties. Both used the joined tables and retained their respective seating requests. The test suspended the local dev server's hot-reload connection while both forms were open.
- **Project checks.** Type checking, lint, the production build and all 221 tests passed, including PostgreSQL integration. The automated regression also verified that a retry after losing the response to the alternate booking reuses its request ID and key.
- **Physical iPad.** Deferred under Bead `openres-57a`. This run establishes the Safari interaction in the simulator. Physical touch and the restaurant network still require an on-device pass.

[Guest form after the conflict](guest-conflict.png) · [Both bookings on the staff desk](staff-confirmations.png)
