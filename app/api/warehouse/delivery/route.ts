import { NextResponse } from "next/server";
import { warehouseJobs } from "@/lib/warehouse-jobs";
import { AuthError } from "@/lib/auth";
import { requireUser } from "@/lib/warehouse-auth";
import { readOpsState } from "@/lib/ops-store";
import { cleanDeliveryStockRemark } from "@/lib/delivery-remark";
import { isSedaApproved } from "@/lib/types";
import { formatPanelDisplay, panelCountFromText } from "@/lib/panel-utils";
import type { InstallationJob } from "@/lib/types";

export const dynamic = "force-dynamic";

// Read-only copy of the dashboard's "Delivery Schedule" for the Inventory Management page's
// Project Team > Delivery Schedule tab.
//
// Same lock as /api/warehouse/arranged: /warehouse is a public page whose own sign-in is only a
// front-end gate, so this route needs a signed-in session. Customer name, phone and address are
// returned.

export type DeliveryCustomer = {
  jobId: string;
  invoice: string;
  name: string;
  phone: string;
  // The Scheduling system's customer pop-up: email, SEDA approval, 2nd payment, % paid.
  email: string;
  seda: string;
  secondPaymentDate: string;
  paymentPercent: number;
  address: string;
  agent: string;
  phase: string;
  panel: string;
  inverter: string;
  // The stop's battery as written on the Scheduling system's Delivery Schedule ("" = none).
  batteryText: string;
  // Crossed out in the Google Sheet (cancelled): shown struck through under the cell.
  inverterStruck?: string;
  batteryStruck?: string;
  // Set when this stop holds only the items an earlier trip left pending: that trip's date.
  pendingFrom?: string;
  etaDate: string;
  etaTime: string;
  installDate: string;
  installTime: string;
  team: string;
  // The Installation Date hover card, as on the dashboard: its title ("Team 2", "Team 3
  // (Proposed)", ...), the proposed slot ("AM" / "PM", proposals only) and the teams.
  teamTitle: string;
  proposedSlot: string;
  installTeam: string;
  wiringTeam: string;
  supervisor: string;
  // ETA typed for this stop (else it follows the run's date / departure time, shown lighter).
  etaDateSet: boolean;
  etaTimeSet: boolean;
  // Colour class of the Scheduling Team cell, as on the dashboard ("team-2", "team-default", …).
  teamClass: string;
  remark: string;
  atap: boolean;
  battery: boolean;
  ev: boolean;
  om: boolean;
  kohKengKiat: boolean;
  isWarehouse: boolean;
};

export type DeliveryRunPayload = {
  id: string;
  status: "proposed" | "arranged";
  // Made by hand (not synced from the Google Sheet): its date can move and customers can be added.
  manual: boolean;
  name: string;
  deliveryDate: string;
  departureTime: string;
  weekLabel: string;
  warehouse: string;
  deliveryPic: string;
  contactNumber: string;
  // The lorry on the sheet ("Lorry 2") and its plate from the run header ("WJX 3918").
  deliveryTeam: string;
  plateNumber: string;
  isWarehouse: boolean;
  // Colour class of the run band, as on the dashboard ("rti-team-2", "rti-team-warehouse", …).
  teamClass: string;
  order: number | null;
  totalPanels: number;
  customers: DeliveryCustomer[];
};

export type DeliveryAssignableJob = {
  jobId: string;
  name: string;
  invoice: string;
  address: string;
  agent: string;
  city: string;
};

