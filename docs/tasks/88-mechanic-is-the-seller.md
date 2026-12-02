# Task 88: The mechanic is the seller (Stripe direct charges, hold on acceptance)

**Status:** 🟡 **Built 2026-11-30, not yet run end to end.** Stage 0 proved in Stripe test mode; Stages 1–5 built across the website, the API and both apps. Typecheck, lint and all 960 unit tests pass. Migration `0094` applied 2026-11-30 and pushed. Apps: build 13 of both submitted to TestFlight and Play internal testing 2026-11-30. Existing test accounts wiped 2026-11-30 (decision C; see below). Next: mechanics sign up and onboard afresh, then one booking run through: book → accept → complete → refund. Deviations: the hold's state is `bookings.payment_hold_status`, not a new booking status (so no status label changes in the apps); a quote or revision hold uses the customer's saved card with no card form, so the app only shows the bank's own step when it asks.

## Why (Brad, 2026-11-30)

Every customer payment currently runs through Book My Tech's own Stripe account. BMT takes the hold, captures it, and pays the mechanic their share by transfer. So the customer's bank statement says Book My Tech, and BMT's books show the full job value coming in. For HMRC, that makes BMT look like the supplier of the repair. **BMT is a platform. The mechanic is the supplier, and BMT takes a commission.**

The accountant's description:

> So the payment is pre authorised when a mechanic takes on the job. When they do the job and it is finalised the money gets split. So lets say £240: Mechanic gets £200, Bmt gets £40. This is done automatically when payment is processed. That way the mechanic looks like they booked the job in and gave us a cut.
>
> Each mechanic will have their own Stripe account that we set up for them and that's where the payment runs through, so I only ever see my commission on Stripe.

## Owner decisions (Brad, 2026-11-30)

- **The mechanic is the merchant, not the recipient** (accountant, via Brad). Today BMT is the merchant of record and the mechanic receives a transfer. Under direct charges the payment is made on the mechanic's own Stripe account, so the mechanic is the merchant of record and BMT receives only its fee.
- **The customer's statement shows the mechanic's business name**, not Book My Tech.
- **One hold, never two.** "Hold under BMT at booking, then swap it to the mechanic" was rejected because the customer would briefly see two pending amounts. "Keep BMT as seller, add the mechanic's name to the descriptor" was rejected because it doesn't fix the tax position.
- **The hold is placed when a mechanic accepts, not at booking.** At booking the card is checked and saved, and nothing is held. The job is only confirmed to the mechanic once the hold succeeds.
- **The split is automatic at completion and uses our existing figures**: BMT's share is `round(total × bookings.commission_rate)` (default 15%, a mechanic's agreed lower rate where set), and the mechanic keeps the rest. £200 / £40 was only an illustration. Each booking keeps its own rate, as now.
- **BMT only sees its own figures.** The payment sits in the mechanic's Stripe account (Stripe **direct charges**), and BMT's account only receives the commission as an application fee.
- **Mechanics pay Stripe's card fees.** Direct charges do this by default: the fee comes off the mechanic's side, and BMT's commission arrives in full.
- **Refunds:** BMT starts them from admin and the customer is refunded at once. The money comes out of the mechanic's balance. If that goes into minus, it's recovered from their future jobs.
- ~~**BMT-funded money stays BMT's cost**: discount codes and account credit reduce BMT's share, never the mechanic's. Where they exceed BMT's share, BMT tops the mechanic up.~~ **Superseded (Brad, 2026-12-02):** the commission is 15% of what the customer actually pays, after discount and credit, so both are shared. Prompted by job 00139 (£313.62 less £31.36 WELCOME10 = £282.26 charged; the old rule took a £15.68 fee, which Gareth read as "not 15%"). Now BMT takes £42.34 and the mechanic £239.92. The top-up transfer only fires for bookings written before this change.
- **Wording:** BMT is a service, not the supplier. The booking button says **"Book"**, not "Pay", and the same goes for customer-facing copy everywhere (website, both apps, emails, SMS). Done ahead of this task; see "Wording" below.

## How money moves today (for reference)

