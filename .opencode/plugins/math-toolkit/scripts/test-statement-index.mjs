import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { createStatementSearch, statementChecksum } from "../lib/statement-index.js";
import { buildStatementIndex } from "./build-statement-index.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "math-statement-index-"));
const roots = { math: path.join(root, "math") };
const data = path.join(root, "data");
const sidecar = path.join(data, "statement-index.json.gz");
const bytes = () => fs.readFileSync(sidecar);
const decode = () => JSON.parse(gunzipSync(bytes()));
const replace = value => fs.writeFileSync(sidecar, gzipSync(JSON.stringify(value)));
const write = (file, body) => {
  const filename = path.join(roots.math, file);
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  fs.writeFileSync(filename, body);
};
function manuscript(id, family) {
  const dir = `preprints/${id}`, texFile = `${dir}/build/main.tex`;
  return { id, dir, family, texFile, pdf: `${dir}/article.pdf`, title: `Paper ${id}`,
    sections: [{ file: texFile, line: 1, title: "Estimates" }] };
}
const a = manuscript("alpha", "001"), b = manuscript("beta", "002");
b.formalized = true;
b.leanTitle = "Catalogue title";
const index = { manuscripts: [b, a], lean: { docs: [{ family: "002", path: "lean/docs/002.md" }] } };
const build = () => {
  fs.writeFileSync(path.join(data, "math-index.json"), JSON.stringify(index));
  return buildStatementIndex(roots, data);
};
const search = createStatementSearch(index, sidecar);
const find = (query, options) => search(roots, { query, ...options });
const body = String.raw`\section{Estimates}
\begin{theorem}[Spectral bound]\label{thm:orbit}
If $x>0$, then the orbit is dense.
\end{theorem}
\begin{proof}Not a statement.\end{proof}`;

