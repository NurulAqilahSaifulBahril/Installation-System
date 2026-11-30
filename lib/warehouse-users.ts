import { queryProxy } from "@/lib/proxy-db";

// Inventory Management has its own users table, separate from the Scheduling Operation
// system's app_users: nothing here reads, shares or changes those accounts. The table is
// created on first use (idempotent), so no migration step is needed.

let ready: Promise<void> | null = null;

export function ensureWarehouseUsersTable(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      await queryProxy(
        [
          "create table if not exists public.warehouse_users (",
          "  id text primary key,",
          "  name text not null,",
          "  phone text not null,",
          "  page_access text not null default 'staff',",
          "  is_active boolean not null default true,",
          "  created_by text,",
          "  created_at timestamptz not null default now(),",
          "  updated_at timestamptz not null default now()",
          ")",
        ].join(String.fromCharCode(10)),
      );
      await queryProxy(
        "create unique index if not exists warehouse_users_phone_idx on public.warehouse_users (lower(phone))",
      );
      await queryProxy("alter table public.warehouse_users add column if not exists username text");
      // The person's job role (IT Admin, Driver, ...): a label only, it grants nothing.
      await queryProxy("alter table public.warehouse_users add column if not exists role text");
      await queryProxy(
        "create unique index if not exists warehouse_users_username_idx on public.warehouse_users (lower(username)) where username is not null",
      );
    })().catch((error) => {
      ready = null;
      throw error;
    });
  }
  return ready;
}

export type WarehouseUserRow = {
  id: string;
  name: string;
  username: string | null;
  phone: string;
  page_access: string;
  role: string | null;
  is_active: boolean;
  created_at: string;
};

// Job roles offered on the Admin page. A label only: page access decides what a user can open.
export const WAREHOUSE_ROLES = [
  "IT Admin",
  "Warehouse Manager",
  "Warehouse Assistant",
  "Sales Agent",
  "Storekeeper",
  "Driver",
  "Site Supervisor",
] as const;

// Who may do Site Check (the Site Checked by names on a Stock Out lorry).
export const SITE_CHECK_ROLES: readonly string[] = ["Driver", "Site Supervisor"];

// Roles whose people may be added without a name in prod_main (e.g. lorry drivers and store
// helpers who have no company account): the typed name and phone number are used.
export const OUTSIDE_PROD_MAIN_ROLES: readonly string[] = ["Driver", "Storekeeper", "Site Supervisor"];

export function toWarehouseUser(row: WarehouseUserRow) {
  return {
    id: row.id,
    name: row.name,
    username: row.username ?? "",
    phone: row.phone,
    pageAccess: row.page_access,
    role: row.role ?? "",
    isActive: row.is_active,
    createdAt: row.created_at,
  };
}

// A name compared loosely (case and spacing), as the Stock Out pages compare people.
export const userNameKey = (name: string) => name.trim().toLocaleLowerCase("en-MY").replace(/\s+/g, " ");

// The names of the active Inventory Management accounts (sorted, no duplicates).
export async function activeWarehouseUserNames(): Promise<string[]> {
  await ensureWarehouseUsersTable();
  const rows = await queryProxy<{ name: string | null }>(
    "select name from public.warehouse_users where is_active and coalesce(trim(name), '') <> '' order by name asc",
  );
  const seen = new Map<string, string>();
  rows.forEach((row) => {
    const name = (row.name ?? "").trim().replace(/\s+/g, " ");
    if (name && !seen.has(userNameKey(name))) seen.set(userNameKey(name), name);
  });
  return Array.from(seen.values());
}

// The active accounts' names, usernames and job roles (Stock Out's name boxes and Site Check).
export async function activeWarehouseUsersBrief(): Promise<{ name: string; username: string; role: string }[]> {
  await ensureWarehouseUsersTable();
  const rows = await queryProxy<{ name: string | null; username: string | null; role: string | null }>(
    "select name, username, role from public.warehouse_users where is_active and coalesce(trim(name), '') <> '' order by name asc",
  );
  return rows.map((row) => ({
    name: (row.name ?? "").trim().replace(/\s+/g, " "),
    username: (row.username ?? "").trim(),
    role: (row.role ?? "").trim(),
  }));
}

// The names (and usernames) of the active accounts who may do Site Check, compared loosely.
export async function siteCheckerKeys(): Promise<Set<string>> {
  const people = await activeWarehouseUsersBrief();
  const keys = new Set<string>();
  people
    .filter((person) => SITE_CHECK_ROLES.includes(person.role))
    .forEach((person) => {
      keys.add(userNameKey(person.name));
      if (person.username) keys.add(userNameKey(person.username));
    });
  return keys;
}
