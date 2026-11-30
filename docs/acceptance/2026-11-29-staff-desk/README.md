# Staff desk in Mesa's dark theme

Mesa's Floor screen leads with **Guests now**, a live count. OpenRes leads with **Booked covers** for the selected service date. It counts guests in confirmed, arrived and seated reservations. Seated guests, arriving parties and waiting parties have their own labeled rows because they measure different things.

Both apps use Archivo for the lead figure, Fragment Mono for the smaller counts, fine rules between rows, dark paper (`#121210`) and bone text (`#EEECE6`). Sandstone (`#D6763C`) identifies the primary action and selection on the OpenRes desk. The floor keeps its own operational cues. For example, an arrived table has a gold diamond, while a seated table shows elapsed minutes in green. Guest booking retains its teal actions.

## Local UI checks

- The seeded service showed **10 booked covers, 4 seated guests, 3 arriving parties and 1 waiting party**. The service from the [last-table booking test](../2026-11-29-booking-conflict/README.md) showed **24 booked covers, 0 seated guests, 2 arriving parties and 0 waiting parties**.
- In portrait Mobile Safari 26.5 on the iPad A16 Simulator, the lead figure measured 44 CSS pixels and the secondary values measured 13. The service date and floor-plan time inputs each measured 44 pixels high. The seeded service fit within the viewport width.
- Native XCUITest rotated the simulator to landscape and back. Tapping the service date opened the calendar, and tapping the floor time opened the time picker. Both dismissed with **Done**. Safari's expanded toolbar and tabs use some of the landscape window height, so the lower tables can require scrolling.
- Desktop Chrome was checked at 820 × 1180, 1180 × 820 and 390 × 844. The summary matched the reservation records at all three sizes, the floor and header controls fit without horizontal page scrolling, and the Guest booking link opened the booking form. At the 1180 × 820 browser viewport all eight table targets fit before scrolling.

Physical iPad and restaurant acceptance remain deferred under `openres-57a`.

[iPad Simulator in landscape](ipad-landscape.png) · [iPad Simulator in portrait](ipad-portrait.png)
