import type { InstallationJob } from "@/lib/types";

export function extractPanelBrand(text: string): string {
  if (!text) return "";
  if (/jinko/i.test(text)) return "Jinko";
  if (/astronergy/i.test(text)) return "Astronergy";
  if (/ja\s*solar/i.test(text)) return "JA Solar";
  if (/longi/i.test(text)) return "Longi";
  if (/trina/i.test(text)) return "Trina";
  if (/canadian/i.test(text)) return "Canadian Solar";
  return "";
}

/**
 * Extracts only the panel specification line from a potentially multiline text
 * (such as invoice package descriptions that include inverters, SEDA, mounting, cables, etc.).
 */
export function extractPanelLine(text: string | null | undefined): string {
  if (!text) return "";
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) return "";

  // 1. Look for line with solar panel brand/model/panel keywords, avoiding inverter/service components
  for (const line of lines) {
    const isSolarKeyword =
      /\b(panel|panels|jinko|jinkosolar|astronergy|longi|trina|ja\s*solar|canadian\s*solar|risen|topcon|bi-?facial|tiger\s*neo)\b/i.test(line);
    const isNotComponent =
      !/\b(inverter|battery|seda|tnb|smart\s*meter|skylift|mounting|cable|works|design|surveying|application)\b/i.test(line);
    if (isSolarKeyword && isNotComponent) {
      return line;
    }
  }

  // 2. Look for line starting with quantity like 11X or 11 pcs or (22+1)X, not an inverter/component
  for (const line of lines) {
    const isQty = /^\(?\d+(?:\+\d+)?\)?\s*(?:[xX×]|pcs|panels?\b)/i.test(line);
    const isNotComponent =
      !/\b(inverter|battery|seda|tnb|smart\s*meter|skylift|mounting|cable|works|design|surveying|application)\b/i.test(line);
    if (isQty && isNotComponent) {
      return line;
    }
  }

  return lines[0];
}

/**
 * Checks if a string is a detailed panel specification from the database,
 * such as "11X 650W JinkoSolar TIGER NEO 3.0 Panel N-Type TOPCon".
 */
export function isDetailedPanelLine(line: string | null | undefined): boolean {
  if (!line) return false;
  const trimmed = line.trim();
  const hasQtyLead = /^\(?\d+(?:\+\d+)?\)?\s*[xX×]\b/i.test(trimmed);
  const hasPanelKeywords =
    /\b(panel|topcon|tiger|bi-?facial|n-type|astronergy|longi|trina|jinko|solar)\b/i.test(trimmed);
  return hasQtyLead && hasPanelKeywords;
}

/**
 * Returns the exact panel column text for a job.
 * On both 'Arranged Installation' and 'Propose to Install',
 * prioritizes pulling the detailed panel line directly from the database
 * (example: '11X 650W JinkoSolar TIGER NEO 3.0 Panel N-Type TOPCon')
 * rather than truncating it or showing multiline invoice details.
 */
export function formatPanelDisplay(job: InstallationJob): string {
  // 1. Check packageName (which comes directly from database invoice_item package line)
  const pkgPanelLine = extractPanelLine(job.packageName);
  if (isDetailedPanelLine(pkgPanelLine)) {
    return pkgPanelLine;
  }

  // 2. Check powerOutput (if it has detailed panel line or multiline with panel line)
  const poPanelLine = extractPanelLine(job.powerOutput);
  if (isDetailedPanelLine(poPanelLine)) {
    return poPanelLine;
  }

  // 3. Check panelDetails
  const pdPanelLine = extractPanelLine(job.panelDetails);
  if (isDetailedPanelLine(pdPanelLine)) {
    return pdPanelLine;
  }

  // 4. If powerOutput was manually typed and not generic placeholder, use it
  if (poPanelLine && poPanelLine !== "Not available") {
    return poPanelLine;
  }

  // 5. If pkgPanelLine exists and is not an EV charger or generic label
  if (
    pkgPanelLine &&
    !/ev\s*charger/i.test(pkgPanelLine) &&
    pkgPanelLine !== "Not available" &&
    pkgPanelLine !== "Solar PV System"
  ) {
    return pkgPanelLine;
  }

  // 6. Fallback: synthesize from brand, quantity, rating if available
  const existing = poPanelLine || "";
  const brand =
    extractPanelBrand(existing) ||
    extractPanelBrand(job.packageName || "") ||
    extractPanelBrand(job.panelDetails || "") ||
    extractPanelBrand(job.remarks || "") ||
    extractPanelBrand(job.installationRemarks || "") ||
    extractPanelBrand(job.availabilityRemarks || "");

  const qty =
    job.panelQuantity ??
    (() => {
      const m = (job.packageName || existing).match(/(\d+)\s*(?:pcs|panels\b|[xX×]\b)/i);
      return m ? Number(m[1]) : null;
    })();

  const rating =
    job.panelRating ??
    (() => {
      const m = (job.packageName || existing).match(/(\d{3,4})\s*W(?:p|att)?\b/i);
      return m ? Number(m[1]) : null;
    })();

  if (qty && brand && rating) return `${qty} ${brand} ${rating}W`;
  if (qty && brand) return `${qty} ${brand}`;
  if (brand && rating) return `${brand} ${rating}W`;
  if (brand) return brand;
  if (qty && rating) return `${qty} × ${rating}W`;
  if (qty) return `${qty} panels`;
  if (rating) return `${rating}W`;
  return existing;
}

