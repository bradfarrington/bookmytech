import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { decrypt } from "@/lib/crypto/encrypt";
import { runAutoScreen } from "@/lib/auto-screen/checks";
import { outstandingDocTypes } from "@/lib/mechanics/grace";
import { DOC_DEFS, MECHANIC_DOC_LABEL } from "@/lib/onboarding/docs";
import { Overline } from "@/components/ui/overline";
import { ApprovalsQueue, type QueueItem } from "./_components/queue";
import { ApplicationDetail, type DecisionEntry } from "./_components/detail";
import type { GraceState, SuspensionState } from "./_components/detail-actions";

export const dynamic = "force-dynamic";

const STATUS_FILTERS = [
  "submitted",
  "under_review",
  "needs_info",
  "approved_with_grace",
  "approved",
  "rejected",
] as const;
type StatusFilter = (typeof STATUS_FILTERS)[number];

function safeDecrypt(blob: string | null): string | null {
  if (!blob) return null;
  try {
    return decrypt(blob);
  } catch {
    return null;
  }
}

export default async function AdminApprovalsPage({
  searchParams,
}: {
  searchParams: Promise<{ id?: string; status?: string }>;
}) {
  const { id, status } = await searchParams;
  const activeFilter: StatusFilter | "all" =
    status && (STATUS_FILTERS as readonly string[]).includes(status)
      ? (status as StatusFilter)
      : "all";

  const supabase = await createClient();

  // Queue — oldest first so the longest-waiting applicant surfaces top.
  let listQuery = supabase
    .from("mechanic_applications")
    .select("id, full_name, postcode, status, submitted_at")
    .order("submitted_at", { ascending: true });
  if (activeFilter !== "all") listQuery = listQuery.eq("status", activeFilter);
  const { data: listRaw } = await listQuery;
  const queue: QueueItem[] = (listRaw ?? []).map((a) => ({
    id: a.id,
    fullName: a.full_name,
    postcode: a.postcode,
    status: a.status,
    submittedAt: a.submitted_at,
  }));

  // Detail — full record for the selected application.
  let detail = null;
  if (id) {
    const { data: app } = await supabase
      .from("mechanic_applications")
      .select("*")
      .eq("id", id)
      .single();

    if (app) {
      const sortCode = safeDecrypt(app.bank_sort_code_encrypted);
      const accountNumber = safeDecrypt(app.bank_account_number_encrypted);

      // Storage object sizes for the < 5 MB insurance auto-screen rule.
      const sizes: Record<string, number> = {};
      const adminClient = createAdminClient();
      const { data: objects } = await adminClient.storage
        .from("mechanic-docs")
        .list(`applications/${app.id}`);
      for (const obj of objects ?? []) {
        const size = (obj.metadata as { size?: number } | null)?.size;
        if (typeof size === "number") sizes[`applications/${app.id}/${obj.name}`] = size;
      }

      const items = runAutoScreen({
        doc_photo_id: app.doc_photo_id,
        doc_public_liability_insurance: app.doc_public_liability_insurance,
        doc_trade_insurance: app.doc_trade_insurance,
        doc_qualification: app.doc_qualification,
        doc_vat: app.doc_vat,
        vat_registered: app.vat_registered,
        bankSortCode: sortCode,
        bankAccountNumber: accountNumber,
        reference_1_email: app.reference_1_email,
        reference_1_phone: app.reference_1_phone,
        reference_2_email: app.reference_2_email,
        reference_2_phone: app.reference_2_phone,
        sizes,
      });

      const mechanicId = app.approved_mechanic_id as string | null;

      // On grace: what's still missing, so the admin sees it before fully approving.
      let grace: GraceState | null = null;
      if (app.status === "approved_with_grace") {
        grace = {
          missing: mechanicId
            ? (await outstandingDocTypes(adminClient, mechanicId, app.vat_registered)).map(
                (t) => MECHANIC_DOC_LABEL[t],
              )
            : // Approved before 0029 linked applications to mechanics: all we can
              // check is what came with the application.
              DOC_DEFS.filter((d) => !app[d.column] && (!d.conditional || app.vat_registered)).map(
                (d) => d.label,
              ),
        };
      }

      // Shown on grace AND once approved, so a suspension can be lifted either way round.
      let suspension: SuspensionState | null = null;
      if (mechanicId) {
        const { data: mech } = await adminClient
          .from("mechanics")
          .select("is_suspended")
          .eq("id", mechanicId)
          .maybeSingle();
        if (mech?.is_suspended) {
          const { data: latest } = await adminClient
            .from("mechanic_suspensions")
            .select("reason")
            .eq("mechanic_id", mechanicId)
            .is("lifted_at", null)
            .order("suspended_at", { ascending: false })
            .limit(1)
            .maybeSingle();
          suspension = { mechanicId, reason: latest?.reason ?? null };
        }
      }

      // Who decided what: the first decision and, after grace, the full approval.
      const adminIds = [app.reviewed_by, app.fully_approved_by].filter(Boolean) as string[];
      const { data: admins } = adminIds.length
        ? await adminClient.from("profiles").select("id, full_name").in("id", adminIds)
        : { data: [] };
      const nameOf = (adminId: string | null) =>
        admins?.find((a) => a.id === adminId)?.full_name || "an admin";
      const history: DecisionEntry[] = [];
      if (app.reviewed_at && ["approved", "approved_with_grace"].includes(app.status)) {
        history.push({
          label: app.grace_period_ends_at ? "Approved with 28-day grace" : "Approved",
          by: nameOf(app.reviewed_by),
          at: app.reviewed_at,
        });
        if (app.fully_approved_at) {
          history.push({
            label: "Fully approved",
            by: nameOf(app.fully_approved_by),
            at: app.fully_approved_at,
          });
        } else if (app.status === "approved" && app.grace_period_ends_at && app.grace_enforced_at) {
          history.push({
            label: "Fully approved",
            by: "the system, once all documents were on file",
            at: app.grace_enforced_at,
          });
        }
      }

      detail = { app, items, bank: { sortCode, accountNumber }, grace, suspension, history };
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <Overline>Network</Overline>
        <h1 className="text-2xl font-extrabold text-text-primary">Mechanic approvals</h1>
        <p className="mt-1 text-sm text-text-secondary">
          Review applications, verify documents, and approve or reject mechanics.
        </p>
      </div>

      <div className="grid gap-6 lg:grid-cols-[360px_1fr]">
        <ApprovalsQueue
          items={queue}
          activeFilter={activeFilter}
          selectedId={id ?? null}
        />
        {detail ? (
          <ApplicationDetail
            app={detail.app}
            items={detail.items}
            bank={detail.bank}
            grace={detail.grace}
            suspension={detail.suspension}
            history={detail.history}
          />
        ) : (
          <div className="flex min-h-[400px] items-center justify-center rounded-2xl border border-dashed border-border bg-surface-card p-8 text-center text-sm text-text-muted">
            {queue.length === 0
              ? "No applications match this filter."
              : "Select an application from the queue to review it."}
          </div>
        )}
      </div>
    </div>
  );
}
