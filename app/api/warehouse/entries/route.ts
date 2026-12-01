import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { AuthError } from "@/lib/auth";
import { requireUser } from "@/lib/warehouse-auth";
import { queryProxy } from "@/lib/proxy-db";
import { activeWarehouseUserNames, activeWarehouseUsersBrief, siteCheckerKeys, userNameKey } from "@/lib/warehouse-users";

export const dynamic = "force-dynamic";

// The quantities typed on the Stock Out Verification screen (mounting parts loaded, and the
// bulk items such as electrical accessories), saved per job so they are still there when the
// job is opened again or the page is reloaded. Needs a dashboard session, like the jobs.

type EntryRow = { job_ref: string; kind: string; entry_key: string; value: string };

let ready: Promise<void> | null = null;

function ensureTable(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      await queryProxy(
        [
          "create table if not exists public.warehouse_job_entries (",
          "  job_ref text not null,",
          "  kind text not null,",
          "  entry_key text not null,",
          "  value text not null,",
          "  updated_by text,",
          "  updated_at timestamptz not null default now(),",
          "  primary key (job_ref, kind, entry_key)",
          ")",
        ].join(String.fromCharCode(10)),
      );
    })().catch((error) => {
      ready = null;
      throw error;
    });
  }
  return ready;
}

function authFailure(error: unknown) {
  const status = error instanceof AuthError ? error.status : 401;
  const message = error instanceof AuthError ? error.message : "Not signed in.";
  return NextResponse.json({ error: message }, { status });
}