- **Checkout** (`lib/bookings/create-booking.ts` → `prepareCheckoutFor`): a `capture_method: "manual"` PaymentIntent on the **platform** account for `total − discount − credit`. Saved cards (Task 53) attach it to a platform Stripe Customer.
- **Mechanic accounts** (`lib/stripe/connect.ts`): Express, GB, `business_type: "individual"`, **only the `transfers` capability**.
- **Completion** (`lib/mechanics/job-progress.ts` → `completeAndChargeFor`): captures the base hold plus each approved quote/revision hold, then `payoutToMechanic` (`lib/payments/payout.ts`) sends `stripe.transfers.create` legs with `source_transaction`, netted against `mechanic_ledger` debts (`nettedPayout`).
- **Extra holds:** follow-on quotes (`lib/quotes/customer.ts`), job revisions (`lib/revisions/customer.ts`), custom quotes. Each is its own manual-capture PaymentIntent on the platform.
- **Cancellation fee** (`lib/bookings/manage-booking.ts`): partial capture of the base hold, then paid out minus commission.
- **Refunds** (`lib/stripe/refund.ts`, `refundBooking`, `resolveDispute`): a platform refund, then `recordRefundClawback` debits the mechanic's ledger.
- **Parts BMT sources** (`lib/mechanics/part-sourcing.ts`): the parts money is moved out of the mechanic's payout and stays with BMT.

## Target model

### 1. Booking: check and save the card, hold nothing

- `prepareCheckoutFor` creates a **SetupIntent** (`usage: "off_session"`) on the platform Customer instead of a PaymentIntent. Every booking customer gets a Stripe Customer (today only saved-card customers do).
- The customer confirms it with the same card form (web PaymentElement, app PaymentSheet in setup mode). 3-D Secure, if the bank asks, happens here while the customer is present. That's the mandate that lets us place the hold later without them.
- `createBooking` proves the SetupIntent (ours, `succeeded`, this customer) instead of a PaymentIntent. `bookings.payment_mode` gains `'deferred'`: card saved, no hold yet. `free` (credit covers everything) is unchanged.
- The booking goes to `sourcing_mechanic` and is dispatched exactly as today (broadcast, first to accept).
- The promo reservation (`reservePromo`) is keyed on the SetupIntent id instead of the PaymentIntent id.

### 2. A mechanic accepts: place the hold in their name

In the accept path (`lib/dispatch`, web and `POST /mechanic/offers/[id]/accept`):

