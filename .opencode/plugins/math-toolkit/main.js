import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Plugin } from "@opencode/plugin";
import { clip, fence } from "./lib/format.js";
import { findExecutable, REBUILD, resolveRoots } from "./lib/paths.js";
import { createSearch } from "./lib/search.js";
import { createDiscovery, STATEMENT_FIELDS } from "./lib/discovery.js";
import { manuscript } from "./lib/corpus.js";
import { DEFAULT_AXIOMS } from "./lib/verify.js";
import { createOffloader, OFFLOADED_TOOLS } from "./lib/offload.js";
import { pdfText } from "./lib/pdf.js";
import { pdfCorpusSearch, pdfSearch } from "./lib/pdf-search.js";
import { DISCRETE_OPERATIONS, DISCRETE_VALUES_SCHEMA, sympyVersion } from "./lib/compute.js";
import { VERIFICATION_SCHEMA } from "./lib/verification-domain.js";
import { REASONING_FIELDS, REASONING_OPERATIONS, SYMBOLIC_FIELDS, SYMBOLIC_OPERATIONS } from "./lib/reasoning-schema.js";
import { pdfIndexSearch } from "./lib/pdf-index.js";
import { profileToolNames, routeTask } from "./lib/routing.js";
import { routeTaskV2 } from "./lib/intent-v2.js";
import { recommendTask, routeTaskV3 } from "./lib/intent-v3.js";
import { routeTaskV4, recommendTaskV4 } from "./lib/intent-v4.js";
import { routeTaskV5, recommendTaskV5 } from "./lib/intent-v5.js";

const indexFile = fileURLToPath(new URL("./data/math-index.json", import.meta.url));
const leanTrust = "Trusted Lean only. Never run untrusted or generated Lean here; neither host nor Docker is a sandbox.";
const leanTimeout = "timeoutMs: 1000-120000 ms (default 60000), including the Docker readiness probe; cleanup may add time.";
const leanTimeoutSchema = { type: "integer", minimum: 1000, maximum: 120000, default: 60000, description: leanTimeout };
const quoteSchema = { type: "string", minLength: 1, maxLength: 2000, pattern: "\\S" };
const reportSchema = { type: "string", enum: ["compact", "evidence"], description: "Request a compact summary or a report detailing the scope of the evidence." };
const signals = ["domain_missing", "step_refuted", "hypotheses_unknown", "counterexample_found", "certificate_accepted", "unsupported", "source_missing"];

