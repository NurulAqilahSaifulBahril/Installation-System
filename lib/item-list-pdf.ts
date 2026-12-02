// The Item List PDF downloaded from Stock Out is a picture of the page (no text to read), so it
// also carries the quantities in its "Keywords" property, out of sight. Uploading that PDF
// reads them back exactly, with no text recognition. Used on the page (download) and the
// server (upload).

export type ItemListData = {
  job: string;
  customer: string;
  mountSystem: "mibet" | "winstar";
  // Part / item name -> quantity, as the Item List shows it.
  mounting: Record<string, string>;
  electrical: Record<string, string>;
};

const PREFIX = "EternalgyItemList:v1:";

// Plain ASCII (percent-encoded, brackets too) so it survives inside a PDF string.
export function encodeItemList(data: ItemListData): string {
  return PREFIX + encodeURIComponent(JSON.stringify(data)).replace(/\(/g, "%28").replace(/\)/g, "%29");
}

export function decodeItemList(keywords: string | undefined | null): ItemListData | null {
  const at = (keywords ?? "").indexOf(PREFIX);
  if (at < 0) return null;
  try {
    const raw = JSON.parse(decodeURIComponent(keywords!.slice(at + PREFIX.length).trim())) as Partial<ItemListData>;
    const qtys = (value: unknown): Record<string, string> =>
      Object.fromEntries(
        Object.entries(value && typeof value === "object" ? (value as Record<string, unknown>) : {})
          .map(([name, qty]) => [name, String(qty ?? "").trim()])
          .filter(([, qty]) => qty !== ""),
      );
    return {
      job: String(raw.job ?? ""),
      customer: String(raw.customer ?? ""),
      mountSystem: raw.mountSystem === "winstar" ? "winstar" : "mibet",
      mounting: qtys(raw.mounting),
      electrical: qtys(raw.electrical),
    };
  } catch {
    return null;
  }
}

// A PDF with real text (typed, not scanned): each known item name followed by a number.
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// "Mid clamp 20 End clamp 8" -> Mid clamp: 20, End clamp: 8. Longer names are matched first so
// "Tile hook (130mm)" is not read as "Tile hook". A number glued to letters ("2P") is not a qty.
export function readQuantities(text: string, names: string[]): { name: string; qty: number }[] {
  let rest = ` ${text.replace(/\s+/g, " ")} `;
  const found: { name: string; qty: number }[] = [];
  [...names]
    .sort((a, b) => b.length - a.length)
    .forEach((name) => {
      const pattern = new RegExp(`(^|[^A-Za-z0-9])${escape(name).replace(/\s+/g, "\\s*")}\\s*[:\\-]?\\s*(\\d{1,4})(?![\\w.])`, "i");
      const match = rest.match(pattern);
      if (!match || match.index === undefined) return;
      const qty = Number(match[2]);
      if (qty > 0) found.push({ name, qty });
      // Blank the matched text out so a shorter name cannot read it again.
      rest = rest.slice(0, match.index) + " ".repeat(match[0].length) + rest.slice(match.index + match[0].length);
    });
  return found;
}

