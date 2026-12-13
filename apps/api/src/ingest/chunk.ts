import type { Line } from "./types.js";

export interface Chunk {
  ord: number;
  pageStart: number | null;
  pageEnd: number | null;
  heading: string | null;
  content: string;
}

export interface ChunkOptions {
  /** Aim for chunks about this long (characters). */
  target?: number;
  /** Never exceed this, even to keep a table together. */
  max?: number;
}

/**
 * Split extracted lines into retrieval chunks.
 *
 * - A new section (heading) starts a new chunk once the current one has some substance.
 * - Table rows are kept together where possible; when a long table must be
 *   split, the next chunk repeats the table's header row so the numbers in it
 *   still have their column names.
 * - Each chunk remembers its section heading and page range for citations.
 */
export function chunkLines(lines: Line[], opts: ChunkOptions = {}): Chunk[] {
  const target = opts.target ?? 1200;
  const max = opts.max ?? 2200;
  const chunks: Chunk[] = [];
  let cur: Line[] = [];
  let curLen = 0;
  let heading: string | null = null;
  let curHeading: string | null = null;
  let tableHeader: string | null = null;
  let prevKind: Line["kind"] | null = null;

  const flush = () => {
    const body = cur.map((l) => l.text).join("\n").trim();
    if (body) {
      const pages = cur.map((l) => l.page).filter((p): p is number => p != null);
      chunks.push({
        ord: chunks.length,
        pageStart: pages.length ? Math.min(...pages) : null,
        pageEnd: pages.length ? Math.max(...pages) : null,
        heading: curHeading,
        content: body,
      });
    }
    cur = [];
    curLen = 0;
    curHeading = heading;
  };

  const push = (l: Line) => {
    if (!cur.length) curHeading = heading;
    cur.push(l);
    curLen += l.text.length + 1;
  };

  for (const line of lines) {
    if (line.kind === "heading") {
      // Sections of more than a couple of sentences get their own chunk, so a
      // passage about fees isn't diluted by the data-protection clause after it.
      if (curLen > target * 0.15) flush();
      heading = line.text;
      if (!cur.length) curHeading = heading;
      push(line);
      tableHeader = null;
      prevKind = line.kind;
      continue;
    }

    const isRow = line.kind === "table-row";
    if (isRow && prevKind !== "table-row") tableHeader = line.text;
    if (!isRow) tableHeader = null;
    const inTable = isRow && prevKind === "table-row";

    const wouldBe = curLen + line.text.length + 1;
    const overTarget = wouldBe > target;
    // Inside a table, keep going until the hard max so rows stay together.
    if (cur.length && ((overTarget && !inTable) || wouldBe > max)) {
      const carry = !inTable ? lastTextLine(cur) : null;
      flush();
      if (inTable && tableHeader && tableHeader !== line.text) {
        push({ text: `(table continued) ${tableHeader}`, page: line.page, kind: "table-row" });
      } else if (carry && carry.text.length < target * 0.3) {
        // One line of overlap so a sentence broken across lines isn't lost at the boundary.
        push(carry);
      }
    }
    push(line);
    prevKind = line.kind;
  }
  flush();
  return chunks;
}

function lastTextLine(lines: Line[]): Line | null {
  const last = lines[lines.length - 1];
  return last && last.kind === "text" ? last : null;
}
