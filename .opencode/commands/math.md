---
description: Solve or verify a math problem with the bundled corpus and Lean tools
agent: build
---

Load and use the `math-workflow` skill for this request:

$ARGUMENTS

Restate the problem, original domain and constraints, assumptions, and requested kind of answer before transformations. Keep the user's goal fixed.
Route this turn using only available tools, respecting exclusions. For standalone problems, derive and check directly. For solution checks, test the original constraints and edge cases; a valid counterexample refutes a universal claim, samples cannot prove it. Use computation only when it materially tests a step. On disagreement, inspect, revise and recheck once.
For required retrieval, follow a supplied locator or use `math_search`, then `math_manuscript` for just the relevant section. Use scoped `math_grep` or selected PDF pages as needed. Stop once the requested evidence is decisive; report gaps rather than repeatedly searching or retrying unavailable tools.
For a proof, give a lemma plan before algebra and distinguish corpus results from new derivation.
For formal work, never run untrusted or generated Lean in Desktop, ordinary workers or Docker; require a trusted isolated evaluator or report blocked. For a trusted submitted solution use `math_lean_verify` with an independently trusted name, `expectedType`, imports and axiom policy. Require the actual matching `math-lean-verify/v1` receipt with `proof.status: "verified"`; compilation, corpus membership and unrelated checks do not verify the target or informal claim. Check/verify `timeoutMs`: 1000-120000 ms, default 60000, including the Docker probe; cleanup may add time. Build only on explicit request. Report matching Comparator challenge results separately.
Check quantifiers and hypotheses. Report missing prerequisites, timeouts and failed checks honestly.
End with **Statement**, **Proof / derivation**, **Verification** (including open gaps), and **Sources** (paths relative to `math/`).
For a citation review, use **Sources** to pair the exact locator and a short visible quote with a verdict: **Supported** or **Not established**. Say whether the decisive hypothesis holds. This checks what the source supports, not whether the mathematics is correct; no Lean run is needed.