1. **Copy the saved card onto the mechanic's account** (`paymentMethods.create({ customer, payment_method }, { stripeAccount })`). Stripe requires this for a direct charge: the PaymentMethod lives on the platform and the charge is made on the connected account.
2. **Create the hold on the mechanic's account:** `paymentIntents.create({ amount, currency: "gbp", capture_method: "manual", payment_method, confirm: true, off_session: true, payment_method_types: ["card"], metadata: { booking_id, customer_id } }, { stripeAccount })`. No application fee yet; it's set at capture (step 3).
3. **Outcomes:**
   - `requires_capture` → the job is the mechanic's, exactly as accepting is today. Store the intent id and the account id on the booking.
   - **Bank wants the customer to approve it** (`requires_action` / `authentication_required`) → the booking moves to a new waiting state, and the customer gets an email, SMS and push: "Confirm your payment so <mechanic> can come out". They approve it on a page or app screen (`confirmCardPayment` against the mechanic's account, using `stripeAccount`). On success the job is confirmed to the mechanic.
   - **Declined** → the customer is asked to update their card. The job isn't confirmed to the mechanic.
   - **Decision (A), Brad 2026-11-30: the job stays with the mechanic who accepted.** The authorisation must still happen. Meanwhile:
     - The mechanic's job (web and mechanic app) shows a warning: **"The customer's card hasn't been authorised yet"**. It comes with a one-tap way to message the customer, using the existing booking messages.
     - The banner clears itself once the customer approves.
     - **No automatic cancellation and no blocked journey** (Brad, 2026-11-30). It's the mechanic's decision whether to go; they can cancel the job the usual way. Completing the job (which charges it) is refused until the hold is in place.
4. The **statement descriptor** is the mechanic's account's, so it shows their business name. Set it from the business name at onboarding (`settings.payments.statement_descriptor`, max 22 characters).

### 3. Completion: capture and split

`completeAndChargeFor` captures the mechanic-account intent(s) with `application_fee_amount`, worked out from figures we already store:

```
application fee = platform_fee_pence            (commission on the whole total, as now)
                + BMT-sourced parts             (part-sourcing.ts: BMT bought them)
                + recovered mechanic debt       (from mechanic_ledger, capped, see §6)
                − BMT-funded discount + credit  (BMT pays for these)
```

- If that comes out **below zero** (a discount bigger than BMT's share), the fee is 0 and BMT sends the shortfall to the mechanic as a top-up transfer from the platform. That's the only transfer left.
- **`payoutToMechanic` stops moving money.** It still writes the `mechanic_ledger` earning and the `booking_events` row, so the earnings screens and the mechanic app keep working, but the money is already in the mechanic's account. Mechanic payouts to their bank are Stripe's normal schedule on their account.
- Multiple intents (base + quotes + revisions): each capture carries its own share of the fee, allocated the way `allocateTransfers` allocates today.

### 4. Extra charges on a job

Follow-on quotes, job revisions, custom quotes and the on-site fee become **direct charges on the assigned mechanic's account**, using the same copy-the-card step. The customer is present for quotes and revisions, so these confirm on-session as today, just with `stripeAccount`. A custom quote is booked through normal checkout, so it follows §1–§3.

### 5. Cancellations and changing mechanic

- **Customer cancels before acceptance:** no hold exists, so there's nothing to release. Any fee tier that applies at `sourcing_mechanic` (none today) can't be charged.
- **Customer cancels after acceptance:** partial capture of the mechanic's hold, with the commission as the application fee. Same tiers as now.
- **Mechanic cancels / "find another mechanic" / admin reassigns:** cancel the first mechanic's hold, re-dispatch, and place a new hold when the next mechanic accepts. **The customer may briefly see two pending amounts here.** This can't be avoided, because the seller changes. It only happens when a mechanic drops out.
- **Hold life:** a card hold lasts about 7 days. Today it starts at booking; under this model it starts at acceptance. *Check in Stage 0:* how far ahead a job can be accepted vs scheduled, and whether a long gap needs a re-hold or extended authorisation.

### 6. Refunds, disputes, debts

- **Refund:** `refunds.create({ payment_intent, refund_application_fee }, { stripeAccount })`. The customer is refunded straight away and it comes out of the mechanic's Stripe balance. **Decision (B), Brad 2026-11-30:** the customer gets the full amount back. The whole refund is recovered from the mechanic, so BMT keeps its commission (`refund_application_fee: false`). On a £240 job: the customer is refunded £240, and a mechanic whose balance was £0 goes to **−£240**, recovered from their future jobs.
- **Debt:** if the mechanic's balance goes negative, Stripe recovers it from their future payments. Our `mechanic_ledger` still records it so the app shows it. Where BMT itself is owed (a top-up it shouldn't have paid, a clawback recorded against the ledger), recover it by adding it to the application fee on the mechanic's next capture (§3), capped so the mechanic is never left with less than Stripe's fee.
- **Chargebacks** land on the mechanic's account and debit their balance. Admin still handles the evidence.
- **Platform backstop:** on Express accounts, if a mechanic leaves owing money and never takes another job, Stripe recovers it from the platform. The mechanic terms must let BMT chase that debt.
- `resolveDispute` and `refundBooking` keep their screens and audit events. Only the Stripe call and the ledger entry change.

### 7. Mechanic onboarding

- Request the **`card_payments`** capability as well as `transfers` (direct charges need it). Existing mechanics are cleared and re-onboard from scratch (decision C), so there are no old accounts to upgrade. Stripe asks for the extra details in the existing payout setup (web and mechanic app) via the same Stripe-hosted link.
- A **business name for statements** (pre-filled from Stripe onboarding, editable, 5–22 characters), stored on `mechanics` and pushed to the account's statement descriptor.
- A mechanic **can't accept jobs** until `card_payments` is active. Dispatch eligibility already checks `payouts_enabled`; it also checks `charges_enabled`.

### 8. Receipts and paperwork (HMRC)

- The customer's receipt names **the mechanic as the supplier**: "Issued by Book My Tech on behalf of <mechanic business name>". BMT's commission is not shown to the customer (customers see totals only).
- A **commission statement for the mechanic**: per job, what BMT took and why (commission, parts, recovered debt). It's what they need for their own books.
- **T&Cs:** BMT acts as the mechanic's agent and arranges and collects payment on their behalf. The contract for the work is between the customer and the mechanic. *Brad / accountant to supply or approve the exact wording.*

## Wording (done ahead of this task, 2026-11-30, not committed yet)

BMT is a service, not the supplier, so customer-facing copy never says "Pay" and never presents BMT as the one doing the work.

- **Website**
  - Final booking button "Pre-authorise £X" / "Confirm booking" → **"Book · £X"** / **"Book"**.
  - "Continue to payment" → "Continue to card details".
  - Quote and revision card step "Authorise £X" → "Approve · £X".
  - "our price" (custom-quote email), "our hourly rate", "our 1-hour minimum", "our set-price services" and "Where should we come?" are neutral now ("the …", "Where should your mechanic come?").
  - SMS "Your Book My Tech mechanic …" → "Book My Tech: your mechanic …", because the mechanic isn't BMT's.
  - e2e selectors updated.
- **Customer app**
  - PaymentSheet `primaryButtonLabel` is "Book" at checkout and "Approve" for quotes and revisions. Stripe's default was "Pay £X".
  - Checkout footer "Confirm · £X" → "Book · £X".
  - "Supplied by Book My Tech" → "Sourced through Book My Tech".
  - "Are your mechanics vetted?" → "Are the mechanics vetted?"
  - "our N-hour minimum" → "the N-hour minimum".
- **Left for this task, because they depend on it or need legal sign-off:**
  - **Hold timing:** copy describing when the hold is taken (FAQ, cancellation policy, confirmation email, app help). It changes in Stage 1.
  - **Receipt:** it names no supplier (Stage 5).
  - **Stripe names:** PaymentIntent descriptions and the app's `merchantDisplayName: 'Book My Tech'`. Under direct charges these become the mechanic's.
  - **Mechanic app:** "so we can pay you" / "Held by Book My Tech". True until Stage 3.
  - **T&Cs:** they never say who the repair contract is with, or that BMT collects as agent. "Our Mechanics and Vetting" heading; "Book My Tech or a mechanic supplies replacement parts"; "Book My Tech provides a customer warranty". **The mechanic agreement (`mechanic-agreement/content.ts:134`) expressly says there is no agency, which contradicts the agent/commission model.** Needs wording from Brad's accountant or solicitor, not from us.

## Stage 0 results (Stripe test mode, 2026-11-30)

Run against the BMT sandbox:
- **Account config.** Stripe refuses an Express-dashboard account with `fees.payer = account` unless `losses.payments = stripe`. That's the config we use: the mechanic pays card fees, and **Stripe, not BMT, carries a mechanic's unpaid negative balance**. This supersedes the "platform backstop" worry in §6.
- **Card on the platform, hold on the mechanic's account.** A card saved on a platform Customer, copied to the connected account, holds off-session as `requires_capture`. **A copy is single-use**, so every hold makes a fresh copy.
- **Statement line.** `calculated_statement_descriptor` shows the mechanic's account name.
- **£240 captured with a £36 application fee.** The platform received £36.00 with no fee on it. The mechanic's side was £240 gross, minus Stripe's fee (£3.80 on a UK card), minus £36, leaving £200.20 net.
- **Partial capture with a fee** (cancellation-fee style) works.
- **Full refund with `refund_application_fee: false`** comes out of the mechanic's balance, and BMT keeps its £36.
- **Bank check.** Off-session, an always-3DS card fails with `authentication_required` (the attempt is cancelled). On-session with `use_stripe_sdk` it comes back `requires_action`, which the device finishes with `handleNextAction`.
- **A hold lasts 7.0 days.** Customers can book at most 7 days ahead and the hold now starts at acceptance, so it's no worse than before.

## What shipped (2026-11-30)

- **Migration `0094`:**
  - `bookings`: `payment_mode` gains `deferred`, plus `stripe_setup_intent_id`, `stripe_customer_id`, `stripe_payment_method_id`, `stripe_account_id`, `payment_hold_status` (`held` / `needs_customer` / `failed`), `payment_hold_error`, `payment_hold_updated_at`.
  - `job_quotes`: `stripe_account_id`.
- **`lib/payments/mechanic-hold.ts`:**
  - `placeMechanicHold` (copies the card, then creates the hold off- or on-session).
  - `captureHold` (idempotent, with the application fee).
  - `releaseHold` and `allocateFees`.
- **`lib/payments/booking-hold.ts`:**
  - `placeBookingHoldOnAccept`. Called from `acceptOfferFor` and admin `reassignMechanic`; never refuses the accept, and emails, texts and pushes the customer when approval is needed.
  - `approveBookingHoldFor` / `confirmBookingHoldFor` for the customer.
  - `releaseBookingHoldForReassign`. Called on mechanic cancel, "find another mechanic" and redistribute from a case.
- **Checkout:**
  - `prepareCheckoutFor` creates a SetupIntent on the customer's Stripe Customer (`intentType: "setup"`, additive).
  - `createBooking` proves it (ours, this customer's, succeeded) and writes `payment_mode = 'deferred'` with no hold.
  - Web checkout uses `confirmSetup` / `retrieveSetupIntent`, and the 3-D Secure return accepts `setup_intent_client_secret`. Abandoned setups are cancelled (`releaseStrandedHold`).
- **Completion:**
  - `completeAndChargeFor` captures on the mechanic's account. The application fee is the customer charge minus the mechanic's netted share (`nettedPayout`), so ledger debts are recovered through the fee.
  - BMT-funded discount or credit beyond BMT's share is topped up by transfer.
  - `settleDirectPayout` writes the ledger: earning, "paid into your Stripe account", any top-up.
  - `completionGate` refuses while the hold isn't `held`.
- **Fees:** on-site and cancellation fees are captured with their commission as the application fee (`directSplit`).
- **Quotes and revisions:**
  - Approving holds them on the mechanic's account with the saved card, on-session. Usually that's `approved` at once; when the bank wants to check, the response is `pay` with `authenticate: true` + `stripeAccountId` (additive).
  - Expire, withdraw and decline release holds on the right account.
- **Refunds:** `refundPayment(…, account)` with `refund_application_fee: false`. The ledger records the clawback and an equal "Taken from your Stripe balance by Stripe", so nothing is double-recovered.
- **Connect:**
  - New accounts use controller properties (Express dashboard, mechanic pays fees, Stripe owns losses, `card_payments` + `transfers`, MCC 7538).
  - "Onboarding complete" now also needs `charges_enabled`.
  - Dispatch only offers jobs to `stripe_charges_enabled` mechanics.
- **Screens:**
  - Customer: an "Approve your payment" card on `/dashboard/bookings/[id]`, with a card picker.
  - Mechanic: a "card not authorised yet" warning on `/mechanic/jobs/[id]`, with a message link.
- **Templates:** new email and SMS template `payment_approval_needed`.
- **Mobile API (additive):**
  - `POST /bookings/[id]/payment-hold` and `POST /bookings/[id]/payment-hold/confirm`.
  - `POST /bookings` takes `stripeSetupIntentId`.
- **Copy:** checkout, confirmation email, FAQ, cancellation policy, dashboard notes, customer T&Cs (contract with the mechanic, BMT collects as agent, statement shows the mechanic), and the mechanic agreement (limited agency, direct charges, fees, the refund clause from decision B, negative balances).

## Questions for the accountant (Brad to ask)

1. Is "the mechanic is the seller, BMT takes a commission as an application fee" the setup they want? It decides how VAT and BMT's revenue are recorded.
2. **Parts BMT buys from NAPA (including the markup):** who is the seller of the parts to the customer, the mechanic or BMT? It changes whether the parts money comes back to BMT as part of the fee (as planned above) or needs its own invoice.
3. VAT on BMT's commission, and on the occasional VAT-registered mechanic.

## Stages

### Stage 0: Prove it in Stripe test mode (before any code)

- [x] An Express GB account with `card_payments` + `transfers` can take a manual-capture direct charge from a card copied from a platform Customer, off-session.
- [x] `application_fee_amount` set **at capture** lands in the platform balance in full, and Stripe's fee comes off the mechanic's side.
- [x] The statement descriptor shows the mechanic's name on the charge.
- [ ] A refund that takes the mechanic's balance below zero behaves as described (negative balance, recovered from later charges).
- [x] An off-session hold on a 3-D Secure test card returns `requires_action`, and the customer can complete it later against the connected account.
- [x] Hold life: when a 7-day hold expires, and what that means for jobs booked far ahead.

### Stage 1: Booking saves the card

- [x] `prepareCheckoutFor` → SetupIntent. Every booking customer gets a Stripe Customer.
- [x] `createBooking` proves the SetupIntent; `payment_mode = 'deferred'`.
- [x] Web checkout (PaymentElement in setup mode) and its 3-D Secure return path (`sessionStorage` draft) work with a SetupIntent.
- [x] Promo reservation and `checkout/cancel` (abandoned hold release) adapted. There's no hold to release, only a SetupIntent to cancel.
- [x] Checkout copy: "Your card is saved now and only held once a mechanic accepts your job."

### Stage 2: Hold on acceptance

- [x] Accept path copies the card and places the hold on the mechanic's account.
- [x] The new waiting state, plus customer notifications (email, SMS, push) and the "confirm your payment" page and app screen.
- [x] Declined card or approval needed: the customer is asked to update or approve the card, and the job stays with the accepting mechanic.
- [x] Mechanic job warning "card not authorised yet" with a message-the-customer button (web + mechanic app); clears on approval.
- [x] Dispatch requires `charges_enabled`.

### Stage 3: Capture and split

- [x] Completion captures with the application fee from §3; top-up transfer when the fee would be negative.
- [x] `payoutToMechanic` records but no longer transfers; earnings screens and mechanic app unchanged in shape.
- [x] Quotes, revisions, on-site fee and cancellation fee as direct charges on the mechanic's account.

### Stage 4: Refunds, disputes, debt

- [x] Admin refund and dispute resolution refund on the connected account; ledger entries kept.
- [x] Debt recovery through the next application fee.

### Stage 5: Onboarding, receipts, wording

- [ ] `card_payments` requested on every new account (old mechanics cleared, decision C); statement-descriptor field. *(Built: `card_payments` on new accounts. No separate statement-name field: the statement uses the name the mechanic gives Stripe at onboarding. Old mechanics cleared 2026-11-30 with Brad's go-ahead. First their Stripe links were reset (both accounts were on the previous Stripe test platform, unreachable from the current key); then, at Brad's request, every test account was permanently deleted: all three mechanics, the one customer, their logins, the three (completed) bookings and everything attached (ledger, promo redemptions, Gareth's approved applications, one job photo). Only the three admin accounts remain. Unrelated unapproved "John Doe" test applications were left.)*
- [ ] Receipt and confirmation emails name the mechanic as supplier; mechanic commission statement. *(Deferred: the confirmation email's wording changed, but the receipt still names no supplier and there's no commission statement yet. Next step.)*
- [x] T&Cs updated. *(Drafted 2026-11-30 in the customer terms and mechanic agreement; for Brad's accountant or solicitor to approve.)*

## Mobile app impact (both apps need work)

Not live yet, so no old builds to protect (see memory "Not live yet"), but these **are** contract changes:

- **Customer app:**
  - `POST /checkout/prepare` returns a **SetupIntent** client secret: the PaymentSheet in setup mode, plus a flag the app reads (additive: `intentType: "setup"`).
  - `POST /bookings` takes the SetupIntent id.
  - New "confirm your payment" screen and endpoint for the waiting state.
  - The new booking status needs a customer-facing label.
  - Quote and revision PaymentSheets need the mechanic's account id (`stripeAccountId` on the respond response) so the SDK confirms against it.
  - Checkout and booking copy changes.
  - `npm run db:types` after the migration.
- **Mechanic app:**
  - Accepting can return "waiting for the customer to confirm payment" instead of the job.
  - Payout setup shows Stripe's extra steps and the statement name.
  - Earnings wording: "paid by Stripe from your own account" rather than "transferred by Book My Tech".
  - `npm run db:types`.

## Migration (planned)

- `bookings.payment_mode` check gains `'deferred'`; `bookings.stripe_setup_intent_id`, `bookings.stripe_account_id` (the account the hold is on).
- New booking status for "waiting for customer to confirm payment" (name to agree; it's customer-facing).
- `mechanics.statement_descriptor`, `mechanics.charges_enabled`.
- Quote and revision hold rows record `stripe_account_id`.

## Decisions on the open questions (Brad, 2026-11-30)

- **(A)** The job stays with the mechanic who accepted. The mechanic sees a "card not authorised yet" warning on the job and can message the customer (§2). **No automatic cancellation and no blocked journey (Brad, 2026-11-30): it's the mechanic's call.** The only hard stop is that completing (charging) waits for the hold.
- **(B)** Full refund to the customer. The whole amount is recovered from the mechanic's balance, which can go negative, and BMT keeps its commission (§6).
- **(C)** Still testing, so **the existing mechanics are cleared and everyone onboards from scratch** under the new setup. Nothing runs side by side; no migration of old connected accounts. Clearing the list is done at build time, with Brad's go-ahead at that moment. **Done 2026-11-30:** every mechanic and customer account and all bookings permanently deleted; only admins remain. Everyone signs up from scratch.
