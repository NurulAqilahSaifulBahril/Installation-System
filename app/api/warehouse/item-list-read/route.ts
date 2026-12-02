import { extractText, getDocumentProxy } from "unpdf";
import { NextResponse } from "next/server";
import { AuthError } from "@/lib/auth";
import { requireUser } from "@/lib/warehouse-auth";
import { decodeItemList, readQuantities } from "@/lib/item-list-pdf";
import { COMMERCIAL_GROUPS, ELECTRICAL_GROUPS, MOUNTING_SYSTEMS } from "@/lib/warehouse-sample";

export const dynamic = "force-dynamic";

// Reads an uploaded Item List PDF (one customer) and returns its quantities by the system's own
// part names. Read on this server only (no outside service). Nothing is saved here: the Item List
// window shows the result next to the current values and saves only when Fill in is pressed.
//
//  1. An Item List downloaded from Stock Out carries its quantities in the PDF's Keywords
//     property (lib/item-list-pdf): read back exactly.
//  2. Otherwise a PDF with real text (e.g. typed in Excel / Word and saved as PDF): each known
//     item name followed by a number is taken as that item's quantity.
// A scanned or photographed PDF has neither, so nothing can be read from it.

const MAX_BYTES = 10 * 1024 * 1024;

const MOUNT_NAMES = Array.from(new Set(MOUNTING_SYSTEMS.flatMap((s) => s.groups.flatMap((g) => g.parts.map((p) => p.name)))));
const ELEC_NAMES = Array.from(new Set([...ELECTRICAL_GROUPS, ...COMMERCIAL_GROUPS].flatMap((g) => g.parts)));
const WINSTAR_ONLY = /L-bracket/i;

type Item = { name: string; qty: number };
export type ItemListReadResult = {
  source: "system" | "text";
  // The job the PDF was downloaded for (system PDFs only), so the right customer is filled in.
  job: string;
  customerName: string;
  mountingSystem: "mibet" | "winstar" | "unknown";
  mounting: Item[];
  electrical: Item[];
  unmatched: string[];
};

const toItems = (record: Record<string, string>): Item[] =>
  Object.entries(record)
    .map(([name, qty]) => ({ name, qty: Math.round(Number(qty)) }))
    .filter((item) => Number.isFinite(item.qty) && item.qty > 0);

export async function POST(request: Request) {
  try {
    await requireUser();
  } catch (error) {
    const status = error instanceof AuthError ? error.status : 401;
    return NextResponse.json({ error: "Not signed in." }, { status });
  }

  let file: File;
  try {
    const form = await request.formData();
    const value = form.get("file");
    if (!(value instanceof File)) throw new Error("no file");
    file = value;
  } catch {
    return NextResponse.json({ error: "Choose a PDF file to upload." }, { status: 400 });
  }
  if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) {
    return NextResponse.json({ error: "Only PDF files can be read." }, { status: 400 });
  }
  if (file.size > MAX_BYTES) {
    return NextResponse.json({ error: "The PDF is over 10 MB." }, { status: 400 });
  }

  try {
    const pdf = await getDocumentProxy(new Uint8Array(await file.arrayBuffer()));

    // 1. An Item List downloaded from Stock Out: its own quantities.
    const meta = await pdf.getMetadata().catch(() => null);
    const keywords = (meta?.info as { Keywords?: string } | undefined)?.Keywords;
    const saved = decodeItemList(keywords);
    if (saved) {
      const mounting = toItems(saved.mounting).filter((item) => MOUNT_NAMES.includes(item.name));
      const electrical = toItems(saved.electrical).filter((item) => ELEC_NAMES.includes(item.name));
      const unknown = [...toItems(saved.mounting), ...toItems(saved.electrical)]
        .filter((item) => !MOUNT_NAMES.includes(item.name) && !ELEC_NAMES.includes(item.name))
        .map((item) => `${item.name}: ${item.qty}`);
      return NextResponse.json({
        source: "system",
        job: saved.job,
        customerName: saved.customer,
        mountingSystem: saved.mountSystem,
        mounting,
        electrical,
        unmatched: unknown,
      } satisfies ItemListReadResult);
    }

    // 2. A PDF with real text.
    const { text } = await extractText(pdf, { mergePages: true });
    const allText = Array.isArray(text) ? text.join(" ") : text;
    if (!allText.trim()) {
      return NextResponse.json(
        {
          error:
            "This PDF has no readable text (it is a scan or picture). Upload an Item List downloaded from this system, or one typed and saved as PDF.",
        },
        { status: 422 },
      );
    }
    // Mounting is read first, between its heading and the Electrical heading when both are there,
    // so the Clamp group's "Breaker" is not taken from the electrical breakers.
    const elecAt = allText.search(/electric(al)?\s+item/i);
    const mountPart = elecAt > 0 ? allText.slice(0, elecAt) : allText;
    const elecPart = elecAt > 0 ? allText.slice(elecAt) : allText;
    const mounting = readQuantities(mountPart, MOUNT_NAMES);
    const electrical = readQuantities(elecPart, ELEC_NAMES);
    const customer = allText.match(/customer(?:\s*name)?\s*[:\-]\s*([^\n]{2,60}?)(?:\s{2,}|\s+(?:phone|tel|address|agent|invoice)\b|$)/i);
    return NextResponse.json({
      source: "text",
      job: "",
      customerName: customer?.[1]?.trim() ?? "",
      mountingSystem: WINSTAR_ONLY.test(mountPart) ? "winstar" : mounting.length > 0 ? "mibet" : "unknown",
      mounting,
      electrical,
      unmatched: [],
    } satisfies ItemListReadResult);
  } catch (error) {
    console.error("[warehouse/item-list-read] could not read the PDF", error);
    return NextResponse.json({ error: "This PDF could not be opened (it may be damaged or locked)." }, { status: 422 });
  }
}
