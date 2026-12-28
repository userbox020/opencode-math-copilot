#!/usr/bin/env node
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

const source = fs.realpathSync.native(path.resolve(import.meta.dirname, ".."));
const plugin = ".opencode/plugins/math-toolkit";
const entry = `${plugin}.js`;
const main = `${plugin}/main.js`;
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const inside = (root, file) => {
  const rel = path.relative(root, file);
  return !path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${path.sep}`);
};

// Walk from the filesystem root, including ancestors of --workspace. lstat
// catches dangling links and Windows junctions that existsSync would miss.
function inspect(file, directory = false) {
  const parent = path.dirname(file);
  if (parent !== file && !inspect(parent, true)) return undefined;
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return undefined;
  if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1)) {
    throw new Error(`Refusing linked or unexpected file type: ${file}`);
  }
  return stat;
}

function workspaceRoot(dest) {
  const dir = path.resolve(dest);
  if (!inspect(dir, true)) throw new Error("Expected an existing workspace directory");
  const root = fs.realpathSync.native(dir);
  if (inside(source, root) || inside(root, source) ||
      inside(path.join(os.homedir(), ".config", "opencode"), root) ||
      root.split(path.sep).some(part => /^(?:\.git|\.opencode|math)$/i.test(part))) {
    throw new Error("Refusing overlapping source or protected workspace");
  }
  const loader = read(root, entry)?.toString("utf8").trim();
  if (!/^export\s*\{\s*default\s*\}\s*from\s*["']\.\/math-toolkit\/main\.js["'];?$/.test(loader) ||
      !/\bid:\s*["']math-toolkit["']/.test(read(root, main)?.toString("utf8"))) {
    throw new Error("Expected an existing local math-toolkit installation");
  }
  return root;
}

function paths() {
  const files = [entry, main, `${plugin}/README.md`,
    ".opencode/commands/math.md", ".opencode/skills/math-workflow/SKILL.md",
    ...["math-index.json", "pdf-index.json.gz", "lean-index.json.gz"].map(name => `${plugin}/data/${name}`)];
  const statements = `${plugin}/data/statement-index.json.gz`;
  if (inspect(path.join(source, statements))) files.push(statements);
  for (const [dir, extension] of [["lib", /\.m?js$/], ["scripts", /\.(?:py|mjs)$/]]) {
    const folder = path.join(source, plugin, dir);
    inspect(folder, true);
    for (const name of fs.readdirSync(folder)) {
      if (/^[\w-][\w.-]*$/.test(name) && extension.test(name)) files.push(`${plugin}/${dir}/${name}`);
    }
  }
  if (new Set(files.map(file => file.toLowerCase())).size !== files.length) throw new Error("Conflicting filenames");
  return files.sort();
}

function read(root, name) {
  const file = path.join(root, name);
  return inspect(file) ? fs.readFileSync(file) : null;
}

function write(root, name, bytes, expected = null) {
  const file = path.join(root, name);
  inspect(path.dirname(file), true);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const stat = inspect(file);
  if (Boolean(stat) !== (expected !== null)) throw new Error(`Target changed: ${name}`);
  // Never truncate an existing file until its open handle matches the plan.
  const fd = fs.openSync(file, (stat ? fs.constants.O_RDWR : fs.constants.O_WRONLY |
    fs.constants.O_CREAT | fs.constants.O_EXCL) | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    if (stat) {
      const current = fs.fstatSync(fd);
      if (current.ino !== stat.ino || current.dev !== stat.dev || current.nlink !== 1 ||
          hash(fs.readFileSync(fd)) !== expected) throw new Error(`Target changed: ${name}`);
    }
    let offset = 0;
    while (offset < bytes.length) {
      offset += fs.writeSync(fd, bytes, offset, bytes.length - offset, offset);
    }
    fs.ftruncateSync(fd, bytes.length);
  } finally {
    fs.closeSync(fd);
  }
}

function sync() {
  const { values: { workspace, apply, plan } } = parseArgs({ options: {
    workspace: { type: "string" }, apply: { type: "boolean" }, plan: { type: "string" },
  } });
  if (!workspace?.trim() || (apply ? !/^[a-f0-9]{64}$/.test(plan) : plan !== undefined)) {
    throw new Error("Usage: node scripts/sync-workspace.mjs --workspace <dest> [--apply --plan <dry-run fingerprint>]");
  }
  const target = workspaceRoot(workspace);
  const files = paths().map(name => {
    const bytes = read(source, name);
    if (!bytes) throw new Error(`Missing source: ${name}`);
    const previous = read(target, name);
    return { name, sourceHash: hash(bytes), targetHash: previous && hash(previous) };
  });
  const fingerprint = hash(JSON.stringify({ source, target, files }));
  const changes = files.filter(file => file.sourceHash !== file.targetHash);
  const updates = changes.filter(file => file.targetHash !== null);
  const counts = { create: changes.length - updates.length, update: updates.length, unchanged: files.length - changes.length };
  if (apply && plan !== fingerprint) throw new Error("Plan changed. Review a new dry run before applying.");

  let backup = null;
  if (apply && updates.length) {
    const temp = fs.realpathSync.native(os.tmpdir());
    if (inside(target, temp) || inside(source, temp)) throw new Error("Temp directory must be outside both workspaces");
    backup = fs.mkdtempSync(path.join(temp, "math-toolkit-backup-"));
    console.error(`Backup: ${backup}`);
    for (const { name, targetHash } of updates) {
      const bytes = read(target, name);
      if (!bytes || hash(bytes) !== targetHash) throw new Error(`Target changed: ${name}`);
      write(backup, name, bytes);
    }
  }
  if (apply) {
    for (const { name, sourceHash, targetHash } of changes) {
      const bytes = read(source, name);
      if (!bytes || hash(bytes) !== sourceHash) throw new Error(`Source changed: ${name}`);
      write(target, name, bytes, targetHash);
    }
  }
  console.log(JSON.stringify({ mode: apply ? "applied" : "dry-run", source, target, counts, fingerprint, backup, changes }, null, 2));
}

try {
  sync();
} catch (error) {
  console.error(`Sync failed: ${error.message}`);
  process.exitCode = 1;
}