const inputs = {
  math_doctor: {
    type: "object",
    properties: {},
    additionalProperties: false,
  },
  math_pdf_index_search: {
    type: "object",
    properties: {
      query: { type: "string", minLength: 1 },
      limit: { type: "integer", minimum: 1, maximum: 20, default: 10 },
      literal: { type: "boolean", default: true },
    },
    required: ["query"],
    additionalProperties: false,
  },
  math_search: {
    type: "object",
    properties: {
      query: { type: "string", minLength: 1 },
      mode: { type: "string", enum: ["lexical", "related", "strategy", "formula", "method", "theorem", "graph", "statement"], default: "lexical" },
      subexpression: { type: "boolean", description: "Match inside larger expressions in formula mode or in statement mode with formula supplied." },
      ...STATEMENT_FIELDS,
      section: { type: "string", description: "Graph mode only: name a local TeX section and use the exact indexed PDF path or ID as query for a statement graph." },
      report: reportSchema,
      limit: { type: "integer", minimum: 1, maximum: 20 },
      family: { type: "string" },
      leanOnly: { type: "boolean" },
    },
    required: ["query"],
    additionalProperties: false,
  },
  math_manuscript: {
    type: "object",
    properties: {
      path: { type: "string", minLength: 1 },
      section: { type: "string" },
      quote: { ...quoteSchema, description: "Exact, case-sensitive TeX text. Requires section; checks only displayed complete lines." },
      startLine: { type: "integer", minimum: 1, description: "First source line to show, inclusive, within the named section." },
      endLine: { type: "integer", minimum: 1, description: "Last source line to show, inclusive, within the named section." },
      maxChars: { type: "integer", minimum: 1000, maximum: 50000 },
    },
    required: ["path"],
    additionalProperties: false,
  },
  math_grep: {
    type: "object",
    properties: {
      query: { type: "string", minLength: 1 },
      path: { type: "string" },
      glob: { type: "string" },
      literal: { type: "boolean" },
      limit: { type: "integer", minimum: 1, maximum: 100 },
      context: { type: "integer", minimum: 0, maximum: 3 },
    },
    required: ["query"],
    additionalProperties: false,
  },
  math_lean_check: {
    type: "object",
    properties: {
      code: { type: "string" },
      file: { type: "string" },
      imports: { type: "array", items: { type: "string" } },
      docker: { type: "boolean", default: false, description: "Run inside the Linux Docker volume/image instead of the host Lean toolchain." },
      timeoutMs: { ...leanTimeoutSchema },
    },
    additionalProperties: false,
  },
  math_lean_verify: {
    type: "object",
    properties: {
      code: { type: "string" },
      file: { type: "string" },
      theorem: { type: "string", minLength: 1, description: "Fully qualified Lean declaration name." },
      expectedType: { type: "string", minLength: 1, description: "Trusted target type supplied independently of the solution." },
      imports: { type: "array", items: { type: "string" }, default: ["Mathlib"] },
      allowedAxioms: { type: "array", items: { type: "string" }, default: DEFAULT_AXIOMS },
      docker: { type: "boolean", default: false },
      timeoutMs: { ...leanTimeoutSchema },
    },
    required: ["theorem", "expectedType"],
    // Runtime requires exactly one of code/file. Avoid JSON-Schema oneOf here:
    // the Code Mode schema renderer cannot represent it and shows `unknown`.
    description: "Provide exactly one of code or file; runtime enforces this.",
    additionalProperties: false,
  },
  math_lean_build: {
    type: "object",
    properties: {
      target: { type: "string" },
      docker: { type: "boolean", default: false, description: "Run inside the Linux Docker volume/image instead of the host Lean toolchain." },
      timeoutMs: { type: "integer", minimum: 10000, maximum: 1800000 },
    },
    additionalProperties: false,
  },
  math_lean_search: {
    type: "object",
    properties: {
      query: { type: "string", minLength: 1 },
      path: { type: "string" },
      kind: { type: "string", enum: ["theorem", "lemma", "def", "abbrev", "class", "structure", "inductive", "instance", "all"] },
      literal: { type: "boolean" },
      limit: { type: "integer", minimum: 1, maximum: 100 },
      context: { type: "integer", minimum: 0, maximum: 3 },
    },
    required: ["query"],
    additionalProperties: false,
  },
  math_pdf_text: {
    type: "object",
    properties: {
      path: { type: "string", minLength: 1 },
      pages: { type: "string" },
      quote: { ...quoteSchema, description: "Exact, case-sensitive extracted text. Requires one physical page, e.g. pages: \"2\"." },
      maxChars: { type: "integer", minimum: 1000, maximum: 50000 },
    },
    required: ["path"],
    additionalProperties: false,
  },
  math_pdf_search: {
    type: "object",
    properties: {
      path: { type: "string", minLength: 1 },
      query: { type: "string", minLength: 1 },
      pages: { type: "string" },
      literal: { type: "boolean" },
      limit: { type: "integer", minimum: 1, maximum: 20 },
    },
    required: ["path", "query"],
    additionalProperties: false,
  },
  math_pdf_corpus_search: {
    type: "object",
    properties: {
      query: { type: "string", minLength: 1 },
      candidates: { type: "integer", minimum: 1, maximum: 10, default: 5 },
      pages: { type: "string", minLength: 1, maxLength: 100, default: "1-2", description: "At most 5 distinct positive pages per candidate, e.g. 1-2,5." },
      limit: { type: "integer", minimum: 1, maximum: 20, default: 10 },
      literal: { type: "boolean", default: true },
    },
    required: ["query"],
    additionalProperties: false,
  },
  math_compute: {
    type: "object",
    properties: {
      operation: {
        type: "string",
        enum: [...SYMBOLIC_OPERATIONS, "check_samples", "verify", ...REASONING_OPERATIONS, ...DISCRETE_OPERATIONS],
      },
      verification: VERIFICATION_SCHEMA,
      report: {
        type: "string", enum: [...reportSchema.enum, "bundle", "brief"],
        description: `Use compact or evidence. Use bundle only for ${REASONING_OPERATIONS.join(", ")}. Use brief only for resolve.`,
      },
      values: DISCRETE_VALUES_SCHEMA,
      candidateDenominator: { type: "integer", minimum: 1, maximum: 1000000 },
      ...SYMBOLIC_FIELDS,
      ...REASONING_FIELDS,
      samples: {
        type: "array", minItems: 1, maxItems: 32, items: { type: "integer", minimum: -10000, maximum: 10000 },
        description: "Required for check_samples. Evaluate a single-variable rational residual expression at these integers (variable defaults to x).",
      },
      timeoutMs: { type: "integer", minimum: 1000, maximum: 120000 },
    },
    required: ["operation"],
    additionalProperties: false,
  },
  math_comparator: {
    type: "object",
    properties: {
      challenge: { type: "string", minLength: 1 },
      docker: { type: "boolean", default: false, description: "Run inside the Linux Docker volume/image instead of the host Lean toolchain." },
      timeoutMs: { type: "integer", minimum: 10000, maximum: 1800000 },
    },
    required: ["challenge"],
    additionalProperties: false,
  },
  math_status: {
    type: "object",
    properties: {
      task: { type: "string", minLength: 1, maxLength: 8192, pattern: "\\S", description: "Public task hint for tool recommendations only. Does not change registration." },
      signal: { type: "string", enum: signals, description: "Optional outcome for adaptive-v4 advice, or v5 when selected at startup. Requires a public task hint." },
      metrics: { type: "boolean", enum: [true], description: "Pass true alone for setup-local tool aggregates without probes. Requires MATH_TOOLKIT_METRICS=1 at startup to collect." },
    },
    additionalProperties: false,
  },
  math_reindex: {
    type: "object",
    properties: {},
    additionalProperties: false,
  },
};

