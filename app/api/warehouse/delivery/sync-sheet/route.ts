import { NextResponse } from "next/server";
import { AuthError } from "@/lib/auth";
import { requireAdmin } from "@/lib/warehouse-auth";
import { runScheduleSync } from "@/lib/schedule-sync";
import { readOpsState } from "@/lib/ops-store";

export const dynamic = "force-dynamic";

// Inventory Management's "Sync Google Sheet" on Arranged Delivery: the same pull from the Google
// Sheet as the Scheduling system's button (one sync at a time, shared with its 30-minute timer).
export async function POST() {
  try {
    await requireAdmin();
  } catch (error) {
    const status = error instanceof AuthError ? error.status : 401;
    const message = error instanceof AuthError ? error.message : "Not signed in.";
    return NextResponse.json({ error: message }, { status });
  }
  try {
    await runScheduleSync();
    const { state } = await readOpsState();
    const lastScheduleSync = (state as Record<string, unknown>).lastScheduleSync;
    return NextResponse.json({ ok: true, lastScheduleSync: typeof lastScheduleSync === "string" ? lastScheduleSync : null });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not sync the Google Sheet." },
      { status: 500 },
    );
  }
}
