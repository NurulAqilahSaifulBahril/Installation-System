import { NextResponse } from "next/server";
import { AuthError } from "@/lib/auth";
import { requireAdmin } from "@/lib/warehouse-auth";
import { writeAuditLog } from "@/lib/audit";
import { setCached } from "@/lib/ops-state-cache";
import { readOpsState, writeOpsState } from "@/lib/ops-store";

export const dynamic = "force-dynamic";

type Warehouse = { id: string; name: string; city: string; address: string };

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

// The Warehouses table under Inventory's Delivery Schedule, the same list as the Scheduling
// system's. Renaming a warehouse also renames it on every run that uses it, as there.
export async function PUT(request: Request) {
  let user;
  try {
    user = await requireAdmin();
  } catch (error) {
    const status = error instanceof AuthError ? error.status : 401;
    const message = error instanceof AuthError ? error.message : "Not signed in.";
    return NextResponse.json({ error: message }, { status });
  }
  const body = (await request.json().catch(() => null)) as { warehouses?: unknown; rename?: { from?: unknown; to?: unknown } } | null;
  if (!Array.isArray(body?.warehouses)) return NextResponse.json({ error: "warehouses is required." }, { status: 400 });
  const warehouses: Warehouse[] = body.warehouses
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
    .map((item) => ({
      id: text(item.id, 100) || crypto.randomUUID(),
      name: text(item.name, 200),
      city: text(item.city, 200),
      address: text(item.address, 500),
    }));
  try {
    const { state: current } = await readOpsState();
    const from = text(body.rename?.from, 200);
    const to = text(body.rename?.to, 200);
    const patch: Record<string, unknown> = { warehouses };
    if (from && to && from !== to) {
      const renameIn = (runs: unknown) =>
        (Array.isArray(runs) ? (runs as Record<string, unknown>[]) : []).map((run) =>
          run.warehouse === from ? { ...run, warehouse: to } : run,
        );
      patch.deliveryRuns = renameIn(current.deliveryRuns);
      patch.proposedDeliveryRuns = renameIn(current.proposedDeliveryRuns);
    }
    const state = await writeOpsState(patch);
    setCached({ exists: true, state });
    await writeAuditLog({
      user: { ...user, role: "admin", isActive: true },
      action: "warehouses_updated",
      entityType: "warehouse",
      entityId: "warehouses",
      summary: "Updated the warehouse list in Inventory Management",
      details: body,
    });
    return NextResponse.json({ warehouses });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not save the warehouses." },
      { status: 503 },
    );
  }
}
