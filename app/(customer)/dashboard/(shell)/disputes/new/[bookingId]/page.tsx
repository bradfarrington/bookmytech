import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { ownsBooking } from "@/lib/bookings/ownership";
import { inDisputeWindow, inWarrantyWindow, type DisputeKind } from "@/lib/disputes/constants";
import { DisputeForm } from "@/components/disputes/dispute-form";
import { PageHeader, Screen, Stack } from "@/components/dashboard/ui";

export const dynamic = "force-dynamic";

// Raise a dispute about a completed job (Task 48: inside the dashboard shell,
// mockup 04 "Report a problem"), or with `?kind=warranty` make a claim under
// the 12-month / 12,000-mile warranty (Task 89). The form is the shared
// components/disputes/dispute-form.tsx, which the mechanic side also uses, so
// it keeps its own look.
//
// The windows are the server's own rules (lib/disputes/constants.ts), checked
// here only to send the customer somewhere useful instead of to a form that
// would refuse them.

/** Outside the component so render stays pure. */
function eligible(kind: DisputeKind, status: string | undefined, completedAt: string | null | undefined): boolean {
  if (status !== "completed") return false;
  const now = new Date();
  return kind === "warranty" ? inWarrantyWindow(completedAt, now) : inDisputeWindow(completedAt, now);
}

export default async function NewDisputePage({
  params,
  searchParams,
}: {
  params: Promise<{ bookingId: string }>;
  searchParams: Promise<{ kind?: string | string[] }>;
}) {
  const { bookingId } = await params;
  const kind: DisputeKind = (await searchParams).kind === "warranty" ? "warranty" : "dispute";
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const admin = createAdminClient();

  const { data: booking } = await admin
    .from("bookings")
    .select("id, status, customer_id, customer_email, completed_at, total_pence, repair_description")
    .eq("id", bookingId)
    .single();

  // Must be the customer's own, completed, and inside the window. Ownership
  // is the shared `ownsBooking`, which also matches a guest-era booking on its
  // email — those have no customer_id, and a plain comparison refused them.
  const owns = booking
    ? ownsBooking(booking, { userId: user.id, email: user.email ?? null })
    : false;
  const inWindow = eligible(kind, booking?.status, booking?.completed_at);

  // One of each kind per booking: an existing one means they go to it.
  const { data: existing } = booking
    ? await admin.from("disputes").select("id").eq("booking_id", bookingId).eq("kind", kind).maybeSingle()
    : { data: null };

  const back = `/dashboard/bookings/${bookingId}`;
  if (!booking || !owns) redirect("/dashboard");
  if (existing) redirect(`/dashboard/disputes/${existing.id}`);
  if (!inWindow) redirect(back);

  const svc = booking.repair_description ?? "Your booking";

  return (
    <Screen>
      <PageHeader title={kind === "warranty" ? "Warranty claim" : "Report a problem"} backHref={back} />
      <Stack>
        <div>
          <h2 className="font-display text-2xl font-extrabold leading-[30px] tracking-[-0.6px] text-text-primary">
            {kind === "warranty" ? "What's gone wrong?" : "What went wrong?"}
          </h2>
          <p className="mt-1.5 text-sm leading-5 text-text-secondary">
            {kind === "warranty"
              ? "Eligible parts and labour are covered for 12 months or 12,000 miles, whichever comes first. Tell us what's happened and we'll look into it with your mechanic."
              : "We'll work with you and your mechanic to put it right."}
          </p>
        </div>
        <DisputeForm
          bookingId={bookingId}
          role="customer"
          kind={kind}
          totalPence={booking.total_pence ?? 0}
          serviceName={svc}
          redirectBase="/dashboard/disputes"
          completedAt={booking.completed_at}
        />
      </Stack>
    </Screen>
  );
}
