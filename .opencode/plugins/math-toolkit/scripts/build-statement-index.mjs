#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import {
  loadStatementIndex, MAX_COMPRESSED, MAX_DECODED, PARSER_VERSION, STATEMENT_INDEX, statementChecksum, statementManifest,
} from "../lib/statement-index.js";
import { extractStatements, readStatementSource } from "../lib/statement-source.js";

function regular(filename) {
  const stat = fs.lstatSync(filename, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.nlink !== 1)) throw new Error("Expected regular, unlinked plugin index files.");
  return stat;
}

export function buildStatementIndex(roots, dataDir = path.dirname(STATEMENT_INDEX)) {
  for (const dir of [dataDir, roots.math, path.join(roots.math, "preprints")]) {
    if (!fs.lstatSync(dir).isDirectory()) throw new Error("Expected plugin data and math/preprints directories without links.");
  }
  const input = path.join(dataDir, "math-index.json");
  const output = path.join(dataDir, path.basename(STATEMENT_INDEX));
  const stat = regular(input);
  if (!stat || stat.size > MAX_DECODED) throw new Error("Missing or oversized manuscript index.");
  const index = JSON.parse(fs.readFileSync(input, "utf8"));
  if (!Array.isArray(index?.manuscripts)) throw new Error("Invalid manuscript index.");
  const manifest = statementManifest(index);
  regular(output);
  const previous = loadStatementIndex(output);
  const old = previous.files ?? new Map();
  const data = { version: 1, parserVersion: PARSER_VERSION, skipped: manifest.skipped, files: [] };
  let reused = 0, records = 0, truncatedFiles = 0, metadataClippedFiles = 0, size = 0;
  for (const file of [...manifest.files.keys()].sort()) {
    const m = manifest.files.get(file);
    let source;
    try {
      source = readStatementSource(roots, m, file);
    } catch {
      data.skipped++;
      continue;
    }
    const prior = old.get(file);
    const reuse = prior?.sha256 === source.sha256 && prior.id === m.id && prior.pdf === m.pdf;
    const extracted = reuse ? prior : extractStatements(source.text);
    const row = { file, id: m.id, pdf: m.pdf, sha256: source.sha256,
      records: extracted.records, truncated: extracted.truncated };
    row.checksum = reuse ? prior.checksum : statementChecksum(row);
    size += Buffer.byteLength(JSON.stringify(row)) + 1;
    if (size > MAX_DECODED) throw new Error("Statement index exceeds decoded size limit.");
    data.files.push(row);
    if (reuse) reused++;
    if (row.truncated) truncatedFiles++;
    if (row.records.some(r => r.metadataClipped)) metadataClippedFiles++;
    records += row.records.length;
    old.delete(file);
  }
  // No timestamps, absolute roots or incremental counters in the artifact.
  const json = JSON.stringify(data);
  if (Buffer.byteLength(json) > MAX_DECODED) throw new Error("Statement index exceeds decoded size limit.");
  const bytes = gzipSync(json);
  if (bytes.length > MAX_COMPRESSED) throw new Error("Statement index exceeds compressed size limit.");
  const tmp = `${output}.${randomUUID()}.tmp`;
  const fd = fs.openSync(tmp, "wx");
  try {
    try { fs.writeFileSync(fd, bytes); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, output);
  } catch (error) {
    fs.rmSync(tmp, { force: true });
    throw error;
  }
  return { version: data.version, parserVersion: PARSER_VERSION, previous: previous.status,
    files: data.files.length, records, parsed: data.files.length - reused, reused, removed: old.size,
    skipped: data.skipped, truncatedFiles, metadataClippedFiles,
    partial: Boolean(data.skipped || truncatedFiles || metadataClippedFiles), bytes: bytes.length };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 2 || args[0] !== "--math-root" || !args[1] || args[1].startsWith("--")))
    throw new Error("Usage: node scripts/build-statement-index.mjs [--math-root <math>]");
  const math = path.resolve(args[1] ?? path.resolve(import.meta.dirname, "../../../../math"));
  console.log(JSON.stringify(buildStatementIndex({ math })));
}
