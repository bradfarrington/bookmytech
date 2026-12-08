import "server-only";

import { createAdminClient } from "@/lib/supabase/admin";
import { isPreviousMechanic } from "@/lib/dispatch/previous-mechanics";
import { bookingRepairRows } from "@/lib/bookings/repair-lines";
import { parseInfoSheet } from "@/lib/catalogue/products";
import { sendEmail } from "@/lib/email/send";
import { renderTemplateEmail } from "@/emails/resolve";
import { sendSms } from "@/lib/sms/send-sms";
import { renderSmsTemplate } from "@/lib/sms/render-template";
import { formatPrice, formatJobNumber } from "@/lib/utils";
import {
  ALL_DAY_SLOT,
  BOOKING_TIME_ZONE,
  formatCandidateDays,
  isDayKey,
  isSlotBookable,
  normaliseCandidateDays,
  slotIso,
} from "@/lib/slots";
import { dispatchBooking } from "@/lib/dispatch/dispatch";
import { partsFailureMessage, quoteRepairsResult, type RepairsQuote } from "@/lib/haynespro/repair-booking";
import {
  catalogueBookingPartRows,
  customerPartLines,
  insertCatalogueBookingParts,
  type CustomerPartLine,
} from "@/lib/parts/quote-parts";
import { recordBookedVehicle } from "@/lib/garage/garage";
import {
  bookingEquipmentColumns,
  equipmentFromBody,
  mergeEquipment,
  rememberCarEquipment,
  savedCarEquipment,
} from "@/lib/bookings/car-equipment";
import type { CarEquipment } from "@/lib/parts/quote-parts";
import { checkoutCustomerEnsured, type CardSurface } from "@/lib/payments/saved-cards";
import { MAX_REPAIRS_PER_BOOKING, repairIdsFromInput } from "@/lib/bookings/repair-ids";
import { quoteFollowOn, type FollowOnOrigin } from "@/lib/quotes/book-follow-on";
import { markCustomQuoteBooked, quoteCustomQuoteForBooking } from "@/lib/custom-quotes/server";
import type { CustomQuoteRow } from "@/lib/custom-quotes/model";
import type { QuoteView } from "@/lib/quotes/load";
import { trackEvent } from "@/app/actions/track-event";
import { FUNNEL_EVENTS } from "@/lib/analytics/events";
import { availableCreditPence, redeemCreditForBooking } from "@/lib/credits/credits";
import { reduceSplit } from "@/lib/earnings";
import { attachPromoRedemption, claimPromoForBooking, reservePromo, resolvePromoCode } from "@/lib/promos/apply";
import { chargeAfterDiscounts } from "@/lib/promos/validate";

// The one implementation of "price this booking" and "write this booking".
//
// It lives in lib/ rather than app/actions/ because it has TWO callers with two
// different ways of knowing who is booking:
//
//   • the website — app/actions/create-booking.ts, a thin "use server" wrapper
//     that resolves the customer from the session COOKIE;
//   • the mobile app — app/api/mobile/v1/checkout/prepare and .../bookings,
//     which resolve the customer from a verified `Authorization: Bearer` token.
//
// So the customer id is a PARAMETER here, never something this module derives.
// That split is deliberate and load-bearing in both directions:
//
//   1. A mobile request carries no cookies. If this code reached for the cookie
//      client (lib/supabase/server.ts) it would get a null session — silently,
//      with no error — and write a GUEST booking: customer_id null, so the job
//      never appears in the customer's account, and account credit and
//      preferred-mechanic handling are skipped. It would pass a smoke test.
//      See lib/supabase/mobile.ts and docs/tasks/18-mobile-api.md.
//
//   2. `customerId` must NOT become an argument of the Server Actions. Every
//      export of a "use server" file is a public endpoint the browser can call
//      with arguments of its choosing, so a `customerId` parameter there would
//      let anyone attach a booking to anyone else's account. The wrapper takes
//      no such argument; it reads the caller from the verified session itself.
//
// Nothing here is duplicated per client: both clients price, charge and write
// through these two functions, so they cannot quote or bill differently.

// The pre-auth hold is ALWAYS taken at booking (owner decision 2026-06-05).
// 'free' is only the credit-covers-the-whole-total edge — nothing to authorise.
export type PaymentMode = "preauth" | "free";

