import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs, { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { createDiscovery } from "../lib/discovery.js";
import { createSearch, formatSearch } from "../lib/search.js";
import { PARSER_VERSION, STATEMENT_INDEX, statementChecksum } from "../lib/statement-index.js";
import { extractStatements } from "../lib/statement-source.js";

const dir = "preprints/Fixture";
const file = `${dir}/Main.tex`;
const pdf = `${dir}/Mixed Case.pdf`;
const strategy = { title: "Proof by induction", file, line: 5 };
const paper = (id, extra = {}) => ({
  id, dir, pdf: `${dir}/${id}.pdf`, title: "Estimates", abstract: "", family: "007",
  familyTitle: "Café Analysis", formalized: true,
  sections: [{ title: "Jensen theorem", file, line: 1 }, strategy, { title: "Example $A+a$", file, line: 9 }],
  ...extra,
});
const index = { manuscripts: [
  paper("Target", { pdf, title: "Spectral", abstract: "Cheeger " + "x".repeat(450) }),
  paper("Other", { title: "Cheeger", family: "008" }),
  paper("Informal", { formalized: false }),
] };
const search = createSearch(index);
const discover = createDiscovery(index, search);
const json = (args, roots) => JSON.parse(discover(args, roots));

test("plain searches keep legacy formatting, defaults and input bounds", () => {
  for (const mode of [undefined, "lexical", "related", "strategy"]) {
    for (const query of ["spectral", "family:7", "missing", "a".repeat(513)]) {
      const args = { mode, query, limit: 21 };
      assert.equal(discover(args), formatSearch(search(args)));
    }
  }
});

test("opt-in reports retain ranked evidence and locators without manuscript trees", () => {
  const args = { query: "spectral", report: "evidence" };
  const lexical = json(args);
  assert.equal(lexical.mode, "lexical");
  assert.equal(lexical.limits.results, 8);
  assert.equal(lexical.evidence.kind, "retrieval");
  assert.equal(lexical.results[0].abstract.length, 400);
  assert.equal(lexical.results[0].abstractTruncated, true);
  assert.equal(lexical.results[0].pdf, pdf);
  assert(!("sections" in lexical.results[0]));
  const related = json({ ...args, mode: "related", report: "compact" });
  assert.equal(related.results[0].seed, true);
  assert(related.results.find(hit => hit.id === "Other").relatedTerms.includes("cheeger"));
  assert(related.results.every(hit => !("abstract" in hit)));
  assert.deepEqual(json({ ...args, mode: "strategy" }).results[0].leads, [strategy]);
});

test("formula case, filters, structural matches and per-index state", () => {
  const args = { mode: "formula", query: "FAMILY:7 A+a has:lean", family: "Cafe\u0301" };
  const report = json(args);
  assert.equal(report.report, "evidence");
  assert.equal(report.query, "A+a");
  assert.deepEqual(report.results.map(hit => hit.id), ["Target"]);
  const [hit] = report.results;
  assert.equal(hit.match, "literal");
  assert.equal(hit.file, file);
  assert.equal(hit.line, 9);
  assert.deepEqual(json({ ...args, family: "8" }).results, []);
  assert.deepEqual(json({ ...args, query: "a+a" }).results, []);
  const compact = json({ ...args, query: "X+y family:007", leanOnly: true, report: "compact" });
  assert.equal(compact.results[0].match, "structure");
  assert.equal(compact.results[0].formula, "A+a");
  assert.equal(compact.results[0].heading, hit.heading);
  const empty = { manuscripts: [] };
  assert.deepEqual(JSON.parse(createDiscovery(empty, createSearch(empty))(args)).results, []);
});

test("subexpression requires a formula, is a boolean opt-in and respects filters", () => {
  const source = { title: "$z*(a+b)$", sections: [] };
  const nested = { manuscripts: [paper("Other", { ...source, family: "008" }), paper("Target", source)] };
  const find = createDiscovery(nested, createSearch(nested));
  const args = { mode: "formula", query: "a+b family:7", limit: 1 };
  assert.deepEqual(JSON.parse(find(args)).results, []);
  assert.deepEqual(JSON.parse(find({ ...args, subexpression: false })).results, []);
  const { results } = JSON.parse(find({ ...args, subexpression: true }));
  assert.deepEqual(results.map(hit => [hit.id, hit.match]), [["Target", "subexpression"]]);
  for (const value of [null, 1, "true"]) assert.throws(() => find({ ...args, subexpression: value }), /boolean/);
  for (const mode of [undefined, "statement", "graph", "method"])
    assert.throws(() => find({ ...args, mode, subexpression: false }), /subexpression/);
});

test("statement refinements require statement mode, bounded strings and a separate query", () => {
  const args = { mode: "statement", query: "theorem" };
  for (const [key, max] of [["formula", 256], ["hypothesis", 512], ["conclusion", 512]]) {
    for (const mode of [undefined, "lexical", "related", "strategy", "formula", "method", "theorem", "graph"])
      assert.throws(() => discover({ ...args, mode, [key]: "x+y" }), /statement mode/);
    for (const value of [null, false, 42, [], "", "  ", "x".repeat(max + 1)])
      assert.throws(() => discover({ ...args, [key]: value }), new RegExp(key));
  }
  for (const query of [undefined, "", "family:7 lean:true"])
    assert.throws(() => discover({ ...args, query, formula: "x+y" }), /query/);
  assert.throws(() => discover({ ...args, hypothesis: "bounded", subexpression: true }), /formula/);
  assert.throws(() => discover({ ...args, formula: "x+y", subexpression: 1 }), /boolean/);
});

test("statement discovery is lazy, preserves source and coverage, and reports missing or stale evidence", t => {
  const math = realpathSync(mkdtempSync(join(tmpdir(), "discovery-")));
  t.after(() => rmSync(math, { recursive: true, force: true }));
  mkdirSync(join(math, dir), { recursive: true });
  const tex = String.raw`\begin{lemma}Spectral result.\end{lemma}
\begin{theorem}Spectral bound.\end{theorem}
\begin{lemma}If the sequence is bounded, then the estimate $z*(a+b)$ holds.\end{lemma}`;
  writeFileSync(join(math, file), tex);
  const sha256 = createHash("sha256").update(tex).digest("hex");
  const local = { manuscripts: [index.manuscripts[0]] };
  const row = { id: "Target", file, pdf, sha256, ...extractStatements(tex) };
  row.checksum = statementChecksum(row);
  const bytes = gzipSync(JSON.stringify({ version: 1, parserVersion: PARSER_VERSION, skipped: 0, files: [row] }));
  // Keep the sidecar in memory, regardless of which indexes are installed.
  const { lstatSync, readFileSync } = fs;
  let present = false, checks = 0, reads = 0;
  t.mock.method(fs, "lstatSync", (name, options) => {
    if (name !== STATEMENT_INDEX) return lstatSync(name, options);
    checks++;
    return lstatSync(join(math, present ? file : "missing"), options);
  });
  t.mock.method(fs, "readFileSync", (name, options) => {
    if (name !== STATEMENT_INDEX) return readFileSync(name, options);
    reads++;
    return bytes;
  });
  const find = createDiscovery(local, createSearch(local));
  find({ query: "Spectral" });
  assert.equal(checks, 0);
  const args = { mode: "statement", query: "Spectral family:7 has:lean", family: "Cafe\u0301", limit: 1 };
  const run = extra => JSON.parse(find({ ...args, ...extra }, { math }));
  const missing = run();
  assert.equal(missing.coverage.status, "missing");
  assert.match(missing.error, /missing/i);
  present = true;
  const full = run();
  assert.match(full.evidence.scope, /Lexical.*not quotations or proofs/);
  assert.equal(full.coverage.candidates, 2);
  assert.equal(full.truncated, true);
  assert.equal(full.results.length, 1);
  assert.equal(full.results[0].statement, "Spectral result.");
  assert.equal(full.results[0].file, file);
  assert.equal(full.results[0].startLine, 1);
  assert.equal(full.results[0].sha256, sha256);
  const compact = run({ report: "compact" });
  assert.equal(compact.results[0].statementOmitted, true);
  assert.equal(compact.results[0].sha256, sha256);
  assert.deepEqual(run({ family: "8" }).results, []);
  const refined = { query: "theorem", formula: "a+b", hypothesis: "bounded", conclusion: "estimate" };
  assert.deepEqual(run(refined).results, []);
  const [nested] = run({ ...refined, subexpression: true }).results;
  assert.equal(nested.startLine, 3);
  assert.equal(nested.match.kind, "subexpression");
  assert.deepEqual(nested.match.roles, ["hypothesis", "conclusion"]);
  assert.deepEqual(run({ ...refined, subexpression: true, family: "8" }).results, []);
  assert.equal(reads, 1);
  writeFileSync(join(math, file), "changed");
  const stale = run();
  assert.deepEqual(stale.results, []);
  assert.equal(stale.coverage.staleFiles, 1);
  assert.match(stale.warning, /stale/i);
});

test("method and theorem guides never displace independent source hits or bypass filters", () => {
  for (const [mode, query] of [["method", "induction"], ["theorem", "Jensen"]]) {
    const args = { mode, query, limit: 1 };
    const report = json(args);
    assert.deepEqual(report.limits, { results: 1, guides: 1 });
    assert.equal(report.results.length, 1);
    assert.equal(report.guides.length, 1);
    const [guide] = report.guides;
    assert.equal(guide.provenance, "local_guide");
    assert(guide.hypotheses && guide.caution && guide.conclusion && guide.why);
    const compact = json({ ...args, report: "compact" });
    assert.equal(compact.guides[0].caution, guide.caution);
    const filtered = json({ ...args, family: "analysis", query: `${query} lean:true family:7` });
    assert.deepEqual(filtered.guides, []);
    assert.equal(filtered.results[0].id, "Target");
    if (mode === "method") assert.deepEqual(filtered.results[0].leads, [strategy]);
    else assert.equal(filtered.results[0].heading, "Jensen theorem");
    assert.deepEqual(json({ ...args, family: "8", query: `${query} family:7` }).results, []);
  }
  assert.deepEqual(json({ mode: "theorem", query: "induction" }).guides, []);
});

test("graph preserves source relationships and distinguishes filtered topics from exact paths", () => {
  const args = { mode: "graph", query: "Jensen", limit: 1 };
  const { graph } = json(args);
  assert(graph.nodes.some(n => n.provenance === "local_guide"));
  assert(graph.edges.some(e => e.provenance === "indexed_outline"));
  assert(graph.formalization.reminders.length);
  const filtered = json({ ...args, query: "Jensen family:7 has:lean", report: "compact" }).graph;
  assert(!filtered.nodes.some(n => n.provenance === "local_guide"));
  assert.deepEqual(filtered.nodes.filter(n => n.type === "paper").map(n => n.pdf), [pdf]);
  assert.deepEqual(json({ ...args, query: pdf.toLowerCase() }).graph.nodes, []);
});

test("section reads require one exact filtered target; bounded graphs keep locators and no dangling edges", t => {
  const math = realpathSync(mkdtempSync(join(tmpdir(), "discovery-")));
  t.after(() => rmSync(math, { recursive: true, force: true }));
  mkdirSync(join(math, dir), { recursive: true });
  writeFileSync(join(math, file), String.raw`\section{Jensen theorem}
\begin{lemma}\label{key}First.\end{lemma}
\begin{theorem}See \ref{key}.\end{theorem}

\section{Proof by induction}`);
  const args = { mode: "graph", query: `${pdf} family:7 has:lean`, section: "Jensen theorem" };
  const { graph } = json(args, { math });
  assert.equal(graph.file, file);
  assert.match(graph.sha256, /^[a-f0-9]{64}$/);
  assert.equal(graph.edges.length, 1);
  const cut = json({ ...args, query: "Target", limit: 1, report: "compact" }, { math }).graph;
  assert.equal(cut.nodes.length, 1);
  assert.equal(cut.truncated, true);
  assert.equal(cut.sha256, graph.sha256);
  assert.deepEqual(cut.edges, []);
  assert(!("excerpt" in cut.nodes[0]));
  for (const query of ["Spectral", pdf.toLowerCase(), `${pdf} family:8`, "Informal lean:true"])
    assert.throws(() => discover({ ...args, query }), /exact unique/);
  const duplicate = { manuscripts: [...index.manuscripts, paper("Duplicate", { pdf })] };
  assert.throws(() => createDiscovery(duplicate, createSearch(duplicate))(args), /exact unique/);
});

test("reject invalid modes, ignored options, filter-only queries and unbounded reports", () => {
  assert.throws(() => discover({ query: "x", mode: "unknown" }), { message: /^Search mode must be/ });
  assert.throws(() => discover({ query: "x", report: "brief" }), /report/);
  assert.throws(() => discover({ query: "x", section: "Proof" }), /section/);
  assert.throws(() => discover({ query: "x", extra: true }), /option/);
  for (const mode of ["lexical", "related", "strategy", "method", "theorem", "graph", "formula", "statement"]) {
    const args = { mode, report: "compact", query: "x" };
    for (const query of [" ", "family:7 has:lean", "x".repeat(mode === "formula" ? 257 : 513)])
      assert.throws(() => discover({ ...args, query }), /query/);
    for (const limit of [0, 1.5, 21]) assert.throws(() => discover({ ...args, limit }), /limit/);
  }
  assert.throws(() => discover({ report: "evidence", query: "--- has:lean" }), /query/);
});

test("size guard emits complete JSON with explicit omissions or an error", () => {
  for (const size of [20000, 40000]) {
    const title = "synthetic " + '"'.repeat(size);
    const large = { manuscripts: [paper("a", { title }), paper("b", { title })] };
    const result = createDiscovery(large, createSearch(large))({ query: "synthetic", report: "evidence" });
    assert(result.length <= 73000);
    const parsed = JSON.parse(result);
    assert.equal(parsed.omitted, true);
    if (size === 20000) assert.deepEqual(parsed.results.map(r => r.title), [title]);
    else assert(parsed.error);
  }
});
