# Data Model

Supabase Postgres schema for Book My Tech. Row Level Security (RLS) is enabled on every table — every query must respect the policies defined here.

> **READ THE RLS PATTERNS SECTION BEFORE YOU WRITE A POLICY.** We've hit two non-obvious Postgres-RLS traps already (infinite recursion via inline subqueries, and "new row violates RLS" on UPDATE when the new state hides the row from SELECT). Both are documented under "RLS patterns to follow" below with concrete templates. Copy from those.

## Current schema (as of Task 04 Stage 1)

Tables: `profiles`, `bookings`, `mechanics`, `booking_events`. More were added as later tasks needed them (`platform_settings`, `reviews`, `disputes`, `parts`, `areas`, HaynesPro caches, …) — see the migrations. **The services catalogue is gone** (Task 17, migration `0040`): `services`, `service_categories`, `service_area_prices`, `service_parts`, `service_time_mappings` and `service_vehicle_exclusions` were all dropped. Every booking is a HaynesPro repair identified by `bookings.repair_node_id` + `repair_description`.

### `profiles`

Extends Supabase's built-in `auth.users` with role and contact info.

| Column      | Type        | Notes                                           |
|-------------|-------------|-------------------------------------------------|
| id          | uuid PK     | References `auth.users(id)`, cascades on delete |
| role        | user_role   | enum: 'customer' \| 'mechanic' \| 'admin'       |
| full_name   | text        | nullable                                        |
| phone       | text        | nullable                                        |
| created_at  | timestamptz | default now()                                   |
| updated_at  | timestamptz | default now()                                   |
| deleted_at  | timestamptz | 0065 — set when the customer deleted their account (Task 39). The row is **anonymised in place and kept** (`full_name = 'Deleted customer'`, contact fields null, reminder flags off): messages, reviews, disputes and the payout ledger all reference it with no `on delete` clause, and completed bookings are financial records. The auth row is kept too, with an undeliverable sentinel email and a permanent ban |

Later migrations added `avatar_url` (0010), the `reminders_enabled` / `reminder_via_*` flags (0023, 0050), and `referral_code` / `referred_by` (0024).

A trigger (`handle_new_user`) auto-inserts a profile with role='customer' whenever a new `auth.users` row is created. Admins are promoted manually via SQL.

A second trigger on `auth.users`, `on_auth_user_email_changed` (0065, `after update of email`), rewrites `bookings.customer_email` on the customer's bookings that are not `completed` / `cancelled` and `reminder_schedules.customer_email` on rows not yet sent. Both apps change email client-side with `auth.updateUser({ email })` so Supabase confirms both inboxes; this is how `public` learns the result.

`public.delete_customer_account(uid, email, sentinel, source, ip)` (0065, SECURITY DEFINER, `service_role` only) is the transactional half of account deletion; `account_deletions` (0065, service-role only) is its audit table. See `docs/tasks/39-account-deletion-and-email-change.md`.

### `services` / `service_categories` — REMOVED (Task 17)

Dropped by migration `0040_remove_services.sql` along with every service-keyed
table (`service_area_prices`, `service_parts`, `service_time_mappings`,
`service_vehicle_exclusions`). Bookings carry their own display name in
`repair_description` (backfilled from the old service names), so nothing joins
`services` any more. NB `public.is_admin()` was defined in
`0002_service_categories.sql` and survives the table drop — fresh environments
still run 0002 for it.

### `bookings`

The core transaction record. The columns below the first divider were added in `0003_booking_flow.sql` (guest bookings + Stripe pre-auth); the columns below the second divider were added in `0004_mechanics_and_booking_lifecycle.sql` (lifecycle timestamps + derived area).

