import { createRequire } from "node:module";
import path from "node:path";
import type { Extracted, Flag, Line } from "./types.js";

/** A positioned run of text, as pdf.js reports it. */
export interface TextItem {
  str: string;
  x: number;
  y: number;
  width: number;
  size: number;
}

interface LayoutLine {
  y: number;
  size: number;
  cells: { x: number; end: number; text: string }[];
}

const require = createRequire(import.meta.url);
function standardFontDir(): string {
  const pkg = require.resolve("pdfjs-dist/package.json");
  // pdf.js wants a trailing forward slash, even on Windows.
  return path.join(path.dirname(pkg), "standard_fonts").replace(/\\/g, "/") + "/";
}

export async function extractPdf(data: Uint8Array, maxPages: number): Promise<Extracted> {
  const { getDocument, VerbosityLevel } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({
    data,
    standardFontDataUrl: standardFontDir(),
    verbosity: VerbosityLevel.ERRORS,
  });
  let doc;
  try {
    doc = await task.promise;
  } catch (e) {
    await task.destroy();
    const name = (e as Error).name;
    if (name === "PasswordException") throw new ExtractError("This PDF is password-protected. Remove the password and upload it again.");
    throw new ExtractError("This PDF couldn't be read. It may be damaged.");
  }
  try {
    if (doc.numPages > maxPages) {
      throw new ExtractError(`This PDF has ${doc.numPages} pages; the limit is ${maxPages}. Split it into smaller files.`);
    }
    const pages: TextItem[][] = [];
    const heights: number[] = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const [, y0 = 0, , y1 = 792] = page.view;
      heights.push(Math.abs(y1 - y0));
      const tc = await page.getTextContent();
      const items: TextItem[] = [];
      for (const it of tc.items) {
        if (!("str" in it) || !it.str) continue;
        const [a, b, c, d, e, f] = it.transform as number[];
        // Skip rotated text (watermarks, vertical labels): it scrambles reading order.
        if (Math.abs(b ?? 0) > 0.01 || Math.abs(c ?? 0) > 0.01) continue;
        items.push({ str: it.str, x: e ?? 0, y: f ?? 0, width: it.width, size: Math.abs(d ?? 0) || Math.abs(a ?? 0) || it.height });
      }
      pages.push(items);
      page.cleanup();
    }
    return layoutPages(pages, heights);
  } finally {
    await task.destroy();
  }
}

export class ExtractError extends Error {}

/**
 * Turn positioned text into reading-order lines. The goal is that tables
 * survive: cells on the same baseline separated by a wide gap become
 * "a | b | c" rows, so a row's label and its numbers stay together in one
 * chunk and the model sees which number belongs to which column.
 */
export function layoutPages(pages: TextItem[][], heights: number[] = []): Extracted {
  const flags: Flag[] = [];
  const pagesWithoutText: number[] = [];
  const tinyTextPages: number[] = [];
  const perPage: Line[][] = [];
  /** Per line: is it in the page's top or bottom margin band (where running headers/footers live)? */
  const inMargin: boolean[][] = [];

  pages.forEach((items, idx) => {
    const pageNo = idx + 1;
    const visible = items.filter((i) => i.str.trim().length > 0);
    const chars = visible.reduce((n, i) => n + i.str.trim().length, 0);
    if (chars < 15) {
      perPage.push([]);
      inMargin.push([]);
      return;
    }
    // Text below ~2pt is unreadable to a person but fully readable to the model:
    // a classic way to hide instructions in a document.
    const tiny = visible.filter((i) => i.size > 0 && i.size < 2).reduce((n, i) => n + i.str.length, 0);
    if (tiny > 20) tinyTextPages.push(pageNo);

    const lines = maybeSplitColumns(groupLines(items.filter((i) => !(i.size > 0 && i.size < 2))));
    const bodySize = medianSize(lines);
    perPage.push(toLines(lines, pageNo, bodySize));
    const h = heights[idx];
    inMargin.push(
      lines.map((l, j) => (h ? l.y > h * 0.9 || l.y < h * 0.1 : j < 2 || j >= lines.length - 2)),
    );
  });

  stripRepeatedHeadersFooters(perPage, inMargin);

  // Judge "no text" after removing running headers/footers: a scanned page
  // often still carries a digital footer ("Page 6 of 40") and nothing else.
  perPage.forEach((lines, i) => {
    if (lines.reduce((n, l) => n + l.text.length, 0) < 15) {
      pagesWithoutText.push(i + 1);
      perPage[i] = [];
    }
  });

  if (pagesWithoutText.length) {
    flags.push({
      kind: pagesWithoutText.length === pages.length ? "scanned" : "no_text_pages",
      message:
        pagesWithoutText.length === pages.length
          ? "No selectable text found. This looks like a scanned document; OCR isn't supported yet, so it can't be searched."
          : `${pagesWithoutText.length} page(s) have no selectable text (likely scanned images or charts). Content on those pages can't be searched.`,
      pages: pagesWithoutText,
    });
  }
  if (tinyTextPages.length) {
    flags.push({
      kind: "hidden_text",
      message: "Contains text too small to read on screen. It may be hidden content; it was excluded from answers.",
      pages: tinyTextPages,
    });
  }
  return { lines: perPage.flat(), pageCount: pages.length, pagesWithoutText, flags };
}

