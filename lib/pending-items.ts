// What a returning customer still has pending, worked out from their earlier
// trips on the Delivery Schedule.
//
// A customer with no earlier trip is new: every column fills from the invoice,
// so this returns null and the caller keeps showing the invoice values. A
// customer who already has a trip gets only the kinds no earlier trip carried:
// panels and inverter in November, so the December trip is the battery alone.
//
// "Carried" is read per kind as text, not counted: an earlier trip with
// anything in its Panel cell covers the panels. A trip that sent 10 of 20
// panels still reads as covered, which is why the cells stay editable.

export type VisitItems = { panel: string; inverter: string; battery: string };

export type PendingItems = VisitItems & {
  // The latest earlier trip the answer was worked out from, "YYYY-MM-DD".
  previousDate: string;
};

type StopLike = {
  panel?: string;
  inverter?: string;
  battery?: string;
  installDate?: string;
};

export type PendingRun = {
  id: string;
  deliveryDate: string;
  jobIds: string[];
  // Absent on a run made by hand before its stops carried their own items:
  // such a run sent whatever the invoice lists.
  stopItems?: Record<string, StopLike>;
  isWarehouseTransfer?: boolean;
};

const KINDS = ["panel", "inverter", "battery"] as const;

export function pendingItemsFor(
  jobId: string,
  invoice: VisitItems,
  runs: PendingRun[],
  options: {
    // "delivery": every other trip dated on or before `before` counts.
    // "install": only trips the sheet gives an installation date, and only
    // when that date is before `before` — a delivery booked for the very
    // installation being planned is not a previous installation.
    by: "delivery" | "install";
    before?: string;
    excludeRunId?: string;
  },
): PendingItems | null {
  const covered = { panel: false, inverter: false, battery: false };
  let previousDate = "";

  for (const run of runs) {
    if (run.id === options.excludeRunId || run.isWarehouseTransfer) continue;
    if (!run.jobIds.includes(jobId)) continue;
    const stop = run.stopItems?.[jobId];

    let date: string;
    if (options.by === "install") {
      date = (stop?.installDate || "").slice(0, 10);
      if (!date) continue;
      if (options.before && date >= options.before) continue;
    } else {
      date = (run.deliveryDate || "").slice(0, 10);
      if (!date) continue;
      if (options.before && date > options.before) continue;
    }

    for (const kind of KINDS) {
      const text = stop ? stop[kind] ?? "" : invoice[kind];
      if (text.trim()) covered[kind] = true;
    }
    if (date > previousDate) previousDate = date;
  }

  if (!previousDate) return null;
  return {
    panel: covered.panel ? "" : invoice.panel,
    inverter: covered.inverter ? "" : invoice.inverter,
    battery: covered.battery ? "" : invoice.battery,
    previousDate,
  };
}