// All setups use the same indexFile, but keep their own lazy search state.
let indexVersion = 0;

function loadIndex() {
  try {
    const index = JSON.parse(fs.readFileSync(indexFile, "utf8"));
    const search = createSearch(index);
    return { index, search, discover: createDiscovery(index, search), error: null };
  } catch (error) {
    return { index: null, search: null, error: `Math index unavailable: ${error.message}\n\n${REBUILD}` };
  }
}

function makeExecutors(roots, registeredNames, mode) {
  const offload = createOffloader(roots);
  let loaded;
  let loadedVersion;
  const getIndex = () => {
    if (loadedVersion !== indexVersion) {
      loaded = loadIndex();
      loadedVersion = indexVersion;
    }
    return loaded;
  };
  const run = (fn, requiresIndex = true) => async (values = {}) => {
    try {
      const state = requiresIndex ? getIndex() : null;
      if (state?.error) return state.error;
      return clip(await fn(values, state), 75000);
    } catch (caught) {
      return clip(`Error: ${caught.message}`, 4000);
    }
  };

  return {
    // Workers bound their own output; verifier receipts must never be clipped.
    ...Object.fromEntries(Array.from(OFFLOADED_TOOLS, name => [name, args => offload(name, args)])),
    math_pdf_index_search: run((args) => pdfIndexSearch(args), false),
    math_search: run((args, { discover }) => discover(args, roots)),
    math_manuscript: run((args, { index }) => manuscript(index, roots, args)),
    math_pdf_text: run((args) => pdfText(roots, args), false),
    math_pdf_search: run((args) => pdfSearch(roots, args), false),
    math_pdf_corpus_search: run((args, { search }) => pdfCorpusSearch(roots, search, args)),
    math_status: run(({ task, signal }) => {
      if (task !== undefined || signal !== undefined) {
        if (typeof task !== "string" || task.length > 8192 || !task.trim()) {
          throw new Error("task must be a nonblank public hint of at most 8192 characters.");
        }
        if (signal !== undefined && !signals.includes(signal)) throw new Error("signal must be a supported outcome.");
        if (mode === "adaptive-v5") return JSON.stringify(recommendTaskV5(task, registeredNames, signal));
        return JSON.stringify(mode === "adaptive-v4" || signal !== undefined
          ? recommendTaskV4(task, registeredNames, signal)
          : recommendTask(task, registeredNames));
      }
      const { index, error } = getIndex();
      if (error) return error;
      const stat = fs.statSync(indexFile);
      const availability = ["lake", "lean", "comparator", "landrun", "lean4export", "latexmk", "pdflatex", "python", "rg"]
        .map((name) => `- ${name}: ${findExecutable(name) || "not found on PATH"}`)
        .join("\n");
      const sympy = sympyVersion();
      return `# Math toolkit status\n- Math root: ${roots.math}\n- Index: ${indexFile}\n- Index size: ${stat.size} bytes\n- Index mtime: ${stat.mtime.toISOString()}\n- Generated: ${index.generatedAt}\n- Families: ${index.counts.families}\n- Manuscripts: ${index.counts.manuscripts}\n- Formalized: ${index.counts.formalized}\n- Sections: ${index.counts.sections}\n- Lean docs: ${index.counts.leanDocs}\n- Lean toolchain: ${index.lean.toolchain}\n- Libraries: ${index.lean.libraries.length}\n\n## PATH availability\n${availability}\n- sympy: ${sympy || "not installed"}\n\nIf the index is stale: ${REBUILD}`;
    }, false),
    math_reindex: run(() => {
      const node = findExecutable("node");
      if (!node) return `Node.js was not found on PATH. Install Node.js, then ${REBUILD}`;
      if (/\.(cmd|bat)$/i.test(node)) return `Put the native Node.js executable on PATH (batch shims are not supported with shell:false). ${REBUILD}`;
      const script = fileURLToPath(new URL("./scripts/build-index.mjs", import.meta.url));
      const result = spawnSync(node, [script, "--math-root", roots.math, "--out", indexFile], { cwd: roots.workspace, shell: false, encoding: "utf8", timeout: 120000, maxBuffer: 2 * 1024 * 1024, windowsHide: true });
      const success = result.status === 0 && !result.error;
      if (success) indexVersion++;
      const reload = success ? "\n\nThe manuscript index will reload lazily on next use." : "";
      return `Reindex ${success ? "PASS" : "FAIL"}; exit code: ${result.status ?? "none"}${result.error ? `\n${result.error.message}` : ""}\n${fence(clip([result.stdout, result.stderr].filter(Boolean).join("\n"), 12000))}${reload}`;
    }, false),
  };
}

