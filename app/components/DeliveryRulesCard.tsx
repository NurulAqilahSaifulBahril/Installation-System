"use client";

import { useState } from "react";
import { ChevronDown, ChevronUp, ClipboardList } from "lucide-react";
import {
  DAYS_BEFORE_INSTALL,
  EARLY_DEPARTURE,
  FAR_KM,
  LORRY_MAX_PANELS,
  NEAR_KM,
  NORMAL_DEPARTURE,
} from "@/lib/delivery-propose";

// The planning rules in lib/delivery-propose.ts and lib/delivery-auto-plan.ts, in plain words.
// The numbers come from the planning itself; a rule changed there needs its line changed here.
const RULES: { title: string; lines: string[] }[] = [
  {
    title: "Week and dates",
    lines: [
      "A delivery week runs Sunday to Saturday.",
      `Stock goes out ${DAYS_BEFORE_INSTALL} days before the installation. Sunday deliveries are allowed.`,
      "A delivery on the installation day itself needs a remark.",
    ],
  },
  {
    title: "Who is on Propose Delivery",
    lines: [
      "Customers on next week's Propose to Install, and those already booked to install next week.",
      "A customer you remove is not added back for that week.",
      "If the Google Sheet already has the customer's delivery within 7 days, the sheet's run is kept.",
    ],
  },
  {
    title: "Grouping and route",
    lines: [
      `Same town, or within ${NEAR_KM} km: one run, when the delivery day is the same.`,
      `A customer ${FAR_KM} km or more away and alone joins the nearest run that day.`,
      "The farthest stop goes first, then the nearest next stop.",
    ],
  },
  {
    title: "Lorry load",
    lines: [
      `One lorry carries at most ${LORRY_MAX_PANELS} panels. More than that is split across lorries.`,
      "For a split customer, the inverter and battery go on the first lorry.",
      "Moving customers by hand does not check the limit, so look at the PCS total.",
    ],
  },
  {
    title: "Warehouse and time",
    lines: [
      "A run leaves from the warehouse nearest its customers.",
      "An address that cannot be located goes to JB Warehouse.",
      `Departure is ${NORMAL_DEPARTURE}, or ${EARLY_DEPARTURE} when a stop is ${FAR_KM} km or more away.`,
    ],
  },
  {
    title: "Moving to Arranged Delivery",
    lines: [
      "A run moves to Arranged Delivery by itself once its week has passed.",
      "Until then it stays on Propose Delivery, where you can still change it.",
    ],
  },
];

// The card after Complete Installation on the Delivery Schedule; a click opens the notes below the cards.
export default function DeliveryRulesCard() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className={`metric metric-clickable delivery-rules-card${open ? " metric-selected" : ""}`}
        aria-expanded={open}
        aria-controls="delivery-rules-notes"
        onClick={() => setOpen((current) => !current)}
      >
        <div>
          <span>Delivery Schedule Rules</span>
          <strong>
            {open ? "Hide notes" : "View notes"}
            {open ? <ChevronUp size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />}
          </strong>
          <small>How delivery runs are planned</small>
        </div>
        <div className="metric-icon">
          <ClipboardList size={18} />
        </div>
      </button>
      {open && (
        <div id="delivery-rules-notes" className="delivery-rules-notes" role="region" aria-label="Delivery Schedule rules">
          {RULES.map((rule) => (
            <div key={rule.title}>
              <h3>{rule.title}</h3>
              <ul>
                {rule.lines.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