| Column                     | Type        | Notes                                                                 |
|----------------------------|-------------|-----------------------------------------------------------------------|
| id                         | uuid PK     | default gen_random_uuid()                                             |
| customer_id                | uuid FK     | → profiles(id), nullable for guest flows                              |
| mechanic_id                | uuid FK     | → profiles(id), nullable until assigned                               |
| repair_node_id             | text        | HaynesPro repair-tree node id (0038); the booking's identity          |
| repair_description         | text        | display name, e.g. "Renew the front brake pads" (0038; 0040 backfilled legacy rows). On a multi-job booking (Task 24) a summary: "Renew the alternator + 2 more jobs"; `repair_node_id` is then the first job and the lines live in `booking_repairs` |
| combine_source             | text        | 0055 — how a multi-job booking's time was derived: `sum` (each job's book time added — the default, `platform_settings.repair_combine_mode`) / `haynespro` (basket calculation removed the overlap; admin opt-in) / null (one job / pre-Task-24) |
| vehicle_reg                | text        | UK reg plate                                                          |
| vehicle_make               | text        | from DVLA lookup                                                      |
| vehicle_model              | text        | from DVLA + DVSA MOT enrichment                                       |
| car_air_con / car_stop_start / car_electric_handbrake | boolean | 0093 (Task 87) — the customer's answer when a part depends on it ("Does your car have air conditioning?"). Null: not asked, or "Not sure". Prices the mechanic's extra work and revisions on the same car |
| postcode                   | text        | customer's postcode (uppercased on insert)                            |
| scheduled_at               | timestamptz | nullable until slot picked. The arrival window's **start** (ordering, day grouping, the 24-hour cancellation-fee boundary). On a flexible booking (Task 28) it is 8am on the **earliest** offered day until the mechanic picks |
| slot_window                | text        | 0028 — the arrival window the customer picked, verbatim: `"8am–10am"` … `"6pm–8pm"` or `"All day (8am–8pm)"` (`lib/slots.ts`). Null on legacy rows and once anyone sets an exact time (customer reschedule, accepted proposal). A mechanic narrowing an all-day booking (Task 21) rewrites it to the 2-hour label in place |
| candidate_days             | date[]      | 0057 — the several all-day dates a flexible customer offered (Task 28), as UK calendar dates; CHECK null or ≥ 2. Set only with the all-day `slot_window`. Nulled when the mechanic picks a day + window (`setArrivalWindow`) or anyone sets an exact time. `isFlexibleBooking` / `formatBookingWhen` in `lib/slots.ts` are the readers |
| status                     | text        | CHECK-constrained — see "Status lifecycle" below                      |
| total_pence                | integer     | final price                                                           |
| created_at                 | timestamptz | default now()                                                         |
| updated_at                 | timestamptz | default now()                                                         |
| —                          |             | *added in 0003_booking_flow.sql*                                      |
| stripe_payment_intent_id   | text        | Stripe PaymentIntent id; pre-auth with `capture_method: 'manual'`     |
| customer_email             | text        | guest-booking lookup key (RLS matches `auth.email()` once signed up)  |
| customer_name              | text        | guest-booking name (no profile yet)                                   |
| address_line_1             | text        | street address                                                        |
| address_line_2             | text        | optional second line                                                  |
| parking_type               | text        | `'driveway' \| 'street' \| 'car_park' \| 'other'`                     |
| special_instructions       | text        | free-text from the customer                                           |
| —                          |             | *added in 0004_mechanics_and_booking_lifecycle.sql*                   |
| area                       | text        | postcode district (outward code), derived by trigger from `postcode`  |
| en_route_at                | timestamptz | when the mechanic started travelling                                  |
| started_at                 | timestamptz | when the mechanic arrived / began work                                |
| completed_at               | timestamptz | when the mechanic marked the job done                                 |
| engine_oil_litres / engine_oil_price_per_litre_pence / engine_oil_source | numeric(4,1) / integer / text | 0060 (Task 31) — the engine-oil line a servicing product added: litres charged, £/litre at the time, and `haynespro` (the manufacturer's stated capacity) or `default` (the admin fallback). The money is in `parts_price_pence`. All null when no oil line |
| discount_pence / promo_code | integer / text | 0063 (Task 35) — a discount code's saving and the code that gave it. `charge = total − discount − credit`. Since 2026-12-02 (Brad) the commission is on the charge: `platform_fee_pence = round(charge × rate)` and `mechanic_payout_pence = charge − fee − BMT-sourced parts`, so the discount is shared (it was BMT-funded before) |
| stripe_fee_pence | integer | 0095 — Stripe's processing fee on the charges taken for the booking (direct charges, so the mechanic pays it). Read from the balance transaction in `settleDirectPayout`; null until charged. `scripts/backfill-stripe-fees.mjs` fills any left null |
| mechanic_take_home_pence | integer, generated | 0095, 0096 — what reaches the mechanic's bank: `mechanic_payout_pence − stripe_fee_pence`. Until the card is charged there's no fee yet, so it's the share before the card fee: no estimate (0096, Brad 2026-12-03; 0095 took off an estimated 1.5% + 20p). Every pay figure the mechanic sees reads this. `mechanic_payout_pence` stays the share BEFORE the card fee, because the payment split is worked from it |
| mileage                    | integer     | 0059 (Task 30) — odometer reading in miles, typed by the mechanic on the job page (`setJobMileage`, any active status). NULL = not recorded. Shown to admin, on the receipt email; carried in the completion `status_changed` payload. Task 32 requires it before a servicing / inspection job completes |

**Status lifecycle:** CHECK constraint pins `status` to one of:

| Value                | Meaning                                                                |
|----------------------|------------------------------------------------------------------------|
| `sourcing_mechanic`  | PI authorised, no mechanic assigned yet. **Default on insert.**        |
| `confirmed`          | Mechanic accepted the job                                              |
| `en_route`           | Mechanic on the way                                                    |
| `in_progress`        | Mechanic on site, working                                              |
| `completed`          | Mechanic confirmed the work was done and charged the customer          |
| `cancelled`          | Cancelled (by customer, admin, or PI auto-released)                    |
| `disputed`           | Flagged by customer for admin review                                   |

Status transitions and the timestamps in the second block are written through `app/actions/bookings.ts` (admin) and `app/actions/mechanic-bookings.ts` (mechanic, Task 05). Every transition writes a `booking_events` row.

**Area derivation:** `area` is a trigger-managed column — never write it directly. `BEFORE INSERT OR UPDATE OF postcode` calls `public.derive_postcode_district()` which returns the outward code (`"SE15 5DT"` → `"SE15"`). This lets the admin demand chart group bookings by district without parsing postcodes at query time.

**Guest-booking confirmation read:** `/book/confirmed/[id]` uses the service-role client (`lib/supabase/admin.ts`) — guests have no auth session, so the customer-scoped SELECT policy below would block the read. Lookup is by full UUID and surfaces only what the confirmation email already contains.

### `mechanics`

Extends `profiles` (1:1 by `id`) with marketplace-specific fields. A row exists for every user with `role = 'mechanic'`. Created in `0004_mechanics_and_booking_lifecycle.sql`.

| Column                | Type           | Notes                                                                |
|-----------------------|----------------|----------------------------------------------------------------------|
| id                    | uuid PK / FK   | → profiles(id), cascades on delete                                   |
| status                | text           | CHECK in `('offline', 'online', 'on_job')`, default `'offline'`      |
| service_radius_miles  | integer        | CHECK between 1 and 100, default 10                                  |
| base_postcode         | text           | mechanic's home base — drives dispatch matching (Task 05)            |
| bio                   | text           | nullable, shown to customers post-assignment                         |
| specialisms           | text[]         | informational specialism slugs (static list in `lib/specialisms.ts`); dispatch does NOT filter on them |
| rating                | numeric(3,2)   | CHECK 0–5, derived from completed-job reviews (Task 11 wires this)   |
| job_count             | integer        | cumulative completed-job count, incremented on completion            |
| is_pro                | boolean        | Pro-tier flag (Task 11) — defaults false, ignored elsewhere          |
| approved_at           | timestamptz    | nullable until admin (or onboarding flow) approves the mechanic      |
| created_at            | timestamptz    | default now()                                                        |
| updated_at            | timestamptz    | maintained by `public.touch_updated_at` trigger                      |

**Status meaning:** `'offline'` = not taking jobs; `'online'` = available for dispatch; `'on_job'` = currently assigned to an in-progress booking. The mechanic toggles this from their dashboard (Task 05); admin can override.

### `booking_events`

Append-only audit log for every meaningful change on a booking. Powers the admin booking-detail timeline and gives us a real audit trail for the eventual disputes flow (Task 12). Created in `0005_booking_events.sql`.

| Column        | Type         | Notes                                                                       |
|---------------|--------------|-----------------------------------------------------------------------------|
| id            | uuid PK      | default gen_random_uuid()                                                   |
| booking_id    | uuid FK      | → bookings(id), cascades on delete                                          |
| event_type    | text         | CHECK in the enum below                                                     |
| actor_id      | uuid FK      | → profiles(id), nullable (system-generated events have no actor)            |
| actor_role    | text         | CHECK in `('customer', 'mechanic', 'admin', 'system')` or null              |
| reason        | text         | free-text reason for cancellations, disputes, reassignments                 |
| payload       | jsonb        | structured extras (`{ from: 'confirmed', to: 'en_route' }` etc.)            |
| created_at    | timestamptz  | default now()                                                               |

**Event types** (CHECK last widened in `0052`): `'created' | 'status_changed' | 'mechanic_assigned' | 'mechanic_reassigned' | 'reschedule_proposed' | 'reschedule_accepted' | 'reschedule_declined' | 'arrival_window_set' | 'cancelled' | 'disputed' | 'dispute_opened' | 'dispute_responded' | 'dispute_escalated' | 'dispute_resolved' | 'resolution_opened' | 'resolution_redistributed' | 'payment_authorised' | 'payment_captured' | 'payment_refunded' | 'payout_transferred' | 'payout_reversed' | 'message_sent' | 'note'`. `arrival_window_set` (Task 21) records a mechanic narrowing an all-day booking — payload `{ from_window, to_window, from, to, day }`; the booking's own `slot_window`/`scheduled_at` are updated in place. When the customer had offered several days (Task 28) the payload also carries `candidate_days` (the offered set, since the column is nulled by the pick) and `day` may differ from the day of `from`.

**Append-only.** Never UPDATE or DELETE rows here — if a fact about an event was wrong, write a corrective event (typically `'note'`). The composite index on `(booking_id, created_at desc)` supports the timeline render.

**Published over Realtime** (`0058`) so the customer app's booking detail refreshes its history when an event lands (`arrival_window_set` in particular). RLS still gates what a subscriber sees. The website polls, by decision.

### `notification_toggles`

Admin on/off switches for each SMS and email template (Task 22, `0053_notification_toggles.sql`). Primary key `(channel, key)`, `channel` ∈ `'sms' | 'email'`, `enabled boolean default true`, `updated_at`, `updated_by`. **A key with no row is ON.** Service-role only (RLS enabled, no policies). Read through `lib/notifications/toggles.ts` (60 s per-instance cache, fails open) by `renderTemplateEmail` and `getSmsTemplateBody`; written by `setSmsTemplateEnabled` / `setEmailTemplateEnabled`. Kept separate from `sms_templates` / `email_templates` because those hold overrides only and "reset" deletes the row.

### `repair_vehicle_exclusions`

Which HaynesPro repairs customers can book (Task 16 Stage G, `0039`; global scope + overrides in Task 23, `0054`). **No row = bookable.** Columns: `make_name`, `model_name` (HaynesPro names, stable across their quarterly updates — the numeric ids are not), `node_id` (repair-tree node, group or timed leaf; the same id is the same job on every make, verified live 2026-09-04), `description` (label snapshot for admin display), `mode` ∈ `'hide' | 'show'` (default `'hide'`), `created_at`. Unique on `(make_name, model_name, node_id)`.

Three kinds of row: `('*', '*', node, 'hide')` hides the node for **every vehicle**; `(make, model, node, 'hide')` hides it for that model; `(make, model, node, 'show')` is a per-model **override** that re-enables a node hidden for all vehicles. Effective hidden set = (global hides − the model's `show` rows) ∪ the model's `hide` rows — `lib/haynespro/exclusions.ts` is the single matcher for the customer browser, the search walker and `quoteRepair`. Partial wildcards match nothing and the action refuses to write them; a `show` row without a global hide behind it does nothing and is deleted when the global hide is lifted. Fails open: an unresolvable vehicle still gets the global hides; an unreadable table hides nothing. RLS: admin SELECT; writes via the service-role client from `app/actions/vehicle-exclusions.ts`.

### `booking_repairs` — `0055`

The job lines of a booking with several HaynesPro repairs (Task 24). Columns: `booking_id` (→ `bookings`, cascade), `position`, `node_id`, `description` (snapshot of the HaynesPro name at booking time, like `booking_parts.part_name`), `raw_hours` (the job's own book time), `charged_hours` (what it was charged at — equal to `raw_hours` in the default "add each job" mode; after overlap removal, 0 = covered by another job, in the HaynesPro mode), `line_pence` (`charged_hours × rate`, informational: lines need not sum to `total_pence` because the 1-hour minimum applies once to the visit), `created_at`; from `0056`, `item_id` / `item_label` — the combined repair (Task 26) a job came from, null for a job booked on its own. Unique on `(booking_id, node_id)`; index on `(booking_id, position)`.

**No rows = a single-job booking** (every booking before this task, and every one-job booking after it): its job is on the `bookings` row as before. Readers go through `lib/bookings/repair-lines.ts` `repairLinesFor()`, which returns the rows or one synthetic line. `bookings.service_duration_hours` holds the billed hours for the **whole visit** (arrival-window clash detection reads it). RLS: SELECT only — the booking's customer (id or guest email), the assigned mechanic, a mechanic holding a live `job_offers` row (the offer screen lists the jobs before acceptance), admins; written only by the service-role client in `lib/bookings/create-booking.ts`.

### `catalogue_products` — `0060` (Task 31)

Fixed-price products beside the HaynesPro repair tree: diagnostics, servicing and pre-purchase inspections — the things HaynesPro can't price. **Not** the Task 17 catalogue: repairs stay HaynesPro-priced. Columns: `category` (`diagnostics` | `servicing` | `inspection`), `name`, `summary`, `description` (what's included, one per line), `price_pence` **or** `labour_hours` (fixed wins), `duration_hours` (visit occupancy → `bookings.service_duration_hours`), `includes_engine_oil`, `display_order`, `is_active`. Unique on (category, lower(name)). Customers see a product as id `p:<uuid>` under a category node `c:<category>`; "Repairs" is HaynesPro's root (`root`). Read server-side by `lib/catalogue/load-products.ts` (empty on any error); composed by `lib/catalogue/products.ts`; written only by `app/actions/catalogue-products.ts`. RLS: admin SELECT (parity with the overlay); no other policies.

**`0088` (Task 74):** `fuel_types text[]` (`petrol` | `diesel` | `electric`; null = every vehicle, a hybrid is petrol) and `info_sheet` (what the customer reads before booking: `## ` headings, `- ` bullets). The unique index is now (category, lower(name), fuels), so a petrol and a diesel "Major service" can coexist; `resolveProducts` swaps a wrong-fuel id for its same-named twin.

`booking_repairs.kind` (`0060`): `job` (default) or `product` — a product line's `node_id` is `p:<uuid>` and its `line_pence` its price; hours are 0 on a fixed product. `repairLinesFor` exposes it as `product: boolean`.

### `custom_quotes` — `0089` (Task 75)

Jobs the catalogue doesn't list, priced by hand as **one total**. `status`: `requested` (a customer asked, via `/book/quote/request` or `POST /quote-requests`) → `sent` (the admin priced it; emailed + texted) → `booked`; or `declined` (customer) / `withdrawn` (admin). **No expiry** (owner decision 2026-11-13). Customer fields (`customer_id` when tied to an account, else name/email/phone), vehicle (`vehicle_reg/make/model`), `postcode`, `request_text` (their words), `title` + `details` (what's quoted), `total_pence`, `visit_hours`, and the **snapshot taken when sent**: `hourly_rate_pence`, `commission_rate`. Booking it goes through the ordinary funnel with the id as `quoteId` (the same field a follow-on quote uses; `resolveBookingQuote` tries `custom_quotes` first): priced by `buildCustomQuote` as one fixed line `q:<quote id>`, vehicle from the quote, no preferred mechanic (broadcast), `details` appended to `special_instructions`. **Ownership**: `customer_id` = caller, or the caller's account email = `customer_email`. `bookings.source_custom_quote_id` points back; the booking gets a `quote_approved` event with `custom_quote_id`. RLS: admin SELECT, customer SELECT own (`customer_id = auth.uid()`); no write policies (`lib/custom-quotes/server.ts` via service role). `custom_quote_account_for_email(email)` (SECURITY DEFINER, service role only) finds the customer account for an email; quotes are linked to it when requested, sent and listed.

### `promo_codes` / `promo_redemptions` / `promo_code_sends` — `0063` (Task 35)

Discount codes the admin creates and sends out. `promo_codes`: `code` (unique, uppercase, `^[A-Z0-9-]{3,24}$`), `kind` (`percent` | `fixed`), `value`, window (`starts_at` / `expires_at`), `max_redemptions` (null = unlimited), `per_customer_limit`, `min_total_pence`, `is_active`. `promo_redemptions`: one row per use — `reserved` while the customer is at the card step (keyed on the PaymentIntent, one-hour TTL), `redeemed` once the booking exists, `released` when the hold was abandoned; reserved-but-unexpired rows count toward the caps. `promo_code_sends`: the send log. `bookings.discount_pence` + `promo_code` record what was applied.

**`redeem_promo_code(code_id, customer_id, discount_pence, payment_intent_id, booking_id)`** (SECURITY DEFINER, revoked from anon/authenticated) is the **single enforcement point** for both caps: it locks the code row with `for update` before counting, so two checkouts can't take the last redemption. Application code never counts to decide.

Applied at checkout **before** account credit (`chargeAfterDiscounts` in `lib/promos/validate.ts`): `charge = total − discount − credit`. **Shared** (owner decision, Brad 2026-12-02, replacing the BMT-funded rule of 2026-09-08): the commission is taken on the charge, so BMT bears its rate of the discount and the mechanic the rest (`reduceSplit` in `lib/earnings.ts`, applied at booking and on every revision). `completeAndCharge` captures the discounted figure and `refundBooking` measures refundable the same way. RLS: admin-only on all three; the customer never reads them (`lib/promos/apply.ts` resolves a typed code through the service-role client and answers with a sentence).

### `booking_faults` / `job_quotes` / `job_quote_lines` — `0062` (Task 33)

Faults the mechanic notes on a job, and quotes for extra work. `job_quotes.kind`: `now` (extra work on this visit — approved with a second manual-capture Stripe hold, captured with the base hold at completion) or `follow_on` (a return visit — approval leads into the funnel, Task 34). Every quote raises the price and needs the customer's approval; a mechanic-side price reduction was built and then removed on 2026-09-08 — what Gareth actually wanted is a *revision* of the job, `job_revisions` below (Task 37). A revision's positive difference is carried by a `job_quotes` row (kind `now`, title "Revised job — difference") born `draft` and flipped straight to `approved` with the customer's card; that is the only way a `draft` row is used. `status`: `sent` → `approved` | `declined` | `withdrawn` | `expired` (7 days, cron). The platform figures are snapshotted on the quote (`hourly_rate_pence`, the booking's `commission_rate`, `labour_pence`, `parts_pence`, `total_pence`, `platform_fee_pence`, `mechanic_payout_pence`); `stripe_payment_intent_id` / `stripe_charge_id` / `captured_at` track its hold. **On approval the booking's `total_pence`, `base_price_pence`, `parts_price_pence`, `platform_fee_pence` and `mechanic_payout_pence` are incremented in place** — the app reads `total_pence` as "what you pay". Lines: `labour` (hours × rate, `node_id` when HaynesPro's book time filled the hours), `part` (`part_id` from the catalogue, or typed), `other`; `fault_id` links back to the fault quoted for. `bookings.source_quote_id` — set on a booking made from a `follow_on` quote (Task 34), whose `follow_on_booking_id` points back at it; such a booking is priced from the quote's snapshot, takes its vehicle and `preferred_mechanic_id` from the quote's original job, writes the quote's labour lines to `booking_repairs` (`node_id` may be `q:<line id>` when no HaynesPro job backed it) and its part lines to **`booking_parts`**. RLS: SELECT for the booking's customer, the mechanic, admins; no write policies (`lib/quotes/*` via service role). `job_quotes` is on Realtime. Events: `fault_added`, `quote_sent`, `quote_approved` (payload before/after), `quote_declined`, `quote_withdrawn`, `quote_expired`; `payment_captured` with `quote_id`; `payout_transferred` with `source_charge`; `payment_refunded` with `payment_intent_id`.

