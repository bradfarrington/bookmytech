"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { loadStripe } from "@stripe/stripe-js";
import { CreditCard, Loader2 } from "lucide-react";
import { approveBookingPayment, confirmBookingPayment } from "@/app/actions/customer-bookings";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";

// Task 88: the mechanic accepted, and the hold in their name needs the
// customer: their bank wants to check, or the card was declined. One button
// places it again with the customer present; a bank check runs in the browser
// against the MECHANIC's Stripe account (the hold lives there), then the
// server proves it. The job stays with the mechanic throughout.

export interface ApprovePaymentCard {
  id: string;
  label: string;
}

export function ApprovePaymentCard({
  bookingId,
  mechanicName,
  declined,
  cards,
  defaultCardId,
}: {
  bookingId: string;
  mechanicName: string;
  declined: boolean;
  cards: ApprovePaymentCard[];
  defaultCardId: string | null;
}) {
  const router = useRouter();
  const [card, setCard] = useState<string>(defaultCardId ?? cards[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function approve() {
    setBusy(true);
    setError(null);
    try {
      const result = await approveBookingPayment(bookingId, card || null);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      if (result.status === "authenticate") {
        const key = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY;
        const stripe = key ? await loadStripe(key, { stripeAccount: result.stripeAccountId }) : null;
        if (!stripe) {
          setError("Payments aren't available right now. Please try again shortly.");
          return;
        }
        const { error: actionError } = await stripe.handleNextAction({ clientSecret: result.clientSecret });
        if (actionError) {
          setError(actionError.message ?? "Your bank didn't approve the payment. Please try again.");
          return;
        }
        const confirmed = await confirmBookingPayment(bookingId, result.paymentIntentId);
        if (!confirmed.ok) {
          setError(confirmed.error);
          return;
        }
      }
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-3 rounded-[20px] border border-amber-200 bg-amber-50 p-5">
      <div className="flex items-start gap-2.5">
        <CreditCard size={20} className="mt-0.5 shrink-0 text-amber-700" />
        <div>
          <p className="text-base font-semibold text-amber-900">Please approve your payment</p>
          <p className="mt-1 text-sm text-amber-800">
            {declined
              ? `${mechanicName} has accepted your job, but your card wasn't authorised. Choose a card and try again.`
              : `${mechanicName} has accepted your job. Your bank needs you to approve the pre-authorisation in their name.`}{" "}
            Nothing is taken until the job is done.
          </p>
        </div>
      </div>
      {cards.length > 1 && (
        <Select
          value={card}
          onChange={setCard}
          options={cards.map((c) => ({ value: c.id, label: c.label }))}
          aria-label="Card to use"
        />
      )}
      {error && <p className="rounded-lg bg-red-50 px-4 py-3 text-sm text-danger">{error}</p>}
      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={approve} disabled={busy} iconLeft={busy ? Loader2 : undefined}>
          {busy ? "Checking with your bank…" : "Approve payment"}
        </Button>
        <Link href="/dashboard/settings/payment-methods" className="text-sm font-semibold text-brand-blue hover:underline">
          Add a different card
        </Link>
      </div>
    </div>
  );
}
