import assert from "node:assert/strict";
import test from "node:test";
import { compoundSolve } from "../lib/compound-solve.js";
import { compute } from "../lib/compute.js";
import { construct } from "../lib/construct.js";
import { verify } from "../lib/verification.js";

const run = args => compute({}, args);
const chain = { steps: ["x^2=x", "x=1"], range: [-2, 2] };
const search = { variables: ["x"], ranges: [[-20, 20]], constraints: ["1/x>0"], assumptions: ["x>=-10"] };
const choose = { operation: "choose", values: [6, 2] };
const examples = {
  analyze: { expression: "x/x", assumptions: ["x>0"] },
  certify: { expression: "(x^2-1)/(x-1)=x+1" },
  audit: chain, repair: chain, grid: search,
  applicability: { guide: "am-gm", points: [[1, 2]] },
  batch: { items: [choose, choose] },
};

function read(operation, input, report) {
  const raw = run({ operation, ...input, ...(report && { report }) });
  assert.ok(raw.length < 74000);
  const output = JSON.parse(raw);
  assert.equal(output.operation, operation);
  assert.ok(output.evidence.kind && output.evidence.scope && output.result);
  if (report === "bundle") {
    assert.deepEqual(Object.keys(output.bundle), ["constraints", "established", "unresolved", "next"]);
    assert.ok(output.bundle.next.length);
  } else assert.ok(!Object.hasOwn(output, "bundle"));
  return output;
}

function restoreInputs(result, original) {
  const { evidence, claim, variables, assumptions, exclusions } = result;
  assert.equal(variables.length, 1);
  const inputs = { expression: claim, variable: variables[0], assumptions, exclusions };
  for (const [key, value] of Object.entries(inputs)) {
    assert.ok(!Object.hasOwn(evidence, key), `duplicate ${key}`);
    assert.deepEqual(value, original[key], key);
    assert.deepEqual(Buffer.from(JSON.stringify(value)), Buffer.from(JSON.stringify(original[key])), key);
  }
  return { ...inputs, ...evidence };
}

test("resolve shares only replayed metadata, preserving every radical reduction and ordinary comparison", () => {
  const assumptions = ["x >= -3", "x!=11"];
  for (const claim of ["sqrt(x+13)+sqrt(x+6)=7", "sqrt(x+21)-sqrt(x+5)=2"]) {
    const problem = { variables: ["x"], domain: "real", quantifier: "solve", claim, assumptions };
    const raw = compoundSolve({ problem });
    const full = read("resolve", { problem }).result;
    assert.equal(full.problemId, raw.problemId);
    const restored = restoreInputs(full, raw);
    assert.equal(restored.expression, claim);
    assert.deepEqual(restored.exclusions, raw.exclusions);
    assert.deepEqual(restored.assumptions, assumptions);
    for (const mode of ["evidence", "compact", "bundle", "brief"]) {
      const { result } = read("resolve", { problem, problemId: full.problemId }, mode);
      const { reductionDefaults, reductions, problemIdRef, derivation } = restoreInputs(result, raw);
      assert.equal(result.solution, full.solution);
      assert.equal(problemIdRef, mode === "brief" ? undefined : "result.problemId");
      assert.ok(!("problemId" in result.evidence));
      assert.deepEqual(reductionDefaults, { assumptions });
      assert.ok(reductions.every(row => !("assumptions" in row)));
      assert.deepEqual(reductions.map(row => ({ ...reductionDefaults, ...row })), raw.reductions);
      if (mode === "brief") assert.equal(derivation, undefined);
      else assert.ok(derivation.every(row => row.checked && row.rule && row.reason));
    }
  }
  const expression = "7*x-13=15";
  const target = read("resolve", { expression }).result;
  const steps = [expression, "7*x=27", "x=9"];
  const submitted = read("resolve", { expression, steps }).result;
  const { problemIdRef, ...rest } = restoreInputs(submitted, target.evidence);
  assert.equal(problemIdRef, "result.problemId");
  assert.ok(!("problemId" in rest));
  assert.equal(submitted.problemId, target.problemId);
  assert.deepEqual({ ...rest, problemId: submitted.problemId }, target.evidence);
  const limited = read("resolve", { expression, steps, budget: 1 }).result;
  assert.deepEqual(limited.evidence, limited.chain);
});

