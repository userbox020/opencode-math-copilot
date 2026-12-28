import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { grepCorpus, manuscript } from "../lib/corpus.js";
import { pdfText } from "../lib/pdf.js";

// ASCII-only PDF fixture with deterministic physical pages, including a blank one.
function fixturePdf(pages) {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${4 + 2 * i} 0 R`).join(" ")}] >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  for (const lines of pages) {
    const stream = `BT /F1 10 Tf 40 750 Td 14 TL\n${lines.map(line => `(${line}) Tj T*`).join("\n")}\nET\n`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${objects.length + 2} 0 R >>`,
      `<< /Length ${stream.length} >>\nstream\n${stream}endstream`);
  }
  let pdf = "%PDF-1.4\n";
  const offsets = ["0000000000 65535 f "];
  for (const object of objects) {
    offsets.push(`${String(pdf.length).padStart(10, "0")} 00000 n `);
    pdf += `${offsets.length - 1} 0 obj\n${object}\nendobj\n`;
  }
  return `${pdf}xref\n0 ${offsets.length}\n${offsets.join("\n")}\ntrailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`;
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), "math-toolkit-citations-"));
const roots = { math: root, workspace: root };
const cache = path.join(root, "cache");
const previous = { MATH_TOOLKIT_DISABLE_RG: process.env.MATH_TOOLKIT_DISABLE_RG,
  MATH_TOOLKIT_PDF_CACHE: process.env.MATH_TOOLKIT_PDF_CACHE,
  MATH_TOOLKIT_DISABLE_PDF_CACHE: process.env.MATH_TOOLKIT_DISABLE_PDF_CACHE };
const invalid = ["", " \r\n\t", 123, null, "x".repeat(2001)];
function missing(result) {
  assert.match(result, /^Quote: not established\b/m);
  assert.doesNotMatch(result, /^Quote: exact match/m);
}