type RawRun = {
  id?: string;
  name?: string;
  deliveryDate?: string;
  departureTime?: string;
  weekLabel?: string;
  warehouse?: string;
  deliveryTeam?: string;
  deliveryPic?: string;
  contactNumber?: string;
  // Lorry plate read from the run header on the sheet ("WJX 3918").
  plateNumber?: string;
  isWarehouseTransfer?: boolean;
  order?: number;
  jobIds?: string[];
  // What each stop carries on this trip (the delivery sheet's Panel / Inverter / Battery cells,
  // saved by the Scheduling system's sync): by job id. A battery-only stop has no panel or
  // inverter here even though its invoice has them.
  stopItems?: Record<string, {
    panel?: string;
    inverter?: string;
    battery?: string;
    etaDate?: string;
    etaTime?: string;
    remark?: string;
    address?: string;
    customerName?: string;
    agentName?: string;
    phase?: string;
    // This trip's own installation date from the sheet (col J), even when blank.
    installDate?: string;
    installTime?: string;
    // Inverter / battery crossed out in the sheet (cancelled), shown struck through.
    inverterStruck?: string;
    batteryStruck?: string;
    // Added with an earlier trip already on record: the earlier trip's date.
    pendingFrom?: string;
  }>;
  manual?: boolean;
};

type RawGroup = {
  name?: string;
  teamLabel?: string;
  installationDate?: string;
  installationTeam?: string;
  wiringTeam?: string;
  supervisor?: string;
  supervisors?: string[];
  jobIds?: string[];
};

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

// Same reading as the dashboard's Phase column.
function phaseOf(job: Record<string, unknown>): string {
  const p = str(job.phase).toLowerCase();
  if (p.includes("single") || p === "1") return "Single";
  if (p.includes("three") || p === "3") return "Three";
  const text = `${str(job.inverterBattery)} ${str(job.installationRemarks)}`.toLowerCase();
  if (/three[\s-]phase|3[\s-]phase/.test(text)) return "Three";
  if (/single[\s-]phase|1[\s-]phase/.test(text)) return "Single";
  return "";
}

// A stop's panels: its own Panel cell for this trip when it has one (a customer split over two
// lorries counts 110 on one and 51 on the other), else the invoice quantity, else its panel text
// ("161 Jinko 650W" and "42X 650W …" both read).
function panelCount(job: Record<string, unknown>, panelText: string, ownStop: boolean): number {
  if (ownStop) return panelCountFromText(panelText);
  const qty = job.panelQuantity;
  if (typeof qty === "number" && qty > 0) return qty;
  return panelCountFromText(panelText);
}

// Teams with their own colour on the dashboard.
const STANDARD_TEAMS = [0, 1, 2, 3, 4, 6, 7];

function teamNumber(text: string, fallback = ""): number | null {
  const m = text.match(/\bteam\s*(\d+)\b/i) || fallback.match(/\b(\d+)\b/);
  return m ? Number(m[1]) : null;
}

type Placement = { jobId?: string; team?: number; slot?: string };

function isWarehouseJob(job: Record<string, unknown>): boolean {
  if (job.isWarehouseTransfer) return true;
  const name = str(job.customerName).toLowerCase();
  const addr = str(job.address).toLowerCase();
  const rem = `${str(job.remarks)} ${str(job.stockDetails)}`.toLowerCase();
  if (name.includes("pick up from") || name.includes("pickup from")) return true;
  if (addr.includes("drop off")) return true;
  if (name.includes("warehouse") && (addr.includes("warehouse") || addr.includes("office"))) return true;
  if (rem.includes("warehouse transfer") || rem.includes("lorry transfer")) return true;
  return false;
}