test("ordinary chains share checked numerator copies only at 32 net UTF-8 bytes per row", () => {
  const polynomialRef = "result.evidence.derivation[0].numerator";
  const bytes = value => Buffer.byteLength(JSON.stringify(value));
  for (const [expression, savings] of [
    ["5*10^19*(x-1)*(x-2)>=0", 32],
    ["4*10^19*(x-1)*(x-2)>=0", 31],
    ["10^30*(x-1)*(x-2)/(x-1)>=0", 63],
    ["(x-1)*(x-2)>=0", -29],
  ]) {
    const raw = read("resolve", { expression }).result.evidence;
    assert.equal(raw.status, "solved");
    // Resolve already shortens reasons, but must preserve the solver's exact data.
    const data = ({ reason, ...step }) => step;
    assert.deepEqual(raw.derivation.map(data), construct({ expression }).derivation.map(data));
    const polynomial = raw.derivation[0].numerator;
    assert.equal(bytes({ polynomial }) - bytes({ polynomialRef }), savings);
    assert.equal(raw.derivation.filter(row => row.polynomial === polynomial).length, 2);
    const input = { expression, steps: [expression, "x>=2"] };
    const full = read("resolve", input).result;
    for (const mode of [undefined, "evidence", "compact", "bundle", "brief"]) {
      const result = mode ? read("resolve", input, mode).result : full;
      assert.equal(result.claim, expression);
      assert.equal(result.solution, full.solution);
      assert.deepEqual(result.exclusions, raw.exclusions);
      const trace = restoreInputs(result, raw);
      if (mode === "brief") {
        assert.equal(result.evidence.derivation, undefined);
        continue;
      }
      const { problemIdRef, derivation, ...rest } = trace;
      assert.equal(problemIdRef, "result.problemId");
      assert.ok(!("problemId" in rest));
      assert.deepEqual(derivation[0], raw.derivation[0]);
      const restored = derivation.map((row, i) => {
        if (savings < 32 || raw.derivation[i].polynomial !== polynomial) return row;
        const { polynomialRef: ref, ...step } = row;
        assert.equal(ref, polynomialRef);
        assert.ok(!("polynomial" in row));
        return { ...step, polynomial: derivation[0].numerator };
      });
      assert.deepEqual({ ...rest, problemId: result.problemId, derivation: restored }, raw);
    }
  }
});

