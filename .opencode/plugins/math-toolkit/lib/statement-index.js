import { createHash } from "node:crypto";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { gunzipSync } from "node:zlib";
import { extractStatements, readStatementSource } from "./statement-source.js";
import { createStatementRanker, normalize, statementOptions } from "./statement-rank.js";
import { parseTexHeading } from "./tex-headings.js";

export const STATEMENT_INDEX = fileURLToPath(new URL("../data/statement-index.json.gz", import.meta.url));
export const MAX_COMPRESSED = 64 * 1024 * 1024;
export const MAX_DECODED = 192 * 1024 * 1024;
// Bump when statement-source extraction changes, independently of the container format.
export const PARSER_VERSION = 4;
const MAX_CANDIDATES = 128;
const MAX_CHECKS = 24;
const list = value => Array.isArray(value) ? value : [];
const text = (value, max = 1024) => typeof value === "string" && value.length <= max ? value : "";
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const line = n => Number.isSafeInteger(n) && n > 0;
const locator = value => text(value) && !/[\\:\x00-\x1f\x7f]/.test(value) &&
  value.split("/").every(part => part && !part.startsWith(".") && !/[. ]$/.test(part));

// Collect all claims before validating individual paths: a second owner cannot
// redirect a file, even through a section on a different manuscript.
export function statementManifest(index) {
  const claims = new Map();
  for (const m of index.manuscripts) {
    for (const file of [m?.texFile, ...list(m?.sections).map(s => s?.file)]) {
      if (file == null) continue;
      const owner = claims.get(file);
      if (!claims.has(file)) claims.set(file, m);
      else if (owner && (owner.id !== m.id || owner.pdf !== m.pdf || owner.dir !== m.dir)) claims.set(file, null);
    }
  }
  const files = new Map();
  for (const [file, m] of claims) {
    if (!m || !text(m.id).trim() || !locator(m.pdf) || !locator(m.dir) || !m.dir.startsWith("preprints/") ||
        !m.pdf.startsWith(`${m.dir}/`) || !locator(file) || !file.startsWith(`${m.dir}/`) || !file.endsWith(".tex")) continue;
    files.set(file, m);
  }
  return { files, skipped: claims.size - files.size };
}

