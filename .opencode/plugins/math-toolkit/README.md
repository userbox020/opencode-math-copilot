# Math toolkit

A project-local OpenCode math copilot using the bundled `math/` clone of `openai/math`. It provides corpus lookup and wrappers for external formal-verification tools; it does not perform model inference itself.

## Prerequisites

- Node.js 24.
- OpenCode 2.0.29+ with the V2 plugin API. The entry point uses `Plugin.define` from `@opencode/plugin`; V1 plugin implementations do not run in OpenCode 2.x.
- `@opencode/plugin@2.0.29` available from the repo's `npm install` (OpenCode also provides it at runtime).
- A clone of `openai/math` for manuscript reads, grep, PDF extraction and Lean work. The plugin looks for `CONTENTS.md` under `MATH_TOOLKIT_MATH_ROOT`, then `math/`, then the workspace itself. Prebuilt manuscript and PDF excerpt searches work without a clone.
- `npm install` installs `unpdf` for PDF extraction.
- Recommended: `ripgrep` (`rg`) for fast Lean declaration search. Without it, the prebuilt `data/lean-index.json.gz` is used, then a bounded Node fallback.
- Optional: elan with the pinned Lean/Lake toolchain; Docker for reproducible Linux Lean verification; Comparator, landrun, and lean4export in Linux/Docker for challenge checks; LaTeX for document builds; Python 3.8+ for discrete computations, plus SymPy for symbolic operations.

Lean, Lake, Comparator, and LaTeX are optional. Missing prerequisites must be reported, not treated as successful verification. Run `math_status` for current availability. Native Windows Lean builds can be blocked by an NTFS-invalid path in the pinned dependency set; Docker is the recommended path (`docker/README.md`).

## Install / verify

After the prerequisites are installed, run from the repo root:

```powershell
npm install
npm run index
opencode.cmd plugin list
```

Confirm the project-local plugin appears in the list, then use `math_status` in an OpenCode session. This local install takes precedence over a global install in this workspace.

### Refresh a local workspace

From the **source repo** (`opencode-math-copilot`), point to an existing workspace with the local toolkit installed:

```powershell
$dest = 'C:\path\to\workspace'
node scripts/sync-workspace.mjs --workspace $dest
# Review the changed paths and SHA-256 hashes. Paste the printed fingerprint below.
node scripts/sync-workspace.mjs --workspace $dest --apply --plan '<fingerprint>'
node scripts/sync-workspace.mjs --workspace $dest  # Expect zero creates and updates.
```

The dry run writes nothing. A change to the destination, file list or planned bytes requires a new review. Apply backs up replaced files under the printed temporary directory before writing. Only toolkit code, README, indexes, `/math` and the skill are synced; local-only files stay put. Reload OpenCode after updates. Run `node scripts/test-sync-workspace.mjs` to exercise the sync on temporary fixtures.

### Global install

The installer keeps a guarded copy under the global OpenCode config, so the tools are available in other workspaces without duplicating them here:

```powershell
# Dry run (default): prints the source, destination and entry paths.
node .opencode/plugins/math-toolkit/scripts/install-global.mjs

# Install or refresh the global copy and its runtime dependency.
node .opencode/plugins/math-toolkit/scripts/install-global.mjs --apply --install-deps
```

It writes `~/.config/opencode/lib/math-toolkit/` (code, indexes, `INSTALL.json` marker), `~/.config/opencode/plugins/math-toolkit-global.js`, and installs `unpdf` in the global config. The generated entry checks the active workspace for a loadable `.opencode/plugins/math-toolkit.{js,mjs,ts}` or `.opencode/plugin/math-toolkit.{js,mjs,ts}`. When one exists, the global copy registers nothing, so workspaces with their own install keep exactly one set of `math_*` tools. A `.disabled` entry does not suppress the global copy.

The installer is idempotent and refuses to overwrite a destination that it does not manage unless `--force` is passed. Use `--skip-data` to omit the ~32 MB indexes, `--config-dir=<path>` for a different OpenCode config root, and re-run `--apply` after rebuilding the indexes. The global copy carries its own index snapshot; `math_reindex` updates that snapshot for every workspace that uses the global copy. The `math-workflow` skill and `/math` command remain project-local.

### Tool profiles

`MATH_TOOLKIT_TOOLSET` defaults to `full` (16 tools). `reasoning` registers only `math_status`; `compute`, `research` and `formal` add `math_compute`, corpus/PDF tools or Lean checks/search and Comparator, respectively. Use `minimal` for a mixed subset or `no-compute` for everything except `math_compute`.

For adaptive selection, set both variables **before starting OpenCode**:

```powershell
$env:MATH_TOOLKIT_TOOLSET = 'adaptive-v5'
$env:MATH_TOOLKIT_TASK = 'Find a theorem and its proof strategy.'
```

`adaptive-v5` is opt-in; keep `adaptive-v4` or `adaptive-v3` for their earlier routing rules. Use only a short public hint, never a private prompt. Adaptive selection combines matching profiles at startup; it does not re-register tools on each turn. Ask explicitly for builds or reindexing in the startup text if needed. Unset both variables and restart to restore the default.

Keep `adaptive` for the original routing rules. Opt in to `MATH_TOOLKIT_TOOLSET=adaptive-v2` to also recognize implicit computation requests such as `What is 2^10 mod 17?` from the same public `MATH_TOOLKIT_TASK` hint. The discrete operations below are available whenever `math_compute` is registered, regardless of profile.

`math_status({})` still reports counts and availability. For advice instead, try `math_status({"task":"Find a theorem and its proof strategy."})`. Supply a nonblank public hint of at most 8192 characters. Recommendations distinguish available (registered) tools from deferred ones. This call does not run the task, probe dependencies or change registration.

With `adaptive-v5`, mention whether a system is linear or nonlinear, any parameters or sign/domain risks, and whether you have a chain of steps to check. This tailors advice only; startup selection is unchanged.

### Optional tool metrics

Metrics are off by default. Set `MATH_TOOLKIT_METRICS=1` before startup; restart OpenCode to change the setting. Call `math_status({"metrics":true})` with no other fields for JSON containing `enabled` and `tools` keyed by tool name, without availability probes.

Totals are local to this plugin setup, not per session or user. Calls count separately even when coalesced. Only thrown errors count as errors, not returned error results. Summed `elapsedMs` includes queue time and can count overlapping calls more than once. `outputBytes` counts UTF-8 bytes. Metrics save no inputs or outputs and do not measure accuracy, model latency or tokens.

## Tools