test("short radical traces preserve a cancelled hole, reflected pole and both crossing anchors", () => {
  for (const claim of [
    "sqrt((x^2-5*x)/(x-5))+sqrt(x+3)+sqrt(x+8)+sqrt(x+15)<=10",
    "sqrt(-x)+sqrt(-x)+sqrt(-x)+sqrt(-x)<=(-20*x-32)/(-3*x-6)",
  ]) {
    const problem = { variables: ["x"], domain: "real", quantifier: "solve", claim, assumptions: ["x!=7"] };
    const raw = compoundSolve({ problem });
    const full = read("resolve", { problem }).result;
    const brief = read("resolve", { problem }, "brief").result;
    assert.equal(full.solution, brief.solution);
    assert.equal(brief.evidence.derivation, undefined);
    assert.deepEqual(full.exclusions, raw.exclusions);
    assert.deepEqual(restoreInputs(full, raw).exclusions, raw.exclusions);
    assert.deepEqual(restoreInputs(brief, raw).exclusions, raw.exclusions);
    assert.deepEqual(brief.exclusions, raw.exclusions);
    assert.deepEqual(full.evidence.roots, raw.roots);
    const [domain] = full.evidence.derivation;
    const prefix = `Keep all assumptions and original guards: ${raw.exclusions.join("; ")}. `;
    assert.ok(domain.checked && raw.derivation[0].reason.startsWith(prefix));
    assert.equal(domain.reason, "Keep all assumptions and original guards: see exclusions. " + raw.derivation[0].reason.slice(prefix.length));
    const proof = full.evidence.derivation.find(s => s.rule === "sqrt_four_sum");
    const original = raw.derivation.find(s => s.rule === proof.rule);
    assert.ok(proof.checked && proof.reason.length < original.reason.length);
    assert.equal(proof.result, original.result);
    assert.ok(proof.reason.endsWith(original.reason.slice(original.reason.indexOf("where defined"))));
    assert.ok(full.solution.includes(proof.result));
    if (claim.includes("x-5")) {
      assert.equal(full.evidence.roots.find(r => r.point?.[0] === "5").claim, null);
      assert.ok(full.solution.includes("(x - 5) != 0"));
      assert.match(proof.reason, /Cancel signed factors only off original holes.*x>=0.*W' numerator 0/);
    } else {
      assert.match(proof.reason, /\(-x\)>=0.*W' numerator -24.*pole 2.*At \(-x\)=1.*At \(-x\)=4/);
    }
  }
});

test("all operations default to full evidence, validate top-level fields and refuse benchmark use", () => {
  for (const [operation, input] of Object.entries(examples)) {
    const args = { operation, ...input };
    assert.deepEqual(read(operation, input), read(operation, input, "evidence"));
    for (const report of ["compact", "bundle"]) read(operation, input, report);
    for (const extra of [{ claim: "proved" }, { report: "other" }, { verification: {} }, { samples: [[1, 2]] }]) {
      assert.match(run({ ...args, ...extra }), /^Reasoning error:/);
    }
    assert.match(run({ operation }), /^Reasoning error:/);
    assert.match(compute({}, args, { benchmark: true }), /^Reasoning error:.*benchmark/);
    assert.match(compute({}, { ...args, report: "bundle" }, { benchmark: true }), /^Reasoning error:.*benchmark/);
  }
  assert.match(run({ operation: "audit", ...chain, replacements: [] }), /Unexpected field replacements/);
  assert.match(run({ operation: "audit", ...chain, points: [[1, 2]] }), /range and points/);
  assert.match(run({ operation: "audit", ...chain, samples: [1] }), /Unexpected field samples/);
  assert.match(run({ operation: "analyze", expression: "x", timeoutMs: 1000 }), /Unexpected field timeoutMs/);
  assert.match(run({ operation: "analyze", expression: "x+" }), /^Reasoning error:/);
  assert.match(run({ operation: "certify", expression: "x=x", assumptions: [] }), /Unexpected field assumptions/);
  assert.match(run({ operation: "batch", items: [choose], timeoutMs: 1 }), /^Reasoning error:.*timeoutMs/);
  assert.match(run(Object.defineProperty({ operation: "analyze", expression: "x" }, "extra", { value: true })),
    /^Reasoning error:/);
});

test("legacy operations retain their report rules, error precedence and candidate dispositions", () => {
  for (const key of ["domain", "assumptions", "squares", "substitutions", "steps", "direction", "range",
    "points", "replacements", "variables", "constraints", "ranges", "tuples", "goal", "symmetry", "guide",
    "weights", "other", "interval", "items", "problem", "problemId", "compare", "exact", "split",
    "branches", "application", "budget", "nodes", "conclusion", "check"]) {
    assert.match(run({ operation: "simplify", expression: "x", [key]: [] }), /^SymPy error:.*not allowed/);
    assert.match(run({ ...choose, [key]: [] }), /^Discrete error:/);
    assert.match(run({ operation: "verify", verification: {}, [key]: [] }), /^Verification error:/);
  }
  assert.match(run({ operation: "solve", candidateDenominator: 2, points: [] }), /^SymPy error: candidateDenominator/);
  assert.match(run({ operation: "solve", verification: {}, domain: "real" }), /^SymPy error: verification/);
  assert.match(run({ operation: "check_samples", samples: [1], expression: "x", exact: true }), /^SymPy error: exact/);
  for (const operation of ["verify", "solve", "choose"]) {
    assert.equal(run({ operation, report: "bundle" }), "Report error: report must be evidence or compact.");
  }
  for (const [status, candidates] of [["partially_correct", [[0, 1], [1, 1]]], ["rejected", [[1, 1]]]]) {
    const verification = { mode: "candidates", constraints: [{ numerator: [1, 0], relation: "=" }], candidates };
    const args = { operation: "verify", verification };
    assert.equal(run(args), JSON.stringify(verify(verification)));
    assert.equal(JSON.parse(run({ ...args, report: "compact" })).result.status, status);
  }
});

test("interpretation and certification remain distinct and preserve original restrictions", () => {
  const analysis = read("analyze", examples.analyze, "bundle");
  assert.equal(analysis.bundle.established.status, "interpreted");
  assert.equal(analysis.bundle.constraints.exclusionCount, 1);
  assert.equal(analysis.result.assumptions.length, 1);
  assert.match(analysis.evidence.scope, /no solving/);
  const certificate = read("certify", examples.certify, "bundle");
  assert.equal(certificate.evidence.kind, "exact_certificate");
  assert.equal(certificate.bundle.established.status, "certified");
  assert.equal(certificate.bundle.constraints.exclusionCount, 1);
  assert.ok(!JSON.stringify(certificate.bundle).includes(examples.certify.expression));
  assert.deepEqual(certificate.result.certificate, read("certify", examples.certify).result.certificate);
  for (const [expression, status] of [["x=x+1", "not_certified"], ["x+", "unsupported"]]) {
    const output = read("certify", { expression }, "bundle");
    assert.equal(output.bundle.established.status, status);
    assert.match(output.bundle.unresolved.join(" "), /not a disproof/);
    assert.ok(output.result.reason);
  }
});

test("audit accepts rational points, keeps the failing transition and distinguishes finite from exact", () => {
  const points = [[1, 2], [1, 1], [2, 1], [3, 1], [4, 1], [0, 2]];
  const audit = read("audit", { steps: chain.steps, points, assumptions: ["x>=0"] }, "bundle");
  assert.equal(audit.evidence.kind, "samples");
  assert.equal(audit.evidence.omitted.samples, 2);
  assert.equal(audit.bundle.established.status, "refuted");
  assert.deepEqual(audit.bundle.established.firstFailure, { from: 1, to: 2 });
  assert.deepEqual(audit.bundle.established.witness.point, [0, 1]);
  assert.deepEqual(audit.result.assumptions, ["x>=0"]);
  const hole = read("audit", { steps: ["x/x=0", "0*x=1"], range: [0, 1] }, "bundle");
  assert.equal(hole.bundle.established.status, "domain_changed");
  assert.deepEqual(hole.bundle.established.witnessStep, { from: 1, to: 2 });
  assert.deepEqual(hole.bundle.established.witness.point, [0, 1]);
  for (const [params, status] of [
    [{ steps: chain.steps, points: [[1, 2]] }, "sampled_agreement"],
    [{ ...chain, range: [1, 4] }, "bounded_agreement"],
    [{ steps: ["2*x=2", "x=1"] }, "exact_equivalence"],
    [{ steps: ["x=x", "x+"] }, "unsupported"],
  ]) {
    const output = read("audit", params, "bundle");
    assert.equal(output.bundle.established.status, status);
    assert.equal(output.evidence.kind === "exact_equivalence", status === "exact_equivalence");
  }
});

test("repair preserves rechecks, bounded corrections and unresolved attempts", () => {
  const output = read("repair", chain, "bundle");
  assert.equal(output.bundle.established.status, "bounded_solution_set");
  assert.equal(output.bundle.established.originalStatus, "refuted");
  assert.equal(output.result.correction.rechecked, true);
  assert.deepEqual(output.result.correction.solutions, [0, 1]);
  assert.ok(output.bundle.unresolved.length);
  const failed = read("repair", { steps: chain.steps, points: [[0, 1]], replacements: [["x^2=x", "x=2"]] }, "bundle");
  assert.equal(failed.bundle.established.status, "unresolved");
  assert.equal(failed.result.attempts[0].status, "refuted");
  assert.ok(failed.bundle.unresolved.length);
});

test("grid previews retain counts, assumptions, witnesses, exclusions and undefined points", () => {
  const output = read("grid", search, "bundle");
  assert.deepEqual(output.result.constraints, search.constraints);
  assert.equal(output.evidence.kind, "bounded_exhaustive");
  assert.equal(output.bundle.established.status, "partial_domain");
  assert.equal(output.bundle.constraints.excludedCount, 10);
  assert.equal(output.bundle.established.undefinedCount, 1);
  assert.deepEqual(output.bundle.established.witness, output.result.witnesses[0]);
  const compact = read("grid", search, "compact");
  assert.deepEqual(compact.result.assumptions, search.assumptions);
  assert.deepEqual(compact.evidence.omitted, { solutions: 19, witnesses: 9 });
  assert.equal(compact.result.solutions.length, 1);
  assert.equal(compact.result.undefinedPoints.length, 1);
  const sampled = read("grid", { variables: ["x"], constraints: ["x>0"], goal: "counterexample",
    tuples: [[[1, 2]]] }, "bundle");
  assert.equal(sampled.evidence.kind, "samples");
  assert.equal(sampled.bundle.established.status, "none_in_samples");
});

test("hypotheses and mixed batch errors are not promoted into conclusions", () => {
  for (const [points, status] of [[null, "unknown"], [[[-1, 1]], "violated"], [[[1, 1]], "applicable"]]) {
    const { bundle } = read("applicability", { guide: "am-gm", ...(points && { points }) }, "bundle");
    assert.equal(bundle.established.status, status);
    assert.equal(bundle.unresolved.length === 0, status === "applicable");
  }
  const nested = { operation: "batch", items: [choose] };
  const output = read("batch", { items: [choose, choose, nested], timeoutMs: 1000 }, "bundle");
  assert.equal(output.bundle.established.status, "mixed");
  assert.equal(output.result.results[0].result, "15");
  assert.equal(output.result.results[1].duplicateOf, 0);
  assert.equal(output.evidence.omitted.duplicateResults, 1);
  assert.match(output.result.results[2].error, /unsupported/);
  assert.equal(output.result.workerCalls, 0);
});

test("verbose bundles reduce total characters without hiding failed or qualified checks", t => {
  let fullSize = 0, bundleSize = 0;
  function compare(operation, input) {
    const full = read(operation, input, "evidence");
    const selected = read(operation, input, "bundle");
    const before = JSON.stringify(full).length, after = JSON.stringify(selected).length;
    fullSize += before;
    bundleSize += after;
    t.diagnostic(`${operation}: ${before} -> ${after} characters`);
    assert.ok(after < before, `${operation}: ${after} >= ${before}`);
    assert.equal(selected.result.status, full.result.status);
    assert.equal(selected.evidence.kind, full.evidence.kind);
    assert.equal(selected.evidence.scope, full.evidence.scope);
    assert.ok(!Object.hasOwn(selected.result, "scope"));
    assert.match(selected.bundle.next.join(" "), /report: "evidence"/);
    return [full.result, selected];
  }

  const [analysis, preview] = compare("analyze", {
    expression: "(x+y+z+1)^6/(x+y+z+2)^5", assumptions: ["x>0"],
  });
  for (const key of ["numerator", "denominator"]) {
    assert.deepEqual(preview.result[key], analysis[key].slice(0, 3));
    assert.equal(preview.evidence.omitted[key], analysis[key].length - 3);
  }
  assert.match(preview.result.interpretation, /previews/);
  assert.deepEqual(preview.result.exclusions, analysis.exclusions);
  assert.deepEqual(preview.result.assumptions, analysis.assumptions);

  const audit = {
    steps: ["x=1", "2*x=2", "3*x=3", "x^3=1", "x=1", "x/x=1", "x=1", "x^2=1", "2*x^2=2", "x^2=1"],
    direction: "implies", range: [-3, 3], assumptions: ["x>=-2"],
  };
  const replacements = [
    ["x=1", "2*x=2", "3*x=3", "x=4", "3*x=12", "4*x=16", "x=4"],
    ["x=1", "5*x=5", "6*x=6", "8*x=8", "10*x=10", "11*x=11", "x=1"],
  ];
  for (const operation of ["audit", "repair"]) {
    const [full, selected] = compare(operation, operation === "audit" ? audit : { ...audit, replacements });
    const { result, bundle, evidence } = selected;
    assert.equal(bundle.constraints.goal, audit.steps[0]);
    assert.equal(bundle.constraints.lastStep, audit.steps.at(-1));
    assert.deepEqual(result.assumptions, audit.assumptions);
    assert.deepEqual(result.unresolved, full.unresolved);
    assert.equal(result.attempts?.length, full.attempts?.length);
    const scans = r => [r.original ?? r, ...(r.attempts ?? [])];
    let omitted = 0;
    for (const [i, original] of scans(full).entries()) {
      const scan = scans(result)[i];
      assert.ok(!Object.hasOwn(scan, "scope"));
      assert.equal(scan.status, original.status);
      assert.deepEqual(scan.firstFailure, original.firstFailure);
      assert.equal(scan.transitionCount, original.transitions.length);
      for (const link of original.transitions) {
        const retained = scan.transitions.find(t => t.from === link.from);
        if (retained) assert.deepEqual(retained, link);
        else {
          assert.ok(["exact_equivalence", "bounded_agreement"].includes(link.status));
          assert.deepEqual(link.examples, []);
          assert.equal(link.gainedCount + link.lostCount + link.domainChangeCount + link.undefinedCount, 0);
          assert.ok(scan.omittedFromByStatus[link.status].includes(link.from));
          omitted++;
        }
      }
    }
    assert.equal(evidence.omitted.transitions, omitted);
    const original = result.original ?? result;
    assert.equal(original.status, "refuted");
    assert.ok(original.transitions.some(t => t.status === "domain_changed"));
    assert.ok(original.transitions.some(t => t.status === "bounded_agreement" && t.gainedCount));
  }

  const [hypotheses, check] = compare("applicability", {
    guide: "jensen", interval: [[0, 1], [1, 1]], expression: "x^2",
    points: Array.from({ length: 32 }, (_, i) => [i, 30]), weights: Array(32).fill([1, 32]),
  });
  assert.equal(check.bundle.established.status, "violated");
  assert.equal(check.evidence.omitted["inputs.points"], 29);
  assert.equal(check.evidence.omitted["inputs.weights"], 29);
  assert.deepEqual(check.bundle.next.slice(0, hypotheses.nextChecks.length), hypotheses.nextChecks);
  assert.deepEqual(check.result.requirements, hypotheses.requirements.map(row =>
    row.status === "satisfied" ? { requirement: row.requirement, status: row.status } : row));
  t.diagnostic(`aggregate: ${fullSize} -> ${bundleSize} characters`);
});

test("unsupported chains never echo unparsed goals or assumptions into bundles", () => {
  const { result, bundle, evidence } = read("audit", {
    steps: ["not a comparison", "x=1"], assumptions: ["x>0", "not a condition"],
  }, "bundle");
  assert.equal(result.status, "unsupported");
  assert.equal(evidence.omitted.unvalidatedAssumptions, 1);
  assert.deepEqual(result.assumptions, ["x>0"]);
  assert.ok(!Object.hasOwn(bundle.constraints, "goal"));
  assert.ok(bundle.unresolved.length);
});

test("oversized exclusion reports return a clear error instead of a clipped JSON document", () => {
  const assumptions = Array.from({ length: 8 }, (_, i) =>
    "1/(".repeat(24) + "x+" + ("1".repeat(25) + "+").repeat(14) + i + ")".repeat(24) + ">0");
  for (const report of ["evidence", "bundle", "compact"]) {
    assert.match(run({ operation: "analyze", expression: "x", assumptions, report }), /^Reasoning error: Result too large/);
  }
});
