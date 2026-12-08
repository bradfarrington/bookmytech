# Task 90: Offer the job to a previous mechanic first

**Status:** 🟡 **Built 2026-12-08, not yet run end to end.** Website, API and both apps are done. Typecheck, lint and all 984 unit tests pass. Migration `0098` applied 2026-12-08 and everything pushed. App types checked against the live schema. Deviations: none from the brief. Two owner calls are recorded below.

## Why (Brad, 2026-12-08)

"Give the option for a repeat customer to be able to offer the job to one of their previous mechanics, which will send the offer to only them. If that mechanic declines or doesn't respond within 2 hours, it gets redistributed to the network if the mechanics match the criteria."

## What was there before (Task 11 Stage 1)

- "Book again" on a past job had a "same mechanic if available" tickbox, so the customer could only pick that job's mechanic.
- Dispatch sent the job to that mechanic alone **only if they were online right then**. Otherwise it went to everyone straight away.
- There was no time limit. A decline left the job stuck: every re-dispatch picked the same mechanic again, so it only reached the admin through the 5-minute stall alert.
- The server didn't check that the mechanic had ever worked for the customer.

## Owner decisions (Brad, 2026-12-08)

- **The chosen mechanic is reserved for even when offline.** They get the offer and its push, and can accept from the app. They're skipped, and the job goes straight to everyone, only when they couldn't accept anyway: not approved, suspended, no card payments on their Stripe account, or the address is outside their area.
- **Shorter when the slot is soon.** The reservation lasts 2 hours, but always ends at least 2 hours before the slot starts. If that leaves under 30 minutes, there's no reservation and the job goes to everyone (`lib/dispatch/preferred-window.ts`).

## What shipped

### Data (`supabase/migrations/0098_preferred_mechanic_reservation.sql`)
- `bookings.preferred_offer_until`: when the reservation ends.
- `bookings.preferred_released_at`: when it ended without the chosen mechanic accepting.
- `bookings.preferred_mechanic_id` (0023) still records who was chosen.

### Dispatch (`lib/dispatch/dispatch.ts`)
- `reserveForPreferred`: on the first dispatch, it checks the chosen mechanic can take the job, sets `preferred_offer_until`, offers the job to them alone and sends the push "A previous customer asked for you". Later dispatches (for example, when another mechanic comes online) leave it alone while it's running.
- The reservation ends (`releaseReservation`, which adds a timeline note giving the reason) when any of these happens:
  - the chosen mechanic **declines**: at once, in `declineOfferFor`;
  - **2 hours pass**: the 5-minute `dispatch-sweep`, so it can be up to 5 minutes late;
  - a reschedule brings the slot within 2 hours;
  - the chosen mechanic accepted and then dropped the job, or the customer asked for someone else.
- Once it ends, the job goes to every eligible online mechanic as usual. The chosen mechanic's own offer stays live alongside the others. A mechanic who declined is never offered the job again.
- The stall alert ignores a reserved booking. After a release, its 5 minutes count from the release.

### Who can be chosen (`lib/dispatch/previous-mechanics.ts`)
- Mechanics who **finished** a job for this customer (`completed`, or `disputed`, which only comes after completed). Mechanics who deleted their account or are no longer approved are left out. The list shows the 5 most recent.
- `createBooking` drops a `preferredMechanicId` that isn't on that list. It isn't refused: the job just goes to everyone.

### Website
- **Checkout** (`/book/slot`): "Who should we offer it to?" offers "Any available mechanic" (the default) or one of the customer's previous mechanics, with their rating and the last job they did. When one is picked, a note explains the 2-hour rule. "Book again" preselects that job's mechanic. The choice isn't shown on a follow-on quote, which already goes to the mechanic who quoted it.
- The "Book again" tickbox now reads "Offer it to Alex first", and only shows on a completed job.
- **Customer tracker and booking page:** "Offered to Alex T first: Alex T has until 4:40pm to accept…" while the reservation runs. Once the job has gone to everyone, the usual "finding your mechanic" message comes back, with its timer counted from the release.
- **Mechanic offer page:** "A previous customer asked for you. Only you have this job until 4:40pm."

### API (additive)
- `GET /api/mobile/v1/mechanic/offers` adds `askedForYou` and `reservedForYouUntil`.
- No customer endpoint changed. `preferredMechanicId` on `POST /bookings` is now checked against the customer's previous mechanics.

### Apps
- **Customer app:** a picker on the confirm screen (replacing the "Same mechanic if available" switch), fed by the customer's own completed bookings and `mechanic_cards`. The booking screen shows "Offered to … first" while the reservation runs. `OptionList` now takes a caption.
- **Mechanic app:** the offer card and offer screen say "A previous customer asked for you. Only you have this job until …".
- Both apps' `database.ts` were edited by hand to add the two `bookings` columns. Run `npm run db:types` once 0098 is applied.

## Not done

- The customer isn't notified when the reservation ends. They see it on the booking.
- The admin sees reservations only as timeline notes, not as a column on the jobs list.

## Acceptance criteria

- [x] A repeat customer can choose one of their previous mechanics at checkout (website and app).
- [x] The job goes to that mechanic only, even when they're offline. It goes to everyone if they can't take jobs.
- [x] A decline sends it to everyone at once. No answer after 2 hours (less when the slot is soon) sends it to everyone within 5 minutes.
- [x] Everyone means the usual criteria: online, approved, not suspended, card payments on, in range.
- [x] The server refuses a mechanic the customer hasn't used.
- [x] The customer and the mechanic can see the reservation and when it ends.
- [x] Unit tests for the window rule (`lib/dispatch/preferred-window.test.ts`).
- [x] Migration `0098` applied (Brad, 2026-12-08).
- [ ] Run end to end: a customer with a past job → choose that mechanic → the mechanic declines → the job is offered to the others. Then again, letting it time out.
- [x] Both apps' types match the live schema (generated and compared 2026-12-08).
- [ ] New app builds.

## When complete

Tick the boxes above, set the Status line, update `docs/HANDOFF.md`.