// Normal-use mode keeps the high-value tools and defers PDF, build, Comparator,
// reindex and other low-frequency tools. The full toolset remains the default.
export const MINIMAL_TOOLS = new Set([
  "math_search",
  "math_manuscript",
  "math_grep",
  "math_compute",
  "math_lean_verify",
  "math_status",
]);
export function selectedToolNames(environment = process.env) {
  if (environment.MATH_TOOLKIT_DISABLE === "1") return [];
  const mode = environment.MATH_TOOLKIT_TOOLSET;
  const names = Object.keys(inputs);
  if (mode === "no-compute") return names.filter(name => name !== "math_compute");
  if (mode === "minimal") return names.filter(name => MINIMAL_TOOLS.has(name));
  if (mode === "adaptive") return routeTask(environment.MATH_TOOLKIT_TASK);
  if (mode === "adaptive-v2") return routeTaskV2(environment.MATH_TOOLKIT_TASK);
  if (mode === "adaptive-v3") return routeTaskV3(environment.MATH_TOOLKIT_TASK);
  if (mode === "adaptive-v4") return routeTaskV4(environment.MATH_TOOLKIT_TASK);
  if (mode === "adaptive-v5") return routeTaskV5(environment.MATH_TOOLKIT_TASK);
  return profileToolNames(mode) ?? names;
}

