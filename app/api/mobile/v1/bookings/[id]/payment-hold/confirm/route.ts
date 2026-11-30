import { confirmBookingHoldFor } from "@/lib/payments/booking-hold";
import { isUuid, mobileActionCaller } from "@/lib/mobile/customer-actions";
import { apiError, apiOk, readJsonBody } from "@/lib/mobile/respond";

// POST /api/mobile/v1/bookings/:id/payment-hold/confirm — after the customer's
// bank check (handleNextAction) finished, prove the hold against Stripe and
// mark it authorised (Task 88). AUTHENTICATED. NEW, additive.
//
// Body: { paymentIntentId }
// 200:  { ok: true } | { ok: false, error }

interface Body {
  paymentIntentId?: unknown;
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  if (!isUuid(id)) return apiError("We couldn't find that booking.", 400);
  const parsed = await readJsonBody<Body>(request);
  if (!parsed.ok) return parsed.response;
  const pi = typeof parsed.body.paymentIntentId === "string" ? parsed.body.paymentIntentId : "";
  if (!/^pi_[A-Za-z0-9_]{4,}$/.test(pi)) return apiError("We couldn't find that payment.", 400);
  const auth = await mobileActionCaller(request, "action");
  if (!auth.ok) return auth.response;
  return apiOk(await confirmBookingHoldFor(id, auth.bookingCaller.userId, pi));
}
