// Propose Delivery: how next week's Propose to Install customers are grouped
// into delivery runs.
//
// 1. Area: customers in the same postcode town go together, and a customer in
//    another postcode joins them when they are close by (NEAR_KM).
// 2. Then installation date: one run per area per delivery day. Stock goes out
//    DAYS_BEFORE_INSTALL days before the installation (a Sunday included).
// 3. A far address (FAR_KM or more from the nearest warehouse, e.g. Selangor
//    from JB) that would be alone joins the run nearest to it that day, as its
//    first stop, and that run leaves early. Every run goes farthest stop first,
//    then on to the nearest stop each time.
// 4. A lorry carries at most LORRY_MAX_PANELS panels: a run over that goes out on more lorries
//    (same day, same warehouse), and one customer over it is split across lorries, the first
//    lorries full, each stop carrying its own panel count (the inverter and battery go on the
//    first lorry).

import { distanceKm, postcodeCoordinates, type Coordinates } from "@/lib/postcode-coords";
import { withPanelCount } from "@/lib/panel-utils";

export const NEAR_KM = 15;
export const FAR_KM = 80;
export const DAYS_BEFORE_INSTALL = 2;
export const EARLY_DEPARTURE = "06:00";
export const NORMAL_DEPARTURE = "09:00";
export const LORRY_MAX_PANELS = 110;

export type ProposeStop = {
  jobId: string;
  installDate: string;
  postcode: string;
  town: string;
  // The customer's panel count and their Panel text ("161 Jinko 650W"); 0 / "" when unknown.
  panels?: number;
  panelText?: string;
};

export type ProposeWarehouse = { name: string; address: string };

export type PlannedRun = {
  deliveryDate: string;
  warehouse: string;
  departureTime: string;
  jobIds: string[];
  // A customer split across lorries: this lorry's own Panel / Inverter / Battery for them.
  stopItems?: Record<string, { panel: string; inverter?: string; battery?: string }>;
};

// One area's stops (in delivery order) packed onto lorries of at most LORRY_MAX_PANELS panels.
export function packLorries(
  stops: { jobId: string; panels?: number; panelText?: string }[],
): { jobIds: string[]; stopItems?: PlannedRun["stopItems"] }[] {
  const lorries: { jobIds: string[]; panels: number; stopItems?: PlannedRun["stopItems"] }[] = [];
  let current: (typeof lorries)[number] | null = null;
  const open = () => {
    current = { jobIds: [], panels: 0 };
    lorries.push(current);
    return current;
  };
  for (const stop of stops) {
    const panels = Math.max(0, stop.panels ?? 0);
    if (panels > LORRY_MAX_PANELS) {
      // Split: full lorries first, the rest on the last one.
      let left = panels;
      let first = true;
      while (left > 0) {
        const load = Math.min(LORRY_MAX_PANELS, left);
        const lorry = open();
        lorry.jobIds.push(stop.jobId);
        lorry.panels = load;
        lorry.stopItems = {
          [stop.jobId]: first
            ? { panel: withPanelCount(stop.panelText, load) }
            : { panel: withPanelCount(stop.panelText, load), inverter: "", battery: "" },
        };
        first = false;
        left -= load;
      }
      // The last lorry's spare room still takes the next customers.
      current = lorries[lorries.length - 1];
      continue;
    }
    const lorry: (typeof lorries)[number] =
      current && (current as (typeof lorries)[number]).panels + panels <= LORRY_MAX_PANELS
        ? (current as (typeof lorries)[number])
        : open();
    lorry.jobIds.push(stop.jobId);
    lorry.panels += panels;
  }
  return lorries.map(({ jobIds, stopItems }) => (stopItems ? { jobIds, stopItems } : { jobIds }));
}

