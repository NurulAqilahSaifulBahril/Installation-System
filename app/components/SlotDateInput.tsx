"use client";

import type { CSSProperties } from "react";

// The Delivery Schedule's date boxes (Slot on a run made by hand, and ETA): the date reads
// "20 Dec 2026" (a plain date box shows the browser's 20/12/2026), and a click opens the date
// picker. Used by both the Scheduling system and Inventory Management, so the two read the same.
const DATE_PLAIN = new Intl.DateTimeFormat("en-MY", { day: "numeric", month: "short", year: "numeric" });

export function slotDateLabel(iso: string): string {
  const date = new Date(`${iso.slice(0, 10)}T00:00:00`);
  return Number.isNaN(date.getTime()) ? iso : DATE_PLAIN.format(date);
}

export function SlotDateInput({
  value,
  onPick,
  style,
  bare = false,
  textClassName,
  title = "Delivery date for this run",
  ariaLabel = "Delivery date for this run",
  readOnly = false,
  allowClear = false,
}: {
  value: string;
  onPick: (iso: string) => void;
  style?: CSSProperties;
  // Inside a box of its own (the ETA box): no border or padding of its own.
  bare?: boolean;
  textClassName?: string;
  title?: string;
  ariaLabel?: string;
  readOnly?: boolean;
  // ETA: emptying the date clears it (the stop then follows the run's date again).
  allowClear?: boolean;
}) {
  return (
    <span className={`slot-date-box${bare ? " is-bare" : ""}${readOnly ? " is-readonly" : ""}`} style={style} title={title}>
      <span className={`slot-date-text${textClassName ? ` ${textClassName}` : ""}`}>
        {value ? slotDateLabel(value) : "Pick date"}
      </span>
      <input
        type="date"
        value={value || ""}
        aria-label={ariaLabel}
        readOnly={readOnly}
        disabled={readOnly}
        onClick={(event) => {
          event.stopPropagation();
          try {
            event.currentTarget.showPicker();
          } catch {
            // Older browsers: the box still takes typing and its own calendar button.
          }
        }}
        onChange={(event) => {
          const next = event.target.value;
          if (next === value) return;
          if (next || allowClear) onPick(next);
        }}
      />
    </span>
  );
}