export interface CreateBookingInput {
  vehicleReg: string;
  vehicleMake: string;
  vehicleModel?: string;
  /** HaynesPro repair node id — the pre-Task-24 single-job field. Still
   *  honoured; ignored when `repairNodeIds` is present and non-empty. */
  repairNodeId?: string;
  /** Every repair in the booking, in the customer's order (Task 24, up to
   *  MAX_REPAIRS_PER_BOOKING). The server re-quotes the set from (reg, ids) —
   *  nothing is priced client-side. */
  repairNodeIds?: string[];
  scheduledAt: string; // ISO string — the window start
  /** Human arrival window the customer picked ("8am–10am" … "All day (8am–8pm)"). */
  slotWindow?: string;
  /**
   * Several all-day dates the customer is happy with (Task 28), as UK
   * calendar keys "YYYY-MM-DD". Only meaningful with the all-day window; the
   * server cleans the list and sets `scheduled_at` to the earliest day itself.
   */
  candidateDays?: string[];
  customerEmail: string;
  customerName: string;
  /** Optional — lets guests receive booking SMS updates (signed-in users use their profile phone). */
  customerPhone?: string;
  addressLine1: string;
  addressLine2?: string;
  postcode: string;
  parkingType: string;
  specialInstructions?: string;
  /**
   * The pre-Task-88 field: a manual-capture hold made at checkout. Still read
   * so an id from an older client gets a clear refusal; a SetupIntent id
   * ("seti_…") sent here is treated as `stripeSetupIntentId`.
   */
  stripePaymentIntentId?: string;
  /**
   * ADDITIVE (Task 88): the confirmed SetupIntent from checkout. The card is
   * saved, nothing is held; the hold is placed when a mechanic accepts.
   */
  stripeSetupIntentId?: string;
  /** Rebook "same mechanic if available" — dispatch offers this mechanic first. */
  preferredMechanicId?: string;
  // --- Stage 3: credit + payment mode (server-decided in prepareCheckout) -----
  paymentMode?: PaymentMode;
  /** Credit the held amount was reduced by at prepare time (clamped on redeem). */
  creditAppliedPence?: number;
  /**
   * A discount code the customer typed (Task 35). Re-validated and redeemed
   * server-side; the figure is never taken from the client. Signed-in only.
   */
  promoCode?: string;
  /**
   * A follow-on quote from the mechanic (Task 34). When set, the price and the
   * lines come from the quote (what the customer approved), the vehicle from
   * the job it was raised on, and the quoting mechanic is offered the job
   * first. `repairNodeId(s)` and the vehicle fields are ignored. Signed-in only.
   *
   * Task 75: the same field carries a CUSTOM quote's id (one the admin priced
   * for a job the catalogue doesn't list). Price, vehicle and description come
   * from that quote; it is broadcast like any booking.
   */
  quoteId?: string;
  /**
   * ADDITIVE (Task 87). The customer's answers on air-con and stop-start
   * (lib/bookings/car-equipment.ts). A key present is an answer, null being
   * "Not sure"; a key absent falls back to the saved car's answer.
   */
  carEquipment?: CarEquipment;
}

type ResolvedQuote =
  | {
      ok: true;
      quote: RepairsQuote;
      followOn: { source: QuoteView; origin: FollowOnOrigin } | null;
      /** Task 75: the custom quote it's booked from. */
      custom: CustomQuoteRow | null;
    }
  | { ok: false; error: string };

/**
 * Where a booking's price comes from: the HaynesPro catalogue for the chosen
 * ids, or — for a return visit — the mechanic's follow-on quote. Shared by
 * prepare and create so the hold and the row can't disagree.
 */
async function resolveBookingQuote(
  input: { vehicleReg: string; repairNodeId?: string; repairNodeIds?: string[]; quoteId?: string; carEquipment?: CarEquipment },
  customerId: string | null,
): Promise<ResolvedQuote> {
  if (input.quoteId) {
    if (!customerId) return { ok: false, error: "Please sign in to book from a quote." };
    const admin = createAdminClient();
    // The caller's email, for a guest-booked original job matched on email.
    const { data: userData } = await admin.auth.admin.getUserById(customerId);
    const caller = { userId: customerId, email: userData?.user?.email ?? null };
    // A custom quote (Task 75) first; null means the id isn't one.
    const custom = await quoteCustomQuoteForBooking(input.quoteId, caller, admin);
    if (custom) {
      if (!custom.ok) return custom;
      return { ok: true, quote: custom.quote, followOn: null, custom: custom.source };
    }
    const followOn = await quoteFollowOn(input.quoteId, caller, admin);
    if (!followOn.ok) return followOn;
    return { ok: true, quote: followOn.quote, followOn: { source: followOn.source, origin: followOn.origin }, custom: null };
  }
  const ids = repairIdsFromInput(input);
  if (ids.length === 0) return { ok: false, error: "Choose the repairs you need first." };
  if (ids.length > MAX_REPAIRS_PER_BOOKING)
    return { ok: false, error: `You can book up to ${MAX_REPAIRS_PER_BOOKING} jobs in one visit.` };
  // Air-con and stop-start (Task 87): the answer given now, else the saved car's.
  const admin = createAdminClient();
  // Cleaned like an app body: the website's input comes from the browser too.
  const equipment = mergeEquipment(equipmentFromBody(input.carEquipment), await savedCarEquipment(admin, customerId, input.vehicleReg));
  const result = await quoteRepairsResult(input.vehicleReg, ids, admin, {}, equipment);
  if (!result.ok)
    return {
      ok: false,
      error:
        result.reason === "parts_unavailable"
          ? partsFailureMessage(result)
          : ids.length > 1
            ? "We couldn't price these repairs. Please start the booking again."
            : "We couldn't price this repair. Please start the booking again.",
    };
  return { ok: true, quote: result.quote, followOn: null, custom: null };
}

