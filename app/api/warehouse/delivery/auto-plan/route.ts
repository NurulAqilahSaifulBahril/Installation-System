import { NextResponse } from "next/server";
import { AuthError } from "@/lib/auth";
import { writeAuditLog } from "@/lib/audit";
import { malaysiaToday } from "@/lib/dates";
import { planProposedDelivery, type AutoPlanRun } from "@/lib/delivery-auto-plan";
import { setCached } from "@/lib/ops-state-cache";
import { readOpsState, writeOpsState } from "@/lib/ops-store";
import type { ScheduleDraft } from "@/lib/schedule-suggest";
import { requireAdmin } from "@/lib/warehouse-auth";
import { warehouseJobs } from "@/lib/warehouse-jobs";

export const dynamic = "force-dynamic";

// Propose Delivery's automatic planning, run from Inventory Management the same way an admin's
// open Scheduling dashboard runs it (lib/delivery-auto-plan.ts): next week's Propose to Install
// customers are put on proposed runs, and runs whose delivery week has passed move to Arranged Delivery.
// Nothing is written when there is nothing to do.
export async function POST(request: Request) {
  let user;
  try {
    user = await requireAdmin();
  } catch (error) {
    const status = error instanceof AuthError ? error.status : 401;
    const message = error instanceof AuthError ? error.message : "Not signed in.";
    return NextResponse.json({ error: message }, { status });
  }
  try {
    const [jobs, { state }] = await Promise.all([warehouseJobs(request.url), readOpsState()]);
    const raw = state as Record<string, unknown>;
    const list = <T,>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);
    const frozen = new Set(list<string>(raw.frozenJobIds));
    const draft = (raw.scheduleDraft ?? {}) as Partial<ScheduleDraft>;
    const plan = planProposedDelivery({
      todayIso: malaysiaToday(),
      proposedRuns: list<AutoPlanRun>(raw.proposedDeliveryRuns),
      deliveryRuns: list<AutoPlanRun>(raw.deliveryRuns),
      groups: list<{ jobIds?: string[]; installationDate?: string }>(raw.groups).map((group) => ({
        jobIds: group.jobIds ?? [],
        installationDate: group.installationDate ?? "",
      })),
      scheduleDraft: { placements: draft.placements ?? [], removals: draft.removals ?? [] },
      jobs: jobs.filter((job) => !frozen.has(job.id)),
      warehouses: list<{ name?: string; address?: string }>(raw.warehouses).map((w) => ({
        name: w.name ?? "",
        address: w.address ?? "",
      })),
      dismissed: list<string>(raw.deletedDeliveryStops),
    });
    if (!plan.changed) return NextResponse.json({ changed: false });

    const patch: Record<string, unknown> = { proposedDeliveryRuns: plan.proposed };
    if (plan.arranged) patch.deliveryRuns = plan.arranged;
    const next = await writeOpsState(patch);
    setCached({ exists: true, state: next });
    await writeAuditLog({
      user: { ...user, role: "admin", isActive: true },
      action: "delivery_auto_planned",
      entityType: "delivery_run",
      entityId: "propose",
      summary: "Planned Propose Delivery from Propose to Install (Inventory Management)",
      details: { proposed: plan.proposed.length, movedToArranged: Boolean(plan.arranged) },
    });
    return NextResponse.json({ changed: true });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not plan Propose Delivery." },
      { status: 503 },
    );
  }
}
