import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolvePdf } from "../lib/pdf.js";
import { createSearch, formatSearch } from "../lib/search.js";

const paper = (id, title, overrides = {}) => ({
  id, title, family: "042", familyTitle: "Theory", formalized: true,
  abstract: "", sections: [], pdf: `${id}.pdf`, ...overrides,
});
const overview = { title: "Proof strategy", file: "source/main.tex", line: 45 };
const reduction = { title: "Reduction by induction", file: "source/step.tex", line: 83 };
const index = { manuscripts: [
  paper("s", "Spectral", {
    abstract: "Cheeger and isoperimetry",
    sections: [
      { title: "Introduction", file: "source/main.tex", line: 8 },
      { title: "Proof by contradiction", file: "source/main.tex", line: 0 },
      { title: "Alternative method", line: 11 },
      reduction, overview,
    ],
  }),
  paper("b", "Cheeger", { abstract: "Mixing", formalized: false }),
  paper("a", "Cheeger", { abstract: "Mixing", family: "007" }),
  paper("c", "Isoperimetry"),
  paper("d", "Mixing", { sections: [{ title: "Proof", file: "", line: 15 }] }),
] };
const ids = rows => rows.map(r => r.manuscript.id);
const search = createSearch(index);
const lexical = { query: "spectral" };
const related = { ...lexical, mode: "related" };
const strategy = { ...lexical, mode: "strategy" };
const expected = [{ manuscript: index.manuscripts[0], score: 5 * Math.log(4) * 2.2 / 2.2 + 12 }];
assert.deepEqual(search(lexical), expected);
assert.deepEqual(search({ ...lexical, mode: "lexical" }), expected);
assert.equal(formatSearch(expected),
  "### 1. Spectral\n- Family: 042 — Theory\n- Formalized: yes\n- PDF: `s.pdf`\n\nCheeger and isoperimetry");
assert.deepEqual(ids(search({ query: "Cheeger", limit: 2 })), ["a", "b"]);
assert.throws(() => search({ ...lexical, mode: "unknown" }), /mode/);

const rows = search(related);
assert.equal(rows[0].seed, true);
assert.equal(rows[0].lexicalScore, expected[0].score);
assert.deepEqual(ids(rows), ["s", "a", "b", "c"]); // No second-hop expansion via "mixing".
assert.deepEqual(rows[1].relatedTerms, ["cheeger"]);
assert.equal(rows[1].lexicalScore, 0);
assert(rows[1].score > 0);
assert.match(formatSearch(rows), /Why related: Term overlap with lexical seeds; shared terms: cheeger/);
assert.deepEqual(search({ ...related, limit: 2 }), rows.slice(0, 2));
assert.deepEqual(ids(search({ ...related, family: "42" })), ["s", "b", "c"]);
assert.deepEqual(ids(search({ ...related, query: "spectral family:042 has:lean" })), ["s", "c"]);
assert.deepEqual(search({ ...related, family: "7" }), []); // Seed excluded by filter.
for (const query of ["unindexed", "the unindexed", "family:042", "spect", ""]) {
  assert.deepEqual(search({ query, mode: "related" }), []);
}

const strategies = search(strategy);
assert.deepEqual(ids(strategies), ["s"]);
assert.deepEqual(strategies[0].leads, [overview, reduction]);
assert.deepEqual(ids(search({ ...strategy, query: "Cheeger", limit: 1 })), ["s"]);
assert.deepEqual(search({ ...strategy, query: "induction" })[0].leads[0], reduction);
assert.deepEqual(search({ ...strategy, family: "007" }), []);
assert.deepEqual(search({ ...strategy, query: "mixing" }), []);
assert.deepEqual(search({ ...strategy, query: "unindexed" }), []);
assert.match(formatSearch(strategies), /Proof strategy — `source\/main\.tex:45`/);
assert.match(formatSearch(strategies), /applicability not assessed/);
assert.doesNotMatch(formatSearch(strategies), /Cheeger|Introduction|Alternative method|contradiction/);

rows[1].relatedTerms.length = 0;
strategies[0].leads[0].line = 1;
for (const request of [lexical, related, strategy, { ...related, leanOnly: true }]) {
  assert.deepEqual(search(request), createSearch(index)(request));
}
assert.deepEqual(search(lexical), expected);
console.log("PASS: lexical parity, related evidence, no seed, strategy sources, filters, limits and cache isolation.");

// Optional: --snapshot path/to/math-index.json. Read only the specified snapshot.
const flag = process.argv.indexOf("--snapshot");
if (flag !== -1) {
  const raw = readFileSync(process.argv[flag + 1]);
  const snapshot = JSON.parse(raw);
  const find = createSearch(snapshot);
  const request = { query: "Milne rationality", limit: 10 };
  const baseline = find(request);
  const expanded = find({ ...request, mode: "related" });
  assert(expanded.some(row => row.seed && row.manuscript.family === "001"));
  assert(expanded.some(row => !row.lexicalScore && row.relatedTerms.includes("hodge")));
  assert.deepEqual(find({ ...request, mode: "lexical" }), baseline);
  const methods = find({ query: "Riemann hypothesis family:3 has:lean", mode: "strategy", limit: 2 });
  assert(methods.length > 0 && methods.length <= 2);
  for (const { manuscript, leads } of methods) {
    assert(manuscript.formalized && manuscript.family === "003");
    assert(leads.length > 0);
    for (const { title, file, line } of leads) {
      assert(manuscript.sections.some(s => s.title === title && s.file === file && s.line === line));
    }
  }
  console.log("PASS: snapshot", snapshot.generatedAt, snapshot.manuscripts.length, createHash("sha256").update(raw).digest("hex"));
}

const math = mkdtempSync(join(tmpdir(), "related-pdf-"));
try {
  const dir = "preprints/fixture";
  const folder = join(math, dir);
  mkdirSync(folder, { recursive: true });
  const nested = "paper (v(2)).pdf";
  for (const name of ["a.pdf", "z.pdf", nested]) writeFileSync(join(folder, name), "");
  const resolve = markdown => {
    writeFileSync(join(folder, "README.md"), markdown);
    return resolvePdf({ math }, dir);
  };
  for (const [markdown, expected] of [
    ["[Notes](notes.md) [Paper](z.pdf)", "z.pdf"],
    ["[Web](https://example.invalid/a.pdf)[Missing](missing.pdf)[Paper](z.pdf)[Other](a.pdf)", "z.pdf"],
    [`[Paper](${nested} "Revised") [Other](a.pdf)`, nested],
    [`[Paper](<${nested}> 'Revised')`, nested],
    ["[Paper](paper%20%28v%282%29%29%2Epdf)", nested],
    ["[Notes](notes.md) [Missing](missing.pdf)", "a.pdf"],
  ]) assert.equal(resolve(markdown), join(folder, expected), markdown);
  assert.throws(() => resolve("[Notes](notes.md) [Escape](%2e%2e%2foutside.pdf)"), /traversal/i);
  console.log("PASS: README resolution selects the first linked local PDF, preserves fallback and rejects traversal.");
} finally {
  rmSync(math, { recursive: true, force: true });
}
