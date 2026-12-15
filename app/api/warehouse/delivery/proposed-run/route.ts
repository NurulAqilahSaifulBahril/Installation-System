import { randomUUID } from "crypto";
import { NextResponse } from "next/server";
import { AuthError } from "@/lib/auth";
import { requireAdmin } from "@/lib/warehouse-auth";
import { malaysiaToday } from "@/lib/dates";
import { writeAuditLog } from "@/lib/audit";
import { setCached } from "@/lib/ops-state-cache";
import { readOpsState, writeOpsState } from "@/lib/ops-store";
import { formatPanelDisplay } from "@/lib/panel-utils";
import { pendingItemsFor, type PendingRun } from "@/lib/pending-items";
import { warehouseJobs } from "@/lib/warehouse-jobs";

export const dynamic = "force-dynamic";

function nextWeekMonday(today: string): string {
  const date = new Date(`${today}T00:00:00Z`);
  const daysFromMonday = (date.getUTCDay() + 6) % 7;
  date.setUTCDate(date.getUTCDate() - daysFromMonday + 7);
  return date.toISOString().slice(0, 10);
}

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
    const body = (await request.json().catch(() => ({}))) as { deliveryDate?: unknown };
    const requestedDate =
      typeof body.deliveryDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.deliveryDate)
        ? body.deliveryDate
        : "";
    const { state: current } = await readOpsState();
    const warehouses = Array.isArray(current.warehouses) ? current.warehouses : [];
    const firstWarehouse = warehouses.find(
      (item): item is { name: string } =>
        Boolean(item) && typeof item === "object" && typeof (item as { name?: unknown }).name === "string",
    );
    const run = {
      id: randomUUID(),
      name: "",
      deliveryDate: requestedDate || nextWeekMonday(malaysiaToday()),
      warehouse: firstWarehouse?.name ?? "",
      deliveryTeam: "Delivery Team 1",
      deliveryPic: "",
      contactNumber: "",
      departureTime: "09:00",
      installationGroupId: "",
      status: "pending_stock",
      jobIds: [],
      manual: true,
    };
    const proposedDeliveryRuns = [run, ...(current.proposedDeliveryRuns ?? [])];
    const state = await writeOpsState({ proposedDeliveryRuns });
    setCached({ exists: true, state });
    await writeAuditLog({
      user: { ...user, role: "admin", isActive: true },
      action: "proposed_delivery_run_created",
      entityType: "proposed_delivery_run",
      entityId: run.id,
      summary: "Created a proposed delivery run",
      details: run,
    });
    return NextResponse.json({ run });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not create the delivery run." },
      { status: 503 },
    );
  }
}

const RUN_FIELDS = [
  "name",
  "deliveryDate",
  "warehouse",
  "deliveryTeam",
  "deliveryPic",
  "plateNumber",
  "contactNumber",
  "departureTime",
] as const;

// What can be edited on a stop, as on the Scheduling system's Delivery Schedule: on Propose
// Delivery everything; on Arranged Delivery only the items, ETA and remark (the customer, agent,
// phase and address come from the job there).
const PROPOSE_STOP_FIELDS = ["customerName", "agentName", "phase", "address", "panel", "inverter", "battery", "etaDate", "etaTime", "remark"] as const;
const ARRANGED_STOP_FIELDS = ["panel", "inverter", "battery", "etaDate", "etaTime", "remark"] as const;
// Where an Arranged stop's item goes when the sheet gave this trip none of its own (the
// Scheduling system saves it on the customer's job then).
const JOB_FIELD: Record<string, string> = { panel: "powerOutput", inverter: "inverterBattery", battery: "battery", remark: "stockDetails" };

type Run = Record<string, unknown> & { jobIds?: string[]; stopItems?: Record<string, Record<string, unknown>> };