### `job_revisions` — `0064` (Task 37)

The mechanic's on-site rewrite of the job sheet: they arrive, find the booked repair isn't what the car needs, and propose a different job at its new price, up or down. `status`: `sent` → `approved` | `declined` | `withdrawn` | `expired` (24 h, the quotes cron). `reason` (why the booked repair isn't right — the customer reads it), `note`. **`before` / `after`** are jsonb snapshots of the job sheet in one shape (`lib/revisions/snapshot.ts`): `repairIds` (the catalogue ids as chosen), `lines` (nodeId, description, raw/charged hours, linePence, kind job|product, itemId/itemLabel for a combined repair), `parts` (`id` = the `booking_parts` row when it already existed, partId, name, quantity, unitPence, linePence, sourcing), `repairDescription`, `serviceDurationHours`, `rawHours`, `combineSource`, `oil`, `hourlyRatePence`, `commissionRate`, and the five money figures that map 1:1 onto the bookings columns (`basePricePence`, `partsPricePence`, `totalPence`, `platformFeePence`, `mechanicPayoutPence`). `after` is priced by `quoteRepairs` at the **booking's snapshotted** rate and commission (an additive override, Task 37); `before` is the booking's own figures with any approved Task 33 extra work subtracted. `after_repair_ids`, `before_total_pence`, `after_total_pence`, `difference_pence` (CHECK `= after − before`), **`hold_quote_id`** → `job_quotes` (CHECK: set exactly when the difference is positive on a `sent` row — the draft `now` quote that carries the difference), `sent_at` / `responded_at` / `expires_at`. **On approval the booking IS the revised job**: `booking_repairs` replaced (one line → no rows), `booking_parts` reconciled (kept rows keep sourcing/status), `repair_node_id`, `repair_description`, `combine_source`, `service_duration_hours`, `vehicle_raw_duration_hours`, `engine_oil_*` and the five money columns set to `after` + approved extras — so `completeAndCharge` captures the base hold for `total − Σ approved quotes = before`, unchanged. **One approved revision per booking.** Every revision needs the customer's approval, cheaper or dearer (owner decision 2026-09-09). If declined, `endJobOnSite` captures the on-site diagnostic fee (`platform_settings.on_site_diagnostic_fee_pence`, seeded 5999), the en-route cancellation fee, or nothing, from the base hold; booking → `cancelled` (no new status) with the `cancelled` event carrying `outcome: 'customer_declined_revision'`, `revision_id`, `fee_kind`, `fee_pence`; `payment_captured` `kind: 'on_site_diagnostic' | 'on_site_cancellation'`; the fee is paid out to the mechanic minus commission through `lib/payments/payout.ts`. RLS: SELECT for the booking's customer, the mechanic, admins; no write policies (`lib/revisions/*` via service role). On Realtime. Events: `revision_sent`, `revision_approved` (payload before/after/added/removed), `revision_declined`, `revision_withdrawn`, `revision_expired`.

### `checklists` / `checklist_items` / `booking_checklist_results` — `0061` (Task 32)

What the mechanic ticks through on a service or a pre-purchase inspection, and what the customer gets back as their report. `checklists` (`key`, `name`, `kind` = `service` | `inspection` — the kind decides the answer scale); `checklist_items` (`checklist_id`, `section`, `label`, `position`, `tiers text[]` — null = every tier, else the Bronze/Silver/Gold subset; `is_active` — soft removal so old reports keep their items; unique on checklist+section+label); `booking_checklist_results` (`booking_id`, `item_id`, `result` ∈ `checked`/`na` on a service, `pass`/`advisory`/`fail`/`not_checked` on an inspection, `comment`, `updated_by`; unique per booking+item). A product links to its checklist with `catalogue_products.checklist_id` + `checklist_tier`; a booking's checklists are its products' (`lib/checklists/load.ts`). Seeded from Gareth's documents (`docs/checklists/`): Interim 46 / Full 56 / Major 66; inspection 173 (Bronze 64, Silver 116, Gold 173). RLS: checklists + items SELECT for any signed-in user; results SELECT for the booking's customer (id or guest email), the assigned mechanic, admins; no write policies (the mechanic's `saveChecklistResult` writes via service role). Completion refuses until every item is answered and `bookings.mileage` is set.

### The repair catalogue overlay — `0056` (Task 26)

Our layer over HaynesPro's repair tree; HaynesPro stays the source of every job and time. Keyed on HaynesPro node ids, which mean the same job on every make, so one overlay applies to every vehicle. `parent_id` values are `'root'`, a HaynesPro group id, or `g:<uuid>` (one of our categories).

- **`repair_catalogue_groups`** — a category we created: `name`, `parent_id`, `display_order`. Customers see it as a group with id `g:<uuid>`.
- **`repair_catalogue_overrides`** — per HaynesPro node (`node_id` PK, `kind` group/repair, `description` snapshot): `custom_name` (our name) and/or `parent_id` (where it now lives; null = where HaynesPro lists it). A row with neither is deleted.
- **`repair_bundles`** — a combined repair: `name`, `parent_id`, `is_active`, and `node_ids text[]` — the pool of HaynesPro jobs the admin added once. Listed like a category's child.
- **`repair_bundle_options`** — its bookable options (`label`, `node_ids text[]` — a subset of the bundle's pool, `position`; cascade on the bundle). Customers see id `b:<uuid>`; the quote expands it to its jobs and keeps the option on each `booking_repairs` line as `item_id` / `item_label`. Removing a job from the pool removes it from every option.

Read server-side by `lib/catalogue/load-overlay.ts` (empty on any error, so the catalogue is HaynesPro's until the migration exists); composed by `lib/catalogue/overlay.ts`. Written only by `app/actions/repair-catalogue.ts`. RLS: admin SELECT on all four (parity with `repair_vehicle_exclusions`); no other policies.

### `mechanic_applications`

Backs the public `/mechanics/apply` wizard and the `/admin/approvals` queue. Created in `0013_mechanic_applications.sql` (Task 07 Stage 1). The row is inserted only on final submit; documents are uploaded to the **private** `mechanic-docs` storage bucket before submit (under a client-generated draft UUID) and their object keys land in the `doc_*` columns. Bank details are **AES-256-GCM encrypted** at the application level (`lib/crypto/encrypt.ts`, key in `APP_ENCRYPTION_KEY`) — never plain text.

Key columns: contact (`email` UNIQUE, `full_name`, `phone`, `postcode`, `years_experience`); business (`business_type` ∈ `sole_trader`/`limited_company`, `business_name`, `business_number`, `vat_registered`); `specialisms text[]`, `service_radius_miles`; document keys (`doc_photo_id`, `doc_public_liability_insurance`, `doc_trade_insurance`, `doc_qualification`, `doc_vat`); `bank_sort_code_encrypted`, `bank_account_number_encrypted`; two references (`reference_1_*`, `reference_2_*`); workflow (`status`, `grace_period_ends_at`, `rejection_reason`, `needs_info_note`, `resubmit_token`, `submitted_at`, `reviewed_at`, `reviewed_by`, and `fully_approved_at` / `fully_approved_by` from `0099`: who turned a grace approval into a full one).

**Status:** `'submitted' | 'under_review' | 'approved' | 'approved_with_grace' | 'rejected' | 'needs_info'`. `approved_with_grace` = admin override: mechanic goes live immediately but `grace_period_ends_at = now() + 28 days`; if unresolved by then they're auto-suspended from dispatch.

`0014_application_verification.sql` adds a `verification jsonb` map (e.g. `{ "doc_photo_id": true }`) recording the admin's manual per-item "verified" toggles, which override the auto-screen verdict in the approvals checklist.

### `mechanic_documents`

Active-mechanic document store for renewals (Task 07 Stage 3, `0015_mechanic_documents.sql`). One row per uploaded artifact: `mechanic_id` FK (→ `mechanics`, cascade), `doc_type` (`public_liability_insurance` | `trade_insurance` | `qualification` | `id` | `vat`), `file_url` (object key in the private `mechanic-docs` bucket, under `documents/{mechanic_id}/`), `expires_at date`, `status` (`pending_review` | `verified` | `rejected` | `expired`), `uploaded_at`, `reviewed_at`, `reviewed_by`, `created_at`, `updated_at`. On approval, the mechanic's application docs are seeded here as `verified`. Mechanic replacement uploads enter `pending_review`; admin approves/rejects. The daily `/api/cron/document-expiry` sweep emails the mechanic at 30/7/0 days, marks expired docs `expired`, and sets the mechanic **offline** when a dispatch-gating doc (insurance) expires.

### `mechanic_locations` — recorded in `0048` (live since 2026-07-30, migration written 2026-08-26)

One row per mechanic holding the **latest** fix, not a trail. Written by the mechanic's own app (separate repo); read by the customer app's map card over Realtime (`0049`).

| column | type | notes |
|---|---|---|
| `mechanic_id` | uuid PK → `mechanics.id` | |
| `lat`, `lng` | double precision, not null | |
| `accuracy_m`, `heading_deg`, `speed_mps` | real | nullable |
| `sharing_enabled` | boolean, default true | mechanic's switch |
| `updated_at` | timestamptz | **trigger-stamped on every write** — the five-minute read window is measured from it, so a client must not be able to set it |
| `created_at` | timestamptz | |

Purged after six hours by `purge_stale_mechanic_locations()` (pg_cron, hourly).

### `mechanic_cards` (view) — recorded in `0048`

What a customer may know about a mechanic: `id · full_name · avatar_url · rating · job_count · is_pro · bio · phone`. Filtered to mechanics on the caller's own bookings; `phone` is non-null only while that booking is `en_route`/`in_progress`. See RLS pattern #3.

### `dvla_vehicle_cache` — recorded in `0048`

Shared cache in front of DVLA VES + DVSA MOT, keyed on the normalised `reg` (`ves_details` jsonb, `ves_fetched_at`, `mot_model`, `mot_fetched_at`, timestamps). Service-role only. **Live and unused** as of 2026-08-26 — see Task 18 follow-ups.

### `customer_push_tokens` — `0050`

Expo push tokens for the customer app. `token` text PK, `customer_id` → `profiles`, `platform` (`ios`|`android`), `created_at`, `last_seen_at`. Keyed on the token so a phone that changes hands moves to its new owner on re-registration. Service-role only: written by `POST /api/mobile/v1/devices`, read by `lib/push/send.ts`.

### `push_receipts` — `0050`

Expo ticket ids awaiting a delivery receipt (`ticket_id` PK, `token`, `created_at`). `/api/cron/push-receipts` collects them and deletes tokens Expo reports as `DeviceNotRegistered`. Service-role only.

`profiles` also gained `reminder_via_push boolean not null default true` (`0050`), alongside the email/SMS flags from `0023`.

## RLS policies in effect

A `public.is_admin()` `SECURITY DEFINER` function is the single source of truth for "is the current user an admin?" used by every admin policy. Definition lives in `supabase/migrations/0002_service_categories.sql` for fresh-environment safety.

**`profiles`**
- `SELECT`: `Users can view own profile` — `using (auth.uid() = id)`
- `INSERT`: `Profiles can be created on signup` — `with check (auth.uid() = id)`
- ❌ **No "admins can read all profiles" policy.** See RLS pattern #1 below — if you need one in the future, build it via a different `SECURITY DEFINER` helper (not an inline subquery on `profiles`).

**`bookings`** — defined in `0003_booking_flow.sql`.
- `INSERT`: `Anyone can create a booking` — `with check (true)` (guest + signed-in flows; anti-spam will move to a separate gate later)
- `SELECT`: `Customers can view own bookings` — `using (auth.uid() = customer_id or (customer_id is null and auth.email() = customer_email))` (guest bookings flip to email-match once the customer signs up under the same address)
- `UPDATE`: `Customers can update own bookings` — same `using`/`with check` as the SELECT (intended for cancel/reschedule status updates)
- `SELECT`: `Admins can view all bookings` — `using (public.is_admin())`
- `UPDATE`: `Admins can update all bookings` — `using (public.is_admin()) with check (public.is_admin())`
- ❌ **No mechanic-side policies yet.** Added when the mechanic dashboard lands (task 05).

**`booking_repairs`** — defined in `0055_booking_repairs.sql` (Task 24). SELECT only:
- `Customers read own booking repairs` — the booking's `customer_id = auth.uid()`, or a guest booking on `auth.email()`
- `Mechanics read assigned booking repairs` — the booking's `mechanic_id = auth.uid()`
- `Mechanics read offered booking repairs` — a `job_offers` row for the booking with `mechanic_id = auth.uid()` (the offer screen, before acceptance)
- `Admins read all booking repairs` — `using (public.is_admin())`
- No INSERT/UPDATE/DELETE: rows are written by the service-role client alongside the booking.

**`repair_catalogue_groups`, `repair_catalogue_overrides`, `repair_bundles`, `repair_bundle_options`** — defined in `0056_repair_catalogue.sql` (Task 26). One SELECT policy each, `using (public.is_admin())`; read server-side through the service-role client, written only by admin actions.
- The confirmation page uses the service-role client (see `lib/supabase/admin.ts`) to bypass these for the post-booking redirect read.

**`mechanics`** — defined in `0004_mechanics_and_booking_lifecycle.sql`.
- `SELECT`: `Mechanics can view own record` — `using (auth.uid() = id)`
- `SELECT`: `Admins can view all mechanics` — `using (public.is_admin())`
- `INSERT`: `Admins can insert mechanics` — `with check (public.is_admin())` (manual creation only until proper onboarding lands in task 07)
- `UPDATE`: `Admins can update mechanics` — `using (public.is_admin()) with check (public.is_admin())`
- `UPDATE`: `Mechanics can update own status` — `using (auth.uid() = id) with check (auth.uid() = id)` (lets the mechanic toggle online/offline from their dashboard without admin involvement)
- **Column privileges + trigger (`0081`, Task 64).** The policy above restricts the row, not the columns, so `authenticated` holds UPDATE only on `status`, `online_at`, `last_seen_at`, `bio`, `service_radius_miles`, `specialisms` and `base_postcode`. `rating`, `job_count`, `is_pro`, `approved_at`, `is_suspended`, `suspended_until` and the four `stripe_*` columns are service-role only. The `mechanics_protect_privileged_columns` trigger backs that up and adds the value rules a grant can't express, for a non-admin session: no `online` without payouts or while suspended, no setting `on_job`, and `base_postcode` can be filled in but not moved. Admins and the service role are exempt.
- `DELETE`: `Admins can delete mechanics` — `using (public.is_admin())`

**`mechanic_push_tokens`** — `0082` (Task 65). The mechanic app's Expo push tokens: `token` PK, `mechanic_id` → `mechanics`, `platform`, `created_at`, `last_seen_at`. A mirror of `customer_push_tokens` and deliberately separate from it. RLS on, **no policies** — service-role only, via `POST /api/mobile/v1/mechanic/devices`. `push_receipts` is shared by both.

**Offered-booking reads (`0082`, Task 65).** `Mechanics can view offered bookings` (`bookings`) and `Mechanics read offered booking repairs` (`booking_repairs`) now require the offer to be **live** (`response is null`). Before, a declined or superseded offer kept the customer's row readable for good.

**Mechanic Today extras (`0083`, Task 66).** `mechanics.daily_goal_pence` (`integer`, null or 1000–200000) — the mechanic's own daily target, writable by them under RLS and the 0081 column grant. `mechanics.resume_online_at` (`timestamptz`) — when a timed offline ends; service-role writes only (status route, `/api/cron/resume-online`), restored by the 0081 trigger for a mechanic's session and nulled by it whenever status becomes `online` or `on_job`. **`mechanic_daily_pushes`** — `(mechanic_id, day, kind)` PK, `kind` in `tomorrow | recap`; the insert is the once-per-day lock for those two pushes. RLS on, no policies.

**Mechanic Inbox, case evidence, dispute evidence and private notes (`0085`, Task 69).** `mechanic_inbox_reads` (`mechanic_id` PK, `read_before`, `read_ids text[]` ≤ 200) + `mark_mechanic_inbox_item_read` / `mark_mechanic_inbox_all_read` — a mirror of `customer_inbox_reads` (0075). `resolution_cases.photos text[]` (≤ 6). `dispute_messages.photos text[]` (≤ 6) and `dispute_messages.visible_to` (`'mechanic' | 'customer'`, null = everyone, admin rows only): the **"Parties read dispute thread" policy hides a private note from the other party**. `0085` also creates the three `resolution_*` tables as `0032` defines them, in case `0032` never reached production — **do not run `0032` itself**, its `booking_events` CHECK is out of date. The `resolution_reasons` SELECT policy is now "has a `mechanics` row, or is admin".

**`booking_events`** — defined in `0005_booking_events.sql`. Append-only — there's no UPDATE or DELETE policy.
- `SELECT`: `Admins can view all booking events` — `using (public.is_admin())`
- `INSERT`: `Admins can insert booking events` — `with check (public.is_admin())` (server actions run under the admin's session; system-generated events are written via the service-role client)
- `SELECT`: `Customers can view events on own bookings` — `using (exists (select 1 from bookings b where b.id = booking_events.booking_id and (b.customer_id = auth.uid() or (b.customer_id is null and b.customer_email = auth.email()))))` (cross-table EXISTS is safe — `booking_events` ≠ `bookings`, so no recursion. Composite index on `(booking_id, created_at desc)` supports the lookup.)
- ❌ **No mechanic-side policy yet.** Added in Task 05 when the assigned-mechanic relationship is wired through.

**`mechanic_applications`** — defined in `0013_mechanic_applications.sql`. Admin-only table; applicant-facing reads/writes go through the **service-role client** in server actions (applicants are guests with no session), so only admin policies exist. There is intentionally **no public SELECT or INSERT** — the rows hold PII.
- `SELECT`: `Admins can view all applications` — `using (public.is_admin())`
- `UPDATE`: `Admins can update applications` — `using (public.is_admin()) with check (public.is_admin())`
- Documents live in the **private** `mechanic-docs` bucket (`public = false`). No per-object storage policies: uploads are service-role (in `submit-application.ts`); admins read via 1-hour signed URLs minted in `approvals.ts`.

**`mechanic_documents`** — defined in `0015_mechanic_documents.sql`. Mechanic reads/inserts own; admin reads/manages all (pattern #1 for the admin check; mechanic predicate is self-scoped).
- `SELECT`: `Mechanics view own documents` — `using (auth.uid() = mechanic_id)`
- `INSERT`: `Mechanics insert own documents` — `with check (auth.uid() = mechanic_id)` (storage write itself is service-role)
- `SELECT`: `Admins view all documents` — `using (public.is_admin())`
- `UPDATE`: `Admins update documents` — `using (public.is_admin()) with check (public.is_admin())` (approve/reject + expiry sweep)
- `DELETE`: `Admins delete documents` — `using (public.is_admin())`

**`mechanic_locations`** — defined in `0048_record_live_drift.sql`.
- `SELECT`: `Customers track their en-route mechanic` — `using (sharing_enabled and updated_at > now() - interval '5 minutes' and public.can_track_mechanic(mechanic_id))` — all three, always. `can_track_mechanic` is `SECURITY DEFINER` and true only for a booking of the caller's with this mechanic in status `en_route` (not `in_progress` — purpose limitation: once the mechanic is on site the position is no longer the customer's business). ⚠️ An UPDATE that takes the row *out* of this policy (sharing off, status moved on) emits **no** Realtime event; the app hides the marker after 60 s of silence for that reason.
- `SELECT`/`INSERT`/`UPDATE`/`DELETE`: `Mechanics … own location` — `auth.uid() = mechanic_id`
- `SELECT`: `Admins read all locations` — `using (public.is_admin())`
- Proved live by `scripts/verify-mechanic-visibility.mjs` — run it after touching any of this.

**`customer_push_tokens`, `push_receipts`, `dvla_vehicle_cache`** — RLS enabled, **no policies**. Service-role only by design; a push token is an address that must not be readable by anyone but us.

## RLS patterns to follow

We've burned hours on two non-obvious Postgres-RLS traps. Both have canonical workarounds — use these templates verbatim when adding tables.

### Pattern #1 — Admin role check via `SECURITY DEFINER` function

**Don't** write `EXISTS (SELECT 1 FROM profiles WHERE id = auth.uid() AND role = 'admin')` inline inside an RLS policy. Two reasons:

1. **Infinite recursion** if the policy is *on* `profiles` itself: evaluating the subquery applies `profiles`' policies, which evaluate the subquery, which… → `42P17 infinite recursion detected in policy for relation "profiles"`.
2. **Performance:** the subquery re-evaluates per row.

**Do** use `public.is_admin()` — a `SECURITY DEFINER` function that bypasses RLS for the role lookup and can be marked `stable` so Postgres caches the result per query:

```sql
create or replace function public.is_admin()
returns boolean
language sql
security definer
stable
as $$
  select exists (
    select 1 from profiles
    where id = auth.uid()
      and role = 'admin'
  );
$$;
```

Then in every admin policy: `using (public.is_admin())` (or `with check (public.is_admin())` for INSERT/UPDATE).

### Pattern #2 — Tables with "public sees active, admin manages all" need **two** SELECT policies

This is the trap that bit us on `services.is_active` toggling. Postgres has an implicit rule on `UPDATE`: **the new row state must remain visible via at least one applicable SELECT policy after the update**. If your only SELECT policy is `using (is_active = true)`, an admin toggling a service to `is_active = false` makes the new row invisible to that policy → Postgres throws `42501 new row violates row-level security policy`.

**Always pair a public-visibility policy with an admin-visibility policy on any soft-delete table.** Postgres ORs SELECT policies, so this just expands what admins can read — public users still only see active rows.

Template for any new table that follows the soft-delete pattern:

```sql
alter table my_table enable row level security;

-- Public can see active rows
create policy "My_table viewable by everyone" on my_table
  for select
  using (is_active = true);

-- Admins can see everything (active + inactive). REQUIRED for admin
-- UPDATEs that set is_active=false — without this, the update fails RLS.
create policy "Admins can view all my_table" on my_table
  for select
  using (public.is_admin());

-- Admin writes
create policy "Admins can insert my_table" on my_table
  for insert
  with check (public.is_admin());

create policy "Admins can update my_table" on my_table
  for update
  using (public.is_admin()) with check (public.is_admin());

create policy "Admins can delete my_table" on my_table
  for delete
  using (public.is_admin());
```

If a table doesn't have `is_active` (e.g. `bookings` will gate by `customer_id = auth.uid()` etc.), this trap doesn't apply — but think through the "new row state must remain visible" rule when designing any policy.

### Pattern #3 — A column allow-list via a view, when a policy would leak the row

RLS is **row-level**: a SELECT policy on `profiles` or `mechanics` that lets a customer see "their" mechanic grants every column on that row — `referral_code` (sign up against it and mint credit), `base_postcode`, `is_suspended`, the four `stripe_*` columns. Column-level RLS doesn't exist, and column `GRANT`s are per-role not per-row, so revoking `phone` from `authenticated` would stop every user reading their own number.

The answer is a **view** with an explicit column list, filtered by a `SECURITY DEFINER` predicate about the *caller*, running with its owner's privileges (the default — deliberately **not** `security_invoker`) so it can read the underlying tables past their policies:

```sql
create or replace view public.mechanic_cards as
select m.id, p.full_name, p.avatar_url, m.rating, m.job_count, m.is_pro, m.bio,
       case when public.has_live_booking_with_mechanic(m.id) then p.phone end as phone
from public.mechanics m
join public.profiles p on p.id = m.id
where public.has_booking_with_mechanic(m.id);
```

The underlying tables keep their self/admin-only policies. Add columns to the view only when a customer genuinely needs them — everything on it is readable by anyone who has ever booked that mechanic.

## Conventions

**Money is stored as integer pence**, never `numeric(10,2)` or float. £45.99 = `4599`. Format for display in the UI layer with a helper like `formatPrice(4599) → "£45.99"`.

**Timestamps are `timestamptz`**, never `timestamp` or `date`. Always store in UTC. Format with `date-fns` in the UI.

**UUIDs everywhere for primary keys.** Generated by Postgres via `gen_random_uuid()` — don't generate them client-side unless you specifically need to (rare).

**Soft delete via `is_active`**, not actual `DELETE`. Audit trail matters; once a service has been used in bookings, hard-deleting it would orphan those records.

**Every table has `created_at` and `updated_at`.** No exceptions.

## How to evolve the schema

When a task needs new tables or columns:

1. Write the migration as a SQL file in `supabase/migrations/` (numbered sequentially, e.g. `0003_mechanics.sql`)
2. **For any new table:** start from the templates in "RLS patterns to follow" above. Don't hand-write policies from scratch.
3. Run the migration in the Supabase SQL editor against your project
4. Update this doc to reflect the new schema (both the table definition AND the RLS section)
5. Commit both the migration file and the doc update in the same commit

Never modify the schema only in the dashboard without committing the SQL — you'll lose change history and it won't reproduce in a fresh environment.
