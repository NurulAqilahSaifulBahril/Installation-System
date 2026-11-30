import { NextResponse } from "next/server";
import { AuthError } from "@/lib/auth";
import { requireUser } from "@/lib/warehouse-auth";
import { activeWarehouseUserNames } from "@/lib/warehouse-users";

export const dynamic = "force-dynamic";

// The names of the active Inventory Management accounts (Admin tab), for any signed-in user:
// Stock Out's Prepared / Packed / Checked by may only be changed to one of these. Names only
// (no phone numbers or access), unlike the admin-only /api/warehouse/users.
export async function GET() {
  try {
    await requireUser();
  } catch (error) {
    const status = error instanceof AuthError ? error.status : 401;
    const message = error instanceof AuthError ? error.message : "Not signed in.";
    return NextResponse.json({ error: message }, { status });
  }
  try {
    return NextResponse.json({ names: await activeWarehouseUserNames() });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not load the names." },
      { status: 503 },
    );
  }
}