export async function GET(request: NextRequest) {
  try {
    await requireUser();
  } catch (error) {
    return authFailure(error);
  }
  // One job (?job=INV-1) or several at once (?jobs=INV-1,INV-2), for the report.
  const single = request.nextUrl.searchParams.get("job")?.trim() ?? "";
  const many = (request.nextUrl.searchParams.get("jobs") ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean)
    .slice(0, 300);
  const jobs = single ? [single] : many;
  if (jobs.length === 0) return NextResponse.json({ error: "job or jobs is required." }, { status: 400 });
  try {
    await ensureTable();
    const rows = await queryProxy<EntryRow>(
      "select job_ref, kind, entry_key, value from public.warehouse_job_entries where job_ref = any($1::text[])",
      [jobs],
    );
    return NextResponse.json({
      entries: rows.map((row) => ({ job: row.job_ref, kind: row.kind, key: row.entry_key, value: row.value })),
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not load the saved quantities." },
      { status: 503 },
    );
  }
}

// "signoff": names typed over who packed / prepared / checked a Stock Out lorry (key = what was
// signed off, e.g. "mounting_rail" or "checked"; value = the name).
// "panel_plan": a Stock Out lorry's panel loading checklist (how each panel model is loaded,
// full boxes or box + loose, and the ticked lines). "panel_return": the panels Site Check
// confirmed came back (key = "returned|<model>", value = the count). "site_issue": a problem found
// at Site Check (key = "<id>|<item>|<issue>", value = the quantity).
const KINDS = [
  "mounting_part",
  "mounting_box",
  "electrical_box",
  "bulk_line",
  "electrical_part",
  "pv_drawing",
  "lorry",
  "signoff",
  "panel_plan",
  // A Stock Out lorry's inverter / battery checklist: key = "<inverter|battery>|<model>", value = Qty loaded.
  "unit_plan",
  "panel_return",
  "site_issue",
] as const;

const putSchema = z.object({
  job: z.string().min(1).max(100),
  // The full current set for these kinds: anything saved earlier but not listed is removed.
  kinds: z.array(z.enum(KINDS)).min(1),
  entries: z
    .array(
      z
        .object({
          kind: z.enum(KINDS),
          key: z.string().min(1).max(1000),
          // Quantities are short; a sign-off name can be longer.
          value: z.string().min(1).max(100),
        })
        .refine((entry) => entry.kind === "signoff" || entry.value.length <= 20, { message: "Value too long." }),
    )
    .max(200),
});

// A "loading" user (view only: drivers) may still save their own Site Check part on a lorry:
// Site Checked by names and Site Check issues. Nothing else.
const SITE_CHECK_KINDS = new Set(["signoff", "site_issue"]);
const isSiteCheckedKey = (key: string) => /^site_checked(:|$)/.test(key);

export async function PUT(request: Request) {
  let user;
  try {
    user = await requireUser();
  } catch (error) {
    return authFailure(error);
  }
  const parsed = putSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Invalid quantities." }, { status: 400 });
  const { job, kinds, entries } = parsed.data;
  const siteOnly = user.role === "loading";
  if (siteOnly && (!kinds.every((kind) => SITE_CHECK_KINDS.has(kind)) || !job.startsWith("lorry:"))) {
    return NextResponse.json({ error: "Your access is view only (Loading)." }, { status: 403 });
  }

  try {
    await ensureTable();
    // Loading users: the lorry's other names must stay exactly as saved (only Site Checked by
    // may be added, changed or cleared).
    if (siteOnly && kinds.includes("signoff")) {
      const saved = await queryProxy<{ entry_key: string; value: string }>(
        "select entry_key, value from public.warehouse_job_entries where job_ref = $1 and kind = 'signoff'",
        [job],
      );
      const sent = new Map(entries.filter((entry) => entry.kind === "signoff").map((entry) => [entry.key, entry.value]));
      const touched = [
        ...saved.filter((row) => !isSiteCheckedKey(row.entry_key) && sent.get(row.entry_key) !== row.value),
        ...Array.from(sent.keys())
          .filter((key) => !isSiteCheckedKey(key) && !saved.some((row) => row.entry_key === key))
          .map((key) => ({ entry_key: key })),
      ];
      if (touched.length > 0) {
        return NextResponse.json(
          { error: "Your access only saves Site Checked by: the other names stay as they are." },
          { status: 403 },
        );
      }
    }
    // Prepared / Packed / Checked by: a name that is new or changed must be an active account
    // (Admin tab). Names saved earlier are kept as they are.
    const signoffs = entries.filter((entry) => entry.kind === "signoff");
    if (kinds.includes("signoff") && signoffs.length > 0) {
      const saved = await queryProxy<{ entry_key: string; value: string }>(
        "select entry_key, value from public.warehouse_job_entries where job_ref = $1 and kind = 'signoff'",
        [job],
      );
      const before = new Map(saved.map((row) => [row.entry_key, userNameKey(row.value)]));
      const changed = signoffs.filter((entry) => before.get(entry.key) !== userNameKey(entry.value));
      if (changed.length > 0) {
        // An account's name or its username (the boxes now hold usernames).
        const [names, people] = await Promise.all([activeWarehouseUserNames(), activeWarehouseUsersBrief()]);
        const registered = new Set([...names, ...people.map((person) => person.username).filter(Boolean)].map(userNameKey));
        const unknown = Array.from(new Set(changed.filter((entry) => !registered.has(userNameKey(entry.value))).map((entry) => entry.value)));
        if (unknown.length > 0) {
          return NextResponse.json(
            { error: `Not a registered account: ${unknown.join(", ")}. Pick a name from the list.` },
            { status: 400 },
          );
        }
        // Site Checked by: only a Driver or a Site Supervisor does Site Check.
        const siteChanged = changed.filter((entry) => /^site_checked(:|$)/.test(entry.key));
        if (siteChanged.length > 0) {
          const allowed = await siteCheckerKeys();
          const notAllowed = Array.from(
            new Set(siteChanged.filter((entry) => !allowed.has(userNameKey(entry.value))).map((entry) => entry.value)),
          );
          if (notAllowed.length > 0) {
            return NextResponse.json(
              { error: `Site Check is done only by a Driver or Site Supervisor: ${notAllowed.join(", ")} is not one.` },
              { status: 400 },
            );
          }
        }
      }
    }
    // Remove what was cleared, then save what is there now.
    for (const kind of kinds) {
      const keep = entries.filter((entry) => entry.kind === kind).map((entry) => entry.key);
      await queryProxy(
        "delete from public.warehouse_job_entries where job_ref = $1 and kind = $2 and entry_key <> all($3::text[])",
        [job, kind, keep],
      );
    }
    for (const entry of entries) {
      await queryProxy(
        [
          "insert into public.warehouse_job_entries (job_ref, kind, entry_key, value, updated_by)",
          "values ($1, $2, $3, $4, $5)",
          "on conflict (job_ref, kind, entry_key) do update",
          "  set value = excluded.value, updated_by = excluded.updated_by, updated_at = now()",
        ].join(String.fromCharCode(10)),
        [job, entry.kind, entry.key, entry.value, user.displayName || user.username],
      );
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not save the quantities." },
      { status: 503 },
    );
  }
}
