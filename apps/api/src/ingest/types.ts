export type LineKind = "heading" | "text" | "table-row";

export interface Line {
  text: string;
  page: number | null;
  kind: LineKind;
}

export interface Flag {
  kind: "no_text_pages" | "scanned" | "possible_instructions" | "hidden_text" | "overview_truncated" | "overview_unavailable";
  message: string;
  pages?: number[];
}

export interface Extracted {
  lines: Line[];
  pageCount: number | null;
  pagesWithoutText: number[];
  flags: Flag[];
}
