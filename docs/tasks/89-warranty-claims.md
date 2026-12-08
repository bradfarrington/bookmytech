# Task 89: Warranty claims (12 months / 12,000 miles)

**Status:** 🟡 **Built 2026-12-08, not yet run end to end.** Website, mobile API and both apps are done. Typecheck, lint and all 977 unit tests pass, and the customer app's iOS bundle builds. Migration `0097` applied 2026-12-08 and everything pushed. App types checked against the live schema. Deviations: the claim is a `disputes` row with `kind = 'warranty'`, not a new table. The 12,000-mile limit is flagged to the admin, not enforced. The app takes the date as typed DD/MM/YYYY, because the app has no native date picker.

## Why (Gareth, via Brad, 2026-12-08)

"A customer can't raise a dispute within 12 months of the repair." Every page promises a 12-month / 12,000-mile warranty on eligible parts and labour. But a customer could only raise a dispute for 48 hours after the job was completed. After that the app and website offered nothing, and the terms said to email support.

## Owner decision (Brad, 2026-12-08)

Option 2 of two:

1. ~~Extend the dispute window to 12 months.~~ Rejected. A dispute asks for a refund and is built for "something's wrong with the job I just paid for". A claim 11 months later needs the remedy the terms promise: inspection and putting it right.
2. **Keep the 48-hour dispute, and add a warranty claim that's open for 12 months.** ✅

## What shipped

### Data (`supabase/migrations/0097_warranty_claims.sql`)
- `disputes.kind` is `'dispute'` (every existing row) or `'warranty'`.
- `disputes.mileage` (the customer's reading now) and `disputes.fault_noticed_on` (a date).
- Unique on `(booking_id, kind)` instead of `booking_id`. A job can have one dispute **and** one warranty claim.
- Two new resolutions: `repair_arranged` ("Put right under warranty") and `not_covered` ("Not covered by the warranty").

### Rules (`lib/disputes/core.ts` → `openDisputeFor`, `lib/disputes/constants.ts`)
- Customer only, on a `completed` job, up to 12 calendar months after `completed_at` (`warrantyEndsAt`).
- A reason from `WARRANTY_REASONS`: part failed, original fault came back, workmanship, other.
- Mileage is required, in whole miles. It's refused if it's lower than `bookings.mileage` (the reading the mechanic recorded on the job).
- The date noticed is required. It can't be in the future or before the job.
- Refused while the job is `disputed`: the customer adds the problem to the open dispute instead.
- **The 12,000 miles are not enforced.** The mileage is the customer's own reading, so a claim over the limit still goes through. The admin email and the admin page show the miles since the work, and say **OVER the 12,000-mile limit** when it is.
- A claim **does not change the booking's status**. Withdrawing or resolving a claim doesn't touch it either. A dispute still flips the job to `disputed` and back.
- No refund ask. The admin can still pick a refund (full or partial) or credit as the outcome.
- Everything after opening is the dispute machinery: the same thread, photos, 48-hour escalation cron and admin decision.
- Booking events reuse `dispute_*` with `payload.kind = 'warranty'`. The customer inbox (website and app) and the mechanic inbox word them as a warranty claim.

### Website
- The booking page shows **Make a warranty claim** ("Until <date> or 12,000 miles, whichever comes first") once "Report a problem" is no longer offered. That's after the 48 hours, or straight away if a dispute has already been raised. It also shows **View warranty claim**. Home's past-job card links to the claim.
- `/dashboard/disputes/new/[bookingId]?kind=warranty`: the shared `DisputeForm` with the date noticed, mileage and exclusions, and no refund block.
- The dispute detail, the customer's list and the mechanic's list and job page all label claims. Admin: a **Type** column on the list. A claim's admin page shows when the work was done and when the warranty ends, the date noticed, and the mileage with the miles since the work. Its outcomes are put right / not covered / partial / full refund.
- New emails: `warranty_claim_opened_admin` (with the mileage line) and `warranty_claim_opened_mechanic`. Replies, escalation, withdrawal and resolution still use the dispute emails, which say "dispute".
- FAQ and terms ("Making a Warranty Claim") now point to the booking in the account. The other FAQ answer about "the confirmation window" and held payments was out of date and has been rewritten.

### Mobile API (additive)
- `POST /api/mobile/v1/bookings/:id/disputes` takes optional `kind: "warranty"`, `mileage` and `faultNoticedOn`. When `kind` is missing it's a dispute, as before.
- `GET /api/mobile/v1/mechanic/disputes/:id` adds `kind`, `kindLabel`, `mileage` and `faultNoticedOn`.

### Apps
- **Customer app:** a new `bookings/[id]/warranty` screen, a **Make a warranty claim** button, and a **Warranty claim** card on the booking. The dispute screen labels claims and shows the date noticed and mileage. By-booking reads filter on `kind`. The wording for the new outcomes and events has been added. `OptionList` has moved to `src/components/option-list.tsx`.
- **Mechanic app:** the job screen has **View warranty claim**. The dispute screen heading reads "Warranty claim" and shows the date noticed and mileage. By-booking reads filter on `kind`.
- Both apps' `src/types/database.ts` were edited by hand to add the three columns. **Run `npm run db:types` in both once 0097 is applied** to confirm the generated types match.

## Old app builds

Builds before this change read a booking's dispute with `.eq('booking_id').maybeSingle()`. Once a booking has both a dispute and a claim, that finds neither, and the booking screen stops showing the "Problem reported" card. Nothing crashes. We're not live yet, so no real customer is affected. Old builds can't make a claim. They still hide "Report a problem" after 48 hours.

## Acceptance criteria

- [x] A customer can make a warranty claim on a completed job for 12 months, from the website and the customer app.
- [x] The claim asks for the date noticed and the current mileage. It refuses a mileage below the job's reading and a date in the future or before the job.
- [x] The 48-hour dispute is unchanged. A job can have one of each.
- [x] The booking status is untouched by a claim.
- [x] The admin and the mechanic are told. The admin sees the miles since the work and the over-limit flag.
- [x] The admin resolves with warranty outcomes. Refunds still work through the existing path.
- [x] The mechanic sees the claim on the website and in the app, and can reply and escalate as on a dispute.
- [x] Unit tests: dashboard rules (`canClaimWarranty`, `pastJobAction`), and the customer and mechanic inbox wording.
- [x] Migration `0097` applied (Brad, 2026-12-08).
- [ ] Run end to end: a completed job → wait past 48h, or backdate `completed_at` → claim from the app → the mechanic replies → the admin resolves "Put right under warranty".
- [x] Both apps' types match the live schema (generated and compared 2026-12-08).
- [ ] New app builds.

## When complete

Tick the boxes above, set the Status line, update `docs/HANDOFF.md`.
