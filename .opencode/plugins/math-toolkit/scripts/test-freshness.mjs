import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { indexDiagnostics } from "../lib/doctor.js";

const before = "2025-01-01T00:00:00Z";
const after = "2025-01-03T00:00:00Z";

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "math-freshness-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const math = path.join(root, "math"), data = path.join(root, "data");
  function file(directory, name, date) {
    const filename = path.join(directory, name);
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    fs.writeFileSync(filename, "fixture, not a gzip stream");
    fs.utimesSync(filename, new Date(date), new Date(date));
  }
  const loaded = { index: { generatedAt: after, counts: { manuscripts: 2 }, manuscripts: [
    { pdf: "preprints/a.pdf" }, { pdf: "preprints/b.pdf" },
  ] } };
  const pdf = { version: 1, generatedAt: after, counts: { documents: 3 }, documents: [
    { path: "preprints/a.pdf" }, { path: "preprints/b.pdf" }, { path: "overview.pdf" },
  ] };
  function populate() {
    for (const name of ["CONTENTS.md", "lean/formalization.yaml"]) file(math, name, before);
    for (const name of ["math-index.json", "lean-index.json.gz", "pdf-index.json.gz"]) file(data, name, after);
  }
  return { math, data, file, loaded, pdf, populate, report: () => indexDiagnostics(math, loaded, pdf, data).join("\n") };
}

test("newer indexes cover unique paths without asserting freshness", t => {
  const f = fixture(t);
  f.populate();
  f.loaded.index.manuscripts.push(null, {}, { pdf: ".\\preprints\\a.pdf" });
  const report = f.report();
  assert.match(report, /not proof of freshness/);
  assert.match(report, /PDF path coverage: 2\/2/);
  assert.match(report, /Lean declaration index: .*not decompressed/);
  assert.doesNotMatch(report, /potentially stale|unavailable|missing/i);
});

test("newer CONTENTS flags loaded generation times and Lean fallback mtime", t => {
  const f = fixture(t);
  f.populate();
  f.file(f.math, "CONTENTS.md", "2025-01-02T00:00:00Z");
  f.file(f.data, "lean-index.json.gz", before);
  f.loaded.index.generatedAt = f.pdf.generatedAt = before;
  const report = f.report();
  for (const script of ["build-index", "build-lean-index", "build-pdf-index"]) {
    const warning = report.split("\n").find(line => line.includes(`node .opencode/plugins/math-toolkit/scripts/${script}.mjs`));
    assert.match(warning, /potentially stale: older than CONTENTS\.md.*reload/);
  }
});

test("formalization changes affect manuscript and Lean, not PDF timestamps", t => {
  const f = fixture(t);
  f.populate();
  f.file(f.math, "lean/formalization.yaml", "2025-01-04T00:00:00Z");
  delete f.loaded.index.generatedAt;
  const report = f.report();
  assert.match(report, /Manuscript index potentially stale: older than lean\/formalization\.yaml/);
  assert.match(report, /Lean declaration index potentially stale: older than lean\/formalization\.yaml/);
  assert.doesNotMatch(report, /PDF excerpt index potentially stale/);
});

test("coverage catches 15 missing PDFs despite extra documents and matching counts", t => {
  const f = fixture(t);
  f.populate();
  for (let i = 0; i < 15; i++) {
    f.loaded.index.manuscripts.push({ pdf: `missing-${i}.pdf` });
    f.pdf.documents.push({ path: `extra-${i}.pdf` });
  }
  f.pdf.counts.documents = f.loaded.index.counts.manuscripts = 17;
  const report = f.report();
  assert.match(report, /PDF path coverage: 2\/17/);
  assert.match(report, /PDF excerpt index potentially stale: missing 15 manuscript PDF path.*build-pdf-index\.mjs.*reload/);
});

test("absent and partial inputs give actionable or skipped checks, not false stale warnings", t => {
  const f = fixture(t);
  const absent = indexDiagnostics(f.math, null, null, f.data).join("\n");
  assert.match(absent, /skipped.*CONTENTS\.md, lean\/formalization\.yaml/);
  assert.match(absent, /build-index\.mjs.*reload/);
  assert.match(absent, /build-lean-index\.mjs.*reload/);
  assert.match(absent, /PDF excerpts unavailable.*build-pdf-index\.mjs.*reload/);
  assert.doesNotMatch(absent, /potentially stale/);
  f.populate();
  const partial = indexDiagnostics(f.math, { index: {} }, { generatedAt: "unknown" }, f.data).join("\n");
  assert.doesNotMatch(partial, /potentially stale|PDF path coverage:/);
  f.pdf.documents = Array(10001);
  assert.match(f.report(), /PDF path coverage skipped/);
  assert.doesNotMatch(f.report(), /potentially stale/);
});
