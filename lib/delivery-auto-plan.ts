import { planDeliveryRuns, postcodeIn, type ProposeStop, type ProposeWarehouse } from "@/lib/delivery-propose";
import type { ScheduleDraft } from "@/lib/schedule-suggest";
import type { InstallationJob } from "@/lib/types";
import { formatPanelDisplay, jobPanelQuantity } from "@/lib/panel-utils";

// Propose Delivery's automatic planning, shared by the Scheduling dashboard (an admin's open
// dashboard) and Inventory Management (POST /api/warehouse/delivery/auto-plan), so both plan the
// same way:
// 1. A proposed run moves to Arranged Delivery once its delivery week (Sunday to Saturday) has
//    passed; until then it stays on Propose Delivery.
// 2. Next week's Propose to Install customers are copied onto next week's proposed runs, unless
//    already on a proposed run, on an arranged delivery run this week or later, or removed from
//    Propose Delivery by hand. They are grouped by area, then by installation date, delivered
//    2 days before (see lib/delivery-propose.ts).

// "2026-12-14" plus `days` days, as a date string (local calendar, like weekBounds).
export function addDaysIso(dateStr: string, days: number): string {
  const date = new Date(`${dateStr}T00:00:00`);
  date.setDate(date.getDate() + days);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
    date.getDate(),
  ).padStart(2, "0")}`;
}

// Monday to Saturday of the week a date falls in.
export function weekBounds(dateStr: string): { start: string; end: string } | null {
  const date = new Date(`${dateStr}T00:00:00`);
  if (Number.isNaN(date.getTime())) return null;
  const local = (value: Date) =>
    `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(
      value.getDate(),
    ).padStart(2, "0")}`;
  const monday = new Date(date);
  monday.setDate(date.getDate() - ((date.getDay() + 6) % 7));
  const saturday = new Date(monday);
  saturday.setDate(monday.getDate() + 5);
  return { start: local(monday), end: local(saturday) };
}

// Sunday to Saturday: the Delivery Schedule's own week (a Sunday delivery opens its week, as on
// the calendar). Installation weeks stay Monday to Saturday (weekBounds above).
export function deliveryWeekBounds(dateStr: string): { start: string; end: string } | null {
  const date = new Date(`${dateStr.slice(0, 10)}T00:00:00`);
  if (Number.isNaN(date.getTime())) return null;
  const sunday = addDaysIso(dateStr.slice(0, 10), -date.getDay());
  return { start: sunday, end: addDaysIso(sunday, 6) };
}

// The Sunday of the delivery week after today's.
export function nextDeliveryWeekStart(todayIso: string): string {
  const start = deliveryWeekBounds(todayIso)?.start;
  return start ? addDaysIso(start, 7) : "";
}

// The Monday of the week after today's (the week Propose Delivery plans).
export function nextWeekStart(todayIso: string): string {
  const start = weekBounds(todayIso)?.start;
  return start ? addDaysIso(start, 7) : "";
}

// Removed from Propose Delivery by hand: "propose:<week Monday>|<job id>", kept in
// deletedDeliveryStops (the sheet sync only matches "<date>|<job id>").
export function proposeDismissKey(week: string, jobId: string) {
  return `propose:${week}|${jobId}`;
}

type PlanJob = Pick<
  InstallationJob,
  | "id"
  | "customerAvailabilityStatus"
  | "preferredInstallationDate"
  | "secondPreferredInstallationDate"
  | "postcode"
  | "address"
  | "city"
> &
  // Panels, for the lorry limit (lib/delivery-propose.ts); the whole job when the caller has it.
  Partial<InstallationJob>;

// Who is on Propose to Install for a week, as that page lists them: dates placed on it,
// customers with status Propose and a preferred date in the week who are not placed elsewhere,
// not booked in any Arranged Installation booking and not taken out of that week, and the
// customers booked for that week (Arranged Installation, mostly from the Google Sheet), which
// the page shows in the crews' grid. Sorted by installation date; a customer booked on two days
// counts once, on the first.
export function proposedInstallsInWeek(
  week: string,
  draft: Pick<ScheduleDraft, "placements" | "removals">,
  jobs: PlanJob[],
  groups: { jobIds: string[]; installationDate?: string }[],
): { jobId: string; date: string }[] {
  const jobById = new Map(jobs.map((job) => [job.id, job]));
  const booked = new Set(groups.flatMap((group) => group.jobIds));
  const removed = new Set(draft.removals.map((r) => `${r.jobId}|${r.weekStart}`));
  const placedIds = new Set(draft.placements.map((p) => p.jobId));
  const result: { jobId: string; date: string }[] = [];
  const seen = new Set<string>();
  for (const placement of draft.placements) {
    if (placement.weekStart !== week || seen.has(placement.jobId)) continue;
    const job = jobById.get(placement.jobId);
    if (!job || job.customerAvailabilityStatus === "complete") continue;
    seen.add(placement.jobId);
    result.push({ jobId: placement.jobId, date: placement.date });
  }
  for (const job of jobs) {
    if (job.customerAvailabilityStatus !== "propose") continue;
    if (seen.has(job.id) || placedIds.has(job.id) || booked.has(job.id)) continue;
    const date = (job.secondPreferredInstallationDate || job.preferredInstallationDate || "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    if (weekBounds(date)?.start !== week || removed.has(`${job.id}|${week}`)) continue;
    seen.add(job.id);
    result.push({ jobId: job.id, date });
  }
  const bookedInWeek = groups
    .map((group) => ({ jobIds: group.jobIds, date: (group.installationDate || "").slice(0, 10) }))
    .filter((group) => /^\d{4}-\d{2}-\d{2}$/.test(group.date) && weekBounds(group.date)?.start === week)
    .sort((a, b) => a.date.localeCompare(b.date));
  for (const group of bookedInWeek) {
    for (const jobId of group.jobIds) {
      if (seen.has(jobId)) continue;
      const job = jobById.get(jobId);
      if (!job || job.customerAvailabilityStatus === "complete") continue;
      seen.add(jobId);
      result.push({ jobId, date: group.date });
    }
  }
  return result.sort((a, b) => a.date.localeCompare(b.date));
}

export type AutoPlanRun = {
  id: string;
  deliveryDate: string;
  departureTime?: string;
  jobIds: string[];
  manual?: boolean;
  autoWeek?: string;
  weekLabel?: string;
  stopItems?: unknown;
};

// Runs this planning made have ids "propose-<date>-<8 chars>"; runs made by hand have plain ids.
export function isAutoPlannedRun(run: { id: string }): boolean {
  return /^propose-\d{4}-\d{2}-\d{2}-/.test(run.id);
}

// A run synced from the Google Sheet (not made in either system).
function isSheetRun(run: AutoPlanRun): boolean {
  if (typeof run.manual === "boolean") return !run.manual;
  return Boolean(run.weekLabel) || run.stopItems !== undefined;
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

// The sheet wins: a customer the Google Sheet's delivery tab already has on a run within 7 days
// comes off this planning's runs (an emptied run is dropped), so no one shows twice.
function withoutSheetStops<R extends AutoPlanRun>(runs: R[], sheetDates: Map<string, number[]>): { runs: R[]; changed: boolean } {
  let changed = false;
  const next: R[] = [];
  for (const run of runs) {
    if (!isAutoPlannedRun(run)) {
      next.push(run);
      continue;
    }
    const at = Date.parse(`${run.deliveryDate.slice(0, 10)}T00:00:00Z`);
    const keep = run.jobIds.filter(
      (jobId) => !(sheetDates.get(jobId) ?? []).some((date) => Math.abs(date - at) <= WEEK_MS),
    );
    if (keep.length === run.jobIds.length) {
      next.push(run);
      continue;
    }
    changed = true;
    if (keep.length) next.push({ ...run, jobIds: keep });
  }
  return { runs: next, changed };
}

export type AutoPlanResult<R extends AutoPlanRun> = {
  // Nothing to do: leave both lists as they are.
  changed: boolean;
  proposed: R[];
  // The Arranged Delivery list when runs moved across, else null (unchanged).
  arranged: R[] | null;
};

export function planProposedDelivery<R extends AutoPlanRun>(input: {
  todayIso: string;
  proposedRuns: R[];
  deliveryRuns: R[];
  groups: { jobIds: string[]; installationDate?: string }[];
  scheduleDraft: Pick<ScheduleDraft, "placements" | "removals">;
  // Active jobs only (not frozen; for a staff user, their own).
  jobs: PlanJob[];
  warehouses: ProposeWarehouse[];
  // deletedDeliveryStops.
  dismissed: Iterable<string>;
}): AutoPlanResult<R> {
  const { todayIso, groups, scheduleDraft, jobs, warehouses } = input;
  const unchanged: AutoPlanResult<R> = { changed: false, proposed: input.proposedRuns, arranged: null };
  const thisWeek = weekBounds(todayIso)?.start;
  const nextWeek = nextWeekStart(todayIso);
  if (!thisWeek || !nextWeek) return unchanged;
  const weekOf = (date?: string) => (date ? weekBounds(date)?.start ?? "" : "");

  // The first version put the whole week on one run ("propose-<Monday>"): dropped once, so its
  // customers are grouped by the rules below.
  let proposed = input.proposedRuns.filter(
    (run) => !(run.autoWeek && /^propose-\d{4}-\d{2}-\d{2}$/.test(run.id)),
  );
  const droppedWholeWeekRun = proposed.length !== input.proposedRuns.length;

  // Customers the sheet already delivers come off this planning's runs, on both lists.
  const sheetDates = new Map<string, number[]>();
  for (const run of input.deliveryRuns) {
    if (!isSheetRun(run)) continue;
    const at = Date.parse(`${(run.deliveryDate || "").slice(0, 10)}T00:00:00Z`);
    if (Number.isNaN(at)) continue;
    for (const jobId of run.jobIds) sheetDates.set(jobId, [...(sheetDates.get(jobId) ?? []), at]);
  }
  const prunedProposed = withoutSheetStops(proposed, sheetDates);
  proposed = prunedProposed.runs;
  const prunedArranged = withoutSheetStops(input.deliveryRuns, sheetDates);
  const deliveryRuns = prunedArranged.runs;

  // Already planned: on any proposed run, or on an arranged delivery run this week or later
  // (stock often goes out the week before installation).
  const onDeliveryNextWeek = new Set<string>();
  for (const run of proposed) run.jobIds.forEach((id) => onDeliveryNextWeek.add(id));
  for (const run of deliveryRuns) {
    if (weekOf(run.deliveryDate) >= thisWeek) run.jobIds.forEach((id) => onDeliveryNextWeek.add(id));
  }
  const activeIds = new Set(jobs.map((job) => job.id));
  const dismissed = new Set(input.dismissed);
  const toAdd = proposedInstallsInWeek(nextWeek, scheduleDraft, jobs, groups).filter(
    (entry) =>
      activeIds.has(entry.jobId) &&
      !onDeliveryNextWeek.has(entry.jobId) &&
      !dismissed.has(proposeDismissKey(nextWeek, entry.jobId)),
  );

  if (toAdd.length) {
    const jobById = new Map(jobs.map((job) => [job.id, job]));
    const stopFor = (jobId: string, installDate: string): ProposeStop => {
      const job = jobById.get(jobId);
      const full = job as InstallationJob | undefined;
      let panels = 0;
      let panelText = "";
      try {
        panels = full ? jobPanelQuantity(full) : 0;
        panelText = full ? formatPanelDisplay(full) : "";
      } catch {
        // A job without its invoice texts: counted as no panels.
      }
      return {
        jobId,
        installDate,
        postcode: postcodeIn(`${job?.postcode || ""} ${job?.address || ""}`),
        town: job?.city || "",
        panels,
        panelText,
      };
    };
    const planned = planDeliveryRuns(
      toAdd.map((entry) => stopFor(entry.jobId, entry.date)),
      warehouses,
    );
    const installDateOf = new Map(toAdd.map((entry) => [entry.jobId, entry.date]));
    for (const plan of planned) {
      // Joins an earlier run of the same day when they make one area.
      const sameDay = proposed.filter(
        (run) => run.autoWeek === nextWeek && run.deliveryDate === plan.deliveryDate,
      );
      const day = installDateOf.get(plan.jobIds[0]) || "";
      const joined = sameDay.find(
        (run) =>
          planDeliveryRuns(
            [...run.jobIds, ...plan.jobIds].map((id) => stopFor(id, day)),
            warehouses,
          ).length === 1,
      );
      if (joined) {
        const order = planDeliveryRuns(
          [...joined.jobIds, ...plan.jobIds].map((id) => stopFor(id, day)),
          warehouses,
        )[0];
        proposed = proposed.map((run) =>
          run.id === joined.id
            ? {
                ...run,
                jobIds: order.jobIds,
                departureTime:
                  (run.departureTime || "09:00") < order.departureTime
                    ? run.departureTime
                    : order.departureTime,
              }
            : run,
        );
        continue;
      }
      proposed = [
        ...proposed,
        {
          id: `propose-${plan.deliveryDate}-${crypto.randomUUID().slice(0, 8)}`,
          name: "",
          deliveryDate: plan.deliveryDate,
          warehouse: plan.warehouse || warehouses[0]?.name || "",
          deliveryTeam: "Delivery Team 1",
          deliveryPic: "",
          contactNumber: "",
          departureTime: plan.departureTime,
          installationGroupId: "",
          status: "pending_stock",
          jobIds: plan.jobIds,
          ...(plan.stopItems ? { stopItems: plan.stopItems } : {}),
          manual: true,
          autoWeek: nextWeek,
        } as unknown as R,
      ];
    }
  }

  // A run is due once its delivery week (Sunday to Saturday) has passed: it then moves to
  // Arranged Delivery. Until then it stays on Propose Delivery, this week's runs included.
  const due = proposed.filter((run) => {
    const end = run.deliveryDate ? deliveryWeekBounds(run.deliveryDate.slice(0, 10))?.end ?? "" : "";
    return Boolean(end) && end < todayIso;
  });
  proposed = proposed.filter((run) => !due.includes(run));

  if (!due.length && !toAdd.length && !droppedWholeWeekRun && !prunedProposed.changed && !prunedArranged.changed) {
    return unchanged;
  }

  const arranged = due.length
    ? [
        ...due
          .filter((run) => !deliveryRuns.some((item) => item.id === run.id))
          .map((run) => ({ ...run, manual: true, autoWeek: undefined })),
        ...deliveryRuns,
      ]
    : prunedArranged.changed
      ? deliveryRuns
      : null;
  return { changed: true, proposed, arranged };
}
