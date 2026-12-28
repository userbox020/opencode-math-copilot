import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { searchLean } from "../lib/lean-search.js";
import { resolveRoots } from "../lib/paths.js";

function searchWithoutRg(roots, args) {
  const original = process.env.MATH_TOOLKIT_DISABLE_RG;
  try {
    process.env.MATH_TOOLKIT_DISABLE_RG = "1";
    return searchLean(roots, args);
  } finally {
    if (original === undefined) delete process.env.MATH_TOOLKIT_DISABLE_RG;
    else process.env.MATH_TOOLKIT_DISABLE_RG = original;
  }
}

const workspace = fileURLToPath(new URL("../../../../", import.meta.url));
const fixture = { workspace, math: path.join(workspace, "test/fixtures/math") };
if (fs.existsSync(path.join(fixture.math, "lean/Sample.lean"))) {
  const fallback = searchWithoutRg(fixture, { query: "FIXTURE_THEOREM_ONE", path: "lean/Sample.lean" });
  assert.match(fallback, /Node fallback/);
  assert(fallback.includes("lean/Sample.lean:3"), fallback);
  assert(fallback.includes("theorem fixture_theorem_one"), fallback);
  console.log("PASS: Node fallback on unindexed Lean fixture.");
} else {
  console.log("SKIP: test/fixtures/math/lean/Sample.lean is not installed; skipping Node fallback fixture test.");
}

const roots = resolveRoots({ directory: workspace });
if (!fs.existsSync(path.join(roots.math, "lean"))) {
  console.log("SKIP: math/lean is absent; skipping real-corpus Lean search tests.");
  process.exit(0);
}

// Located in the real corpus before writing this test (line 20).
const filename = "lean/OAI/Analysis/AffineBernstein/ABPCriticalDensity.lean";
const name = "linearizedMA_critical_density";
const result = searchLean(roots, { query: name, path: filename, context: 1 });
assert(result.includes(`${filename}:20`), result);
assert(result.includes(`theorem ${name}`), result);

const theorems = searchLean(roots, { query: ".", literal: false, path: path.posix.dirname(filename), kind: "theorem", limit: 10 });
const headings = [...theorems.matchAll(/^### (\w+) (.+)$/gm)];
assert(headings.length > 0, theorems);
assert(headings.every(([, kind]) => kind === "theorem" || kind === "lemma"), theorems);
assert(headings.every(([, kind]) => kind === "theorem"), "Kind filters must be exact.");
assert.match(searchLean(roots, { query: "[", literal: false }), /invalid regex/i);
assert.match(searchLean(roots, { query: name, path: "../" }), /traversal/i);

const withoutRg = searchWithoutRg(roots, { query: name.toUpperCase(), path: filename });
const hasIndex = fs.existsSync(new URL("../data/lean-index.json.gz", import.meta.url));
assert.match(withoutRg, hasIndex ? /^Precomputed Lean index:/ : /Node fallback/);
assert(withoutRg.includes(`${filename}:20`), withoutRg);
assert(withoutRg.includes(`theorem ${name}`), withoutRg);

console.log(`Sample query: ${JSON.stringify({ query: name, path: filename, context: 1 })}\n${result}`);
console.log("PASS: Lean declaration search, kind filter, invalid regex, traversal rejection, and search without rg.");
