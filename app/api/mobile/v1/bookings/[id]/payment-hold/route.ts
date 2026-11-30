import { approveBookingHoldFor } from "@/lib/payments/booking-hold";
import { isUuid, mobileActionCaller } from "@/lib/mobile/customer-actions";
import { apiError, apiOk, readJsonBody } from "@/lib/mobile/respond";

// POST /api/mobile/v1/bookings/:id/payment-hold — the customer approves the
// card hold on their booking (Task 88). AUTHENTICATED. NEW, additive.
//
// Since Task 88 the hold is placed when a mechanic accepts, on THAT
// mechanic's Stripe account, with the card saved at checkout. When the bank
// wanted the customer to approve it, or declined it, the booking's
// `payment_hold_status` is `needs_customer` / `failed`, and the app shows a
// "Confirm your payment" banner that calls this.
//
// Body: { paymentMethodId? }  — another of the customer's saved cards (pm_…).
// 200:  { ok: true, status: "held" }
//     | { ok: true, status: "authenticate", clientSecret, paymentIntentId, stripeAccountId }
//         → run handleNextAction(clientSecret) with the Stripe SDK set to
//           `stripeAccountId`, then POST …/payment-hold/confirm.
//     | { ok: false, error }  (customer-facing; e.g. the card was declined)
//
// Thin wrapper over approveBookingHoldFor, the same function the website calls.

interface Body {
  paymentMethodId?: unknown;
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  if (!isUuid(id)) return apiError("We couldn't find that booking.", 400);
  const parsed = await readJsonBody<Body>(request);
  if (!parsed.ok) return parsed.response;
  const auth = await mobileActionCaller(request, "action");
  if (!auth.ok) return auth.response;
  const pm = typeof parsed.body.paymentMethodId === "string" ? parsed.body.paymentMethodId : null;
  return apiOk(await approveBookingHoldFor(id, auth.bookingCaller.userId, pm));
}