try {
  fs.mkdirSync(data);
  write(a.texFile, String.raw`\section{Estimates}
\begin{lemma}A spectral bound for operators.\end{lemma}`);
  write(b.texFile, body);
  write(`${a.dir}/build/unlisted.tex`, String.raw`\begin{lemma}Unlisted.\end{lemma}`);
  assert.equal(find("orbit").coverage.status, "missing");
  fs.writeFileSync(sidecar, "not gzip");
  assert.equal(find("orbit").coverage.status, "invalid");
  const first = build();
  assert.equal(first.parserVersion, 4);
  assert.deepEqual([first.files, first.parsed, first.records, first.partial], [2, 2, 2, false]);
  const original = bytes();
  assert.equal(build().reused, 2);
  assert.deepEqual(bytes(), original);
  assert.deepEqual(decode().files.map(f => f.file), [a.texFile, b.texFile]);
  assert.equal(find("unlisted").coverage.checkedFiles, 0);
  assert.equal(find("unlisted").coverage.status, "ready");
  assert.equal(find("theorem statement").results.length, 0);
  assert.deepEqual(find("spectral bound").results.map(r => r.id), ["beta", "alpha"]);
  assert.deepEqual(find("spectral bound", { accept: m => m.family === "001" }).results.map(r => r.id), ["alpha"]);
  assert.equal(find(b.pdf, { accept: m => !m.formalized }).results.length, 0);
  const top = find("Estimates", { limit: 1 });
  assert.equal(top.results[0].id, "alpha");
  assert.equal(top.truncated, true);
  assert.equal(top.coverage.checkedFiles, 1);
  for (const limit of [0, 1.5, 21]) assert.throws(() => find("orbit", { limit }), RangeError);
  const hit = find("thm:orbit").results[0];
  assert.deepEqual([hit.id, hit.pdf, hit.family, hit.formalized, hit.leanTitle, hit.familyDocs],
    [b.id, b.pdf, b.family, true, b.leanTitle, ["lean/docs/002.md"]]);
  assert.deepEqual([hit.file, hit.sha256, hit.startLine, hit.endLine],
    [b.texFile, createHash("sha256").update(body).digest("hex"), 2, 4]);
  assert.deepEqual(hit.proof, { startLine: 5, endLine: 5 });
  assert.equal(hit.statement, "If $x>0$, then the orbit is dense.");
  assert.deepEqual(hit.formulas, ["x>0"]);
  for (const query of [b.id, b.pdf, "x > 0", "dense"]) assert.deepEqual(find(query).results, [hit]);
  const compact = find("dense", { compact: true }).results[0];
  assert.ok(compact.statementOmitted && compact.preview && !("statement" in compact));
  assert.equal(compact.sha256, hit.sha256);

  // Different spellings can coexist as locators, even on case-insensitive filesystems.
  const aliases = ["Spectral", "spectral", "Caf\u00e9", "Cafe\u0301"].map((id, i) => {
    const texFile = `${b.dir}/build/alias-${i}.tex`;
    write(texFile, String.raw`\begin{lemma}A spectral estimate for café.\end{lemma}`);
    return { ...b, id, pdf: `${b.dir}/${id}.pdf`, texFile, sections: [] };
  });
  index.manuscripts.push(...aliases);
  build();
  for (const m of aliases) {
    for (const query of [m.id, m.pdf]) assert.deepEqual(find(` ${query} `).results.map(r => r.file), [m.texFile]);
  }
  for (const query of ["SPECTRAL", `${b.dir}/SPECTRAL.pdf`, `${b.dir}/spectral.PDF`, `${b.dir}/CAFÉ.pdf`])
    assert.equal(find(query).coverage.checkedFiles, 0);
  index.manuscripts.length = 2;
  b.sections[0].title = "Old";
  write(b.texFile, body.replace("Estimates", "Old"));
  build();
  assert.equal(find("Old").results[0].heading, "Old");
  write(b.texFile, body.replace("Estimates", "New"));
  assert.equal(buildStatementIndex(roots, data).parsed, 1); // Leave the manuscript outline untouched.
  const old = find("Old");
  assert.deepEqual(old.results, []);
  assert.ok(old.coverage.partial && old.coverage.staleHeadingHits);
  for (const query of [b.pdf, "Old orbit"]) {
    const fresh = find(query);
    assert.equal(fresh.results[0].statement, hit.statement);
    assert.equal(fresh.results[0].heading, undefined);
    assert.ok(fresh.coverage.partial);
  }
  b.sections[0].title = "Estimates";
  write(b.texFile, body);
  build();
  assert.deepEqual(bytes(), original);

  // Neither an identical path in another checkout nor a previously checked hit is trusted.
  assert.equal(search({ math: root }, { query: "dense" }).results.length, 0);
  const filename = path.join(roots.math, b.texFile);
  const stat = fs.statSync(filename);
  write(b.texFile, body.replace("dense", "small"));
  fs.utimesSync(filename, stat.atime, stat.mtime);
  const stale = find("dense");
  assert.equal(stale.results.length, 0);
  assert.equal(stale.coverage.staleFiles, 1);
  assert.ok(stale.coverage.partial);
  const changed = build();
  assert.deepEqual([changed.reused, changed.parsed], [1, 1]);
  assert.equal(find("small").results.length, 1);
  const erased = decode();
  erased.files[1].records = [];
  replace(erased);
  assert.equal(find("orbit").coverage.status, "invalid");
  assert.equal(build().parsed, 1);
  const tampered = decode();
  tampered.files[1].records[0].statement = "Invented.";
  replace(tampered);
  assert.equal(find("Invented").coverage.status, "invalid");
  tampered.files[1].checksum = statementChecksum(tampered.files[1]);
  replace(tampered);
  assert.equal(find("Invented").results.length, 0);
  assert.equal(find("orbit").coverage.staleFiles, 1);
  tampered.parserVersion = 3;
  replace(tampered);
  assert.equal(find("orbit").coverage.status, "invalid");
  assert.equal(build().parsed, 2);
  assert.equal(find("small").results.length, 1);
  const duplicate = decode();
  duplicate.files.push(duplicate.files[0]);
  replace(duplicate);
  assert.equal(find("orbit").coverage.status, "invalid");
  assert.equal(build().reused, 0);
  b.id = "other";
  assert.equal(find("orbit").coverage.unmappedFiles, 1);
  assert.equal(build().parsed, 1);
  b.id = "beta";
  write(b.texFile, body);
  assert.equal(build().parsed, 1);
  const extra = `${a.dir}/build/second.tex`;
  write(extra, String.raw`\begin{lemma}Additional estimate.\end{lemma}`);
  a.sections.push({ file: extra, line: 1, title: "Additional" });
  assert.equal(find("additional").coverage.unindexedFiles, 1);
  assert.equal(build().files, 3);
  assert.equal(find("additional").results[0].file, extra);
  fs.unlinkSync(path.join(roots.math, extra));
  assert.equal(find("additional").coverage.staleFiles, 1);
  const deleted = build();
  assert.deepEqual([deleted.removed, deleted.skipped, deleted.partial], [1, 1, true]);
  assert.equal(find("orbit").coverage.status, "partial");
  write(extra, String.raw`\begin{lemma}Additional estimate.\end{lemma}`);
  assert.equal(build().files, 3);
  a.sections.pop();
  assert.equal(find("additional").results.length, 0);
  assert.equal(build().removed, 1);
  assert.deepEqual(bytes(), original);

  // Conflicts, masked components and lexical aliases cannot expand the manifest.
  const masked = `${a.dir}/build/.masked.tex`;
  write(masked, String.raw`\begin{lemma}Masked.\end{lemma}`);
  b.sections.push({ file: a.texFile, line: 1 });
  a.sections.push({ file: masked }, { file: `${a.dir}/build/../build/unlisted.tex` });
  assert.equal(find(a.id).results.length, 0);
  const partial = build();
  assert.deepEqual([partial.files, partial.skipped, partial.partial], [1, 3, true]);
  assert.deepEqual(decode().files.map(f => f.file), [b.texFile]);
  a.sections.length = b.sections.length = 1;
  build();
  assert.deepEqual(bytes(), original);

  const formulas = String.raw`\section{Estimates}
\begin{lemma}Renamed $a+b$.\end{lemma}
\begin{lemma}Reversed $y+x$.\end{lemma}
\begin{lemma}Nested $f(x+y)$.\end{lemma}
\begin{lemma}Window $z+x+y$.\end{lemma}
\begin{lemma}Repeated $x+x$.\end{lemma}
\begin{lemma}Literal $x+y$.\end{lemma}
\begin{lemma}Binder $\sum_{i=1}^n a_i^2$.\end{lemma}
\begin{lemma}Separated $x$+$y$.\end{lemma}
\begin{lemma}Other $f(y+x)$.\end{lemma}
\begin{lemma}Equivalent $x \leq 1$.\end{lemma}
\begin{proof}Hidden $x+y$.\end{proof}`;
  write(a.texFile, formulas);
  write(b.texFile, String.raw`\section{Estimates}
\begin{lemma}\label{lem:away}Additional $x+y$.\end{lemma}`);
  build();
  const plus = { formula: "$x+y$" }, sub = { ...plus, subexpression: true };
  const matches = (options, query = "theorem") => find(query, options).results.map(h => [h.id, h.startLine, h.match.kind]);
  const both = [["alpha", 7, "literal"], ["beta", 2, "literal"], ["alpha", 2, "structure"]];
  assert.deepEqual(matches(plus), both);
  assert.deepEqual(matches(sub), [...both, ["alpha", 4, "subexpression"]]);
  assert.deepEqual(matches(plus), both);
  assert.deepEqual(matches({ ...sub, accept: m => m.formalized }), [both[1]]);
  assert.deepEqual(matches(plus, b.pdf), [both[1]]);
  assert.deepEqual(matches(plus, "ALPHA"), []);
  assert.deepEqual(matches(plus, "Additional")[0], both[1]);
  assert.deepEqual(matches({ formula: "x≤1" }), [["alpha", 11, "literal"]]);
  assert.deepEqual(matches({ formula: "∑_{j=1}^n a_j²" }), [["alpha", 8, "structure"]]);
  for (const formula of ["∑_{j=1}^n a_i²", "∑_{n=1}^n a_n²", "x+", "x-y", "x+y+z", "x+z+x"])
    assert.deepEqual(matches({ formula, subexpression: true }, "Literal"), [], formula);
  for (const options of [{ formula: " " }, { formula: "x".repeat(257) }, { hypothesis: "h".repeat(513) },
    { conclusion: false }, { subexpression: "true" }]) assert.throws(() => find("theorem", options), RangeError);
  assert.throws(() => find("", plus), RangeError);
  const hot = find(a.id, sub);
  hot.results[0].match.kind = "changed";
  hot.results[0].formulas[0] = "changed";
  assert.equal(find(a.id, sub).results[0].match.kind, "literal");
  assert.equal(find(a.id, sub).results[0].formulas[0], "x+y");
  write(a.texFile, formulas.replaceAll("x+y", "x-y"));
  assert.equal(find(a.id, sub).coverage.staleFiles, 1);
  assert.deepEqual(matches(sub, a.id), []);
  assert.equal(build().parsed, 1);
  assert.deepEqual(matches(sub, a.id), [["alpha", 2, "structure"]]);
  assert.deepEqual(matches({ formula: "x-y", subexpression: true }, a.id),
    [["alpha", 7, "literal"], ["alpha", 4, "subexpression"]]);

  write(a.texFile, String.raw`\section{Estimates}
\begin{lemma}If the map is compact, then $x>0$.\end{lemma}
\begin{lemma}If $z>0$, then the map is bounded.\end{lemma}
\begin{lemma}If $x<0$, then the map is compact.\end{lemma}
\begin{lemma}If $y>0$, then the map is compact.\end{lemma}
\begin{lemma}If $a\leq 1$, then $a^2=1$.\end{lemma}
\begin{definition}\label{def:one}Origin.\end{definition}
\begin{lemma}\label{lem:ok}Regular.\end{lemma}
\begin{lemma}\label{lem:twice}First.\end{lemma}
\begin{definition}\label{lem:twice}Second.\end{definition}
\begin{theorem}Citations \ref{def:one} and \ref{lem:ok}, \ref{lem:twice}, \ref{lem:outside} and \ref{lem:away}.\end{theorem}
\begin{lemma}\label{lem:outside}Another.\end{lemma}
\begin{equation}\label{lem:outside}2=2\end{equation}`);
  build();
  const roles = { hypothesis: "u>0", conclusion: "compact" };
  const ranked = find("theorem", roles).results;
  assert.deepEqual(ranked.map(h => h.startLine), [5, 3, 4]);
  assert.deepEqual(ranked[0].match.roles, ["hypothesis", "conclusion"]);
  assert.equal(ranked[0].match.hypothesis, "structure");
  assert.equal(ranked[0].match.conclusion, "lexical");
  assert.equal(find("map", { hypothesis: "compact" }).results[0].startLine, 2);
  assert.equal(find("map", { conclusion: "x>0" }).results[0].startLine, 2);
  assert.deepEqual(find("theorem", { hypothesis: "b≤1", conclusion: "$b²=1$" }).results[0].match.roles,
    ["hypothesis", "conclusion"]);
  assert.deepEqual(find("theorem", { hypothesis: "the map", conclusion: "is" }).results.map(h => h.startLine), [2]);
  assert.deepEqual(find("theorem", { ...roles, formula: "u>0" }).results.map(h => h.startLine), [5, 3, 2]);
  assert.deepEqual(find("theorem", { ...roles, formula: "x>0" }).results.map(h => h.startLine), [5, 3, 2]);
  const refs = find("Citations").results[0].references;
  assert.deepEqual(refs, [
    { label: "def:one", status: "resolved", kind: "definition", startLine: 7, endLine: 7 },
    { label: "lem:ok", status: "resolved", kind: "lemma", startLine: 8, endLine: 8 },
    { label: "lem:twice", status: "unresolved" }, { label: "lem:outside", status: "unresolved" },
    { label: "lem:away", status: "unresolved" },
  ]);
  assert.deepEqual(find("Citations", { compact: true }).results[0].references, refs);

  write(a.texFile, `\\begin{lemma}Overfull ${"$x+y$ ".repeat(33)}${"a".repeat(2300)}\\end{lemma}`);
  const overfull = build();
  assert.deepEqual([overfull.truncatedFiles, overfull.metadataClippedFiles, overfull.partial], [0, 1, true]);
  assert.equal(build().metadataClippedFiles, 1);
  const meta = find("Overfull");
  assert.deepEqual([meta.coverage.truncatedFiles, meta.coverage.metadataClippedFiles, meta.coverage.status], [0, 1, "partial"]);
  const [record] = meta.results;
  assert.deepEqual([record.truncated, record.metadataClipped, record.formulaOmittedCount, record.formulas.length], [false, true, 1, 32]);
  const intact = decode();
  for (const changes of [{ statement: "x".repeat(4097) }, { formulas: Array(33).fill("a") }, { formulas: ["a".repeat(257)] },
    { references: Array(17).fill("r") }, { references: ["a".repeat(129)] }, { metadataClipped: false },
    { formulaOmittedCount: -1 }, { formulaOmittedCount: 1.5 }]) {
    const invalid = structuredClone(intact);
    const row = invalid.files[0];
    Object.assign(row.records[0], changes);
    row.checksum = statementChecksum(row);
    replace(invalid);
    assert.equal(find("Overfull").coverage.status, "invalid");
  }
  intact.files[0].records[0].formulaOmittedCount++;
  replace(intact);
  assert.equal(find("Overfull").coverage.status, "invalid");
  assert.equal(build().parsed, 1);
  write(a.texFile, `\\begin{lemma}Large ${"\\\\".repeat(2100)}\\end{lemma}\n`.repeat(30));
  const clipped = build();
  assert.ok(clipped.partial && clipped.truncatedFiles);
  const many = find(a.id, { limit: 20 });
  assert.ok(many.results.length && many.truncated && JSON.stringify(many).length < 60000);
  assert.equal(many.coverage.checkedFiles, 1);
  assert.equal(find(a.id, { limit: 20, compact: true }).results.length, 20);
  const batch = Array.from({ length: 26 }, (_, i) => manuscript(`batch-${i}`, "003"));
  index.manuscripts.push(...batch);
  for (const m of batch) write(m.texFile, "\\begin{lemma}$x^3$\\end{lemma}\n".repeat(5));
  build();
  const cubes = { formula: "x³" };
  assert.equal(find("theorem", cubes).coverage.candidates, 130);
  for (const m of batch) write(m.texFile, "Changed");
  const capped = find("theorem", cubes);
  assert.deepEqual([capped.results.length, capped.coverage.checkedFiles, capped.coverage.staleFiles, capped.truncated],
    [0, 24, 24, true]);
  fs.unlinkSync(sidecar);
  assert.equal(find(a.id).coverage.status, "missing");
  console.log("Statement index fixtures passed.");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
