"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/auth/require-admin";
import { repushOpenJobs, type RepushResult } from "@/lib/dispatch/dispatch";

// The "Re-send open jobs" button on the admin overview. A server action is a
// public endpoint, and this one pushes every mechanic holding an offer, so the
// role is checked on every call. The work lives in lib/dispatch/dispatch.ts.

export type RepushJobsResult = ({ ok: true } & RepushResult) | { ok: false; error: string };

export async function repushJobs(): Promise<RepushJobsResult> {
  const gate = await requireAdmin();
  if (!gate.ok) return gate;

  try {
    const result = await repushOpenJobs(gate.userId);
    revalidatePath("/admin");
    return { ok: true, ...result };
  } catch (err) {
    console.error("[dispatch] admin re-push failed", err);
    return { ok: false, error: "We couldn't re-send the jobs. Please try again." };
  }
}