export type CreateBookingResult =
  | { ok: true; bookingId: string }
  | {
      ok: false;
      error: string;
      /**
       * `slot_passed`: the chosen window's start is already behind us. Nothing
       * was written and any pre-auth hold is untouched and still usable — the
       * client should have the customer pick another time and call again with
       * the same intent, not report the hold as stranded.
       *
       * `promo_unavailable` (Task 35): the discount code was taken by someone
       * else, or its reservation lapsed, between the hold and the booking.
       * Nothing was written and the hold is untouched — the client should
       * re-prepare (without the code, or with it re-checked).
       */
      code?: "slot_passed" | "promo_unavailable";
    };

/**
 * Write the booking, dispatch it and notify the customer.
 *
 * `customerId` is the authenticated caller, resolved by the caller of this
 * function — cookie session on the website, Bearer token on mobile. Null is a
 * guest booking. It is never read from `input`, which is client-supplied.
 */
export async function createBooking(
  input: CreateBookingInput,
  customerId: string | null,
): Promise<CreateBookingResult> {
  // The picker hides windows that have closed, but that's a browser-side
  // courtesy (a stale tab, a clock set wrong, an old mobile build). Never
  // write a booking whose window has already started — no mechanic can be
  // dispatched to it and it would sort into the past on every dashboard.
  //
  // This check runs BEFORE anything touches Stripe, and the hold (if any) is
  // left exactly as it was: the client is expected to keep the intent, send
  // the customer back to pick another time, and call again with the same
  // `stripePaymentIntentId`. `code` is what lets it tell this apart from a
  // failure that has genuinely stranded the hold.
  const startMs = Date.parse(input.scheduledAt);
  if (Number.isNaN(startMs)) {
    return { ok: false, error: "Please choose an arrival window for your booking." };
  }
  if (startMs < Date.now()) {
    return {
      ok: false,
      code: "slot_passed",
      error: "That arrival window has already passed. Please go back and pick a later time.",
    };
  }

  // Several all-day dates (Task 28). The list is cleaned here — never trusted
  // — and `scheduled_at` is pinned to 8am on the earliest surviving day so
  // every reader of that column sees a sensible single date. One survivor is
  // an ordinary all-day booking on that day; none is the same "pick another
  // time" the single-day path gives, with the hold left intact.
  let scheduledAt = input.scheduledAt;
  let candidateDays: string[] | null = null;
  if (Array.isArray(input.candidateDays) && input.candidateDays.length > 0) {
    if (input.slotWindow !== ALL_DAY_SLOT.window) {
      return {
        ok: false,
        error: "Offering several days only works with the all-day window. Please go back and choose again.",
      };
    }
    const now = new Date();
    const days = normaliseCandidateDays(input.candidateDays, now);
    if (days) {
      candidateDays = days;
      scheduledAt = slotIso(days[0], ALL_DAY_SLOT.startHour);
    } else {
      const survivor = input.candidateDays
        .filter(isDayKey)
        .sort()
        .find((key) => isSlotBookable(key, ALL_DAY_SLOT, now));
      if (!survivor) {
        return {
          ok: false,
          code: "slot_passed",
          error: "The days you offered have already started. Please go back and pick later days.",
        };
      }
      scheduledAt = slotIso(survivor, ALL_DAY_SLOT.startHour);
    }
  }

  // Snapshot a phone onto the booking so SMS touchpoints (on the way, complete,
  // cancel, message nudges) can reach the customer. Signed-in customers use
  // their profile phone; the funnel also collects an optional number (the only
  // source for guests), used as a fallback when the profile has none.
  const inputPhone = input.customerPhone?.trim() || null;
  let customerPhone: string | null = inputPhone;
  if (customerId) {
    const { data: prof } = await createAdminClient()
      .from("profiles")
      .select("phone")
      .eq("id", customerId)
      .maybeSingle();
    customerPhone = prof?.phone ?? inputPhone;
  }

  // Account credit (and the 'free' mode it can unlock) only applies to signed-in
  // customers. Defensively collapse anything else to the plain pre-auth path a
  // guest takes.
  const mode: PaymentMode = customerId ? (input.paymentMode ?? "preauth") : "preauth";
  const passedCredit = customerId ? Math.max(0, Math.round(input.creditAppliedPence ?? 0)) : 0;

  // The saved card (Task 88), proved against Stripe before anything is
  // written: the id arrives in the request body, so it must be ours, this
  // customer's and confirmed. Nothing is held yet, so a refusal here strands
  // no money.
  const setupIntentId =
    input.stripeSetupIntentId ?? (input.stripePaymentIntentId?.startsWith("seti_") ? input.stripePaymentIntentId : undefined);
  let savedCard: { setupIntentId: string; stripeCustomerId: string; paymentMethodId: string } | null = null;
  if (mode !== "free") {
    if (!setupIntentId || !customerId) {
      return { ok: false, error: "Please go back and enter your card details again." };
    }
    const proved = await proveSavedCard(setupIntentId, customerId);
    if (!proved.ok) return proved;
    savedCard = proved.card;
  }

  // Recompute the canonical price server-side — never trust a client-supplied
  // total. The same (reg, repair nodes) inputs — or the same follow-on quote —
  // produced the prepare amount moments earlier. The full breakdown is
  // snapshotted onto the row so later pricing changes never apply retroactively.
  const resolved = await resolveBookingQuote(input, customerId);
  if (!resolved.ok) return resolved;
  const { quote, followOn, custom } = resolved;
  const price = quote.breakdown;
  // A return visit is for the car and the mechanic the quote was raised on; a
  // custom quote (Task 75) for the car it was priced for, offered to everyone.
  const vehicleReg = followOn ? followOn.origin.vehicle_reg : custom ? custom.vehicle_reg : input.vehicleReg;
  const vehicleMake = followOn
    ? (followOn.origin.vehicle_make ?? input.vehicleMake)
    : custom
      ? (custom.vehicle_make ?? input.vehicleMake)
      : input.vehicleMake;
  const vehicleModel = followOn
    ? (followOn.origin.vehicle_model ?? input.vehicleModel ?? null)
    : custom
      ? (custom.vehicle_model ?? input.vehicleModel ?? null)
      : (input.vehicleModel ?? null);
  // Task 90: a customer may only ask for a mechanic who has finished a job for
  // them. Anything else is dropped (not refused): the booking goes to everyone,
  // exactly as if nobody had been chosen. A follow-on goes to the mechanic who
  // quoted it, as before.
  const askedFor = !followOn && !custom && customerId ? (input.preferredMechanicId ?? null) : null;
  const preferredMechanicId = followOn
    ? followOn.origin.mechanic_id
    : askedFor && (await isPreviousMechanic(createAdminClient(), customerId!, askedFor))
      ? askedFor
      : null;
  // The mechanic reads what was quoted with the customer's own instructions.
  const specialInstructions =
    [input.specialInstructions?.trim(), custom?.details ? `Quoted work: ${custom.details}` : null]
      .filter(Boolean)
      .join("\n\n") || null;

  // The discount code (Task 35), re-validated and CLAIMED before anything is
  // written: a code that ran out while the customer was at the card step must
  // refuse with nothing written and the hold still theirs, which is what
  // `promo_unavailable` tells the client to recover from.
  const promoResolution = await resolvePromoCode(createAdminClient(), input.promoCode, {
    customerId,
    totalPence: price.totalPence,
  });
  if (!promoResolution.ok) return { ok: false, code: "promo_unavailable", error: promoResolution.error };
  let discountPence = 0;
  let promoClaim: { redemptionId: string; code: string } | null = null;
  if (promoResolution.promo && customerId) {
    const claim = await claimPromoForBooking(
      createAdminClient(),
      promoResolution.promo,
      customerId,
      setupIntentId ?? null,
    );
    if (!claim.ok) return { ok: false, code: "promo_unavailable", error: claim.error };
    discountPence = Math.min(claim.discountPence, price.totalPence);
    promoClaim = { redemptionId: claim.redemptionId, code: promoResolution.promo.code.code };
  }

  // BMT's commission and the mechanic's share, on what the customer actually
  // pays: the total less the discount and the given account credit.
  const splitAfter = (creditPence: number) => {
    const s = reduceSplit(
      { platformFeePence: price.platformFeePence, mechanicPayoutPence: price.mechanicPayoutPence },
      price.totalPence,
      discountPence + creditPence,
      price.commissionRate,
    );
    return { platform_fee_pence: s.platformFeePence, mechanic_payout_pence: s.mechanicPayoutPence };
  };

  // The summary ("Renew the alternator + 2 more jobs") — what every one-line
  // reader shows. The individual lines go to booking_repairs below.
  const repairDescription = quote.description;
  const multiJob = quote.lines.length > 1;

  // Write the booking through the service-role client (the codebase convention —
  // see 0023: "all writes go through the service-role client in the server").
  // Safe here: the price is recomputed server-side above and customer_id is the
  // verified caller, never a value from the request — nothing is client-trusted.
  // This also makes the insert independent of any RLS-policy drift on the live
  // `bookings` table (the anon client was throwing "new row violates row-level
  // security policy").
  const db = createAdminClient();
  const { data, error } = await db
    .from("bookings")
    .insert({
      customer_id: customerId,
      // The first line as the customer chose it — a HaynesPro job id, or
      // "p:<uuid>" for a product (Task 31), or "q:<uuid>" for a line of a
      // follow-on quote that has no HaynesPro job behind it (Task 34).
      repair_node_id: quote.lines[0].nodeId,
      repair_description: repairDescription,
      // Task 87 (migration 0093): only when answered, so nothing changes until then.
      ...bookingEquipmentColumns(quote.equipment),
      // Only named on a multi-job booking: the column arrives with migration
      // 0055, and a single-job insert must keep working before it is applied.
      ...(multiJob ? { combine_source: quote.combineSource } : {}),
      vehicle_reg: vehicleReg,
      vehicle_make: vehicleMake,
      vehicle_model: vehicleModel,
      // Booked from a follow-on quote (Task 34): only named when so — the
      // column arrives with 0062.
      ...(followOn ? { source_quote_id: followOn.source.id } : {}),
      // Booked from a custom quote (Task 75): only named when so — the column
      // arrives with 0089.
      ...(custom ? { source_custom_quote_id: custom.id } : {}),
      scheduled_at: scheduledAt,
      slot_window: input.slotWindow ?? null,
      // Only named when set: the column arrives with migration 0057, and an
      // ordinary insert must keep working before it is applied.
      ...(candidateDays ? { candidate_days: candidateDays } : {}),
      // Engine oil on a servicing product (Task 31). Only named when there is
      // an oil line: the columns arrive with 0060, and a booking without one
      // must keep working before it is applied. The money is in
      // parts_price_pence below.
      ...(quote.oil
        ? {
            engine_oil_litres: quote.oil.litres,
            engine_oil_price_per_litre_pence: quote.oil.pencePerLitre,
            engine_oil_source: quote.oil.source,
          }
        : {}),
      // The discount code's saving (Task 35). Only named when there is one:
      // the columns arrive with 0063, and a booking without a code must keep
      // working before it is applied.
      ...(promoClaim ? { discount_pence: discountPence, promo_code: promoClaim.code } : {}),
      status: "sourcing_mechanic",
      total_pence: price.totalPence,
      area_id: price.areaId,
      base_price_pence: price.basePence,
      service_duration_hours: price.durationHours,
      duration_source: price.durationSource ?? null,
      vehicle_raw_duration_hours: price.vehicleRawDurationHours ?? null,
      hourly_rate_pence: price.hourlyRatePence,
      parts_price_pence: price.partsPence,
      commission_rate: price.commissionRate,
      // Commission is on what the customer pays, after the discount and
      // credit (Brad, 2026-12-02), so both come off the split here.
      ...splitAfter(passedCredit),
      // Task 88: no hold yet. The card is saved; the hold is placed on the
      // accepting mechanic's account (stripe_payment_intent_id is set then).
      stripe_payment_intent_id: null,
      ...(savedCard
        ? {
            stripe_setup_intent_id: savedCard.setupIntentId,
            stripe_customer_id: savedCard.stripeCustomerId,
            stripe_payment_method_id: savedCard.paymentMethodId,
          }
        : {}),
      customer_email: input.customerEmail,
      customer_name: input.customerName,
      customer_phone: customerPhone,
      address_line_1: input.addressLine1,
      address_line_2: input.addressLine2 ?? null,
      parking_type: input.parkingType,
      special_instructions: specialInstructions,
      postcode: input.postcode,
      preferred_mechanic_id: preferredMechanicId,
      payment_mode: mode === "free" ? "free" : "deferred",
    })
    .select("id, job_number")
    .single();

  if (error || !data) {
    return { ok: false, error: error?.message ?? "Failed to create booking" };
  }

  // The job lines of a multi-job booking (Task 24). Written right after the
  // booking and before anything references it (credit, events, dispatch all
  // come later), so a failure here can simply take the booking row with it
  // and report the same "please try again" the customer would get from any
  // other insert failure. Single-job bookings write no lines.
  if (multiJob) {
    // Every row names the same columns — see bookingRepairRows for why.
    const { error: linesError } = await db.from("booking_repairs").insert(bookingRepairRows(data.id, quote.lines));
    if (linesError) {
      console.error("[booking] repair lines insert failed; booking rolled back", data.id, linesError);
      await db.from("bookings").delete().eq("id", data.id);
      return {
        ok: false,
        error: "We couldn't save the jobs on this booking. Please try again.",
      };
    }
  }

  // The supplier parts priced into the booking (Task 43): the exact part the
  // mechanic buys, and what a dispute can check the price against. Written
  // before anything references the booking, so a failure takes the booking
  // row with it, as the job lines do. There are none until migration 0070.
  if (quote.parts.length > 0) {
    const { error: partsError } = await insertCatalogueBookingParts(db, catalogueBookingPartRows(data.id, quote.parts));
    if (partsError) {
      console.error("[booking] catalogue parts insert failed; booking rolled back", data.id, partsError);
      await db.from("booking_repairs").delete().eq("booking_id", data.id);
      await db.from("bookings").delete().eq("id", data.id);
      return {
        ok: false,
        error: "We couldn't save the parts on this booking. Please try again.",
      };
    }
  }

  // The vehicle goes in the customer's garage if it isn't there yet (Task 50).
  // Never fails the booking.
  if (customerId) {
    await recordBookedVehicle(db, customerId, {
      registration: vehicleReg,
      make: vehicleMake,
      model: vehicleModel,
    });
    // Their air-con / stop-start answer, so they're asked once per car (Task 87).
    await rememberCarEquipment(db, customerId, vehicleReg, quote.equipment);
  }

  // A return visit booked from a follow-on quote (Task 34): the quote's parts
  // become the booking's parts (self-sourced — the mechanic supplies them; the
  // first rows this table has had since Task 17), the quote is marked booked,
  // and the original job's timeline records it.
  if (followOn) {
    const parts = followOn.source.lines.filter((l) => l.kind === "part");
    if (parts.length) {
      const { error: partsError } = await db.from("booking_parts").insert(
        parts.map((p) => ({
          booking_id: data.id,
          part_id: p.partId,
          part_name: p.description,
          quantity: p.quantity,
          unit_price_pence: p.unitPence,
          total_pence: p.linePence,
          sourcing: "self",
          status: "pending",
        })),
      );
      if (partsError) console.error("[booking] follow-on parts insert failed", data.id, partsError);
    }
    const now = new Date().toISOString();
    await db
      .from("job_quotes")
      .update({ status: "approved", responded_at: followOn.source.respondedAt ?? now, follow_on_booking_id: data.id, updated_at: now })
      .eq("id", followOn.source.id);
    await db.from("booking_events").insert({
      booking_id: followOn.origin.id,
      event_type: "quote_approved",
      actor_id: customerId,
      actor_role: "customer",
      reason: "Return visit booked from the quote",
      payload: { quote_id: followOn.source.id, follow_on_booking_id: data.id, amount_pence: followOn.source.totalPence },
    });
  }

  // A custom quote (Task 75) is booked: closed, tied to this account, and the
  // new job's timeline says where its price came from.
  if (custom && customerId) await markCustomQuoteBooked(db, custom, data.id, customerId);

  // Tie the claimed discount to the booking that used it.
  if (promoClaim) await attachPromoRedemption(createAdminClient(), promoClaim.redemptionId, data.id);

  // Redeem the customer's account credit against this booking (service-role —
  // customer_credits has no browser write policy). Clamp to what the charge was
  // actually reduced by so the ledger can't diverge from what Stripe took, and
  // record the redeemed amount on the booking.
  if (customerId && passedCredit > 0) {
    const admin = createAdminClient();
    const redeemed = await redeemCreditForBooking(admin, customerId, data.id, passedCredit);
    if (redeemed > 0 || redeemed !== passedCredit) {
      await admin
        .from("bookings")
        .update({
          ...(redeemed > 0 ? { credit_applied_pence: redeemed } : {}),
          // The split assumed `passedCredit`; settle it on what was redeemed.
          ...(redeemed !== passedCredit ? splitAfter(redeemed) : {}),
        })
        .eq("id", data.id);
    }
  }

  // Record the final funnel step (server-side so it's never lost to navigation).
  void trackEvent(FUNNEL_EVENTS.bookingConfirmed, {
    bookingId: data.id,
    repairNodeId: quote.lines[0].nodeId,
    repairNodeIds: quote.nodeIds,
    itemIds: quote.itemIds,
    repairCount: quote.nodeIds.length,
    combineSource: quote.combineSource,
    totalPence: price.totalPence,
  });

  // Broadcast the job to every eligible online mechanic (first-to-accept wins).
  try {
    await dispatchBooking(data.id);
  } catch (err) {
    console.error("Dispatch failed for booking", data.id, err);
  }

  // Fire and forget — don't block the redirect on email.
  const chargedPence = Math.max(0, price.totalPence - discountPence - passedCredit);
  const reductions = [
    discountPence > 0 ? `${formatPrice(discountPence)} discount` : null,
    passedCredit > 0 ? `${formatPrice(passedCredit)} credit` : null,
  ].filter(Boolean);
  const payLine =
    mode === "free"
      ? `Covered in full (${formatPrice(price.totalPence)}${reductions.length ? `: ${reductions.join(" and ")}` : ""}). Nothing to pay.`
      : `Amount to authorise when your mechanic accepts${reductions.length ? ` (after ${reductions.join(" and ")})` : ""}: ${formatPrice(chargedPence)}`;
  // UK time explicitly — this runs on a UTC server, and "6pm" in BST is 17:00Z.
  const whenLabel = candidateDays
    ? `Any of ${formatCandidateDays(candidateDays)} · All day (your mechanic will confirm the day)`
    : `${new Date(scheduledAt).toLocaleDateString("en-GB", {
        weekday: "long",
        day: "numeric",
        month: "long",
        timeZone: BOOKING_TIME_ZONE,
      })}${
        input.slotWindow
          ? ` · ${input.slotWindow}`
          : `, ${new Date(scheduledAt).toLocaleTimeString("en-GB", {
              hour: "numeric",
              minute: "2-digit",
              timeZone: BOOKING_TIME_ZONE,
            })}`
      }`;
  const vehicleLabel = `${vehicleReg ? `${vehicleReg}, ` : ""}${vehicleMake}${
    vehicleModel ? ` ${vehicleModel}` : ""
  }`;
  renderTemplateEmail("booking_confirmed", {
    name: input.customerName,
    ref: formatJobNumber(data.job_number),
    service: repairDescription,
    // Every job on a multi-job booking, "|"-packed for the repair_list block
    // (emails/custom-renderers.ts). Empty — and the block renders nothing —
    // for one job. "|" is the pack delimiter, so it can't appear in a name.
    repairs: multiJob
      ? quote.items
          .map((item) => {
            const jobs = quote.lines.filter((l) => l.itemId === item.id).map((l) => l.description);
            return item.label ? `${item.label} (${jobs.join(", ")})` : jobs.join(", ");
          })
          .map((s) => s.replace(/\|/g, "/"))
          .join("|")
      : "",
    vehicle: vehicleLabel,
    when: whenLabel,
    pay_line: payLine,
    // Task 74: the info sheet of any product booked that has one (a DPF clean).
    info_sheets: JSON.stringify(
      quote.products
        .filter((p) => p.infoSheet)
        .map((p) => ({ name: p.name, blocks: parseInfoSheet(p.infoSheet) })),
    ),
  })
    .then(({ subject, html }) => sendEmail({ to: input.customerEmail, subject, html }))
    .catch(console.error);

  if (customerPhone) {
    const body = await renderSmsTemplate("booking_received", {
      ref: formatJobNumber(data.job_number),
    });
    sendSms({ to: customerPhone, body }).catch(() => {});
  }

  return { ok: true, bookingId: data.id };
}

