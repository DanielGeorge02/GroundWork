/**
 * Citation verification. The model must back every statement with verbatim
 * quotes; we check each quote really occurs in the passage it cites, and that
 * every number in the statement appears in its verified quotes. Statements
 * that fail are withheld rather than shown.
 */

export function normalize(s: string): string {
  return s
    .normalize("NFKC")
    .replace(/\(table continued\)/gi, " ")
    .replace(/[\u00AD\u200B-\u200D\uFEFF]/g, "") // soft hyphen, zero-width chars
    .replace(/(\w)-\s*\n\s*(\w)/g, "$1$2") // words hyphenated across lines
    .replace(/[\u2018\u2019\u201A\u201B\u2032]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F\u2033]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/[|•]/g, " ")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** True if the quote (fragments may be joined by "...") appears in the source text. */
export function quoteInSource(quote: string, source: string): boolean {
  const src = normalize(source);
  const fragments = quote
    .split(/\.\.\.|…|\[\.\.\.\]/)
    .map((f) => normalize(f).replace(/^["'\s]+|["'\s]+$/g, ""))
    .filter((f) => f.length > 0);
  if (!fragments.length) return false;
  if (fragments.reduce((n, f) => n + f.length, 0) < 8) return false;
  return fragments.every((f) => src.includes(f));
}

const NUM_RE = /(?<![A-Za-z])\d+(?:[.,]\d+)*/g;

export function numbersIn(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(NUM_RE)) {
    let raw = m[0];
    // "1,000,000" -> thousands separators; "1,5" ambiguous -> treat comma as decimal only if one comma and <=2 decimals
    if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(raw)) raw = raw.replace(/,/g, "");
    else raw = raw.replace(/,/g, ".");
    const n = Number(raw);
    if (Number.isFinite(n)) out.push(n);
  }
  return out;
}

/** Numbers in the statement that don't occur in any of its quotes. */
export function unsupportedNumbers(statement: string, quotes: string[]): number[] {
  const available = new Set(quotes.flatMap(numbersIn));
  return numbersIn(statement.replace(/\[\d+\]/g, "")).filter((n) => !available.has(n));
}