// The panel count written in one text: "161 Jinko 650W", "42X 650W JinkoSolar …", "20 pcs",
// "16 x 620W". 0 when it names none.
export function panelCountFromText(text: string | null | undefined): number {
  const value = (text ?? "").trim();
  if (!value) return 0;
  const patterns = [
    /^\(?(\d{1,3})\s+(?:pcs|panels?\b|[A-Za-z])/i,
    /(\d{1,3})\s*(?:pcs|panels?\b|[xX×]\b)/i,
    /(\d{1,3})\s*(?:[*xX×])\s*\d{3,4}\s*W?/i,
    /(\d{1,3})\s*(?:Jinko|LONGi|Trina|Canadian|Astronergy|JA\s*Solar|Risen|AE|Qcells|Mono|Poly|Bifacial)/i,
  ];
  for (const pattern of patterns) {
    const m = value.match(pattern);
    if (m) {
      const num = parseInt(m[1], 10);
      if (num > 0 && num < 300) return num;
    }
  }
  return 0;
}

// The same text with its panel count changed: "161 Jinko 650W" -> "110 Jinko 650W",
// "42X 650W …" -> "20X 650W …". A text with no count becomes "<n> panels".
export function withPanelCount(text: string | null | undefined, count: number): string {
  const value = (text ?? "").trim();
  if (/^\(?\d{1,3}\)?(?=\s|[xX×]|pcs)/i.test(value)) return value.replace(/^\(?\d{1,3}\)?/, String(count));
  if (/\d{1,3}\s*(?:[xX×]|pcs\b|panels?\b)/i.test(value)) return value.replace(/\d{1,3}(?=\s*(?:[xX×]|pcs\b|panels?\b))/i, String(count));
  return `${count} panels`;
}

// A job's panel count (its invoice quantity, else read from its panel texts), as the Scheduling
// system's Delivery Schedule totals it.
export function jobPanelQuantity(job: InstallationJob): number {
  if (job.panelQuantity && typeof job.panelQuantity === "number" && job.panelQuantity > 0) {
    return job.panelQuantity;
  }
  const texts = [
    job.powerOutput,
    job.packageName,
    job.remarks,
    job.installationRemarks,
    job.availabilityRemarks,
  ].filter(Boolean) as string[];

  for (const text of texts) {
    const leadNumMatch = text.match(/^(\d{1,3})\s+(?:pcs|panels?\b|[A-Za-z])/i);
    if (leadNumMatch) {
      const num = parseInt(leadNumMatch[1], 10);
      if (!isNaN(num) && num > 0 && num < 300) return num;
    }
    const explicitQtyMatch = text.match(/(\d{1,3})\s*(?:pcs|panels?\b|[xX×]\b)/i);
    if (explicitQtyMatch) {
      const num = parseInt(explicitQtyMatch[1], 10);
      if (!isNaN(num) && num > 0 && num < 300) return num;
    }
    const mulMatch = text.match(/(\d{1,3})\s*(?:[*xX×])\s*\d{3,4}\s*W?/i);
    if (mulMatch) {
      const num = parseInt(mulMatch[1], 10);
      if (!isNaN(num) && num > 0 && num < 300) return num;
    }
    const brandMatch = text.match(/(\d{1,3})\s*(?:Jinko|LONGi|Trina|Canadian|Astronergy|JA\s*Solar|Risen|AE|Qcells|Mono|Poly|Bifacial)/i);
    if (brandMatch) {
      const num = parseInt(brandMatch[1], 10);
      if (!isNaN(num) && num > 0 && num < 300) return num;
    }
  }

  for (const text of texts) {
    const firstNum = text.match(/\b(\d{1,3})\b/);
    if (firstNum) {
      const num = parseInt(firstNum[1], 10);
      if (!isNaN(num) && num > 0 && num <= 150) {
        return num;
      }
    }
  }

  return 0;
}