export interface PrepareCheckoutInput {
  postcode: string;
  /** Booking vehicle reg — the hold must match the amount createBooking
   *  re-quotes from the same (reg, nodes) moments later. */
  vehicleReg: string;
  /** HaynesPro repair node id — the pre-Task-24 single-job field. */
  repairNodeId?: string;
  /** Every repair in the booking (Task 24); wins over `repairNodeId` when non-empty. */
  repairNodeIds?: string[];
  /** A follow-on quote (Task 34) — priced from the quote instead of the catalogue. Signed-in only. */
  quoteId?: string;
  /** A discount code the customer typed (Task 35). Validated server-side. Signed-in only. */
  promoCode?: string;
  /** ADDITIVE (Task 87). As CreateBookingInput.carEquipment: the hold must match the booking. */
  carEquipment?: CarEquipment;
}

export type PrepareCheckoutResult =
  | {
      ok: true;
      mode: "preauth";
      /**
       * ADDITIVE (Task 88): "setup". `clientSecret` is a SetupIntent's: the card
       * form SAVES the card (PaymentSheet setup mode, confirmSetup on the web)
       * and nothing is held until a mechanic accepts. Always "setup" now.
       */
      intentType: "setup";
      clientSecret: string;
      totalPence: number;
      creditAppliedPence: number;
      chargePence: number;
      /** ADDITIVE (Task 35): the promo-code discount inside `chargePence`. */
      discountPence: number;
      /** The code as stored, when one applied. */
      promoCode: string | null;
      /** ADDITIVE (Task 43): the supplier parts inside `totalPence`, as POST /quote returns them. */
      parts: CustomerPartLine[];
      /**
       * ADDITIVE (Task 53): set only when the customer has a saved card. The hold
       * is made against this Stripe Customer, and the session lets the card form
       * (the website's PaymentElement, the app's PaymentSheet) offer those cards.
       * Both null otherwise, and the session alone may be null if Stripe
       * couldn't make one.
       */
      customerId: string | null;
      customerSessionClientSecret: string | null;
    }
  | {
      ok: true;
      mode: "free";
      totalPence: number;
      creditAppliedPence: number;
      chargePence: 0;
      discountPence: number;
      promoCode: string | null;
      parts: CustomerPartLine[];
    }
  | { ok: false; error: string };