// The Monday of a date's week (as the Scheduling system's weekBounds).
function weekMonday(date: string): string {
  const day = new Date(`${date.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(day.getTime())) return "";
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
}

// A run made by hand (Inventory or the Scheduling system's lorry button), not synced from the sheet.
function isManualRun(run: Run): boolean {
  if (typeof run.manual === "boolean") return run.manual;
  return !String(run.weekLabel ?? "") && !run.stopItems;
}

// Removed customers are remembered in deletedDeliveryStops, as the Scheduling system does, so
// neither Propose to Install's auto-fill nor the sheet sync puts them back.
function removalKeys(run: Run, stage: "propose" | "arranged", jobIds: string[]): string[] {
  if (stage === "propose") {
    const week = String(run.autoWeek ?? "") || weekMonday(String(run.deliveryDate ?? ""));
    return week ? jobIds.map((jobId) => `propose:${week}|${jobId}`) : [];
  }
  const date = String(run.deliveryDate ?? "");
  if (isManualRun(run) || !date) return [];
  return jobIds.map((jobId) => `${date}|${jobId}`);
}

// A customer added to a run (or swapped in for `replacedJobId`), as the Scheduling system's
// stopItemsPatch: a new customer needs no stop of their own (the row shows the invoice's items);
// one who already had an earlier trip gets a stop holding only what is still pending, with the
// earlier trip's date ("Pending items only · earlier delivery …").
async function seedAddedStop(
  run: Run,
  manual: boolean,
  jobId: string,
  replacedJobId: string | undefined,
  stageRuns: Run[],
  requestUrl: string,
) {
  const jobs = await warehouseJobs(requestUrl);
  const job = jobs.find((item) => item.id === jobId);
  const pending = job
    ? pendingItemsFor(
        jobId,
        {
          panel: formatPanelDisplay(job),
          inverter:
            (job.inverterBattery || "").trim() ||
            job.derivedInverterModel ||
            (job.inverter === "Not available" ? "" : job.inverter || ""),
          battery: job.battery && job.battery !== "Not available" ? job.battery : "",
        },
        stageRuns as unknown as PendingRun[],
        { by: "delivery", before: String(run.deliveryDate ?? "") || undefined, excludeRunId: String(run.id) },
      )
    : null;
  const hadStops = Boolean(run.stopItems);
  const stopItems = { ...(run.stopItems ?? {}) };
  if (replacedJobId) delete stopItems[replacedJobId];
  if (pending) {
    stopItems[jobId] = {
      panel: pending.panel,
      inverter: pending.inverter,
      battery: pending.battery,
      pendingFrom: pending.previousDate,
    };
  } else {
    delete stopItems[jobId];
  }
  if (!hadStops && Object.keys(stopItems).length === 0) return;
  run.stopItems = stopItems;
  run.manual = manual;
}

export async function PATCH(request: Request) {
  let user;
  try {
    user = await requireAdmin();
  } catch (error) {
    const status = error instanceof AuthError ? error.status : 401;
    const message = error instanceof AuthError ? error.message : "Not signed in.";
    return NextResponse.json({ error: message }, { status });
  }

  const body = (await request.json().catch(() => null)) as {
    runId?: unknown;
    fields?: Record<string, unknown>;
    addJobId?: unknown;
    removeJobId?: unknown;
    // Change: put another customer in this stop's place (runs that take customers only).
    swapJobId?: { from?: unknown; to?: unknown };
    // base: the Panel / Inverter / Battery the row shows, so a stop given its own items for the
    // first time keeps the other two (as the Scheduling system seeds them).
    stopItem?: { jobId?: unknown; values?: Record<string, unknown>; base?: Record<string, unknown> };
    deleteRun?: boolean;
    // ↑/↓ on Propose Delivery: move this customer to another proposed run (toRunId), at its
    // start or end. The customer takes that run's slot date and time.
    moveJobId?: unknown;
    toRunId?: unknown;
    position?: unknown;
    // toRunId "new": ↑/↓ on the week's end table adds a table with the same slot, just
    // before or after this one, and moves the customer onto it.
    newTable?: unknown;
  } | null;
  const runId = typeof body?.runId === "string" ? body.runId.trim() : "";
  if (!runId) return NextResponse.json({ error: "runId is required." }, { status: 400 });

  try {
    const { state: current } = await readOpsState();
    const proposedRuns = Array.isArray(current.proposedDeliveryRuns) ? (current.proposedDeliveryRuns as Run[]) : [];
    const arrangedRuns = Array.isArray(current.deliveryRuns) ? (current.deliveryRuns as Run[]) : [];
    let stage: "propose" | "arranged" = "propose";
    let list = proposedRuns;
    let index = proposedRuns.findIndex((run) => run.id === runId);
    if (index < 0) {
      stage = "arranged";
      list = arrangedRuns;
      index = arrangedRuns.findIndex((run) => run.id === runId);
    }
    if (index < 0) return NextResponse.json({ error: "Delivery run not found." }, { status: 404 });
    const listKey = stage === "propose" ? "proposedDeliveryRuns" : "deliveryRuns";
    const original = list[index];
    const manual = isManualRun(original);
    const deleted = Array.isArray(current.deletedDeliveryStops) ? (current.deletedDeliveryStops as string[]) : [];
    const remember = (keys: string[]) => Array.from(new Set([...deleted, ...keys]));

    if (body?.deleteRun) {
      // Delete: Propose Delivery only, as on the Scheduling system.
      if (stage !== "propose") {
        return NextResponse.json({ error: "Arranged runs cannot be deleted here." }, { status: 400 });
      }
      const keys = removalKeys(original, stage, original.jobIds ?? []);
      const state = await writeOpsState({
        [listKey]: list.filter((run) => run.id !== runId),
        ...(keys.length ? { deletedDeliveryStops: remember(keys) } : {}),
      });
      setCached({ exists: true, state });
      await writeAuditLog({
        user: { ...user, role: "admin", isActive: true },
        action: "proposed_delivery_run_deleted",
        entityType: "proposed_delivery_run",
        entityId: runId,
        summary: "Deleted a proposed delivery run",
      });
      return NextResponse.json({ ok: true });
    }

    const moveJobId = typeof body?.moveJobId === "string" ? body.moveJobId : "";
    const toRunId = typeof body?.toRunId === "string" ? body.toRunId : "";
    if (moveJobId && toRunId) {
      if (stage !== "propose") {
        return NextResponse.json({ error: "Customers are moved on Propose Delivery only." }, { status: 400 });
      }
      let workList = list;
      let sourceIndex = index;
      let targetRunId = toRunId;
      if (toRunId === "new") {
        const fresh: Run = { ...original, id: randomUUID(), name: "", jobIds: [], manual: true };
        delete fresh.stopItems;
        delete fresh.autoWeek;
        delete fresh.order;
        const at = body?.newTable === "before" ? index : index + 1;
        workList = [...list.slice(0, at), fresh, ...list.slice(at)];
        sourceIndex = at <= index ? index + 1 : index;
        targetRunId = String(fresh.id);
      }
      const targetIndex = workList.findIndex((item) => item.id === targetRunId);
      if (targetIndex < 0 || targetIndex === sourceIndex) {
        return NextResponse.json({ error: "The delivery run to move to was not found." }, { status: 404 });
      }
      const sourceIds = original.jobIds ?? [];
      const target = workList[targetIndex];
      const targetIds = target.jobIds ?? [];
      if (!sourceIds.includes(moveJobId) || targetIds.includes(moveJobId)) {
        return NextResponse.json({ error: "That customer cannot be moved there." }, { status: 400 });
      }
      // The row's own edits go with the customer; a custom ETA is dropped so it follows the new slot.
      const sourceStops = { ...(original.stopItems ?? {}) };
      const carried = sourceStops[moveJobId];
      delete sourceStops[moveJobId];
      const source: Run = { ...original, jobIds: sourceIds.filter((id) => id !== moveJobId) };
      if (original.stopItems) source.stopItems = sourceStops;
      const moved: Run = {
        ...target,
        jobIds: body?.position === "start" ? [moveJobId, ...targetIds] : [...targetIds, moveJobId],
      };
      if (carried) {
        const rest = { ...carried };
        delete rest.etaDate;
        delete rest.etaTime;
        moved.stopItems = { ...(target.stopItems ?? {}), [moveJobId]: rest };
      }
      // A run left with nobody on it stays, so the customer can be moved back (its Delete
      // button removes it).
      const nextList = workList.map((item, i) => (i === sourceIndex ? source : i === targetIndex ? moved : item));
      const state = await writeOpsState({ [listKey]: nextList });
      setCached({ exists: true, state });
      await writeAuditLog({
        user: { ...user, role: "admin", isActive: true },
        action: "proposed_delivery_stop_moved",
        entityType: "proposed_delivery_run",
        entityId: targetRunId,
        summary: toRunId === "new"
          ? "Added a proposed delivery run and moved a customer onto it"
          : "Moved a customer to another proposed delivery run",
        details: { jobId: moveJobId, from: runId, to: targetRunId, newTable: toRunId === "new" },
      });
      return NextResponse.json({ ok: true });
    }

    const run: Run = { ...original };
    const patch: Record<string, unknown> = {};
    for (const field of RUN_FIELDS) {
      const value = body?.fields?.[field];
      if (typeof value !== "string") continue;
      // A sheet run's date is the sheet's: only runs made by hand can move.
      if (field === "deliveryDate" && stage === "arranged" && !manual) continue;
      run[field] = value.slice(0, field === "name" ? 200 : 500);
      if (field === "warehouse") run.isWarehouseTransfer = value === "Warehouse Transfer";
    }
    const jobIds = Array.isArray(run.jobIds) ? run.jobIds : [];
    if (typeof body?.addJobId === "string" && body.addJobId && !jobIds.includes(body.addJobId)) {
      // Add: any Propose run; on Arranged, runs made by hand, or a sheet run with nobody on it.
      if (stage === "arranged" && !manual && jobIds.length) {
        return NextResponse.json({ error: "Customers on a Google Sheet run are added in the sheet." }, { status: 400 });
      }
      run.jobIds = [...jobIds, body.addJobId];
      await seedAddedStop(run, manual, body.addJobId, undefined, list, request.url);
    }
    if (typeof body?.removeJobId === "string" && body.removeJobId) {
      if (stage !== "propose") {
        return NextResponse.json({ error: "Customers are removed on Propose Delivery only." }, { status: 400 });
      }
      run.jobIds = jobIds.filter((id) => id !== body.removeJobId);
      const keys = removalKeys(original, stage, [body.removeJobId]);
      if (keys.length) patch.deletedDeliveryStops = remember(keys);
    }

    const swapFrom = typeof body?.swapJobId?.from === "string" ? body.swapJobId.from : "";
    const swapTo = typeof body?.swapJobId?.to === "string" ? body.swapJobId.to : "";
    if (swapFrom && swapTo) {
      // As on the Scheduling system: Change is on runs made by hand (and Propose runs).
      if (stage === "arranged" && !manual) {
        return NextResponse.json({ error: "Customers on a Google Sheet run are changed in the sheet." }, { status: 400 });
      }
      const ids = run.jobIds ?? [];
      if (!ids.includes(swapFrom) || ids.includes(swapTo)) {
        return NextResponse.json({ error: "That customer cannot be swapped in here." }, { status: 400 });
      }
      run.jobIds = ids.map((id) => (id === swapFrom ? swapTo : id));
      await seedAddedStop(run, manual, swapTo, swapFrom, list, request.url);
      const keys = removalKeys(original, stage, [swapFrom]);
      if (keys.length) patch.deletedDeliveryStops = remember(keys);
    }

    const stopJobId = typeof body?.stopItem?.jobId === "string" ? body.stopItem.jobId : "";
    const values = body?.stopItem?.values;
    if (stopJobId && values && typeof values === "object" && (run.jobIds ?? []).includes(stopJobId)) {
      const stopItems = { ...(run.stopItems ?? {}) };
      const existing = stopItems[stopJobId];
      const base = body?.stopItem?.base ?? {};
      const seed = () => ({
        panel: typeof base.panel === "string" ? base.panel : "",
        inverter: typeof base.inverter === "string" ? base.inverter : "",
        battery: typeof base.battery === "string" ? base.battery : "",
      });
      const stop: Record<string, unknown> | null = existing ? { ...existing } : null;
      const jobPatch: Record<string, unknown> = {};
      let stopChanged = false;
      const allowed: readonly string[] = stage === "propose" ? PROPOSE_STOP_FIELDS : ARRANGED_STOP_FIELDS;
      let next = stop;
      for (const field of allowed) {
        const value = values[field];
        if (typeof value !== "string") continue;
        const text = value.slice(0, 2000);
        if (field === "etaDate" || field === "etaTime") {
          // The trip's own ETA when the sheet gave one (even blank), else the job's arrival.
          if (existing && existing.etaDate !== undefined) {
            next = { ...(next ?? {}), [field]: text };
            stopChanged = true;
          } else {
            jobPatch[field === "etaDate" ? "arrivalDate" : "arrivalTime"] = text || null;
          }
          continue;
        }
        if (field === "remark" && stage === "arranged") {
          if (existing && existing.remark !== undefined) {
            next = { ...(next ?? {}), remark: text };
            stopChanged = true;
          } else {
            jobPatch.stockDetails = text;
          }
          continue;
        }
        if (stage === "arranged" && !existing && JOB_FIELD[field]) {
          jobPatch[JOB_FIELD[field]] = text;
          continue;
        }
        next = { ...(next ?? seed()), [field]: text };
        stopChanged = true;
      }
      if (stopChanged && next) {
        stopItems[stopJobId] = next;
        run.stopItems = stopItems;
      }
      if (Object.keys(jobPatch).length) {
        const updates = (current.jobUpdates ?? {}) as Record<string, Record<string, unknown>>;
        patch.jobUpdates = { [stopJobId]: { ...(updates[stopJobId] ?? {}), ...jobPatch } };
      }
    }

    const nextList = [...list];
    nextList[index] = run;
    const state = await writeOpsState({ [listKey]: nextList, ...patch });
    setCached({ exists: true, state });
    await writeAuditLog({
      user: { ...user, role: "admin", isActive: true },
      action: stage === "propose" ? "proposed_delivery_run_updated" : "delivery_run_updated",
      entityType: stage === "propose" ? "proposed_delivery_run" : "delivery_run",
      entityId: runId,
      summary: stage === "propose" ? "Updated a proposed delivery run" : "Updated a delivery run in Inventory Management",
      details: body,
    });
    return NextResponse.json({ run });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Could not update the delivery run." },
      { status: 503 },
    );
  }
}
