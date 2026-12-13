import { describe, expect, it } from "vitest";
import { verifyAnswer } from "../src/rag/answer.js";
import type { Passage } from "../src/rag/retrieve.js";
import { numbersIn, quoteInSource, unsupportedNumbers } from "../src/rag/verify.js";

const passage = (content: string, extra: Partial<Passage> = {}): Passage => ({
  chunkId: "c1",
  documentId: "d1",
  versionId: "v1",
  title: "Doc",
  versionNo: 1,
  ord: 0,
  pageStart: 3,
  pageEnd: 3,
  heading: null,
  content,
  score: 0.5,
  ...extra,
});

describe("quoteInSource", () => {
  const src = "Late payments incur a fee of 2% per month.\nThe tenant must give 60 days’ written notice.";
  it("accepts exact quotes regardless of whitespace, case and curly quotes", () => {
    expect(quoteInSource("late payments incur a fee of 2%   per month", src)).toBe(true);
    expect(quoteInSource("60 days' written notice", src)).toBe(true);
  });
  it("accepts fragments joined with ellipses", () => {
    expect(quoteInSource("Late payments ... 2% per month", src)).toBe(true);
  });
  it("rejects paraphrases and invented text", () => {
    expect(quoteInSource("Late payments incur a fee of 3% per month", src)).toBe(false);
    expect(quoteInSource("tenant must give 30 days notice", src)).toBe(false);
  });
  it("rejects trivially short quotes", () => {
    expect(quoteInSource("fee", src)).toBe(false);
  });
  it("matches table rows with or without cell separators", () => {
    const table = "Plan | Monthly fee | Late fee\nPro | $45.00 | 1.5%";
    expect(quoteInSource("Pro | $45.00 | 1.5%", table)).toBe(true);
    expect(quoteInSource("Pro $45.00 1.5%", table)).toBe(true);
  });
  it("handles words hyphenated across lines", () => {
    expect(quoteInSource("comprehensive insurance", "a compre-\nhensive insurance policy")).toBe(true);
  });
});

describe("numbers", () => {
  it("parses thousands separators and decimals", () => {
    expect(numbersIn("$1,250,000.50 and 1.5% on 3 May")).toEqual([1250000.5, 1.5, 3]);
  });
  it("flags numbers that are not in the quotes", () => {
    expect(unsupportedNumbers("The Pro plan costs $45 per month.", ["Pro | $45.00 | 1.5%"])).toEqual([]);
    expect(unsupportedNumbers("The Pro plan costs $54 per month.", ["Pro | $45.00 | 1.5%"])).toEqual([54]);
  });
});

describe("verifyAnswer", () => {
  const ps = [
    passage("Late payments incur a fee of 2% per month."),
    passage("Notice period is 60 days.", { chunkId: "c2", pageStart: 9, pageEnd: 9 }),
  ];

  it("keeps verified statements and numbers citations in order of use", () => {
    const a = verifyAnswer(
      {
        status: "answered",
        statements: [
          { text: "Notice is 60 days.", citations: [{ source_id: "S2", quote: "Notice period is 60 days" }] },
          { text: "Late fees are 2% a month.", citations: [{ source_id: "S1", quote: "fee of 2% per month" }] },
        ],
        missing: null,
        conflicts: null,
      },
      ps,
    );
    expect(a.status).toBe("answered");
    expect(a.statements).toEqual([
      { text: "Notice is 60 days.", cites: [1] },
      { text: "Late fees are 2% a month.", cites: [2] },
    ]);
    expect(a.citations[0]).toMatchObject({ chunkId: "c2", pageStart: 9 });
    expect(a.withheld).toBe(0);
  });

  it("withholds statements with fabricated quotes or unsupported numbers and downgrades to partial", () => {
    const a = verifyAnswer(
      {
        status: "answered",
        statements: [
          { text: "Late fees are 2% a month.", citations: [{ source_id: "S1", quote: "fee of 2% per month" }] },
          { text: "There is a $500 deposit.", citations: [{ source_id: "S1", quote: "deposit of $500 is required" }] },
          { text: "Notice is 90 days.", citations: [{ source_id: "S2", quote: "Notice period is" }] },
          { text: "Something else entirely.", citations: [{ source_id: "S7", quote: "Notice period is 60 days" }] },
        ],
        missing: null,
        conflicts: null,
      },
      ps,
    );
    expect(a.statements.map((s) => s.text)).toEqual(["Late fees are 2% a month."]);
    expect(a.withheld).toBe(3);
    expect(a.status).toBe("partial");
  });

  it("turns an answer with nothing verifiable into not_found with related passages", () => {
    const a = verifyAnswer(
      {
        status: "answered",
        statements: [{ text: "Fee is 9%.", citations: [{ source_id: "S1", quote: "fee is 9%" }] }],
        missing: null,
        conflicts: null,
      },
      ps,
    );
    expect(a.status).toBe("not_found");
    expect(a.statements).toEqual([]);
    expect(a.missing).toMatch(/couldn't verify/);
    expect(a.related.length).toBeGreaterThan(0);
  });
});
