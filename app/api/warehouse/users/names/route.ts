import { NextResponse } from "next/server";
import { AuthError } from "@/lib/auth";
import { requireUser } from "@/lib/warehouse-auth";
import { activeWarehouseUserNames, activeWarehouseUsersBrief, SITE_CHECK_ROLES } from "@/lib/warehouse-users";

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
    const [names, people] = await Promise.all([activeWarehouseUserNames(), activeWarehouseUsersBrief()]);
    // siteCheckers: who may be Site Checked by (Driver, Site Supervisor), by name and username.
    const siteCheckers = people
      .filter((person) => SITE_CHECK_ROLES.includes(person.role))
      .map((person) => ({ name: person.name, username: person.username }));
    // accounts: every active account's name and username, so the page can tell whether the
    // signed-in person (known by username) is one of a table's Checked by names.
    const accounts = people.map((person) => ({ name: person.name, username: person.username }));
    return NextResponse.json({ names, siteCheckers, accounts });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not load the names." },
      { status: 503 },
    );
  }
}