try {
  const dir = "preprints/fixture", file = `${dir}/body.tex`;
  const doc = { id: "fixture", title: "Metadata only", dir, pdf: `${dir}/paper.pdf`, readme: `${dir}/README.md`,
    texFile: file, sections: [{ title: "First", file, line: 1 }, { title: "Last", file, line: 7 }] };
  fs.mkdirSync(path.join(root, dir), { recursive: true });
  const tex = ["\\section{First}", "One  line", "", "Next $x$.", "aaaa", "z".repeat(2000), "\\section{Last}", "Elsewhere"].join("\r\n");
  fs.writeFileSync(path.join(root, file), tex);
  const read = (quote, options = {}) => manuscript({ manuscripts: [doc] }, roots, { path: doc.id, section: "First", quote, ...options });
  const ordinary = read(undefined);
  assert.doesNotMatch(ordinary, /^Quote:/m);
  const result = read("line\r\n\r\nNext $x$");
  assert.ok(result.includes(`Quote: exact match in displayed TeX: \`${file}:2-4\``));
  assert.ok(result.includes(`Source SHA-256: ${createHash("sha256").update(tex).digest("hex")}`));
  assert.equal(result.replace(/^Quote: .*\n/m, ""), ordinary);
  assert.match(read("line\n\nNext", { startLine: 2, endLine: 4 }), /Quote: exact match.*body\.tex:2-4/);
  assert.match(read("Next", { startLine: 4, endLine: 4 }), /Quote: exact match.*body\.tex:4-4/);
  assert.match(read("z".repeat(2000)), /Quote: exact match.*body\.tex:6-6/);
  assert.match(read("aaa"), /Quote: ambiguous/); // overlapping occurrences
  for (const quote of ["Metadata only", "Archive revision:", "Source SHA-256:", file, "```tex", "aaaa\n```",
    "one  line", "One line", "line\nNext", "Elsewhere", ...invalid]) missing(read(quote));
  missing(read("One", { section: undefined }));
  missing(read("One", { section: "Last" }));
  missing(read("One", { startLine: 3, endLine: 5 }));
  missing(read("One", { endLine: 7 }));
  missing(read("aaaa\n", { endLine: 5 })); // fence separator is not source
  const clipped = read("zzz", { maxChars: 1000 });
  missing(clipped);
  assert.match(clipped, /Truncated\. Continue with startLine=6/);
  missing(read("zzz", { startLine: 6, maxChars: 1000 }));
  missing(read("Truncated.", { maxChars: 1000 }));

  const alpha = { title: "Alpha", level: "section", file, line: 1 };
  const beta = { title: "Beta", level: "section", file, line: 4 };
  doc.sections = [alpha, beta];
  const writeTex = lines => fs.writeFileSync(path.join(root, file), lines.join("\r\n"));
  const lineThree = { section: "Alpha", startLine: 3, endLine: 3 };
  function stale(lines, options = lineThree) {
    writeTex(lines);
    const result = read("passage", options);
    missing(result);
    assert.match(result, /stale.*rebuild|rebuild.*index/i);
  }
  stale(["\\section{Alpha}", "\\section{Beta}", "Beta passage", "more"]);
  assert.match(read(undefined, lineThree), /Source: .*body\.tex:3-3[\s\S]*Beta passage/);
  for (const start of ["\\section{Renamed}", "\\subsection{Alpha}", "% removed"])
    stale([start, "", "passage", "\\section{Beta}"]);
  for (const end of ["", "more", "\\subsection{Beta}", "\\section{Renamed}"])
    stale(["\\section{Alpha}", "", "passage", end]);
  stale(["\\section{Alpha}", "", "passage", "more", "\\section{Beta}"]);
  stale(["\\section{Alpha}", "\\section*{New}", "passage", "\\section{Beta}"]);
  doc.sections = [alpha];
  stale(["\\section{Alpha}", "", "passage", "\\section{New}"]);
  for (const boundary of ["\\section[Short]{Beta}", "  \\section * {Beta}", "\\chapter{New chapter}", "\\part*{New}"])
    stale(["\\section{Alpha}", boundary, "new passage"]);
  stale(["\\section{Alpha}", "\\section", "{Beta}", "new passage"], { section: "Alpha" });
  for (const control of ["  % \\section{Beta}", "\\\\chapter{Beta}", "\\sectional{Beta}", "\\subsection[Short]{Child}"]) {
    writeTex(["\\section{Alpha}", control, "new passage"]);
    assert.match(read("new passage", lineThree), /Quote: exact match.*body\.tex:3-3/);
  }

  const child = { title: "Child", level: "subsection", file, line: 2 };
  doc.sections = [alpha, child, beta];
  writeTex([String.raw`  \section* { \textbf{\emph{Alpha}} }`, "\\subsection{Child}", "Child passage",
    String.raw`\section{\texorpdfstring{Beta}{Other}}`, "Last passage", ""]);
  assert.match(read("passage", lineThree), /Quote: exact match.*body\.tex:3-3/);
  assert.match(read("Child passage", { section: "Child" }), /Quote: exact match.*body\.tex:3-3/);
  assert.match(read("Last passage", { section: "Beta" }), /Quote: exact match.*body\.tex:5-5/);
  stale(["\\section{Alpha}", "\\section{Child}", "passage", "\\section{Beta}"]);
  const escaped = String.raw`A \& B`;
  doc.sections = [{ ...alpha, title: escaped }, beta];
  writeTex([String.raw`\section{A \&amp; B}`, String.raw`\\section{Not a boundary}`, "passage", "\\section{Beta}"]);
  assert.match(read("passage", { section: escaped }), /Quote: exact match.*body\.tex:3-3/);

  process.env.MATH_TOOLKIT_DISABLE_RG = "1";
  const grep = (query, context = 0) => grepCorpus(roots, { path: file, query, literal: false, context });
  for (const text of ["", "Alpha\n", "Alpha\r\n", "Alpha"]) {
    fs.writeFileSync(path.join(root, file), text);
    assert.match(grep("^$"), /^No matches found\.[\s\S]*Node fallback/);
    if (text) {
      const context = grep("^Alpha$", 1);
      assert.match(context, /body\.tex:1: Alpha/);
      assert.doesNotMatch(context, /body\.tex:2:/);
    }
  }
  for (const newline of ["\n", "\r\n"]) {
    fs.writeFileSync(path.join(root, file), ["", "Alpha", "", ""].join(newline));
    assert.deepEqual(grep("^$").match(/body\.tex:\d+:/g), ["body.tex:1:", "body.tex:3:"]);
  }

  process.env.MATH_TOOLKIT_PDF_CACHE = cache;
  delete process.env.MATH_TOOLKIT_DISABLE_PDF_CACHE;
  fs.writeFileSync(path.join(root, doc.pdf), fixturePdf([
    ["First physical passage", "Repeated Repeated", ...Array(30).fill("A long line of filler to exercise output clipping."), "Hidden tail"],
    ["Second physical passage"], [],
  ]));
  const pdf = (quote, options = {}) => pdfText(roots, { path: doc.pdf, pages: "1", quote, ...options });
  const plain = await pdf(undefined);
  assert.match(plain, /## Page 1[\s\S]*First physical passage[\s\S]*Hidden tail/);
  assert.doesNotMatch(plain, /^Quote:/m);
  const [entry] = fs.readdirSync(cache);
  const cached = path.join(cache, entry);
  const forged = JSON.parse(fs.readFileSync(cached, "utf8"));
  forged.text = "# PDF text: forged cache passage";
  fs.writeFileSync(cached, JSON.stringify(forged));
  const exact = await pdf("First physical passage");
  assert.ok(exact.startsWith(`# PDF text: ${doc.pdf}`));
  assert.match(exact, /Quote: exact match in displayed extracted text on physical page 1 \(no OCR; not a proof check\)/);
  assert.match(await pdf("Second physical passage", { pages: "2" }), /Quote: exact match.*physical page 2/);
  assert.match(await pdf("Repeated"), /Quote: ambiguous/);
  for (const quote of ["forged cache passage", "first physical passage", "Second physical passage", "## Page 1",
    "PDF pages:", "no OCR", doc.pdf, ...invalid]) missing(await pdf(quote));
  for (const pages of [undefined, "1,2", "1-2", "3-4", "0", "4", 1])
    assert.match(await pdf("First", { pages }), /Quote: not established/);
  missing(await pdf("First physical passage", { pages: "2" }));
  missing(await pdf("No extractable text found", { pages: "3" }));
  const short = await pdf("Hidden tail", { maxChars: 1000 });
  missing(short);
  assert.ok(short.length <= 1000);
  assert.match(short, /Output truncated/);
  assert.doesNotMatch(short, /Hidden tail/);
  missing(await pdf("Output truncated", { maxChars: 1000 }));
  assert.deepEqual(fs.readdirSync(cache), [entry]);
  assert.equal(await pdf(undefined), forged.text, "Quote calls must neither trust nor overwrite the ordinary PDF cache.");
  console.log("PASS: exact TeX and physical PDF quote locators, scope, ambiguity, clipping, provenance, cache isolation, stale headings and Node grep lines.");
} finally {
  for (const [name, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  fs.rmSync(root, { recursive: true, force: true });
}