| Tool | Purpose |
| --- | --- |
| `math_search` | [Search by topic, formula, method or theorem and follow graph links](#search-modes), or [find indexed TeX statements](#reasoning-tools). |
| `math_manuscript` | Read metadata, abstract, file outline, section headings, or a specific LaTeX section. |
| `math_grep` | Search TeX, Markdown, and Lean text under `math/`. |
| `math_lean_check` | Type-check a Lean 4 snippet or file with `lake env lean`. |
| `math_lean_verify` | Check a named user solution against a trusted target type and axiom allowlist; return a JSON receipt. |
| `math_lean_build` | Build a focused Lake target such as `OAI.Analysis`. |
| `math_lean_search` | Search declaration lines in `math/lean` and Mathlib by name or regex. |
| `math_pdf_text` | Extract bounded text from a manuscript PDF (no OCR). |
| `math_pdf_search` | Search the extracted text of one manuscript PDF/preprint (bounded pages; no OCR). |
| `math_pdf_corpus_search` | Search PDF lines across top BM25 manuscript candidates (default 5, maximum 10), grouped by path/page/line. |
| `math_pdf_index_search` | Search prebuilt PDF excerpts by literal text or regex, grouped by path/page/line (not full text; no OCR). |
| `math_compute` | [Reasoning tools](#reasoning-tools), [exact audits and proof obligations](#reasoning-reliability), [solving and self-correction](#solving-and-self-correction), [bounded verification](#bounded-verification), exact integer operations or restricted SymPy operations over expressions/matrices. |
| `math_comparator` | Run an existing Comparator challenge JSON. |
| `math_status` | Report index counts and toolchain availability, or [recommend tools for a public task](#tool-profiles). |
| `math_doctor` | Bounded corpus/index/cache, Docker image/volume, host-tool and disk-space health with setup hints; no builds. |
| `math_reindex` | Rebuild the manuscript index after `math/` changes. |

Use `/math <problem>` to invoke the project command, which loads the `math-workflow` skill. Lean tools are used when formal verification or a Lean statement is requested.

### Search modes

`math_search` defaults to `mode: "lexical"` (BM25). `"related"` expands one hop from lexical hits using shared TF-IDF terms. `"strategy"` returns indexed proof-method headings with file and line locators. For the modes below, use `family` (e.g. `"003"`) or `leanOnly: true` to restrict retrieval to corpus results rather than local cards.

| Example `math_search` arguments | What to inspect |
| --- | --- |
| `{"mode":"formula","query":"A^3+B^3=\\ell C^3","limit":3}` | One formula, at most 256 characters. Look for literal notation or an exact structural match after normalization, including consistent variable renaming. A local abstract writes this cubic with `X`, `Y`, `Z` instead of `A`, `B`, `C`. The notation grammar is limited, and only indexed titles, abstracts and section headings are searched, not full text. A miss does not establish absence. A match is neither a quotation nor a proof of equivalence. |
| `{"mode":"method","query":"induction","report":"compact"}` | Curated local technique cards with hypotheses and cautions, plus indexed strategy leads. Check the required base cases before applying induction. |
| `{"mode":"theorem","query":"Cauchy-Schwarz","report":"evidence"}` | Local theorem cards and indexed heading leads with source locators. Read the actual statement and check its hypotheses before citing it. |
| `{"mode":"graph","query":"Jensen"}` | Use a topic, indexed PDF path or manuscript ID. Follow one hop and read each link's type and provenance: a suggested connection is not a documented proof dependency. |

For a bounded graph of TeX statements and references, supply the **exact indexed PDF path or ID** as `query` and the **exact, unique section title** as `section`. For example, `{"mode":"graph","query":"preprints/An-explicit-noncoordinate-polynomial-with-affine-three-space-zero-fibre-September-24-2026/paper.pdf","section":"An elementary lifting lemma"}`. Local TeX must be available. The optional `limit` (1–20, default 8) caps the number of statements returned. The graph hides edges to statements outside the selection. Internal safety caps still apply. Missing or unresolved references do not establish absence.

Family-level Lean documentation, catalogue entries and suggested searches are not theorem declarations or proofs. Use `math_lean_search` for declaration lookup; the graph does not convert text to Lean.

### Reasoning tools

G049–G060 extend existing tools; `full` still has 16. For these `math_compute` operations, put fields **at the top level**, not inside `verification`. The checks use native JavaScript except for symbolic batch items. For rational data use exact integer pairs `[p,q]` with `q > 0`. The tool schema bounds pair components and grid endpoints by 1,000,000 in absolute value.

**Algebra syntax.** `analyze` uses a restricted grammar, not SymPy or TeX. Use 1–4 distinct single ASCII letters (including assumptions), integer literals up to 32 digits, parentheses, `+ - * /`, and `^` with a literal integer exponent from −32 to 32. Allow at most one top-level comparison (`= != < <= > >=`, also `≠ ≤ ≥`). No decimals, scientific notation or named functions. `2x`, `xy` and `x(y+1)` denote products; `1/2x` is ambiguous and rejected. Write `(1/2)*x` or `1/(2*x)`.

Each expression allows 512 characters, 192 tokens and 24 levels of parentheses. Intermediate polynomials are limited to degree 32, 128 terms and 256-bit coefficient magnitudes, with a 12,000-unit arithmetic budget per expansion. Divisors and bases of negative or zero powers must be nonzero (`0^0` is undefined). Keep the exact nonzero conditions in `exclusions`, including those from assumptions, nested reciprocals and cancelled factors; they are not a solved list of roots.

- **Analyze (G049):** `{"operation":"analyze","expression":"(x^2-1)/(x-1)=x+1","domain":"real","report":"bundle"}`. Choose `real` (default) or `integer` and up to 8 comparison strings as `assumptions`. Review the normalized expression and exact numerator/denominator (left minus right for a comparison). This parses and expands; it does not solve or check assumptions. Cancellation here must not restore x = 1.
- **Certify (G050):** `{"operation":"certify","expression":"(a+b)^2>=4ab","domain":"real","squares":["a-b"]}`. Check `=` where both original sides are defined, or a polynomial inequality (`< <= > >=`) with optional `squares` (1–8 polynomials to square). The same domain choices apply. Optional `substitutions` map 1–4 distinct goal variables to polynomials via `variable` and `expression` (4 variables total including replacements). Replacements and square witnesses must have no domain holes. Substitutions apply **simultaneously once**, not recursively. The certificate is conditional: justify the substitutions, domain and original exclusions after substitution; it does not establish existence or identical domains.
- **Audit (G051):** `{"operation":"audit","steps":["x^2=x","x=1"],"direction":"equivalent","range":[-2,2]}`. Here division loses 0. For `audit` and `repair`, give 2–10 comparisons in one `variable` (default `x`), up to 8 `assumptions` and `direction` (`equivalent` by default or `implies`). For a finite check supply an inclusive `range` of 1–10,001 integers with safe-integer endpoints or 1–32 rational `points`, never both. Without either, both operations first attempt an [exact real check](#reasoning-reliability). With `exact: false` they instead use up to 32 automatic probes: 0, ±1, ±2, ±3, ±1/2, then available linear numerator/denominator roots, their negatives and neighbors one unit away, then ±4 through ±12 as space permits. These are samples, not a range.
- **Repair (G057):** `{"operation":"repair","steps":["x^2=x","x=1"],"direction":"equivalent","points":[[0,1],[1,1]],"replacements":[["x^2=x","x*(x-1)=0"]]}`. Supply up to 3 complete replacement chains retaining the same normalized first step. For finite checks all attempts use the original assumptions and points; the aggregate audit work limit is 4,000,000 units. Without replacements, a failed equality chain on an integer range may yield a rechecked finite list of up to 32 solutions, not a repaired derivation. Report only corrections actually rechecked, with their scope.
- **Grid (G052):** `{"operation":"grid","variables":["x","y"],"constraints":["x+y=2"],"assumptions":["x>=0"],"ranges":[[0,2],[0,2]],"goal":"solutions"}`. Give 1–4 distinct variables, 1–8 comparison `constraints` and optionally 1–8 `assumptions`. In variable order supply either inclusive integer `ranges` (at most 10,001 tuples **in total**) or 1–64 rational `tuples` (samples, counting repeats). Numerator and denominator degrees are capped at 12; the full grid has a 1,000,000-unit work limit. Choose `solutions` (default) or `counterexample`. Undefined constraints are not witnesses. Optional `symmetry` requests a checked variable swap on matching ranges.
- **Applicability (G054):** `{"operation":"applicability","guide":"jensen","expression":"x^2","points":[[0,1],[2,1]],"weights":[[1,2],[1,2]],"interval":[[0,1],[2,1]]}`. Only the five variants below have mechanical checks. `points`, `weights` and `other` each take 1–32 rational pairs; `interval` takes two. Use a polynomial `expression` in `x` without domain holes. Missing hypotheses remain unknown; applicability does not prove the conclusion.
- **Batch (G060):** `{"operation":"batch","items":[{"operation":"choose","values":[5,2]},{"operation":"mod_pow","values":[-2,3,5]}]}`. Supply 1–12 items (normalized request ≤20,000 bytes). `choose` and `mod_pow` need no Python. Symbolic items share one SymPy process: `simplify`, `factor`, `expand`, `evalf`, `solve`, `diff`, `integrate`, `limit`, `series` (order 1–50), `det` or `eigenvalues`. Use expressions up to 2,000 characters or square matrices up to 10×10. Top-level `timeoutMs` is 1,000–120,000 (default 30,000). Inspect each result.

| `guide` | Variant and inputs checked |
| --- | --- |
| `am-gm` | Unweighted AM–GM: all `points` nonnegative. |
| `cauchy-schwarz` | Real dot product: `points` and `other` have equal length. |
| `triangle-inequality` | Euclidean norm: `points` and `other` have equal length. |
| `jensen` | Finite convex Jensen: `points` in closed `interval` [a,b], a ≤ b; matching nonnegative `weights` summing to 1; convex `expression` of degree ≤2. |
| `intermediate-value-theorem` | Zero target: closed `interval` [a,b], a < b; continuous polynomial `expression` with endpoint values bracketing zero, including equality. |

**Reports (G059).** Use `evidence` (default) for full records within each operation’s limits. Use `compact` for shorter previews where available: one example per grid category, four audit/repair samples or references to duplicate batch results. On supported reasoning operations, `report: "bundle"` applies the same omissions and **adds** a selective summary of constraints, findings, unresolved issues and next steps, so it is not always shorter. Check `evidence.omitted` and the underlying result. Report the first observed failure separately from exclusions, unsupported checks or missing evidence. Distinguish samples from exhaustive finite counts; neither establishes an unrestricted identity. Stop rather than repeating identical attempts.

**Search and routing:**

- **Statements (G053, G060):** `math_search` with `{"mode":"statement","query":"convexity"}` uses a separate, incrementally rebuilt local index. From the repo root run `node .opencode/plugins/math-toolkit/scripts/build-statement-index.mjs --math-root <math>` or `npm run index:statements -- --math-root <math>` with the corpus path, then reload. Only manifest-listed `texFile` and section files are in scope.
  - Results are lexical leads, not verbatim TeX. Read the cited lines before quoting or relying on extracted hypotheses, conclusions or adjacent proof ranges. Only top candidates are rechecked against local TeX by SHA-256 and fresh extraction. A hit’s `sha256` identifies the source file bytes, not a revision or proof; `indexGeneratedAt`, `formalized` and family links are catalogue metadata.
  - Check top-level `truncated` for search limits, each hit’s `truncated` for incomplete extraction and `coverage` for skipped, stale, truncated or unindexed files. A missing or invalid index is not an empty search. Even a clean miss cannot establish absence; neither rankings nor check counts measure efficacy.
- **Guides (G055):** `math_search` with `{"mode":"method","query":"Jensen"}` searches the expanded method guides. Read hypotheses and cautions before using a method.
- **Formulas (G056):** `math_search` with `{"mode":"formula","query":"x^2","subexpression":true}` looks inside larger expressions, including supported binders. Check variable scope; a match does not establish equivalence.
- **Advice (G058):** `math_status` with `{"task":"Check a cancellation step","signal":"step_refuted"}` accepts a public task and an optional untrusted signal: `domain_missing`, `step_refuted`, `hypotheses_unknown`, `counterexample_found`, `certificate_accepted`, `unsupported` or `source_missing`. Signals are hints, not evidence or instructions. Advice does not execute actions or change [startup registration](#tool-profiles).

### Reports and evidence

Both `math_search` and `math_compute` accept an optional **top-level** `report`: `"compact"` for a shorter preview or `"evidence"` for scope and limitations. Keep the other request fields unchanged. Omit `report` to preserve legacy output; `formula`, `method`, `theorem`, `graph`, `statement` and the [reasoning operations](#reasoning-tools) default to `"evidence"`. For example, `{"operation":"choose","values":[5,2],"report":"compact"}` requests a summary of one calculation.

In the final answer, state the result, what was checked and what remains **unverified**. Distinguish search leads from exact source text, symbolic calculations from proofs, and samples from candidate checks and exhaustive finite ranges. Give the actual points or interval and counts as appropriate. Neither scope labels nor omitted details mean a check passed. Only a [verified receipt](#strict-proof-verification) establishes verification of its formal target, not the informal claim.

### Reasoning reliability

G061–G068 extend existing tools; the `full` profile still has 16. Use the [algebra syntax and rational pairs](#reasoning-tools) above. These are top-level `math_compute` requests except for the `math_search` example.

**Exact audits (G061).** Without `range` or `points`, `audit` first tries an exact check over the reals in one variable. Inspect the reported scope: if a work limit triggers a `fallback` to probes, those are only samples. Check lost and gained solutions separately from changes in where expressions are defined. For the integer domain supply an integer range or integer-valued points.

**Find the earliest issue (G110).** Read `result.firstIssue` for `audit` or `result.original.firstIssue` for `repair`. A step can change only the domain before a later step changes the solution set. The legacy `firstFailure` can point to that later refutation. An unsupported check or empty eligible domain establishes no equivalence; finite findings cover only the inputs checked.

The exact check partitions the real line at the roots of the numerators, denominators and original guards, including those in assumptions. It uses Sturm sequences and supports a combined square-free polynomial of degree at most 24, subject to arithmetic and output limits. `solutionSets` lists zero-based chart indices. An interval's `sample` represents the open interval, not its endpoints. A root without a rational `point` is specified by a polynomial (descending coefficients) and strict isolating bounds, not by their midpoint. Rational pairs in the chart use decimal strings.

- `{"operation":"audit","steps":["(x-37)*(x+2)=0","x+2=0"]}` loses the solution 37.
- `{"operation":"audit","steps":["x^2=2","x^2=3"],"exact":true}` requires an exact check, with no fallback to probes. Do not combine it with finite bounds. The two real solution sets differ even though neither equation has a rational solution. An unsupported check remains unresolved.
- `{"operation":"audit","steps":["x^2=2","x^2=3"],"exact":false}` requests the old probes. To choose the finite domain yourself, supply `range` or `points` instead. The same choice applies to [repair](#solving-and-self-correction).

**Keep the original problem (G062).** `{"operation":"problem","problem":{"variables":["x"],"domain":"real","quantifier":"solve","claim":"x^2=4","assumptions":["x>=0"],"obligations":["Check the boundary"]},"compare":{"variables":["x"],"domain":"real","quantifier":"solve","claim":"x^2=4","obligations":["Check the boundary"]}}` highlights the dropped assumption. `compare` is an optional second problem, not an equivalence test.

Declare 1–4 distinct single-letter variables, `domain` (`real` or `integer`), `quantifier` (`forall`, `exists` or `solve`) and a comparison string `claim`. Optional `assumptions` are comparisons; `obligations` are open labels, not evidence. Reuse the whole `problem` with `analyze`, `certify`, `discover`, `audit`, `repair` or `grid` to bind the check to the original input. Optionally send the returned `problemId` (`sha256:…`) alongside it to detect drift. The ID neither retrieves nor authenticates a problem and proves nothing.

For example, `{"operation":"audit","problem":{"variables":["x"],"domain":"real","quantifier":"solve","claim":"x^2=4","assumptions":["x>=0"],"obligations":["Check the boundary"]},"steps":["x^2=4","x=2"]}` keeps the nonnegativity assumption. Start each chain with the original claim. Repeated inputs must agree with the problem. A bound `certify` checks the claim without using assumptions or accepting substitutions; a certificate alone does not solve an existence or solution-set problem.

**Cases (G063).** `{"operation":"cases","problem":{"variables":["x"],"domain":"real","quantifier":"solve","claim":"x^2=x"},"split":"x","branches":[{"when":"x=0"},{"when":"x!=0","steps":["x^2=x","x=1"]}]}` separates the zero case before division. Use one real variable. For an explicit `split` give a bare polynomial, not a comparison. Each branch has a `when` comparison and optional `steps` starting with the claim. Top-level `steps` can suggest a split but do not justify a branch. Check gaps and overlaps separately from branch equivalence: counts refer to real cells (points or intervals), not numbers of solutions. Here the zero branch still needs an argument.

**Recheck obligations (G064).** `{"operation":"proof","problem":{"variables":["x"],"domain":"real","quantifier":"forall","claim":"x^2>=0","obligations":["Justify the sign"]},"application":{"guide":"am-gm","points":[[1,1],[4,1]]}}` recomputes checks from the problem and supplied inputs. Optional fields are `steps`, `branches`, `split` and `application` (a `guide` and its [applicability inputs](#reasoning-tools)). Read `targetStatus` separately from the overall `status`: even if the target is established, checking AM–GM prerequisites on two numbers does not justify its use here. The application and user labels remain open. This is not a Lean receipt.

**Statement search (G065).** Try `math_search` with `{"mode":"statement","query":"theorem","formula":"x^2","subexpression":true,"hypothesis":"positive","conclusion":"bounded"}`. Add `formula` and optional `subexpression` for notation, or `hypothesis` and `conclusion` for wording cues. References are lexical leads, not proof dependencies. Inspect coverage, truncation and current TeX lines before citing. After source changes, rebuild incrementally from the source repo with `npm run index:statements -- --math-root <math>` and reload.

`formula` filters results; the clause cues affect ranking, not eligibility. Check `match.roles` to see which cues matched. Only unambiguous references to indexed definitions and lemmas in the same file are resolved. A statement may have `metadataClipped` even when its body is intact: the index keeps up to 32 complete formulas of at most 256 characters and 16 distinct references per statement. `formulaOmittedCount` records detected omissions, not a count of all missing mathematics.

**Discover certificates (G066).** `{"operation":"discover","expression":"(x+y+z-1)^2>=0","domain":"real","assumptions":["x>=0"]}` searches for a certificate. Look for `status: "certified"` and `rechecked: true`. Inspect the witness, original exclusions and assumptions; discovery does not establish that the assumptions are feasible. Failure to find a certificate does not refute the inequality.

**Bounded strategy (G067).** `{"operation":"strategy","problem":{"variables":["x"],"domain":"real","quantifier":"forall","claim":"x^2>=0"},"budget":2}` uses the same inputs as `proof` plus a `budget` from 1 to 4. Inspect which checks ran and what remains open. This is not `math_search`’s strategy lookup. [Adaptive-v4 routing](#tool-profiles) is opt-in at startup; it does not change registration per turn.

**Reuse and previews (G068, G108).** Reuse within a request, including reuse of parsed expressions, is bounded and does not count as independent verification. Previews are capped. Check omissions and unresolved items before drawing conclusions; narrow the request if the decisive detail is missing.

### Solving and self-correction

G069–G076 use the existing tools. Pass each example directly to `math_compute`. Keep the [original problem](#reasoning-reliability), including assumptions and excluded points. Optional `report: "bundle"` summarizes findings and gaps. Report what was checked, not just the proposed answer.

**Exact repair (G069).** `{"operation":"repair","steps":["(x^2-2)*(x-3)=0","x-3=0"],"replacements":[["(x^2-2)*(x-3)=0","x^3-3*x^2-2*x+6=0"]]}`. Cancelling the first factor loses both ±√2. No rational probe can detect those losses. The replacement expands the product without division.

Without bounds, `repair` now tries the same exact real check as `audit`. Inspect the original scope and which replacements were rechecked. Set `exact: true` to forbid fallback or `exact: false` to request probes. For finite checks supply `points` or `range` instead. A sample pass does not justify an unbounded correction.

`{"operation":"repair","steps":["(x^2-2)*(x-3)=0","x-3=0"],"exact":true}` omits replacements. For a refuted equivalence, `exact_solution_set` corrects only the original solution set. The derivation remains unresolved. In contrast, `replacement_checked` concerns the checked chain in the requested direction; implication alone is not equivalence.

**Construct a solution set (G070).** Use one real variable and a `solve` problem, or give a comparison as `expression` with optional `variable` (default `x`) and `assumptions`. Use polynomial or rational expressions; `construct` also accepts `abs(...)` as the entire left side. Inspect endpoints and exclusions. An unsupported construction does not fall back to samples.

- `{"operation":"construct","problem":{"variables":["x"],"domain":"real","quantifier":"solve","claim":"(x^2-1)/(x-1)=0"}}` excludes 1 even after cancellation.
- `{"operation":"construct","expression":"abs(x-1)<=2","variable":"x","assumptions":["x>=0"]}` restricts the interval [−1,3] to [0,3].

**Real systems (G071).** Supply 1–4 `variables` and 1–8 comparison `constraints`. Gaussian elimination can give a unique or parametric solution. For linear inequalities, Fourier–Motzkin elimination checks feasibility; a witness is not a description of all solutions. Nonlinear elimination supports one variable or limited two-variable reductions such as solving for `y` in the last example. An unsupported system is not inconsistent.

- `{"operation":"system","variables":["x","y"],"constraints":["x+y=5","x-y=1"]}`
- `{"operation":"system","variables":["x","y"],"constraints":["x+y<=1","x>0","y>0"]}`
- `{"operation":"system","variables":["x","y"],"constraints":["y=x^2","y=4"]}`

**Apply a template (G072).** `{"operation":"apply","problem":{"variables":["x","y"],"domain":"real","quantifier":"forall","claim":"(x+y)^2>=4*x*y","assumptions":["x>=0","y>=0"]},"guide":"am-gm"}`. Check the match to the target and each hypothesis. A conditional result does not establish feasibility. Retrieving an arbitrary theorem or checking `applicability` on example numbers cannot establish this claim.

Use a polynomial `forall` problem without variable guards. Optional `guide` selects squared two-term `am-gm`, quadratic midpoint `jensen` or two-coordinate `cauchy-schwarz`. Explicit `substitutions` must map every template variable (`a,b` or `a,b,c,d` for Cauchy–Schwarz) using `variable` and a polynomial `expression` in the declared variables.

**Check an argument (G073).** `{"operation":"argument","problem":{"variables":["x"],"domain":"real","quantifier":"forall","claim":"x^2>=1","assumptions":["x>=2"]},"nodes":[{"id":"lower","claim":"x>=1"},{"id":"square","claim":"x^2>=1","dependsOn":["lower"]}],"conclusion":"square"}`. Give 1–12 nodes unique IDs and comparison claims. Reference IDs in `dependsOn` without cycles and name the target node in `conclusion`. Read `chainStatus`, `targetStatus` and unresolved obligations separately. The checker uses exact cells for one real variable; otherwise it checks only independent unconditional polynomial certificates.

**Correct intermediate claims (G111).** `blockedBy` lists unproved parent IDs. Optionally supply `corrections` as one simultaneous set of 1–3 replacement claims for distinct non-conclusion IDs. Compare the original result with `result.repair`, which rechecks the revised claims with the same dependency graph, target and hypotheses. This checks encoded comparisons, not prose or inference rules.

`{"operation":"argument","problem":{"variables":["x"],"domain":"real","quantifier":"forall","claim":"x^2>=0"},"nodes":[{"id":"p","claim":"x>0"},{"id":"goal","claim":"x^2>=0","dependsOn":["p"]}],"conclusion":"goal","corrections":[{"id":"p","claim":"x*x>=0"}]}` replaces the false premise `x>0` without changing the conclusion.

**Seek a counterexample (G074).** `{"operation":"counterexample","problem":{"variables":["x","y"],"domain":"integer","quantifier":"forall","claim":"x+y>=x*y","assumptions":["x>0","y>0"]},"ranges":[[1,3],[1,3]]}`. Use a `forall` problem. A witness must satisfy every assumption and make the defined claim false; (3,3) does so here.

Explicit `ranges` specify an inclusive integer grid in variable order (≤10,001 tuples total), even for real problems. Without ranges, one real variable uses an exact sign chart. Other problems default to the integer grid from −3 to 3 in each coordinate, with additional half-integer samples for real variables. A bounded miss does not establish the unrestricted claim.

**Domain checks (G075).** Nest `kind` and its inputs under `check`. Use exact `[p,q]` pairs with positive denominators for scalar `expected` values, weights, interval endpoints, vector and matrix entries. Where shown, `expected`, `expectedExpression` and `expectedMatrix` are optional: omit them to compute rather than compare. Use polynomial or rational expressions in `x`. A binomial check concerns the supplied indices; a sum or sequence check covers only the specified range.

- Divisibility: `{"operation":"domain_check","check":{"kind":"divisibility","dividend":42,"divisor":7}}`
- Binomial identities: `{"operation":"domain_check","check":{"kind":"binomial","identity":"pascal","n":6,"k":2}}`, `{"operation":"domain_check","check":{"kind":"binomial","identity":"symmetry","n":6,"k":2}}`, `{"operation":"domain_check","check":{"kind":"binomial","identity":"vandermonde","n":4,"m":3,"k":2}}`
- Sum (1–1,001 consecutive integers, inclusive): `{"operation":"domain_check","check":{"kind":"sum","expression":"x^2","range":[1,3],"expected":[14,1]}}`
- Sequence (2–1,001 terms): `{"operation":"domain_check","check":{"kind":"sequence","expression":"x^2","range":[0,4],"property":"increasing"}}`. Choose `increasing`, `nondecreasing`, `decreasing` or `nonincreasing`.
- Probability (nonnegative weights summing to 1, distinct zero-based event indices): `{"operation":"domain_check","check":{"kind":"probability","weights":[[1,4],[1,2],[1,4]],"event":[0,2],"expected":[1,2]}}`
- Derivative on the original domain: `{"operation":"domain_check","check":{"kind":"derivative","expression":"x^3","expectedExpression":"3*x^2"}}`
- Monotonicity: `{"operation":"domain_check","check":{"kind":"monotonicity","expression":"x^2","property":"nondecreasing","interval":[[0,1],[3,1]]}}`. Use the same properties as for sequences. Omit the closed `interval` for the whole real line. A hole in the requested interval leaves the check unsupported.
- Dot product (equal lengths, 1–32 entries): `{"operation":"domain_check","check":{"kind":"dot","points":[[1,1],[2,1]],"other":[[3,1],[4,1]],"expected":[11,1]}}`
- Matrix product (rectangular, up to 6 rows and 6 columns each): `{"operation":"domain_check","check":{"kind":"matrix_product","leftMatrix":[[[1,1],[2,1]]],"rightMatrix":[[[3,1]],[[4,1]]],"expectedMatrix":[[[11,1]]]}}`

**Routing and evidence (G076).** Opt in to [adaptive-v5](#tool-profiles) before startup. `full` still registers 16 tools. With v5, `math_status` can suggest distinct operations for a public task, such as searching for a counterexample versus checking a supplied witness with `verify`. At most six suggestions are shown. Retain omitted obligations; advice does not execute checks or change registration. Report exact results, exhaustive finite checks and samples separately. None is a Lean receipt or a measurement of model accuracy.

### Integrated solving

Pass the following requests directly to `math_compute`. Use `operation: "resolve"` to solve a problem and inspect the evidence. This is distinct from SymPy `solve`. No new tool or profile is required: `full` still has 16 tools and `adaptive-v5` remains opt-in.

**Preserve the problem (G077).** Choose exactly one input form:

- `problem` with optional `problemId`. Supply the [whole problem](#reasoning-reliability); the ID only checks for drift.
- `expression` with optional `variable` (default `x`) and `assumptions`. This shorthand denotes a real `solve` problem, not a universal claim.

Optional top-level fields are `budget` (1–4, default 3), `report` (a string selector), `parameter` (one letter) and `steps` (2–10 comparisons starting with the original claim). Use `steps` only for supported real polynomial or rational solves in one variable and the G079 parameter equation checks. Do not infer a checked derivation from a function reduction or a `forall` certificate.

Inspect the automatic subgoals against the original domain, assumptions and exclusions. User-supplied obligation labels stay open; generating a goal does not discharge it.

`{"operation":"resolve","problem":{"variables":["x"],"domain":"real","quantifier":"solve","claim":"(x^2-1)/(x-1)=0","obligations":["Justify cancellation"]}}` has only the root −1. The original denominator excludes 1, and finding the root does not settle the label.

**Compare strategies (G078).** `{"operation":"resolve","expression":"t^2=4","variable":"t","assumptions":["t>=0"],"budget":2}` restricts the answer to 2. Inspect the alternatives attempted and the evidence for the selected strategy. The budget limits attempts, not the mathematical domain. Exhausting it without a solution is not a refutation.

**Split on a real parameter (G079).** Use a polynomial equation of degree at most two in the unknown. Assumptions may constrain only the parameter. For example:

`{"operation":"resolve","expression":"(a-1)*x^2=a^2-1","parameter":"a","steps":["(a-1)*x^2=a^2-1","x^2=a+1"]}`

Dividing by `a-1` loses solutions at `a=1`: the original equation becomes `0=0`, but the proposed step keeps only ±√2. The original real solution sets are:

- `a < -1`: no solutions.
- `a = -1`: only `x = 0`.
- `a > -1` and `a != 1`: `x = ±√(a+1)`.
- `a = 1`: every real `x`.

For supported parameter equations (G109), `result.chain.links` covers every checked adjacent pair, even after a failure. Compare the checked and failing cell counts. A failed link’s witness indexes the eligible branches from zero. `establishesChain` applies only through that link, not to later steps; a locally equivalent link cannot undo an earlier failure.

**Reduce supported functions (G080).** These are restricted reductions, not a general transcendental solver.

- `{"operation":"resolve","expression":"sqrt(x+2)=x"}` requires `x+2>=0` and `x>=0` before squaring. Only 2 survives; −1 is extraneous.
- G112/G117 support `sqrt(F)` shifted by an integer, `± p/q` or `± (p/q)` against rational `G` on either side. Use unsigned integer literals (1–32 digits each, `q>0`). For `{"operation":"resolve","expression":"sqrt(x)+(1/2)=3/(2*x)"}`, keep `x>=0`, the hole `x!=0` and `3/(2*x)-1/2>=0` before squaring. Only `x=1` survives.
- Other supported offsets against rational `G` include `± x`, `± k*x` (unsigned 1–32 digit integer `k`, explicit `*`) and `± (H)` (one balanced group containing a rational expression in the same variable). For `sqrt(x)+x=2`, require `x>=0` and `2-x>=0`; only `x=1` survives.
- G125 permits one principal square root on each side, each optionally plus or minus one of the same offsets, for `=`, `!=`, `<`, `<=`, `>` and `>=`. Keep both radicands nonnegative and all original denominator exclusions, even when shifts cancel. Check signs before each squaring; the resulting polynomial alone is insufficient. For `{"operation":"resolve","expression":"sqrt(x+3)+x=sqrt(x)+(x+1)"}`, `x>=0` makes `sqrt(x)+1` positive. Squaring gives `2=2*sqrt(x)`, so only `x=1` survives.
- G129 supports exact comparisons of `sqrt(F)+sqrt(G)` with `W` or `sqrt(H)`, and of `sqrt(sqrt(F))+sqrt(F)` with `W`. Use rational expressions `F`, `G`, `H`, `W` in one variable. Both occurrences of `F` in the nested sum must normalize to the same expression. All six relations work in either orientation and either summand order. Preserve every original sign branch, radicand guard and denominator exclusion. No general nesting is supported. Solving does not certify supplied function chains.
  For `{"operation":"resolve","expression":"sqrt(sqrt(x))+sqrt(x)<=6"}`, let `t` be the nonnegative fourth root of `x`. Then `t^2+t<=6` gives `0<=t<=2`, so `x=t^4` lies in `[0,16]`.
- G133 supports all six comparisons in either orientation between `sqrt(F)+sqrt(G)+sqrt(H)` and `W` or `sqrt(J)`. Use rational expressions `F`, `G`, `H`, `W`, `J` in the same real unknown. Add three whole, unnested principal square roots; general nested or signed sums are unsupported. Keep all original domain guards, denominator exclusions and branch signs. Existing limits still apply.
  For `{"operation":"resolve","expression":"sqrt(x)+sqrt(x+8)+sqrt(x+15)<=8"}`, the sum increases strictly on `x>=0` and equals `1+3+4=8` at `x=1`, giving `[0,1]`.
- G137–G138 cover more three-root comparisons with shared denominators or variable targets. Clear denominators by sign, preserving all original poles and domain guards. Where all three roots are defined and `W<0`, their nonnegative sum exceeds `W` without a magnitude test. Existing caps apply; `unsupported` proves nothing.
  For `{"operation":"resolve","expression":"sqrt(x)+sqrt(x+3)+sqrt(x+8)<=7-x"}`, the sum increases on `x>=0` while `7-x` decreases. They meet at `x=1` (`1+2+3=6`), giving `[0,1]`.
- G141–G142 support all six relations in either orientation between four unnested principal square roots joined by `+` and `W` or `sqrt(J)`. Use rational expressions in one real variable for all radicands and `W`. Clear shared denominators by sign. On the residual path, independent replay regroups the roots while retaining original assumptions, radicand guards, holes and held exclusions. High-degree or variable targets can exceed the limits, including the squarefree union degree cap of 24.
  For `{"operation":"resolve","expression":"sqrt(x)+sqrt(x+3)+sqrt(x+8)+sqrt(x+15)<=10"}`, each term increases strictly on the common domain `x>=0`. At `x=1` the sum is `1+2+3+4=10`, so the exact solution is `[0,1]`.
- G145–G146: For `{"operation":"resolve","expression":"sqrt(x)+sqrt(x+3)+sqrt(x+8)+sqrt(x+15)<=11-x"}`, the four-root sum increases strictly on `x>=0` while `W=11-x` falls. They meet at `x=1` (`1+2+3+4=10`), giving `[0,1]`. Replacing the target with `(11-x)*(2*x-1)^0` still excludes `x=1/2`, giving `[0,1/2) ∪ (1/2,1]`.
  In the G147 residual method, a nonzero residual polynomial allows a compact chart with all domain and assumption boundaries, original holes, target boundaries and final residual roots. The difference between the two sides is continuous where defined, and equality forces a residual root. Thus individual auxiliary sign changes need not split a cell. Check boundaries exactly and replay the comparison afresh: a residual root alone does not establish equality. An identically zero residual requires the ordinary full chart. The squarefree union degree cap remains 24; `unsupported` is not a refutation.
- G149–G151: Cancel common factors only in working fractions. Keep every original guard and exclusion. When the slopes and target denominator permit a monotonicity proof, a bounded search can certify an exact rational crossing of the four-root sum with `W` or `sqrt(J)`. Check the principal values at the crossing and prove the sign of the difference on every original domain cell, including boundary points. Without a certificate, fall back to the G147 residual method. A search miss proves nothing.
  For `{"operation":"resolve","expression":"sqrt(x)+sqrt(x+3)+sqrt(x+8)+sqrt(x+15)<=(13+7*x)/(x+1)"}`, the sum increases strictly on `x>=0` while `W=7+6/(x+1)` decreases. At `x=1` both sides equal `1+2+3+4=10`, giving `[0,1]`. Multiplying `W` by `(x-1)/(x-1)` excludes `1` even after cancellation, giving `[0,1)`.
- G153–G154: `resolve` can compare a sum of three or four principal square roots of affine expressions with `W` or `sqrt(J)` when the linear-fractional `W` or `J` moves in the opposite direction. Either side may be the increasing one. At an interior pole, certify both branches separately or fall back to residual algebra, returning `unsupported` if necessary. Preserve every original guard and hole. Independently replay every cell, including boundary points and cells excluded by assumptions. Limits are unchanged.
  For `{"operation":"resolve","expression":"sqrt(1)+sqrt(1+3*x)+sqrt(1+8*x)+sqrt(1+15*x)=7+3/(2*x-1)"}`, the sum increases strictly on `x>=-1/15` and the target decreases on each side of the excluded pole `1/2`. Both sides equal 4 at `x=0` and 10 at `x=1`, so these are the only two solutions.
- G157: Compare the unnested difference `sqrt(F)-sqrt(G)` with `W` using all six relations in either orientation. Use rational expressions `F`, `G`, `W` in one real variable, not a target `sqrt(J)`. Keep both radicands nonnegative and all original denominator exclusions. Compare signs first (the difference has the sign of `F-G`), then magnitudes if needed. Reverse the magnitude ordering when both sides are negative.
  For `{"operation":"resolve","expression":"sqrt(x)-sqrt(9)<-1"}`, `x>=0` and `sqrt(x)<2` give `[0,4)`.
- G158: Compare five principal square roots of affine expressions joined by `+` with `W` or `sqrt(J)`. The nonconstant roots must move together and the linear-fractional `W` or `J` in the opposite direction. Constant terms and targets are allowed, as are decreasing sums against increasing targets. The bounded search must certify both sides of an interior pole. A proved strict bound on the left branch (including `W<0` there) can replace a second exact anchor. Keep every original guard and hole, even at an anchor. Proving rational `W` negative throughout the domain also suffices: the sum exceeds it. Without a certificate, `unsupported` proves nothing. The mixed-sign residual fallback below does not apply to this unsigned five-root sum.
  For `{"operation":"resolve","expression":"sqrt(x)+sqrt(x)+sqrt(x)+sqrt(x)+sqrt(x)=(25*x-40)/(3*x-6)"}`, the sum increases on `x>=0` and the target decreases on each side of the excluded pole `2`. They meet only at `x=1` (value 5) and `x=4` (value 10).
- G161: Compare three to five explicit, unnested signed principal square roots with rational `W` using all six relations in either orientation. For `-sqrt(A)-sqrt(B)-sqrt(C)` or `-(sqrt(A)+sqrt(B)+sqrt(C))`, reverse the ordering and compare the positive sum with `-W` under the usual unsigned sum restrictions. For `{"operation":"resolve","expression":"-(sqrt(x)+sqrt(x+3)+sqrt(x+8))>=-6"}`, the positive sum is at most 6 on `[0,1]`.
  The G165–G166 monotone anchor search for `sqrt_signed_sum` still requires reduced affine radicands with all nonzero sign-weighted slopes pointing the same way. Reduced `W` must be constant or linear-fractional moving oppositely on each branch. A leading minus and either sign of `W` are allowed. Reduced numerator and denominator coefficients must have magnitude below `2^88`. Radical targets, six roots and arbitrary nesting remain outside this rule.
  For `{"operation":"resolve","expression":"sqrt(x+1)+sqrt(x+4)-sqrt(49-x)<=-4-x"}`, the signed sum increases on `[-1,49]` while `W` decreases. At `x=0`, `1+2-7=-4`, so the solution is `[-1,0]`.
- G165: If neither bounded crossing nor the finite-domain check below gives a complete certificate, an exact residual can handle irrational crossings. Collect equal roots and fold perfect-square constants. For signed sum `S` and `W=N/D`, use `sign(D)*sign(D*S-N)`. In each split `A+sqrt(F)*B`, check zeros and like signs first. Only for opposite signs use `sign(A)*sign(A^2-F*B^2)`. When the global conjugate norm is a **nonzero polynomial**, its zeros are necessary for equality, **not sufficient**. Between cuts, continuity fixes the original comparison on each defined interval, not every intermediate sign. Independent replay checks cancellation against the raw fractions and eliminates roots in reverse order.
  For `{"operation":"resolve","expression":"sqrt(x)+sqrt(x+1)-sqrt(4-x)=0"}`, only the smaller root `(11-2*sqrt(19))/5` of `5*x^2-22*x+9=0` satisfies the principal-root equation. The larger root fails the sign tests.
- G166: At an interior pole of reduced `W`, the search (up to 256 trials) must certify **both** branches. Each needs an exact rational anchor with rational principal-root values or a strict bound proving no crossing. In the direction where `S` increases, a lower bound above `W` at the left outer endpoint rules out a left crossing; an upper bound below `W` at the right outer endpoint rules out a right crossing. Otherwise try the bounded residual on the full domain, not just the branch allowed by assumptions.
  For `{"operation":"resolve","expression":"sqrt(x)+sqrt(x)-sqrt(5-x)=2+2/(x-2)"}`, exclude the pole `x=2`. The two crossings are `x=1` and `x=4`, one on each branch.
- G169–G170/G174: The bounded checks after crossing do not require monotonicity. Compare three to five unnested principal roots with mixed signs against plain `W` in either orientation. After reduction, each radicand must have degree at most two over a nonzero constant denominator, and at least one must vary. Reduced `W` may be a polynomial of degree at most two or a nondegenerate linear-fractional function, even with an interior pole. Variable radicand denominators and nonlinear targets with variable denominators remain outside this rule.
  Check the exact common domain where all reduced radicands are nonnegative and `W` is defined. It must be nonempty but may be disconnected or a singleton. Test the original principal-root signs on every interval and boundary point. Replay in reverse elimination order, preserving raw denominator exclusions, guards, removable holes and assumptions, even on cells excluded by assumptions.
  G178–G179: After bounded crossing and **before computing the global norm**, check whether the reduced domain without assumptions is nonempty and contains no open interval. Identify each isolated point by a vanishing nonconstant radicand and the sign of its derivative, distinguishing conjugates. Compare principal values exactly by sign-sensitive splitting over the point’s quadratic field. This point check needs no global norm, even if it would vanish identically.
  Only if the norm equation exceeds 512 characters after bounded elimination may it be shortened by dividing out the positive gcd of its coefficients. This preserves signs and does not relax any limits.
  For `{"operation":"resolve","expression":"sqrt((x^2-16)/4)+sqrt(25)-sqrt(9)<=7/2"}`, the domain requires `x^2>=16` and the inequality adds `x^2<=25`. Keep both components: `[-5,-4]` and `[4,5]`.
  For `{"operation":"resolve","expression":"(x-3)^2+4<=sqrt((x-3)^2+9)+sqrt(16)-sqrt(9)"}`, put `t=(x-3)^2`. Both sides of `t+3<=sqrt(t+9)` are nonnegative, so squaring gives `t*(t+5)<=0`. Only the tangency at `x=3` qualifies.
  For `{"operation":"resolve","expression":"sqrt(x)+sqrt(4)-sqrt(1)=(7*x+17)/(x+11)"}`, both sides increase but meet at `1`, `4` and `9`.
  For `{"operation":"resolve","expression":"sqrt(x)+sqrt(5-x)-sqrt(1)>=(3*x+5)/(x+3)"}`, only the tangency at `x=1` satisfies the inequality.
  For `{"operation":"resolve","expression":"sqrt(x)-sqrt(27)+sqrt(1)=(x-19)/(x-3)"}`, the only solution is `7+4*sqrt(3)`; `3` is a pole.
- G182: After crossing and the finite-domain check, an identically zero primary norm supplies **no cuts and no proof of equality**. Instead, build a complete partition that fixes every polynomial sign needed by recursive splitting in **both** forward and reverse elimination order. Check guards and principal-root signs and independently replay every interval and boundary point, including cells omitted from the answer or excluded by assumptions. An incomplete chart or any exceeded shape, arithmetic, work, parser, chart (64 polynomials, squarefree union degree 24) or report limit gives `unsupported`, not a refutation.
  For `{"operation":"resolve","expression":"sqrt((x+2)^2)+sqrt((x-6)^2)-sqrt(9)=5*(x-1)/(x-1)"}`, the reduced domain is all reals. The principal values give `|x+2|+|x-6|=8` exactly on `[-2,6]`. The original denominator excludes `1`, so the solution is `[-2,1)` together with `(1,6]`.
- G186: After crossing and before general elimination, compare three to five explicit, unnested principal square roots with mixed signs against affine `W` in either orientation for all six relations. Require nonzero constant reduced denominators throughout. For every reduced radicand `P/d`, verify `d*P=(a*x+b)^2` with rational `a,b`, then use `|a*x+b|/|d|`. Square constants count, but at least one radicand must vary. If the pattern does not match, fall back to the existing checks.
  Split at kinks and add only zeros of the difference within the corresponding affine branch. Check endpoints and whole equality intervals. Preserve raw holes and assumptions, verify the target against its original fraction and replay in reverse order on every defined cell, even those excluded by assumptions. Existing bounds apply. `Affine signed chart` is a reason only under `sqrt_signed_sum`, with no norm equation.
  For `{"operation":"resolve","expression":"sqrt((x+1)^2)+sqrt((x-1)^2)-sqrt(4)=0"}`, `|x+1|+|x-1|` equals `2` throughout `[-1,1]` and `2*|x|>2` outside. The solution is `[-1,1]`.
- `{"operation":"resolve","expression":"log(x-1)<=log(3-x)"}` requires both arguments positive. Intersect `1<x<3` with `x-1<=3-x` to obtain `(1,2]`.
- `{"operation":"resolve","expression":"exp(x^2)=exp(4)"}` reduces by injectivity to `x^2=4`, giving −2 and 2.

**Check sign premises (G081).** `{"operation":"resolve","problem":{"variables":["x","y"],"domain":"real","quantifier":"forall","claim":"x*y>=0","assumptions":["x>=0","y>=0"]}}` uses both sign premises. For an exact nonnegative polynomial combination, check that the combination reproduces the target difference and that each term is nonnegative under the stated hypotheses.

**Check automatic templates (G082).** `{"operation":"resolve","problem":{"variables":["x","y","z"],"domain":"real","quantifier":"forall","claim":"x^2+y^2+z^2>=x*y+y*z+z*x"},"budget":4}` lets the solver check multiple templates. Verify the selected identity and its premises: here twice the difference is `(x-y)^2+(y-z)^2+(z-x)^2`. A template name alone is not evidence.

**Recover from invalid steps (G083).** `{"operation":"resolve","expression":"(x^2-2)*(x-3)=0","steps":["(x^2-2)*(x-3)=0","x=3"],"report":"evidence"}` drops both irrational roots. For a failed polynomial or rational derivation, use the original constraints to recover the solution set (here −√2, √2 and 3). Keep the original chain verdict: the recovered answer does not justify cancellation.

**Locate submitted faults (G167).** In ordinary one-variable real `resolve` chains, `result.chain.faultCells` lists `[step, lost, gained, domainChanged]` in submission order. Compare each covered destination with **step 1**, not its immediate predecessor, on the eligible cells of the original common chart under the submitted assumptions. Count cells, not individual solutions or replay cells. A loss goes from true to false or undefined; a gain goes from false or undefined to true. A domain change means exactly one side is undefined. It can also count as a loss or gain, so do not sum the counts.

For example, `{"operation":"resolve","expression":"(x-2)/(x-1)=0","steps":["(x-2)/(x-1)=0","x=1","x=1"]}` gives `chain.faultCells: [[2,1,1,1],[3,1,1,1]]`. Both destinations lose `x=2` and gain `x=1` at an original hole, even though the link from step 2 to 3 preserves the same mistake.

Only faulty destinations appear, even beyond the three-edit limit. Omit `faultCells` when none differ. An `undefined_only` first issue still permits diagnostics, not a repair: under `x=0`, `["1/x=1","2/x=2","x=1"]` gives `[[3,0,0,1]]`. Step 3 is defined but false there. An unchecked suffix contributes no rows.

#### Decode resolve reports

These rules apply to `math_compute` JSON in full (default or `evidence`), `compact`, `bundle` and `brief` modes. Compact and bundle retain the full `resolve` result except for `scope`. Brief keeps the chain and reductions but omits the derivation; read matching omitted solver `cellCount` and `eligibleCellCount` from top-level `evidence`. Apply only the defaults indicated, preserve explicit values (including zero, `false` and `null`), and replace references with verbatim copies.

**Submitted audit.** In every mode, including budget-only results, an ordinary audit with transitions may use `chain.problemIdRef: "result.problemId"` for an identical ID. Read `chain.scope` for the real-cell domain and solution test under the submitted assumptions and any prefix limit. Even a fully rechecked correction neither validates the submission nor solves the target.

- For chart `c`, the implicit base is `direction: "equivalent"`, `checkedCount: c.cellCount`, `eligibleCount: c.eligibleCellCount`, `excludedCount: c.cellCount - c.eligibleCellCount`, and zero for `undefinedCount`, `domainChangeCount`, `lostCount` and `gainedCount`.
- Decode submitted `chain.transitions` row `i` (zero-based) as `{...base(chain), ...chain.transitionDefaults, from: i + 1, to: i + 2, ...row}`. Even `{}` is a measured row. Failure and replay indices remain explicit. Optional defaults can share nonzero outcomes and **any** status repeated at least three times, including `refuted`. Explicit fields always win, even zero. The base has no status.
- Without `chain.auditDefaults`, overlay each measured `firstFailure` on its own chart’s base only (`chain` or `chain.replay`), with its explicit status. Never infer coverage for an unsupported suffix marker.

**Only with `chain.auditDefaults: true`** (complete multi-edit audits), restore these fields before reading failures:

- Each stage’s `coverage` is `[cellCount, eligibleCellCount]`. If absent, recovery and replay inherit from `chain`; iteration inherits from **recovery**. Set `recovery.checkedTransitions = recovery.restartAt` and `replay.checkedTransitions = chain.transitions.length`.
- For `chain` and `chain.replay` separately, `verifiedPrefixLength = firstFailure.from` and `firstFailure.status` is that chart’s `status`. Take the submitted failure’s four outcome counts from its **decoded** `transitions[firstFailure.from - 1]`. Replay uses only its own base and explicit counts, never submitted links or `transitionDefaults`.
- Witness `[before, after]` defaults: `lost` → `[true,false]`, `gained` → `[false,true]`, `domain_change` → `[null,false]`, `undefined` → `[null,null]`. Overlay the witness even when an override is `null`. Expand `cell.root: [lower,upper,polynomial]` to `kind: "root"` and those named fields; a `sample` without a kind means `kind: "interval"`. Keep other fields.

With or without the flag, a measured failure’s missing `reason` means its restored `status`. For replay `witness.cellRef: "result.chain.firstFailure.witness.cell"`, copy only the decoded submitted cell, not its index, counts or witness values.

**Read shared solver fields (G168).** For solved, rechecked `construct` and `compound_solve` evidence, recover an omitted matching `result.evidence.scope` from `result.scope` (top-level `evidence.scope` in compact and bundle). For `construct`, restore omitted matching assumptions from `result.assumptions` in order. An omitted empty solver `unresolved` list means `[]`, not `result.unresolved`: a failed submission can still leave the overall report unresolved.

For solved, rechecked `sqrt` compound results and ordinary single-variable real `construct` results with supplied `steps`, `result.evidence` may omit exact duplicates. Restore absent `expression`, `assumptions`, `variable` and `exclusions` verbatim from `result.claim`, `result.assumptions`, `result.variables[0]` and `result.exclusions`, respectively. Preserve explicit fields and the long-expression `expressionRef` rules. The chart, root claims and checked statuses are unchanged.

For ordinary one-variable real solve chains with a claim of at least 256 UTF-8 bytes (G155), `construct` or `obligations` evidence may refer to the original text. In full, compact and bundle reports, `result.evidence.expressionRef: "result.claim"` or `claimRef: "result.claim"` replaces only a byte-identical `expression` or `claim`. To restore that field, copy `result.claim` verbatim and remove the reference. Normalized comparisons remain separate. Brief already omits these duplicates and adds no reference; the full report size limit applies before projection.

G159: For solved, rechecked compound radicals and ordinary solve chains using `construct`, full, compact and bundle reports use `result.evidence.problemIdRef: "result.problemId"` for identical IDs. Restore `evidence.problemId` verbatim from `result.problemId`. Brief omits the shared solver ID without a reference but can retain `chain.problemIdRef`.

In those same three modes, a later checked derivation row in a solved, rechecked ordinary `construct` chain may use `polynomialRef: "result.evidence.derivation[0].numerator"` only if its `polynomial` matches that numerator exactly and the replacement saves at least 32 UTF-8 bytes of serialized JSON. Replace the reference with `polynomial` copied verbatim from that numerator. Brief omits the derivation.

**Checked derivations.** With `result.evidence.ruleDefaults: true`, restore a missing `reason` only for these checked rules. For `collect_terms` with that omitted reason, an absent `denominator` is the string `"1"`.

| Rule | Exact reason |
| --- | --- |
| `collect_terms` | `LHS-RHS on domain.` |
| `clear_denominator_square` | `Scale by D²>0; keep holes.` |
| `quadratic` | `Root count by discriminant.` |
| `factor_split`, `linear` | `Check product; keep guards.` |
| `original_recheck` | `Repartition all with guards.` |

Independently of `ruleDefaults`, a checked `sign_chart` may encode `signs` as `signRows` (`-`, `0`, `+` → −1, 0, 1) or `truth` as `truthRows` (`T`, `F` → `true`, `false`). Split on spaces into `cells` rows in cell order, one character per original column. `?` means `null` in either matrix.

**Radical reductions.** In every mode, `result.evidence.reductionDefaults.assumptions` may share identical ordered assumptions across three or more rows. For signed sums, optional `domainRules` is a string (`"uvw"`, `"uvwi"` or `"uvwik"`). For each zero-based `i < domainRules.length`, expand the string `reductions[i]` in place to `{rule: "domain_" + domainRules[i], claim: reductions[i]}`. Then merge `{...reductionDefaults, ...row}` for **every** row, including later objects. Never shift reduction indices. A derivation’s `resultRef: "reductions[i].claim"` is relative to `result.evidence`: restore `result` from that same-rule row’s exact claim.

Where a radical derivation is present, expand a `radicand_domains` row in place: for each `[rule, result]` in `Object.entries(row.results)` in insertion order, emit `{rule, result, reason: row.reason, checked: row.checked}`. This groups at least three consecutive operand checks (`domain_u`, `domain_v`, `domain_w`, then optionally `domain_i`, `domain_k`), never the target `domain_j`. In `original_domain`, “see exclusions” refers to `result.exclusions` in order, joined with `"; "`. Shorter stock reasons for checked steps and prefix rewrites do not change the checks.

**Read corrections separately.** For ordinary one-variable real solve chains, `chain.recovery` checks only a corrected prefix. `chain.replay` replaces one failed destination and rechecks the suffix. After existing per-stage limits, `resolve` (G159) independently replaces each remaining `steps` array with `format: "submitted_edit"` and a string `replacement` if reconstruction is verbatim and saves at least 32 UTF-8 bytes of serialized JSON. Start from the original submitted `steps` in each case:

- Recovery: use `steps.slice(0, restartAt).concat(replacement)` without the suffix.
- Replay: copy the full array and set `copy[replacedStep - 1] = replacement` (1-based step number).
- Iteration still uses optional `chain.iteration.changes: [{step,replacement}, ...]` for up to three replacements including the first (original claim = step 1).

The exact chart helps locate errors. Iteration (G126/G130) tries a bounded set of additional structural alternatives even for normalized comparisons, preferring them to constant rescaling. For multiple corrections (G134), it prefers replacements that differ structurally from unchanged steps and from one another. G139 extends this bounded search to higher-degree and guard-heavy alternatives. It may reuse a verified expression; neither a novel rewrite nor a revision is guaranteed. It independently rechecks the entire assembled chain under the original assumptions, not each edit separately.

G143 reuses ranking work only within a request. G147 tries bounded corrections for difficult guarded steps and shortens explanations. G159 adds late rewrites of the original claim only, never an earlier correction: reduce powers by even amounts to preserve parity, signs and zeros, or write large coefficients in decimal blocks. Keep all guards and poles. Limits are unchanged. For a full revision require a fresh whole-chain audit, complete coverage, `exact_equivalence`, `rechecked: true` and no unchecked suffix. Report the original verdict separately; a repair is neither a new proof nor approval of the original chain.

G162/G167/G173: Only the originally sound prefix supplies algebra for rewrites. With multiple faulty destinations, bounded ranking compares left-minus-right structure against retained lines and other edits to avoid copies, rescalings and rearrangements. Matching numerator and denominator occurrences of identical atomic factors cancel by multiplicity **for ranking only**. This never removes a guard or changes verification. Neither novelty nor a repair is guaranteed. Only a fresh audit of the assembled revision under the original assumptions can establish full equivalence. Neither diagnostics nor repairs change the submitted verdict.

**Preview a solution (G119/G127/G131).** Only `math_compute` with `operation: "resolve"` accepts `report: "brief"`, for example `{"operation":"resolve","expression":"x^2=4","report":"brief"}`. This concise report keeps the solution, separate `status`, `targetStatus` and `chainStatus`, `unresolved` items and explicit omissions. It changes presentation, not what was checked. Use the full trace for verification.

**Read the result (G084).** Before relying on dependencies, use the full trace (omit `report` or set it to `"evidence"`). Use `result.solution` for the readable answer and `result.evidence` for structured checks. The envelope’s top-level `evidence` is only a summary: read the planner method from `result.method`, not `evidence.method`. The solver’s `result.evidence.method` can differ. Review `goals`, `attempts` and `unresolved` before quoting a conclusion. Overall `status` is `established`, `refuted`, `incomplete` or `unsupported`. Read `targetStatus` and `chainStatus` separately: even an established target cannot make an invalid chain an overall success. Neither an incomplete check nor an unsupported input refutes the claim. This report is not a Lean verification receipt.

#### Recursive solving and checked dependencies

G085–G092 use the same `resolve` inputs. The examples below give the mathematical checks to look for, not a guarantee that every strategy will finish.

**Follow dependent subgoals (G085).** `{"operation":"resolve","expression":"exp(exp(x))=exp(1)"}` reduces by injectivity to `exp(x)=1`, then to `x=0`. Check both reductions before using the inner answer.

**Check exact feasibility (G086).** `{"operation":"resolve","problem":{"variables":["x","y"],"domain":"real","quantifier":"forall","claim":"x^2+y^2>=0","assumptions":["x^2=2","y=0"]}}` has an exact feasible point `(√2,0)` even though no rational point works. Feasibility and the universal claim are separate checks: the sum of squares equals 2 throughout this domain. Do not claim a proof from inconsistent premises or a failed witness search.

**Combine elementary functions (G087).** Retain the original restrictions when combining terms:

- `{"operation":"resolve","expression":"sqrt(x+1)+sqrt(x-2)=3"}` requires `x>=2`. The roots sum to 3 and their squares differ by 3, so their difference is 1. The roots are 2 and 1, giving `x=3`.
- `{"operation":"resolve","expression":"log(x-1)+log(x+1)=log(8)"}` requires `x>1`. The product equation `x^2-1=8` gives ±3, but only 3 is admissible.
- `{"operation":"resolve","expression":"exp(x)*exp(x+1)=exp(3)"}` gives `2*x+1=3` by adding exponents and using injectivity, so `x=1`.

**Split parameter cases (G088).** Keep assumptions parameter-only and check the original denominator before cancellation.

- `{"operation":"resolve","expression":"(a-1)*x<=a^2-1","parameter":"a"}` gives `x>=a+1` for `a<1`, all real `x` for `a=1`, and `x<=a+1` for `a>1`.
- `{"operation":"resolve","expression":"(a*x-1)/(x-1)=0","parameter":"a"}` has no solution for `a=0` (constant numerator) or `a=1` (excluded root). Otherwise `x=1/a`.

**Eliminate a nonlinear variable (G089).** `{"operation":"resolve","problem":{"variables":["x","y"],"domain":"real","quantifier":"solve","claim":"x^2+y^2=25","assumptions":["x*y=12"]},"budget":4}` permits `y=12/x` because `x` cannot vanish. Then `(x^2-9)*(x^2-16)=0`. Substitution gives exactly `(3,4)`, `(4,3)`, `(-3,-4)` and `(-4,-3)`. A single witness would not establish completeness.

**Combine inequality lemmas (G090).** `{"operation":"resolve","problem":{"variables":["x","y","z"],"domain":"real","quantifier":"forall","claim":"x^2/y+y^2/z+z^2/x>=x+y+z","assumptions":["x>0","y>0","z>0"]},"budget":4}` needs positive denominators. Cauchy–Schwarz gives the lower bound `(x+y+z)^2/(y+z+x)`, which simplifies to `x+y+z` since the sum is positive. Check both the premises and the match to the target.

**Inspect automatic backtracking (G091).** Strategies share the `budget` (1–4, default 3). For the G089 system, `resolve` tries `system` first, then rational elimination if needed and budget remains. A failed attempt does not rule out a solution.

**Explain checked conclusions (G092).** Trace the selected result through its dependencies in `result.evidence` and recheck it in the original domain. Keep unresolved dependencies and user labels visible. G083 limits still apply: solving a nonlinear system, function comparison or parameter inequality does not certify supplied `steps`. Report `targetStatus`, `chainStatus` and overall `status` separately; `unsupported` or `incomplete` is not a refutation.

### Optional citation and sample checks

- Add a nonblank `quote` (1–2000 characters) to `math_manuscript` with a named `section` or to `math_pdf_text` with one physical page, e.g. `pages: "2"`. Matching is exact and case-sensitive within displayed complete TeX lines or displayed extracted PDF text only. Repeated matches are ambiguous; a miss does not establish absence. A match confirms wording, not truth or applicability.
- `math_compute` with `{"operation":"check_samples","expression":"(x^2-1)/(x-1)-2","samples":[1,2]}` tests the original residual (left minus right) against zero. Supply 1–32 integers in `[-10000,10000]` and one variable (default `x`). Use integer constants, `+ - * /` and literal integer powers from −16 to 16. Substitution precedes simplification: here `1` is undefined and `2` gives `1`. JSON reports exact rational residuals or `undefined`/`unsupported`. Nonzero values are potential counterexamples; check the original domain. Samples are not proof.

### Bounded verification

Call `math_compute` with `operation: "verify"`, a `verification` object and optionally a top-level `report`. This uses JavaScript `BigInt` without Python, text parsing or automatic model retries. The full profile still has 16 tools.

- In `verification`, choose a `mode` below. Each of `assumptions`, `constraints`, `before` and `after` is a conjunction of 1–8 predicates. All modes accept optional `assumptions`; a point is eligible only if all of them are defined and true.
- Each predicate compares `numerator` divided by optional `denominator` with zero using `relation` (`=`, `!=`, `<`, `<=`, `>` or `>=`). Each polynomial is an array of 1–13 integer coefficients, highest degree first. Keep original denominators: zero means undefined. The special relation `prime` tests the **polynomial value** for integer primality; omit `denominator`. Positive integers above 1,000,000 are unsupported.
- `candidates` and `samples` each take 1–32 exact `[p,q]` pairs with `q > 0`, except that `solutions` also accepts `candidates: []`. A `range` is `[lo,hi]` covering 1–10,001 consecutive integers, endpoints included. Every input integer has absolute value at most 1,000,000.

**`candidates`** requires `constraints` and `candidates`; set `integerOnly: true` to require integers. For (x² − 1)/(x − 1) = 0, −1 passes and 1 is undefined. Individual results preserve duplicates, which are not mathematical failures. The accepted set is normalized. Acceptance alone does not establish completeness.

```json
{"operation":"verify","verification":{"mode":"candidates","constraints":[{"numerator":[1,0,-1],"denominator":[1,-1],"relation":"="}],"candidates":[[-1,1],[1,1]]}}
```

**`solutions`** requires `constraints`, `candidates` and `range`. `complete_in_range` means no integer solution in that interval was omitted; `accepted` status also requires no extraneous proposals. For x² = 4 on [−3,3], proposing only 2 misses −2. The result gives `missingCount` and up to 8 missing values.

```json
{"operation":"verify","verification":{"mode":"solutions","constraints":[{"numerator":[1,0,-4],"relation":"="}],"candidates":[[2,1]],"range":[-3,3]}}
```

In both modes, `correction.proposed` contains at most 32 points when present. Treat it as rechecked only if `correction.rechecked` is `true`.

**`counterexample`** requires `constraints` and exactly one of `samples` or `range`. An eligible point is a witness only if the entire `constraints` conjunction is defined and at least one predicate is false. A pole anywhere in the conjunction takes precedence: the point is undefined, not a witness. At n = 40, n² + n + 41 = 1681 = 41².

```json
{"operation":"verify","verification":{"mode":"counterexample","constraints":[{"numerator":[1,1,41],"relation":"prime"}],"range":[0,40]}}
```

**`step`** requires `before`, `after`, `direction` (`implies` or `equivalent`) and exactly one of `samples` or `range`. Dividing x² = x by x loses 0. A gained solution can violate equivalence without violating forward implication. Inspect `domainChanges` separately from lost and gained solutions.

```json
{"operation":"verify","verification":{"mode":"step","before":[{"numerator":[1,-1,0],"relation":"="}],"after":[{"numerator":[1,-1],"relation":"="}],"direction":"implies","samples":[[0,1],[1,1]]}}
```

Each scan list shows at most 8 examples. All indices are zero-based. Report samples separately from exhaustive integer ranges. Neither establishes a claim beyond the checked domain.

### Exact integer operations

These `math_compute` calls use the Python standard library, not SymPy. Send `operation`, `values` (a dense array of 2–28 integers, each from −1000000 to 1000000) and optionally `timeoutMs` (1000–120000, default 30000) and `report`. Only `check_rational` accepts an optional top-level `candidateDenominator` (integer 1–1000000, default 1). It substitutes `x/candidateDenominator` exactly. Use integers, not decimals; a zero candidate denominator is invalid input. By default, success returns JSON with `operation`, `result` and `scope`. The last column shows only `result`.

| Example request | Meaning | Result |
| --- | --- | --- |
| `{"operation":"mod_pow","values":[2,10,17]}` | `[base, exponent, modulus]`, exponent ≥ 0, modulus > 0 | `"4"` |
| `{"operation":"choose","values":[5,2]}` | `[n,k]`, 0 ≤ k ≤ n ≤ 1000 | `"10"` |
| `{"operation":"integer_search","values":[-3,3,0,1,0,-4]}` | `[lo,hi,relation,...P]`, here x² − 4 = 0 | `{"count":2,"values":[-2,2]}` |
| `{"operation":"check_candidate","values":[-2,-2,2,1,0]}` | `[x,x,relation,...P]`, here x ≥ 0 | `false` |
| `{"operation":"check_rational","values":[1,3,1,0,-1,1,-1]}` | `[x,numeratorCoefficientCount,...N,...D]`, here (x² − 1)/(x − 1) = 0 | `"undefined"` |
| `{"operation":"check_rational","values":[1,2,2,-1,1,1],"candidateDenominator":2}` | (2x − 1)/(x + 1) = 0 at x = 1/2 | `"satisfied"` |

Give 1–13 coefficients per polynomial, highest degree first, including zeros for missing powers. Relations compare P(x) with zero: `0` =, `1` ≤, `2` ≥, `3` ≠, `4` <, `5` >. Search covers 1–10001 integers inclusive; more than 128 hits is an error, not a partial answer. Narrow the interval and retry. `check_rational` checks the **original** denominator first: zero gives `"undefined"`; otherwise the residual is `"satisfied"` or `"violated"`. Independently check other original constraints and justify completeness outside any searched interval. These results are not proof verification.

### Workers and recovery

Lean checks, verification, builds and Comparator share one serial worker; grep, Lean search, compute and doctor share another. Each accepts 16 outstanding requests and retires after 60 seconds idle. Identical concurrent grep, Lean search or compute requests can share work; this is not proof reuse or an independent second check. Workers retain index data, not source or check results, and restart on relevant index changes or after a crash. A failed job is not replayed. Retry a full queue later; after a search timeout narrow the path or use `literal:true`. A failed verifier worker reports `unverified`.

### Strict proof verification

**Trusted Lean only.** Elaboration can execute arbitrary code. Never run untrusted or generated Lean on the host, in ordinary workers or in ordinary Docker. Require an isolated evaluator or report verification blocked.

`math_lean_check` only compiles: a PASS can contain `sorry`. `math_lean_verify` takes exactly one of `code`/`file`, a fully qualified `theorem`, and an independently trusted proposition (`expectedType`) elaborated after all imports but before the submission body. `imports: []` omits the default `Mathlib`, not the checker's `Lean` import or source imports. Supported headers are limited to plain initial `import Module.Name` lines, ordinary leading comments and blank lines. `allowedAxioms` defaults to `["propext", "Quot.sound", "Classical.choice"]`; `[]` allows none. `docker` defaults to false and `timeoutMs` to 60000 (1000–120000).

```json
{ "code": "theorem answer : True := True.intro", "theorem": "answer", "expectedType": "True" }
```

The JSON string receipt is versioned `math-lean-verify/v1`. The submission must declare the named theorem; an imported target alone does not qualify. Verification requires successful compilation, a compatible target type, a recognized axiom report for the checked declaration and no unauthorized axiom or `sorryAx`. Execution/compilation/target/proof statuses are separate; missing tools and timeouts never verify. Informal correspondence is not assessed. `ComparatorChallenges/*.lean` can intentionally contain `sorry` statements: use `math_comparator` to validate their solutions, not this placeholder as a user proof. See [the contract](../../../docs/verification-contract.md) for receipt fields, trust assumptions and parsing limits.

## PDF cache and excerpt index

PDF searches default to recommended case-insensitive literal matching (`literal:true`), without a child process. With `literal:false`, regex matching runs in a child process terminated after 1000 ms by default; `MATH_TOOLKIT_REGEX_TIMEOUT_MS` overrides this deadline (clamped to 100–10000 ms). Timeouts/errors return no partial matches; use literal mode or simplify the pattern.

Complete PDF extractions are cached under `~/.cache/opencode-math-copilot/pdf`. Requests with `quote` bypass this cache. Set `MATH_TOOLKIT_PDF_CACHE` to override the directory, or `MATH_TOOLKIT_DISABLE_PDF_CACHE=1` to bypass reads and writes. Keys include absolute PDF path, size, modification time, requested pages, character limit and extraction-format version. Invalid/unavailable cache files fall back to extraction; errors and truncated/capped output are never cached. Before writing, oldest entries are pruned to keep at most 500 JSON files / 200 MB.

Build the optional gzip excerpt index from the repo root (requires the corpus and the existing `unpdf` dependency):

```powershell
node .opencode/plugins/math-toolkit/scripts/build-pdf-index.mjs
# Quick sample, separate output, machine-readable report:
node .opencode/plugins/math-toolkit/scripts/build-pdf-index.mjs --pages 1-2 --limit 2 --out pdf-sample.json.gz --json
```

The default output is `data/pdf-index.json.gz` under the plugin directory. The builder prefers released preprint PDFs, then includes other PDFs outside `.lake/`, `node_modules/` and `.git/`, skipping duplicates and unreadable files. `--pages` defaults to `1-2` and accepts at most 5 distinct positive pages; extraction is bounded to 20000 characters per document. `--limit` caps attempted PDFs; `--math-root` can select a fixture/corpus directory. Progress and skipped-file counts are reported. Reload the plugin after rebuilding an already-loaded excerpt index.

Use `math_pdf_index_search` with `{ "query": "Riemann hypothesis", "limit": 10 }` (`literal: false` enables regex). It searches only prebuilt first-N/selected-page excerpts, **not a full-text corpus**, and performs no OCR. Missing matches do not establish absence from the corpus; use `math_pdf_search` for deeper page lookup. Use `math_doctor` with `{}` to inspect index presence/count/age and cache health without running Lean or building Docker images.

## Docker Lean execution

`math_lean_check`, `math_lean_verify`, `math_lean_build`, and `math_comparator` accept `docker: true` to run inside Linux Docker rather than the host toolchain. The default is `false` (native behavior is unchanged). Start Docker Desktop with Linux containers on Windows, or Docker Engine on Linux. Build the images and initialize the persistent Lean volume using `docker/README.md`; the volume must contain `/work/math`, its pinned toolchain dependencies, and the Mathlib cache.

Example tool arguments:

```json
{ "docker": true, "code": "example : 1 = 1 := rfl" }
{ "docker": true, "target": "OAI.Analysis.AffineBernstein.ABPCriticalDensity" }
{ "docker": true, "challenge": "ComparatorChallenges/QuasiRiemannHypothesis.json" }
```

Configure the OpenCode process environment to override these defaults:

| Environment variable | Default |
| --- | --- |
| `MATH_TOOLKIT_LEAN_IMAGE` | `opencode-math-lean` |
| `MATH_TOOLKIT_LEAN_VOLUME` | `opencode-math-lean` |
| `MATH_TOOLKIT_COMPARATOR_IMAGE` | `opencode-math-comparator` |
| `MATH_TOOLKIT_COMPARATOR_VOLUME` | `opencode-comparator-tools` |

Docker check/verify first run a nonroot readiness probe against the existing read-only dependency volume. The probe counts toward `timeoutMs`; cleanup may add time. If blocked, fix the reported image, volume or cache issue and retry explicitly. There is no automatic fallback. Checks mount a temporary source directory read-only at `/check`. With `file`, the tool copies the host file under `math/lean` to `/check/Check.lean`; project-relative imports may not resolve.

Builds use the clone in the volume, not host source edits. Comparator validates the challenge path against the host clone, then runs that relative challenge path in the volume's clone; keep the clones aligned. Its tools volume is created if needed and retained at `/opt`. The image pins Comparator v4.34.0 built with the corpus Lean 4.34.1 toolchain. Comparator defaults to `1800000` ms in Docker and `600000` ms natively; explicit `timeoutMs` is respected. The first run builds the solution-module dependency closure and can exceed even this timeout; later runs reuse the volume cache. On execution error/timeout only that invocation's uniquely named container is removed. A failed export is not verification.

`math_doctor` inspects Docker resources without starting a checker. By default `npm test` uses fixtures for Lean/Comparator and skips live Docker checks. Set `MATH_TOOLKIT_TEST_DOCKER=1` only for an authorized live run: checker readiness must pass before snippet/file checks, verifier tests and a focused **writable** build. A skipped or blocked run is not verification.

## Refresh the index

`math_reindex` rebuilds only the manuscript index. Alternatively run the relevant builder from the source repo:

```powershell
npm run index       # manuscripts
npm run index:lean  # declaration fallback when rg is unavailable
npm run index:pdf   # PDF excerpts
```

Reload OpenCode after external rebuilds. A successful `math_reindex` clears the session’s manuscript index and bounded search cache; the index reloads on next use. Check counts with `math_status` and freshness hints with `math_doctor`.

## Example session

For bounded corpus-wide PDF lookup, use `math_pdf_corpus_search` with `{ "query": "Riemann hypothesis", "candidates": 5, "pages": "1-2", "limit": 10 }`. Only `query` is required; matching is case-insensitive and literal by default (`literal: false` enables regex).

1. Ask: “Use `math_search` to find manuscripts about concentration inequalities.”
2. Choose a returned manuscript identifier and ask: “Use `math_manuscript` to read its outline, then only the section containing the relevant theorem.”
3. If the TeX source is missing, ask: “Use `math_pdf_text` on this preprint directory, pages 1–3.”
4. Ask: “Use `math_lean_search` for `linearizedMA_critical_density`, then `math_lean_check` this snippet.”

   ```lean
   import Mathlib
   example (n : Nat) : n + 0 = n := by simp
   ```

Report the actual check result, or the missing-toolchain error. This snippet checks only its stated identity, not the manuscript's theorem.

For symbolic work, use `math_compute` (for example `simplify sin(x)^2+cos(x)^2` or `det [[1,2],[3,4]]`). It is not a general Python executor.

## Limitations

- The plugin provides retrieval and tool execution, not inference or an automatic proof guarantee.
- `math_pdf_corpus_search` is not a full-text index: only the top indexed candidates are inspected, with at most 5 distinct pages and 5000 extraction characters each (50000 total). Pages default to `1-2`; missing/unreadable PDFs are reported and skipped, and no OCR is performed. Unselected manuscripts/pages or truncated text may contain additional matches.
- `CONTENTS.md` and `lean/formalization.yaml` are catalogues, not certification. Not all claims are verified.
- Consult `history.md` for revisions and withdrawals when a result looks suspicious. Cite corpus paths relative to `math/`.
- Lean/Comparator checks require external tools and dependencies. The single `OAI` Lake package is pinned to `leanprover/lean4:v4.34.1`; full builds are huge, so prefer focused targets.
- Windows long-path support is required for this archive; keep Git `core.longpaths=true` enabled and quote paths.
- Corpus file reads are restricted to the resolved corpus root. The plugin also loads its own code and generated index, and verification invokes external tools.

## File layout

Paths below are relative to the workspace root:

```text
.opencode/plugins/
  math-toolkit.js                  # Project-local plugin entry (V2 default export)
  math-toolkit/
    main.js                       # Plugin.define + ctx.tool.transform registration
    lib/                          # Tool and corpus helpers
    scripts/build-index.mjs        # Index builder
    scripts/build-pdf-index.mjs    # Bounded PDF excerpt index builder
    scripts/install-global.mjs     # Guarded global install/refresh
    data/math-index.json           # Generated manuscript index
    data/pdf-index.json.gz         # Optional generated PDF excerpts (no OCR)
    README.md
.opencode/skills/math-workflow/SKILL.md
.opencode/commands/math.md
```