function validRecord(r) {
  return text(r?.kind, 32) && line(r.startLine) && line(r.endLine) && r.endLine >= r.startLine &&
    text(r.statement, 4096) && typeof r.truncated === "boolean" &&
    (r.name === null || text(r.name, 256)) && (r.label === null || text(r.label, 128)) &&
    (r.proof === undefined || (line(r.proof?.startLine) && line(r.proof.endLine) && r.proof.endLine >= r.proof.startLine)) &&
    (r.hypotheses === undefined || text(r.hypotheses, 512)) &&
    (r.conclusion === undefined || text(r.conclusion, 512)) &&
    (r.metadataClipped === undefined || r.metadataClipped === true) &&
    (r.formulaOmittedCount === undefined || (r.metadataClipped && line(r.formulaOmittedCount) && r.formulaOmittedCount <= 4096)) &&
    (r.references === undefined || (Array.isArray(r.references) && r.references.length <= 16 &&
      new Set(r.references).size === r.references.length &&
      r.references.every(label => text(label, 128) && !/[\s,#{}\\%\x00-\x1f\x7f]/.test(label)))) &&
    (r.formulas === undefined || (Array.isArray(r.formulas) && r.formulas.length <= 32 && r.formulas.every(f => text(f, 256))));
}

// Detect damaged cache entries, not authenticity: evidence still requires re-extraction.
export function statementChecksum({ file, id, pdf, sha256, records, truncated }) {
  return createHash("sha256").update(JSON.stringify([file, id, pdf, sha256, records, truncated])).digest("hex");
}

// Also used by the builder. A stat fingerprint caches only the decoded index,
// never hits, source text, or the outcome of a source check.
export function loadStatementIndex(filename, previous) {
  let stamp;
  try {
    const stat = fs.lstatSync(filename, { bigint: true });
    if (!stat.isFile() || stat.size > MAX_COMPRESSED) return { status: "invalid" };
    stamp = [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
    if (previous?.stamp === stamp) return previous;
    const bytes = fs.readFileSync(filename);
    if (bytes.length > MAX_COMPRESSED) return { status: "invalid" };
    const raw = gunzipSync(bytes, { maxOutputLength: MAX_DECODED });
    const data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
    if (data?.version !== 1 || data.parserVersion !== PARSER_VERSION || !Array.isArray(data.files) ||
        !Number.isSafeInteger(data.skipped) || data.skipped < 0) return { stamp, status: "invalid" };
    const files = new Map(), damaged = [];
    for (const row of data.files) {
      if (!locator(row?.file) || !row.file.startsWith("preprints/") || !row.file.endsWith(".tex") ||
          files.has(row.file) || !text(row.id) || !locator(row.pdf) || !/^[0-9a-f]{64}$/.test(text(row.sha256)) ||
          typeof row.truncated !== "boolean" || !Array.isArray(row.records) ||
          row.records.length > 2048 || !row.records.every(validRecord)) return { stamp, status: "invalid" };
      if (row.checksum !== statementChecksum(row)) damaged.push(row.file);
      files.set(row.file, row);
    }
    // Fail closed in search, but let an incremental rebuild reuse intact rows.
    for (const file of damaged) files.delete(file);
    return { stamp, status: damaged.length ? "invalid" : "ready", files, skipped: data.skipped };
  } catch (error) {
    return { status: error.code === "ENOENT" ? "missing" : "invalid" };
  }
}

function rank(a, b) {
  return b.match.roles.length - a.match.roles.length || b.formulaRank - a.formulaRank || b.roleScore - a.roleScore ||
    b.score - a.score || compare(a.m.id, b.m.id) || compare(a.row.file, b.row.file) || a.position - b.position;
}

function candidates(index, sidecar, coverage, query, accept, ranker, options) {
  const manifest = statementManifest(index);
  const exact = m => m?.id === query || m?.pdf === query;
  // Never fold locators. A near-miss is not a request for lexical matches.
  const byPaper = index.manuscripts.some(exact);
  const key = normalize(query);
  const locatorQuery = byPaper || /^preprints[/\\]|\.pdf$/i.test(query) ||
    index.manuscripts.some(m => normalize(text(m?.id)) === key || normalize(text(m?.pdf)) === key);
  const { score, prepare } = ranker(key, byPaper, options);
  const hits = [];
  coverage.skippedFiles = Math.max(manifest.skipped, sidecar.skipped);
  for (const row of sidecar.files.values()) {
    const m = manifest.files.get(row.file);
    if (!m || m.id !== row.id || m.pdf !== row.pdf) { coverage.unmappedFiles++; continue; }
    coverage.indexedFiles++;
    if (row.truncated) coverage.truncatedFiles++;
    if (row.records.some(r => r.metadataClipped)) coverage.metadataClippedFiles++;
    if ((locatorQuery && !exact(m)) || !accept(m)) continue;
    const match = prepare(row);
    if (!match) continue;
    const sections = list(m.sections).filter(s => s?.file === row.file && line(s.line)).sort((a, b) => a.line - b.line);
    let next = 0, section;
    for (const [position, record] of row.records.entries()) {
      while (sections[next]?.line <= record.startLine) section = sections[next++];
      const heading = text(section?.title, 2048);
      const details = match(record);
      if (!details) continue;
      const weight = score(record, heading);
      if (!weight && !details.formulaRank && !details.match.roles.length) continue;
      coverage.candidates++;
      const hit = { m, row, position, section, heading, score: weight, ...details };
      if (hits.length === MAX_CANDIDATES && rank(hit, hits.at(-1)) >= 0) continue;
      hits.push(hit);
      if (hits.length >= MAX_CANDIDATES) {
        hits.sort(rank);
        hits.length = MAX_CANDIDATES;
      }
    }
  }
  coverage.unindexedFiles = manifest.files.size - coverage.indexedFiles;
  return { hits: hits.sort(rank), score };
}

// Match the manuscript indexer's single-line syntax, but use the nearest
// current heading, not just the line where an old heading used to be.
function currentHeadings(source, records) {
  const headings = [];
  const lines = source.replace(/\r\n?/g, "\n");
  let start = 0, heading;
  for (let number = 1; headings.length < records.length && start < lines.length; number++) {
    const end = lines.indexOf("\n", start);
    const value = lines.slice(start, end < 0 ? lines.length : end);
    if (/^\s*\\(?:section|subsection|subsubsection)\b/.test(value)) {
      heading = undefined;
      try {
        const parsed = value.length <= 8192 && parseTexHeading(value);
        if (parsed) heading = { ...parsed, line: number };
      } catch { /* An unreadable heading cannot support a hit. */ }
    }
    while (records[headings.length]?.startLine === number) headings.push(heading);
    if (end < 0) break;
    start = end + 1;
  }
  return headings;
}

// Restrict targets to fresh statements. Even an extra label outside an
// extracted environment (e.g. an equation) makes resolution unsafe.
function referenceTargets(source, records) {
  if (!records.some(r => r.references?.length)) return;
  const targets = new Map(), seen = new Set();
  for (const r of records) {
    if (!r.label) continue;
    targets.set(r.label, !targets.has(r.label) && !r.truncated && ["definition", "lemma"].includes(r.kind) ? r : null);
  }
  for (const [, raw] of source.matchAll(/\\label\s*\{([^{}\\%]*)\}/g)) {
    const label = raw.trim();
    if (!targets.has(label)) continue;
    if (seen.has(label)) targets.delete(label);
    seen.add(label);
  }
  for (const label of targets.keys()) if (!seen.has(label)) targets.delete(label);
  return targets;
}

function currentRecords(roots, m, row) {
  try {
    const source = readStatementSource(roots, m, row.file);
    if (source.sha256 !== row.sha256) return null;
    const fresh = extractStatements(source.text);
    if (row.truncated === fresh.truncated && isDeepStrictEqual(row.records, fresh.records))
      return { records: fresh.records, headings: currentHeadings(source.text, fresh.records),
        targets: referenceTargets(source.text, fresh.records) };
  } catch { /* Missing, unsafe or unreadable files are not evidence. */ }
  return null;
}

function result(index, { m, row, heading, match }, record, targets, compact) {
  const family = text(m.family, 128);
  const docs = family ? [
    ...list(m.leanDocs), ...list(list(index.families).find(f => f?.number === family)?.leanDocs),
    ...list(index.lean?.docs).filter(d => d?.family === family).map(d => d.path),
  ].filter(doc => locator(doc) && doc.startsWith("lean/docs/")) : [];
  const hit = {
    id: m.id, pdf: m.pdf, title: text(m.title, 2048), family, formalized: m.formalized === true,
    leanTitle: text(m.leanTitle, 2048) || null, familyDocs: [...new Set(docs)].sort().slice(0, 3),
    file: row.file, sha256: row.sha256, heading: heading || undefined, ...record, match,
  };
  if (record.references) hit.references = record.references.map(label => {
    const target = targets?.get(label);
    return target && target !== record ? { label, status: "resolved", kind: target.kind,
      startLine: target.startLine, endLine: target.endLine } : { label, status: "unresolved" };
  });
  if (compact) {
    hit.preview = record.statement.slice(0, 180);
    hit.statementOmitted = true;
    delete hit.statement;
    delete hit.hypotheses;
    delete hit.conclusion;
    delete hit.formulas;
  }
  return hit;
}

export function createStatementSearch(index, sidecarPath = STATEMENT_INDEX) {
  let cached, ranker;
  return (roots, { query, limit = 8, accept = () => true, compact = false,
    formula, hypothesis, conclusion, subexpression = false }) => {
    if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw new RangeError("Statement limit must be in 1..20.");
    const key = text(query, 4096).trim();
    if (!key) throw new RangeError("Expected a nonempty bounded statement query.");
    const options = statementOptions({ formula, hypothesis, conclusion, subexpression });
    const loaded = loadStatementIndex(sidecarPath, cached);
    if (loaded !== cached) ranker = createStatementRanker();
    cached = loaded;
    if (cached.status !== "ready") return {
      results: [], coverage: { status: cached.status, partial: true }, truncated: false,
      error: `Statement index ${cached.status}. Rebuild with scripts/build-statement-index.mjs --math-root <math>.`,
    };
    const coverage = { status: "ready", indexedFiles: 0, unmappedFiles: 0, truncatedFiles: 0, metadataClippedFiles: 0,
      candidates: 0, checkedFiles: 0, staleFiles: 0, staleHeadingHits: 0, partial: false };
    const { hits, score } = candidates(index, cached, coverage, key, accept, ranker, options);
    const results = [], checks = new Map();
    let remaining = 58000, truncated = coverage.candidates > hits.length;
    while (hits.length) {
      if (results.length === limit) { truncated = true; break; }
      const hit = hits.shift();
      if (!checks.has(hit.row)) {
        if (checks.size === MAX_CHECKS) { truncated = true; break; }
        const records = currentRecords(roots, hit.m, hit.row);
        checks.set(hit.row, records);
        coverage.checkedFiles++;
        if (!records) coverage.staleFiles++;
      }
      const fresh = checks.get(hit.row);
      if (!fresh) continue;
      const record = fresh.records[hit.position], heading = fresh.headings[hit.position];
      if (hit.heading && (heading?.title !== hit.heading || heading.line !== hit.section.line ||
          (hit.section.level && heading.level !== hit.section.level))) {
        coverage.staleHeadingHits++;
        hit.heading = "";
        hit.score = score(hit.row.records[hit.position], "");
        if (hit.score || hit.formulaRank || hit.match.roles.length) {
          hits.push(hit);
          hits.sort(rank);
        }
        continue;
      }
      const item = result(index, hit, record, fresh.targets, compact);
      remaining -= JSON.stringify(item).length + 1;
      if (remaining < 0) { truncated = true; break; }
      results.push(item);
    }
    coverage.partial = Boolean(coverage.staleFiles || coverage.staleHeadingHits || coverage.truncatedFiles ||
      coverage.metadataClippedFiles || coverage.unindexedFiles ||
      coverage.skippedFiles || coverage.unmappedFiles);
    if (coverage.partial) coverage.status = "partial";
    return { results, coverage, truncated,
      note: "Only top candidate files are rechecked. Clause and notation matches do not imply equivalence or logical implication. Same-file label references, proof ranges, headings and family Lean metadata are leads, not proof dependencies or verification." };
  };
}