// Rough state centres for postcodes the town table does not know (the table
// covers Johor), so an out-of-state address still reads as far away.
const BY_STATE_PREFIX: Record<string, Coordinates> = {
  "40": { lat: 3.07, lng: 101.52 }, // Selangor (Shah Alam)
  "41": { lat: 3.04, lng: 101.45 }, // Selangor (Klang)
  "42": { lat: 2.95, lng: 101.45 }, // Selangor
  "43": { lat: 2.99, lng: 101.75 }, // Selangor (Kajang, Seri Kembangan)
  "44": { lat: 3.33, lng: 101.25 }, // Selangor
  "45": { lat: 3.4, lng: 101.2 }, // Selangor
  "46": { lat: 3.1, lng: 101.62 }, // Petaling Jaya
  "47": { lat: 3.07, lng: 101.6 }, // Subang, Puchong
  "48": { lat: 3.25, lng: 101.65 }, // Selangor (Rawang)
  "50": { lat: 3.14, lng: 101.69 }, // Kuala Lumpur
  "51": { lat: 3.14, lng: 101.69 },
  "52": { lat: 3.18, lng: 101.65 },
  "53": { lat: 3.2, lng: 101.72 },
  "54": { lat: 3.14, lng: 101.71 },
  "55": { lat: 3.13, lng: 101.72 },
  "56": { lat: 3.1, lng: 101.74 },
  "57": { lat: 3.07, lng: 101.69 },
  "58": { lat: 3.1, lng: 101.68 },
  "59": { lat: 3.12, lng: 101.67 },
  "60": { lat: 3.15, lng: 101.6 },
  "62": { lat: 2.93, lng: 101.69 }, // Putrajaya
  "63": { lat: 2.92, lng: 101.65 }, // Cyberjaya
  "70": { lat: 2.72, lng: 101.94 }, // Negeri Sembilan (Seremban)
  "71": { lat: 2.6, lng: 101.9 },
  "72": { lat: 2.73, lng: 102.25 },
  "73": { lat: 2.75, lng: 102.4 },
  "75": { lat: 2.2, lng: 102.25 }, // Melaka
  "76": { lat: 2.25, lng: 102.2 },
  "77": { lat: 2.3, lng: 102.4 },
  "78": { lat: 2.4, lng: 102.2 },
};

export function postcodeIn(text: string): string {
  return text.match(/\b\d{5}\b/)?.[0] ?? "";
}

export function locate(postcode: string): Coordinates | null {
  return postcodeCoordinates(postcode) ?? BY_STATE_PREFIX[postcode.slice(0, 2)] ?? null;
}

