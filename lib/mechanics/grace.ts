import "server-only";
import type { createAdminClient } from "@/lib/supabase/admin";
import type { MechanicDocType } from "@/lib/onboarding/docs";

// What a mechanic approved with 28-day grace still owes us. Shared by the daily
// enforcement cron and the admin approvals screen, so the warning an admin sees
// before fully approving is the same list the cron would suspend over.

export function requiredDocTypes(vatRegistered: boolean): MechanicDocType[] {
  const base: MechanicDocType[] = [
    "id",
    "public_liability_insurance",
    "trade_insurance",
    "qualification",
  ];
  if (vatRegistered) base.push("vat");
  return base;
}

export async function outstandingDocTypes(
  admin: ReturnType<typeof createAdminClient>,
  mechanicId: string,
  vatRegistered: boolean,
): Promise<MechanicDocType[]> {
  // A doc counts as supplied once it's on file — pending admin review still
  // counts, so a mechanic isn't punished for our verification backlog. Rejected
  // or expired docs don't count.
  const { data: docs } = await admin
    .from("mechanic_documents")
    .select("doc_type, status")
    .eq("mechanic_id", mechanicId)
    .in("status", ["verified", "pending_review"]);
  const supplied = new Set((docs ?? []).map((d) => d.doc_type as MechanicDocType));
  return requiredDocTypes(vatRegistered).filter((t) => !supplied.has(t));
}