/**
 * Price the booking, apply any account credit, and set up payment (Stage 3).
 * Server-authoritative — the client never sets the amount, the credit, or the mode.
 *
 * `customerId` is the authenticated caller (null for a guest), resolved by the
 * caller of this function — see the note at the top of this file.
 *
 * The pre-authorisation hold is ALWAYS taken at booking (owner decision
 * 2026-06-05) — trusted/loyalty status never skips it:
 *   • 'preauth' (default) → a manual-capture PaymentIntent for (total − credit)
 *     is held now and captured on completion. Guests have no credit, so this is
 *     the unchanged guest path.
 *   • 'free' → the only no-card case: account credit covers the whole total, so
 *     there is genuinely nothing to authorise.
 */
export async function prepareCheckoutFor(
  input: PrepareCheckoutInput,
  customerId: string | null,
  /** Which card form will confirm the hold, for the saved-cards session (Task 53). */
  options: { surface?: CardSurface } = {},
): Promise<PrepareCheckoutResult> {
  const resolved = await resolveBookingQuote(input, customerId);
  if (!resolved.ok) return resolved;
  const { quote } = resolved;
  const ids = quote.itemIds;
  // The combined total — one hold for the whole visit.
  const totalPence = quote.breakdown.totalPence;
  // What's in it besides labour, so Confirm can list the parts without a second call.
  const parts = customerPartLines(quote.parts);

  // A discount code, then account credit on what's left (Task 35). Both
  // reduce the amount held; the commission is on what's left (2026-12-02).
  const admin = createAdminClient();
  const resolvedPromo = await resolvePromoCode(admin, input.promoCode, { customerId, totalPence });
  if (!resolvedPromo.ok) return resolvedPromo;
  const promo = resolvedPromo.promo;

  const { discountPence, creditPence: creditApplied, chargePence } = chargeAfterDiscounts(
    totalPence,
    promo?.discountPence ?? 0,
    customerId ? await availableCreditPence(admin, customerId) : 0,
  );

  // Fully covered by the discount and credit → nothing to authorise, no card.
  // The redemption is taken at booking time, where there is a booking to tie
  // it to (there is no PaymentIntent to reserve against here).
  if (chargePence === 0) {
    return {
      ok: true,
      mode: "free",
      totalPence,
      creditAppliedPence: creditApplied,
      chargePence: 0,
      discountPence,
      promoCode: promo?.code.code ?? null,
      parts,
    };
  }

  // Lazy Stripe import — friendly error if keys aren't configured.
  let stripe;
  try {
    stripe = (await import("@/lib/stripe/server")).stripe;
  } catch {
    return { ok: false, error: "Payments aren't configured. Please try again shortly." };
  }

  // Task 88: the mechanic is the seller, so nothing is held at booking. The
  // card is checked and SAVED on the platform (a SetupIntent, off-session
  // usage); the hold is placed on the accepting mechanic's own Stripe account
  // with that card (lib/payments/booking-hold.ts). A bank that wants 3-D
  // Secure asks for it here, while the customer is present, which is what
  // lets the later hold go through without them.
  //
  // Every booking is made by an account (guest checkout was retired
  // 2026-07-29), and the saved card needs a Customer to live on.
  if (!customerId) return { ok: false, error: "Please sign in to book." };
  const { data: owner } = await admin.auth.admin.getUserById(customerId);
  const { data: profileRow } = await admin.from("profiles").select("full_name").eq("id", customerId).maybeSingle();
  const saved = await checkoutCustomerEnsured(
    { userId: customerId, email: owner?.user?.email ?? null, name: (profileRow?.full_name as string | null) ?? null },
    options.surface ?? "mobile",
  );
  if (!saved) return { ok: false, error: "We couldn't set up the payment just now. Please try again in a moment." };

  try {
    const intent = await stripe.setupIntents.create({
      customer: saved.customerId,
      usage: "off_session",
      // Card only, for the same reason the hold is: nothing redirect-only on
      // a payment taken days later.
      payment_method_types: ["card"],
      description: `Book My Tech: card for ${ids.length > 1 ? `${ids.length} repairs` : "a repair"} (held when a mechanic accepts)`,
      // Whose card this is, proved again by createBooking and by
      // lib/stripe/release-hold.ts before either acts on an id the client sent.
      metadata: { customer_id: customerId, charge_pence: String(chargePence) },
    });
    if (!intent.client_secret) return { ok: false, error: "Couldn't start the payment. Please try again." };

    // Hold the code's redemption against this intent, so the last one can't be
    // handed to someone else while this customer is at the card step.
    if (promo) {
      const reserved = await reservePromo(admin, promo, customerId, intent.id);
      if (!reserved.ok) {
        await stripe.setupIntents.cancel(intent.id).catch(() => {});
        return reserved;
      }
    }

    return {
      ok: true,
      mode: "preauth",
      intentType: "setup",
      clientSecret: intent.client_secret,
      totalPence,
      creditAppliedPence: creditApplied,
      chargePence,
      discountPence,
      promoCode: promo?.code.code ?? null,
      parts,
      customerId: saved.customerId,
      customerSessionClientSecret: saved.customerSessionClientSecret,
    };
  } catch (err) {
    // NOT err.message. This is returned at HTTP 200 and both clients show
    // `error` to the customer VERBATIM (see lib/mobile/respond.ts), so a thrown
    // Stripe or SDK error would put "No such customer: cus_…" or "Invalid API
    // Key provided" in front of them. Every other refusal in this function is
    // customer prose; this one was the exception. The detail goes to the log,
    // where it is useful, instead.
    console.error("[checkout] prepare threw", err);
    return {
      ok: false,
      error: "We couldn't set up the payment just now. Please try again in a moment.",
    };
  }
}