// "2026-12-16" minus days (a Sunday is kept: deliveries can go out on Sundays).
export function deliveryDateFor(installDate: string): string {
  const date = new Date(`${installDate.slice(0, 10)}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - DAYS_BEFORE_INSTALL);
  return date.toISOString().slice(0, 10);
}

function townKey(stop: ProposeStop): string {
  const town = stop.town.trim().toLowerCase().replace(/\s+/g, " ");
  return town || stop.postcode || `job:${stop.jobId}`;
}

type Located = ProposeStop & { coords: Coordinates | null };

function nearestWarehouse(
  point: Coordinates | null,
  warehouses: { name: string; coords: Coordinates | null }[],
): { name: string; coords: Coordinates | null; km: number | null } {
  // An address that cannot be placed on the map (no postcode) goes to the JB warehouse, where
  // most customers are; the first warehouse in the list only when there is no JB one.
  const fallback =
    warehouses.find((warehouse) => /\bjb\b|johor/i.test(warehouse.name)) ?? warehouses[0];
  let best: { name: string; coords: Coordinates | null; km: number | null } = {
    name: fallback?.name ?? "",
    coords: fallback?.coords ?? null,
    km: null,
  };
  if (!point) return best;
  for (const warehouse of warehouses) {
    if (!warehouse.coords) continue;
    const km = distanceKm(point, warehouse.coords);
    if (best.km === null || km < best.km) best = { ...warehouse, km };
  }
  return best;
}

function closest(a: Located[], b: Located[]): number {
  let best = Infinity;
  for (const x of a) {
    if (!x.coords) continue;
    for (const y of b) {
      if (!y.coords) continue;
      best = Math.min(best, distanceKm(x.coords, y.coords));
    }
  }
  return best;
}

function centre(stops: Located[]): Coordinates | null {
  const known = stops.filter((s) => s.coords) as (Located & { coords: Coordinates })[];
  if (!known.length) return null;
  return {
    lat: known.reduce((sum, s) => sum + s.coords.lat, 0) / known.length,
    lng: known.reduce((sum, s) => sum + s.coords.lng, 0) / known.length,
  };
}

// Farthest from the warehouse first, then the nearest stop each time; stops
// with no known location go last, in installation-date order.
export function orderStops(stops: Located[], from: Coordinates | null): Located[] {
  const known = stops.filter((s) => s.coords);
  const unknown = stops
    .filter((s) => !s.coords)
    .sort((a, b) => a.installDate.localeCompare(b.installDate));
  if (!known.length) return unknown;
  const remaining = [...known];
  let first = 0;
  if (from) {
    remaining.forEach((stop, index) => {
      if (distanceKm(from, stop.coords!) > distanceKm(from, remaining[first].coords!)) first = index;
    });
  }
  const ordered = [remaining.splice(first, 1)[0]];
  while (remaining.length) {
    const last = ordered[ordered.length - 1].coords!;
    let next = 0;
    remaining.forEach((stop, index) => {
      if (distanceKm(last, stop.coords!) < distanceKm(last, remaining[next].coords!)) next = index;
    });
    ordered.push(remaining.splice(next, 1)[0]);
  }
  return [...ordered, ...unknown];
}

export function planDeliveryRuns(
  stops: ProposeStop[],
  warehouseList: ProposeWarehouse[],
): PlannedRun[] {
  const warehouses = warehouseList.map((w) => ({
    name: w.name,
    coords: locate(postcodeIn(w.address)),
  }));
  const byDay = new Map<string, Located[]>();
  for (const stop of stops) {
    if (!stop.installDate) continue;
    const day = deliveryDateFor(stop.installDate);
    byDay.set(day, [...(byDay.get(day) ?? []), { ...stop, coords: locate(stop.postcode) }]);
  }

  const runs: PlannedRun[] = [];
  for (const [deliveryDate, dayStops] of [...byDay.entries()].sort()) {
    // 1. Same postcode town together.
    const byTown = new Map<string, Located[]>();
    for (const stop of dayStops) {
      const key = townKey(stop);
      byTown.set(key, [...(byTown.get(key) ?? []), stop]);
    }
    let areas = [...byTown.values()];
    // Nearby customers in other postcodes join them.
    for (let merged = true; merged; ) {
      merged = false;
      outer: for (let i = 0; i < areas.length; i += 1) {
        for (let j = i + 1; j < areas.length; j += 1) {
          if (closest(areas[i], areas[j]) <= NEAR_KM) {
            areas[i] = [...areas[i], ...areas[j]];
            areas.splice(j, 1);
            merged = true;
            break outer;
          }
        }
      }
    }
    // 3. A far customer on their own rides with the nearest run that day.
    const isFarAlone = (area: Located[]) => {
      if (area.length !== 1 || !area[0].coords) return false;
      const km = nearestWarehouse(area[0].coords, warehouses).km;
      return km !== null && km >= FAR_KM;
    };
    const far = areas.filter(isFarAlone);
    areas = areas.filter((area) => !isFarAlone(area));
    for (const lone of far) {
      if (!areas.length) {
        areas.push(lone);
        continue;
      }
      let best = 0;
      areas.forEach((area, index) => {
        if (closest(lone, area) < closest(lone, areas[best])) best = index;
      });
      areas[best] = [...areas[best], ...lone];
    }

    for (const area of areas) {
      const warehouse = nearestWarehouse(centre(area), warehouses);
      const ordered = orderStops(area, warehouse.coords);
      const farthestKm = warehouse.coords
        ? Math.max(
            0,
            ...area
              .filter((s) => s.coords)
              .map((s) => distanceKm(warehouse.coords!, s.coords!)),
          )
        : 0;
      for (const lorry of packLorries(ordered)) {
        runs.push({
          deliveryDate,
          warehouse: warehouse.name,
          departureTime: farthestKm >= FAR_KM ? EARLY_DEPARTURE : NORMAL_DEPARTURE,
          ...lorry,
        });
      }
    }
  }
  return runs;
}
