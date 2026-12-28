#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { DECLARATION } from "../lib/lean-search.js";
import { findExecutable, inside, slash } from "../lib/paths.js";

const workspace = fileURLToPath(new URL("../../../../", import.meta.url));
const mathRoot = fs.realpathSync.native(path.join(workspace, "math"));
const leanRoot = path.join(mathRoot, "lean");
if (!fs.lstatSync(leanRoot).isDirectory()) throw new Error("Expected a non-symlink math/lean directory; index not written.");
const output = fileURLToPath(new URL("../data/lean-index.json.gz", import.meta.url));
const excluded = new Set([".lake", ".git", "node_modules"]);
const MAX_FILE = 2 * 1024 * 1024;
const MAX_ENTRIES = 2000000;
let entries = 0;

function* walk(directory, depth = 0) {
  if (depth > 128) throw new Error("Node discovery depth cap (128) reached; index not written.");
  const handle = fs.opendirSync(directory);
  try {
    let entry;
    while ((entry = handle.readSync())) {
      if (++entries > MAX_ENTRIES) throw new Error("Node discovery entry cap (2,000,000) reached; index not written.");
      if (excluded.has(entry.name) || entry.isSymbolicLink()) continue;
      const filename = path.join(directory, entry.name);
      if (entry.isDirectory()) yield* walk(filename, depth + 1);
      else if (entry.isFile() && entry.name.endsWith(".lean")) yield filename;
    }
  } finally { handle.closeSync(); }
}

function discover() {
  // A checkout (including a worktree with a .git file) must never fall back to untracked files.
  if (fs.lstatSync(path.join(mathRoot, ".git"), { throwIfNoEntry: false })) {
    const result = spawnSync("git", ["-C", mathRoot, "ls-files", "-z", "--", "lean/*.lean"], {
      shell: false, encoding: "utf8", timeout: 120000, maxBuffer: 128 * 1024 * 1024, windowsHide: true,
    });
    if (result.error || result.status !== 0 || !result.stdout.endsWith("\0")) {
      const reason = result.error?.message || result.stderr?.trim() || `exit ${result.status}, missing or incomplete tracked file list`;
      throw new Error(`Git Lean discovery failed (${reason}); index not written.`);
    }
    const paths = result.stdout.slice(0, -1).split("\0");
    if (paths.length > MAX_ENTRIES) throw new Error("Git discovery entry cap (2,000,000) reached; index not written.");
    console.log("Discovery: git ls-files (tracked Lean files only)");
    return paths.map(name => {
      if (!name.startsWith("lean/") || name.includes("\\") || name.split("/").includes("..")) {
        throw new Error(`Unexpected Git path ${name}; index not written.`);
      }
      return path.join(mathRoot, name);
    });
  }
  const rg = process.env.MATH_TOOLKIT_DISABLE_RG ? null : findExecutable("rg");
  if (rg && !/\.(cmd|bat)$/i.test(rg)) {
    const result = spawnSync(rg, ["--files", "--no-config", "--hidden", "--no-ignore", "--null",
      "-g", "*.lean", "-g", "!.lake", "-g", "!.git", "-g", "!node_modules", "--", leanRoot], {
      shell: false, encoding: "utf8", timeout: 120000, maxBuffer: 128 * 1024 * 1024, windowsHide: true,
    });
    if (!result.error && (result.status === 0 || result.status === 1)) {
      console.log("Discovery: rg --files");
      return result.stdout.split("\0").filter(Boolean);
    }
    console.warn(`rg discovery failed (${result.error?.message || result.stderr || result.status}); using bounded Node walk.`);
  }
  console.log("Discovery: bounded Node walk (2,000,000 entries, depth 128; cap aborts rather than emitting a partial index)");
  return [...walk(leanRoot)];
}

const index = { version: 1, generatedAt: new Date().toISOString(), counts: { files: 0, declarations: 0 }, files: [] };
let oversized = 0;
for (const filename of discover().sort()) {
  const relative = slash(path.relative(leanRoot, filename));
  const parts = relative.split("/");
  if (!relative.endsWith(".lean") || parts.some(part => excluded.has(part))) continue;
  if (parts.length > 129) throw new Error("Lean discovery depth cap (128) reached; index not written.");
  const stat = fs.lstatSync(filename);
  if (!inside(leanRoot, filename) || !stat.isFile() || path.relative(filename, fs.realpathSync.native(filename))) {
    throw new Error(`Unsafe or linked Lean path ${relative}; index not written.`);
  }
  if (stat.size > MAX_FILE) { oversized++; continue; }
  const lines = fs.readFileSync(filename, "utf8").split(/\r?\n/);
  const declarations = [];
  for (let i = 0; i < lines.length; i++) {
    const match = DECLARATION.exec(lines[i]);
    if (match) declarations.push({ name: match[2], kind: match[1], line: i + 1 });
  }
  index.files.push({ path: `lean/${relative}`, declarations });
  index.counts.files++;
  index.counts.declarations += declarations.length;
}
if (!index.counts.files) throw new Error("No eligible Lean files discovered; index not written.");
const compressed = gzipSync(JSON.stringify(index), { level: 9 });
if (compressed.length > 25 * 1024 * 1024) throw new Error(`Compressed index is ${(compressed.length / 1024 / 1024).toFixed(2)} MiB (>25 MiB); index not written. Narrowing scope requires approval.`);
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, compressed);
console.log(`Wrote ${output}`);
console.log(`Files: ${index.counts.files}; declarations: ${index.counts.declarations}; skipped oversized (>2 MiB): ${oversized}`);
console.log(`Compressed size: ${compressed.length} bytes (${(compressed.length / 1024 / 1024).toFixed(2)} MiB)`);