/**
 * A SetupIntent from checkout, proved before a booking is written against it:
 * ours (it retrieves), this customer's (metadata stamped at prepare), and
 * confirmed with a card on their Stripe Customer.
 */
async function proveSavedCard(
  setupIntentId: string,
  customerId: string,
): Promise<
  | { ok: true; card: { setupIntentId: string; stripeCustomerId: string; paymentMethodId: string } }
  | { ok: false; error: string }
> {
  const NOT_SAVED = "We couldn't confirm your card. Please go back and enter it again.";
  if (!/^seti_[A-Za-z0-9_]{4,}$/.test(setupIntentId)) return { ok: false, error: NOT_SAVED };
  let stripe;
  try {
    stripe = (await import("@/lib/stripe/server")).stripe;
  } catch {
    return { ok: false, error: "Payments aren't configured. Please try again shortly." };
  }
  try {
    const intent = await stripe.setupIntents.retrieve(setupIntentId);
    const pm = typeof intent.payment_method === "string" ? intent.payment_method : (intent.payment_method?.id ?? null);
    const customer = typeof intent.customer === "string" ? intent.customer : (intent.customer?.id ?? null);
    if (intent.metadata?.customer_id !== customerId || !pm || !customer) return { ok: false, error: NOT_SAVED };
    if (intent.status !== "succeeded") return { ok: false, error: "Your card hasn't been confirmed yet. Please try again." };
    return { ok: true, card: { setupIntentId, stripeCustomerId: customer, paymentMethodId: pm } };
  } catch {
    return { ok: false, error: NOT_SAVED };
  }
}