export async function GET(request: Request) {
  try {
    await requireUser();
  } catch (error) {
    const status = error instanceof AuthError ? error.status : 401;
    return NextResponse.json({ error: "Not signed in." }, { status });
  }

  // The runs (who is on which lorry, driver, plate) are read fresh from the ops state every time;
  // customer details come from the inventory's job copy (see lib/warehouse-jobs).
  let opsAndJobs: [Awaited<ReturnType<typeof readOpsState>>, InstallationJob[]];
  try {
    opsAndJobs = await Promise.all([readOpsState(), warehouseJobs(request.url)]);
  } catch {
    return NextResponse.json({ error: "Could not load jobs." }, { status: 502 });
  }
  const [{ state }, jobs] = opsAndJobs;
  const jobById = new Map(jobs.map((job) => [job.id, job as unknown as Record<string, unknown>]));
  const updates = state.jobUpdates as Record<string, Record<string, unknown>>;
  const groupByJobId = new Map<string, RawGroup>();
  (state.groups as RawGroup[]).forEach((group) => (group.jobIds ?? []).forEach((id) => groupByJobId.set(id, group)));
  // Customer Scheduling's proposed placements (shown as "Team N (Proposed)").
  const placementByJobId = new Map<string, Placement>();
  const placements = (state.scheduleDraft as { placements?: Placement[] }).placements ?? [];
  placements.forEach((p) => {
    if (p.jobId && !placementByJobId.has(p.jobId)) placementByJobId.set(p.jobId, p);
  });

  // Every dated run, as on the Scheduling system (no longer only 12 weeks back to 4 ahead).
  const mapRuns = (rawRuns: RawRun[], status: DeliveryRunPayload["status"]): DeliveryRunPayload[] => rawRuns
    .filter((run) => Boolean(str(run.deliveryDate).slice(0, 10)))
    .map((run) => {
      const deliveryDate = str(run.deliveryDate).slice(0, 10);
      const departureTime = str(run.departureTime) || "09:00";
      let totalPanels = 0;
      let anyWarehouseJob = false;
      const customers: DeliveryCustomer[] = [];
      (run.jobIds ?? []).forEach((jobId) => {
        const base = jobById.get(jobId);
        const update = updates[jobId] ?? {};
        // Jobs only kept in the dashboard (warehouse transfers, custom stops) live in the
        // saved updates alone; like the dashboard, they need a name or an address.
        if (!base && !str(update.customerName) && !str(update.address)) return;
        const job: Record<string, unknown> = { ...(base ?? {}), ...update };
        const group = groupByJobId.get(jobId);
        const placement = placementByJobId.get(jobId);
        // The stop's own items when the Scheduling system has them for this trip, else the job's.
        const stopItem = run.stopItems?.[jobId];
        // The invoice's panel line when the trip has none of its own, read the same way as the
        // Scheduling system's Panel column.
        const panel = stopItem?.panel !== undefined ? str(stopItem.panel) : formatPanelDisplay(job as unknown as InstallationJob);
        totalPanels += panelCount(job, panel, stopItem?.panel !== undefined);
        const warehouseJob = isWarehouseJob(job);
        if (warehouseJob) anyWarehouseJob = true;
        const visits = Array.isArray(job.visits) ? (job.visits as { date?: string; time?: string }[]) : [];
        // The sheet's own installation date for this trip comes first (even blank), as on the
        // Scheduling system; otherwise the arranged group, the proposal, then the job.
        const sheetInstall = stopItem?.installDate !== undefined;
        const installDate = sheetInstall
          ? str(stopItem?.installDate).slice(0, 10)
          : (
              str(group?.installationDate) ||
              str((placement as { date?: string } | undefined)?.date) ||
              str(job.preferredInstallationDate) ||
              str(job.installationDate) ||
              str(visits[0]?.date)
            ).slice(0, 10);
        const installTime = sheetInstall
          ? str(stopItem?.installTime)
          : installDate
            ? str(visits.find((v) => v.date === installDate)?.time) ||
              (str(job.preferredInstallationDate).slice(0, 10) === installDate ? str(job.preferredInstallationTime) : "")
            : "";
        // Scheduling Team text and colour, worked out as on the dashboard.
        const jobTeams = Array.isArray(job.teams) ? (job.teams as { role?: string; teamName?: string }[]) : [];
        const installTeam = str(group?.installationTeam) || str(jobTeams.find((t) => t.role === "roof")?.teamName);
        const wiringTeam = str(group?.wiringTeam) || str(jobTeams.find((t) => t.role === "wiring")?.teamName);
        const rawTeam = group
          ? teamNumber(`${str(group.teamLabel)} ${str(group.name)} ${str(group.installationTeam)}`, str(group.teamLabel))
          : typeof placement?.team === "number"
            ? placement.team
            : null;
        const standard = rawTeam !== null && STANDARD_TEAMS.includes(rawTeam);
        const teamClass = standard
          ? `team-${rawTeam}`
          : group
            ? "team-default"
            : placement
              ? `team-${placement.team}`
              : "team-unassigned";
        const mainLabel = group
          ? str(group.teamLabel) || (standard ? `Team ${rawTeam}` : str(group.name))
          : placement
            ? `Team ${placement.team} (Proposed)`
            : "";
        const supervisor =
          (Array.isArray(group?.supervisors) && group.supervisors.length
            ? group.supervisors.filter(Boolean).join(", ")
            : str(group?.supervisor)) || str(jobTeams.find((t) => t.role === "supervisor")?.teamName);
        const teamTitle = group
          ? str(group.teamLabel) || (rawTeam !== null && standard ? `Team ${rawTeam}` : str(group.name) || "Arranged Installation")
          : placement
            ? `Team ${placement.team} (Proposed)`
            : "Installation Assignment";
        const teamParts: string[] = [];
        if (mainLabel) teamParts.push(mainLabel);
        if (installTeam) teamParts.push(`Installation Team: ${installTeam}`);
        if (wiringTeam) teamParts.push(`Wiring Team: ${wiringTeam}`);
        const remark = cleanDeliveryStockRemark(stopItem?.remark ?? str(job.stockDetails));
        const name = stopItem?.customerName !== undefined ? str(stopItem.customerName) : str(job.customerName);
        customers.push({
          jobId,
          invoice: str(job.invoiceNumber),
          name,
          phone: str(job.customerPhone),
          email: str(job.customerEmail),
          seda: str(job.sedaApprovedDate)
            ? str(job.sedaApprovedDate).slice(0, 10)
            : isSedaApproved(str(job.sedaStatus))
              ? "Approved"
              : str(job.sedaStatus) || "Pending",
          secondPaymentDate: str(job.secondPaymentDate).slice(0, 10),
          paymentPercent: typeof job.paymentPercent === "number" ? job.paymentPercent : Number(job.paymentPercent) || 0,
          address: stopItem?.address !== undefined ? str(stopItem.address) : str(job.address),
          agent: stopItem?.agentName !== undefined ? str(stopItem.agentName) : str(job.agentName).trim().toUpperCase(),
          phase: stopItem?.phase !== undefined ? str(stopItem.phase) : phaseOf(job),
          panel,
          inverter: stopItem?.inverter !== undefined
            ? str(stopItem.inverter)
            : str(job.inverterBattery).trim() ||
              str(job.derivedInverterModel) ||
              (str(job.inverter) === "Not available" ? "" : str(job.inverter)),
          batteryText: stopItem?.battery !== undefined
            ? str(stopItem.battery)
            : str(job.battery) && str(job.battery) !== "Not available"
              ? str(job.battery)
              : "",
          inverterStruck: str(stopItem?.inverterStruck) || undefined,
          batteryStruck: str(stopItem?.batteryStruck) || undefined,
          pendingFrom: str(stopItem?.pendingFrom) || undefined,
          etaDate: stopItem?.etaDate !== undefined ? str(stopItem.etaDate) || deliveryDate : str(job.arrivalDate) || deliveryDate,
          etaTime: stopItem?.etaDate !== undefined ? (str(stopItem.etaDate) ? str(stopItem.etaTime) : "") : str(job.arrivalTime) || departureTime,
          installDate,
          installTime,
          team: teamParts.join(", "),
          teamTitle,
          proposedSlot: !group && placement ? (str(placement.slot) || "am").toUpperCase() : "",
          installTeam: installTeam || (!group && placement ? `Team ${placement.team}` : ""),
          wiringTeam,
          supervisor,
          etaDateSet: stopItem?.etaDate !== undefined ? Boolean(str(stopItem.etaDate)) : Boolean(str(job.arrivalDate)),
          etaTimeSet: stopItem?.etaDate !== undefined ? Boolean(str(stopItem.etaDate) && str(stopItem.etaTime)) : Boolean(str(job.arrivalTime)),
          teamClass,
          remark,
          atap: /\(ATAP\)/i.test(name),
          battery: stopItem?.battery !== undefined ? Boolean(str(stopItem.battery).trim()) : Boolean(str(job.battery)) && str(job.battery) !== "Not available",
          ev: Boolean(str(job.evDetails)),
          om: /o\s*&\s*m/i.test(remark) || /o\s*&\s*m/i.test(str(job.installationRemarks)),
          kohKengKiat: /koh\s*keng\s*kiat/i.test(name),
          isWarehouse: warehouseJob,
        });
      });
      const runName = `${str(run.name)} ${str(run.deliveryTeam)}`.toLowerCase();
      const isWarehouseRun =
        Boolean(run.isWarehouseTransfer) ||
        runName.includes("warehouse transfer") ||
        runName.includes("lorry transfer") ||
        str(run.warehouse).toLowerCase() === "warehouse transfer" ||
        anyWarehouseJob;
      const runTeam = teamNumber(`${str(run.deliveryTeam)} ${str(run.name)}`, str(run.deliveryTeam));
      const runStandard = runTeam !== null && STANDARD_TEAMS.includes(runTeam);
      return {
        id: str(run.id),
        status,
        name: str(run.name),
        deliveryDate,
        departureTime,
        weekLabel: str(run.weekLabel),
        warehouse: str(run.warehouse),
        deliveryPic: str(run.deliveryPic),
        contactNumber: str(run.contactNumber),
        deliveryTeam: str(run.deliveryTeam),
        plateNumber: str(run.plateNumber),
        isWarehouse: isWarehouseRun,
        manual: typeof run.manual === "boolean" ? run.manual : !str(run.weekLabel) && !run.stopItems,
        teamClass: isWarehouseRun
          ? "rti-team-warehouse"
          : runStandard
            ? `rti-team-${runTeam}`
            : "rti-team-other rti-team-default",
        order: typeof run.order === "number" ? run.order : null,
        totalPanels,
        customers,
      };
    })
    .sort(
      (a, b) =>
        a.deliveryDate.localeCompare(b.deliveryDate) ||
        (a.order ?? 0) - (b.order ?? 0) ||
        a.departureTime.localeCompare(b.departureTime) ||
        a.name.localeCompare(b.name),
    );

  const runs = [
    ...mapRuns(state.proposedDeliveryRuns as RawRun[], "proposed"),
    ...mapRuns(state.deliveryRuns as RawRun[], "arranged"),
  ];

  const assignableJobs: DeliveryAssignableJob[] = jobs.map((job) => ({
    jobId: job.id,
    name: job.customerName || "",
    invoice: job.invoiceNumber || "",
    address: job.address || "",
    agent: job.agentName || "",
    city: job.city || "",
  }));

  const warehouseOptions = (state.warehouses as { name?: unknown }[])
    .map((warehouse) => (typeof warehouse?.name === "string" ? warehouse.name : ""))
    .filter(Boolean);
  // The full warehouse list, for the Warehouses table under the schedule.
  const warehouses = (state.warehouses as Record<string, unknown>[])
    .filter((warehouse) => warehouse && typeof warehouse === "object")
    .map((warehouse) => ({
      id: str(warehouse.id),
      name: str(warehouse.name),
      city: str(warehouse.city),
      address: str(warehouse.address),
    }));
  const lastScheduleSync = str((state as Record<string, unknown>).lastScheduleSync) || null;
  return NextResponse.json({ runs, assignableJobs, warehouseOptions, warehouses, lastScheduleSync });
}