const descriptions = {
  math_doctor: "Report bounded corpus, index/cache, disk, Docker image/volume and host-tool health with actionable setup hints. Does not run Lean or build Docker images.",
  math_pdf_index_search: "Search prebuilt PDF excerpt lines by literal text or regex, grouped by path/page/line. Default excerpts are the first 2 pages only, not a full-text corpus; no OCR. Use math_pdf_search for deeper page lookup.",
  math_search: "Find manuscripts by lexical BM25 (default), related terms or strategy leads from indexed proof-method headings. Supports family:003, lean:true and has:lean filters. Match formula structure, find method or theorem guides or explore graph links. In statement mode search indexed TeX with a required query (e.g. 'theorem'), an optional formula filter and hypothesis or conclusion ranking hints. Matches are leads, not proofs.",
  math_manuscript: "Read a manuscript's citation and outline or a named TeX section by PDF/directory path or unique title substring. Use quote with section and optional inclusive startLine/endLine to locate exact displayed text.",
  math_grep: "Search local math text sources for a phrase or regex. Prefer a small preprint/Lean subtree; excludes dependencies, binaries and oversized files.",
  math_lean_check: `${leanTrust} Compile a snippet with imports or one .lean file using lake env lean. Compilation only, not proof verification. Docker copies files to /check; relative imports may fail. ${leanTimeout}`,
  math_lean_verify: `${leanTrust} Check a named solution against an independently trusted expectedType and axiom allowlist. Provide exactly one of code/file. Require a matching math-lean-verify/v1 JSON receipt with proof.status "verified"; compilation alone is insufficient. Informal correspondence is not assessed. Use math_comparator for matching challenges. ${leanTimeout}`,
  math_lean_build: "Build a trusted Lean library/module, default OAI.Analysis. Compilation only, not proof verification. Whole-library builds are expensive and may generate Lake build artifacts.",
  math_lean_search: "Search declaration lines in math/lean and Mathlib by name or regex. Use to locate theorems, lemmas, definitions, classes, and instances before editing Lean.",
  math_pdf_text: "Extract bounded PDF text (no OCR). Use quote with one physical page to locate exact displayed extracted text.",
  math_pdf_search: "Search the extracted text of one manuscript PDF/preprint (bounded pages; no OCR). Use when TeX source is missing or you need exact PDF wording.",
  math_pdf_corpus_search: "Search PDF lines in the top BM25-indexed manuscripts (default 5, maximum 10). Defaults to pages 1-2; maximum 5 pages and 5000 extraction characters per candidate, 50000 total. Skips unreadable PDFs. Not a full-text corpus index; no OCR.",
  math_compute: "Use values for exact integer operations (Python, no SymPy). For check_rational only, the first entry x in values [x, N length, ...N, ...D] represents x / candidateDenominator (default 1). Check the original polynomial denominator D first, before cancellation. For SymPy, use expressions or matrices; check_samples tests a single-variable rational residual = 0 at integer samples. Check the original domain independently; samples are not proof. For verify, pass only verification and an optional top-level report (compact or evidence) to batch-check exact [p,q] candidates, find integer-range solutions or counterexamples, or check steps against original constraints. Bundle reports support analyze, certify, audit and repair (attempt exact unbounded real checks unless exact is false), grid, applicability, batch with items and optional top-level timeoutMs, and discover for certificate search. Pass the full problem and optional problemId for problem (interpret or compare), cases, proof (check obligations), strategy, apply (optional guide and substitutions), argument (nodes and conclusion; optional corrections: 1–3 simultaneous {id,claim} changes to distinct non-conclusion nodes, rechecked separately in result.repair.revised), counterexample (optional ranges) or construct. Alternatively, construct accepts expression (including abs(LHS) op RHS) with optional variable and assumptions. For system supply variables and constraints over the reals. For domain_check pass a nested check with kind and its data. For integrated solving use resolve, not SymPy solve: pass either problem with optional problemId or expression with optional variable and assumptions. Either form accepts parameter (one letter), steps and budget (1–4). Check targetStatus, chainStatus and unresolved separately. These operations also support bundle reports. Use report: 'brief' only for resolve.",
  math_comparator: "Validate an existing ComparatorChallenges JSON challenge. Requires comparator, landrun and lean4export on PATH plus the Lean toolchain, or docker:true for the Linux Docker image/volumes. The first Docker run builds the challenge dependency closure; pass a larger timeoutMs (up to 1800000).",
  math_status: "Inspect math index counts, root paths, Lean toolchain, and local executable availability without running Lean or a build. Pass a public task instead for registered and deferred tool recommendations without probes. An optional signal requests adaptive-v4 next steps unless adaptive-v5 was selected at startup. Pass metrics:true alone for opt-in tool aggregates without probes.",
  math_reindex: "Regenerate the prebuilt math index after corpus updates. The new manuscript index loads lazily on next use.",
};

export default Plugin.define({
  id: "math-toolkit",
  async setup(ctx) {
    // V2 setup selects a fixed inventory; it does not receive turn prompts.
    const names = selectedToolNames();
    if (!names.length) return;
    const roots = resolveRoots({
      directory: ctx.location?.directory,
      worktree: ctx.location?.project?.directory,
    });
    const executors = makeExecutors(roots, names, process.env.MATH_TOOLKIT_TOOLSET);
    const enabled = process.env.MATH_TOOLKIT_METRICS === "1";
    const tools = enabled ? Object.fromEntries(names.map(name => [name, { calls: 0, thrown: 0, elapsedMs: 0, outputBytes: 0 }])) : {};
    await ctx.tool.transform((editor) => {
      for (const name of names) {
        const totals = tools[name];
        editor.add({
          name,
          description: descriptions[name],
          input: inputs[name],
          options: { codemode: true },
          async execute(args = {}) {
            const selector = name === "math_status" && args != null && Object.hasOwn(args, "metrics");
            if (selector && args.metrics === true && Object.keys(args).length === 1) {
              return { content: JSON.stringify({ enabled, tools }) };
            }
            // Count each caller outside the shared worker lanes, including coalesced requests.
            const start = totals && performance.now();
            try {
              const content = selector ? "Error: metrics must be true and supplied alone." : await executors[name](args);
              if (totals) totals.outputBytes += Buffer.byteLength(content, "utf8");
              return { content };
            } catch (error) {
              if (totals) totals.thrown++;
              throw error;
            } finally {
              if (totals) {
                totals.calls++;
                totals.elapsedMs += performance.now() - start;
              }
            }
          },
        });
      }
    });
  },
});