function groupLines(items: TextItem[]): LayoutLine[] {
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: { y: number; size: number; items: TextItem[] }[] = [];
  for (const it of sorted) {
    const tol = Math.max(2, (it.size || 10) * 0.45);
    const row = rows.find((r) => Math.abs(r.y - it.y) <= tol);
    if (row) {
      row.items.push(it);
      row.size = Math.max(row.size, it.size);
    } else rows.push({ y: it.y, size: it.size, items: [it] });
  }
  rows.sort((a, b) => b.y - a.y);
  return rows.map((r) => {
    const its = r.items.sort((a, b) => a.x - b.x);
    const cells: LayoutLine["cells"] = [];
    for (const it of its) {
      const prev = cells[cells.length - 1];
      const size = it.size || r.size || 10;
      if (!it.str.trim()) {
        // pdf.js reports the space between columns as one wide whitespace run.
        // Don't let it close the gap: the gap test below decides cells vs words.
        if (prev && !prev.text.endsWith(" ")) prev.text += " ";
        continue;
      }
      if (!prev) {
        cells.push({ x: it.x, end: it.x + it.width, text: it.str });
        continue;
      }
      const gap = it.x - prev.end;
      // Real column gaps are wide; word spacing is ~0.25em.
      if (gap > size * 1.6) {
        cells.push({ x: it.x, end: it.x + it.width, text: it.str });
      } else {
        const needsSpace = gap > size * 0.12 && !prev.text.endsWith(" ") && !it.str.startsWith(" ");
        prev.text += (needsSpace ? " " : "") + it.str;
        prev.end = Math.max(prev.end, it.x + it.width);
      }
    }
    for (const c of cells) c.text = c.text.replace(/\s+/g, " ").trim();
    return { y: r.y, size: r.size, cells: cells.filter((c) => c.text) };
  });
}

/**
 * Two-column prose (papers, newsletters) looks like a two-cell "table" on
 * every line. If most lines are two long cells split at a consistent x, read
 * the left column top to bottom, then the right one.
 */
function maybeSplitColumns(lines: LayoutLine[]): LayoutLine[] {
  const two = lines.filter((l) => l.cells.length === 2);
  if (lines.length < 8 || two.length < lines.length * 0.5) return lines;
  const longish = two.filter((l) => l.cells.every((c) => c.text.length > 25));
  if (longish.length < two.length * 0.7) return lines;
  const splits = two.map((l) => l.cells[1]!.x).sort((a, b) => a - b);
  const median = splits[Math.floor(splits.length / 2)]!;
  if (!splits.every((x) => Math.abs(x - median) < 25)) return lines;
  const left: LayoutLine[] = [];
  const right: LayoutLine[] = [];
  for (const l of lines) {
    const l1 = l.cells.filter((c) => c.x < median - 5);
    const r1 = l.cells.filter((c) => c.x >= median - 5);
    if (l1.length) left.push({ ...l, cells: [{ ...l1[0]!, text: l1.map((c) => c.text).join(" ") }] });
    if (r1.length) right.push({ ...l, cells: [{ ...r1[0]!, text: r1.map((c) => c.text).join(" ") }] });
  }
  return [...left, ...right];
}

function medianSize(lines: LayoutLine[]): number {
  const weighted: number[] = [];
  for (const l of lines) for (const c of l.cells) for (let i = 0; i < Math.min(c.text.length, 200); i += 10) weighted.push(l.size);
  if (!weighted.length) return 10;
  weighted.sort((a, b) => a - b);
  return weighted[Math.floor(weighted.length / 2)]!;
}

function toLines(lines: LayoutLine[], page: number, bodySize: number): Line[] {
  return lines.map((l) => {
    if (l.cells.length >= 2) return { text: l.cells.map((c) => c.text).join(" | "), page, kind: "table-row" as const };
    const text = l.cells[0]?.text ?? "";
    const isHeading = l.size >= bodySize * 1.18 && text.length <= 120 && !/[.,;:]$/.test(text) && /[A-Za-z]/.test(text);
    return { text, page, kind: isHeading ? ("heading" as const) : ("text" as const) };
  });
}

/**
 * Remove running headers/footers ("Confidential — Page 3 of 40"): lines in
 * the top/bottom margin band whose text (ignoring digits) repeats on most pages.
 */
function stripRepeatedHeadersFooters(perPage: Line[][], inMargin: boolean[][]) {
  const nonEmpty = perPage.filter((p) => p.length > 0).length;
  if (nonEmpty < 4) return;
  const norm = (s: string) => s.toLowerCase().replace(/\d+/g, "#").replace(/\s+/g, " ").trim();
  const counts = new Map<string, number>();
  perPage.forEach((p, i) => {
    const keys = new Set(p.filter((_, j) => inMargin[i]?.[j]).map((l) => norm(l.text)));
    for (const k of keys) counts.set(k, (counts.get(k) ?? 0) + 1);
  });
  const repeated = new Set([...counts].filter(([k, n]) => k.length > 0 && k.length < 120 && n >= nonEmpty * 0.6).map(([k]) => k));
  if (!repeated.size) return;
  for (let i = 0; i < perPage.length; i++) {
    perPage[i] = perPage[i]!.filter((l, j) => !(inMargin[i]?.[j] && repeated.has(norm(l.text))));
  }
}
