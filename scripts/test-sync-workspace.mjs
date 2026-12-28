import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const plugin = ".opencode/plugins/math-toolkit";
const entry = `${plugin}.js`;
const main = `${plugin}/main.js`;
const statements = `${plugin}/data/statement-index.json.gz`;
const loader = 'export { default } from "./math-toolkit/main.js";\n';
const installed = 'export default Plugin.define({ id: "math-toolkit" });\r\n';
const files = {
  [entry]: loader,
  [main]: `${installed}// Updated\n`,
  [`${plugin}/README.md`]: "Toolkit",
  [`${plugin}/lib/search.js`]: "search",
  [`${plugin}/lib/worker.mjs`]: "worker",
  [`${plugin}/scripts/check.mjs`]: "check",
  [`${plugin}/scripts/compute.py`]: "compute",
  [`${plugin}/data/math-index.json`]: "{}",
  [`${plugin}/data/pdf-index.json.gz`]: Buffer.from([0, 255, 1]),
  [`${plugin}/data/lean-index.json.gz`]: Buffer.from([2, 128, 3]),
  ".opencode/commands/math.md": "command",
  ".opencode/skills/math-workflow/SKILL.md": "skill",
};

function put(root, name, bytes) {
  const file = path.join(root, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
}

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), "math-sync-fixture-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = path.join(dir, "source");
  const target = path.join(dir, "local workspace");
  const script = path.join(source, "scripts/sync-workspace.mjs");
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.copyFileSync(path.join(import.meta.dirname, "sync-workspace.mjs"), script);
  for (const [name, bytes] of Object.entries(files)) put(source, name, bytes);
  put(target, entry, loader);
  put(target, main, installed);
  const run = (...args) => spawnSync(process.execPath, [script, ...args], {
    cwd: dir, encoding: "utf8", env: { ...process.env, TMPDIR: dir, TMP: dir, TEMP: dir },
  });
  function sync(...args) {
    const result = run("--workspace", target, ...args);
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout, /Plugin\.define|Updated/);
    return JSON.parse(result.stdout);
  }
  function refuse(pattern, ...args) {
    const result = run(...args);
    assert.equal(result.status, 1);
    assert.match(result.stderr, pattern);
  }
  return { dir, source, target, sync, refuse };
}

test("dry run, backed-up allowlisted update, and no-op repeat", t => {
  const { dir, source, target, sync } = fixture(t);
  const ignored = [".opencode/commands/extra.md", `${plugin}/lib/nested/extra.js`,
    `${plugin}/scripts/extra.js`, `${plugin}/data/other.json`, `${plugin}/lib/.hidden.js`];
  for (const name of ignored) put(source, name, "ignored");
  const local = `${plugin}/lib/local.js`;
  put(target, local, "workspace only");
  put(target, `${plugin}/README.md`, "old");
  const before = fs.readdirSync(dir, { recursive: true });
  const dry = sync();
  assert.equal(dry.mode, "dry-run");
  assert.deepEqual(dry.counts, { create: 9, update: 2, unchanged: 1 });
  assert.match(dry.fingerprint, /^[a-f0-9]{64}$/);
  assert.deepEqual(fs.readdirSync(dir, { recursive: true }), before);
  assert.equal(fs.readFileSync(path.join(target, main), "utf8"), installed);

  const applied = sync("--apply", "--plan", dry.fingerprint);
  assert.equal(applied.mode, "applied");
  assert.equal(path.dirname(applied.backup), dir);
  assert.equal(fs.readFileSync(path.join(applied.backup, main), "utf8"), installed);
  assert.equal(fs.readFileSync(path.join(applied.backup, plugin, "README.md"), "utf8"), "old");
  for (const [name, bytes] of Object.entries(files)) {
    assert.deepEqual(fs.readFileSync(path.join(target, name)), Buffer.from(bytes), name);
  }
  for (const name of ignored) assert.ok(!fs.existsSync(path.join(target, name)));
  assert.equal(fs.readFileSync(path.join(target, local), "utf8"), "workspace only");
  const next = sync();
  assert.deepEqual(next.counts, { create: 0, update: 0, unchanged: 12 });
  assert.equal(sync("--apply", "--plan", next.fingerprint).backup, null);
  assert.equal(sync().fingerprint, next.fingerprint);
});

test("optional statement index is plan-bound, backed up, and never removed when absent", t => {
  const { source, target, sync, refuse } = fixture(t);
  const current = path.join(target, statements);
  const next = Buffer.from([0, 255, 3]);
  const unlisted = `${plugin}/data/statement-index-extra.json.gz`;
  put(source, unlisted, "ignored");
  const absent = sync();
  put(source, statements, next);
  const stale = plan => refuse(/Plan changed/, "--workspace", target, "--apply", "--plan", plan.fingerprint);
  stale(absent);
  const create = sync();
  assert.equal(create.changes.find(change => change.name === statements).targetHash, null);
  assert.ok(!fs.existsSync(current));
  put(target, statements, "local");
  stale(create);
  const update = sync();
  put(source, statements, "different");
  stale(update);
  assert.equal(fs.readFileSync(current, "utf8"), "local");
  put(source, statements, next);
  const applied = sync("--apply", "--plan", update.fingerprint);
  assert.equal(fs.readFileSync(path.join(applied.backup, statements), "utf8"), "local");
  assert.deepEqual(fs.readFileSync(current), next);
  assert.ok(!fs.existsSync(path.join(target, unlisted)));
  const unchanged = sync();
  fs.unlinkSync(path.join(source, statements));
  stale(unchanged);
  const without = sync();
  assert.deepEqual(without.counts, { create: 0, update: 0, unchanged: 12 });
  sync("--apply", "--plan", without.fingerprint);
  assert.deepEqual(fs.readFileSync(current), next);
});

test("optional statement index refuses links and non-files on either side", t => {
  const { source, target, refuse } = fixture(t);
  put(source, statements, "index");
  for (const root of [target, source]) {
    const file = path.join(root, statements);
    if (root === source) fs.unlinkSync(file);
    fs.mkdirSync(file, { recursive: true });
    refuse(/unexpected file type.*statement-index/, "--workspace", target);
    fs.rmdirSync(file);
    put(root, "other", "other");
    fs.linkSync(path.join(root, "other"), file);
    refuse(/linked.*statement-index/, "--workspace", target);
    fs.unlinkSync(file);
    fs.symlinkSync(path.join(source, plugin, "lib"), file, "junction");
    refuse(/linked.*statement-index/, "--workspace", target);
    fs.unlinkSync(file);
  }
});

test("approval is bound to both roots, the file list and source and destination bytes", t => {
  const { dir, source, target, sync, refuse } = fixture(t);
  const { fingerprint } = sync();
  const apply = ["--apply", "--plan", fingerprint];
  const other = path.join(dir, "other");
  fs.cpSync(target, other, { recursive: true });
  refuse(/Plan changed/, "--workspace", other, ...apply);
  const stale = () => refuse(/Plan changed/, "--workspace", target, ...apply);
  put(target, main, `${installed}// local edit`);
  stale();
  put(target, main, installed);
  put(source, main, `${installed}// source edit`);
  stale();
  put(source, main, files[main]);
  put(source, `${plugin}/lib/added.js`, "new");
  stale();
  assert.equal(fs.readFileSync(path.join(target, main), "utf8"), installed);
  assert.deepEqual(fs.readdirSync(dir).sort(), ["local workspace", "other", "source"]);
  assert.ok(!fs.existsSync(path.join(target, ".opencode/commands")));
});

test("refuse missing approval, self, unrelated installs, junctions and hard links", t => {
  const { dir, source, target, sync, refuse } = fixture(t);
  refuse(/Usage/);
  refuse(/Usage/, "--workspace", target, "--apply");
  refuse(/overlapping/, "--workspace", source);
  const unrelated = path.join(dir, "unrelated");
  put(unrelated, entry, "unrelated plugin");
  refuse(/existing local/, "--workspace", unrelated);
  const alias = path.join(dir, "alias");
  fs.symlinkSync(target, alias, "junction");
  refuse(/linked/, "--workspace", alias);
  const { fingerprint } = sync();
  fs.symlinkSync(unrelated, path.join(target, plugin, "lib"), "junction");
  refuse(/linked/, "--workspace", target, "--apply", "--plan", fingerprint);
  assert.ok(!fs.existsSync(path.join(unrelated, "search.js")));
  assert.ok(!fs.existsSync(path.join(target, ".opencode/commands")));
  fs.linkSync(path.join(unrelated, entry), path.join(target, plugin, "README.md"));
  refuse(/linked.*README/, "--workspace", target);
});
