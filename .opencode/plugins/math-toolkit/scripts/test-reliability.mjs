import assert from "node:assert/strict";
import test from "node:test";
import { compute } from "../lib/compute.js";

const problem = {
  variables: ["t"], domain: "real", quantifier: "solve", claim: "t^2=t",
  assumptions: ["t>=0"], obligations: ["Justify endpoints"],
};
const steps = ["t^2 = t", "t=1"];
const read = (operation, input, report = "bundle") => {
  const text = compute({}, { operation, ...input, report });
  assert.ok(text.length < 74000 && text.startsWith("{"), text.slice(0, 240));
  const output = JSON.parse(text);
  assert.equal(output.operation, operation);
  assert.ok(output.evidence.scope && output.evidence.kind);
  if (report === "bundle") {
    assert.deepEqual(Object.keys(output.bundle), ["constraints", "established", "unresolved", "next"]);
    assert.ok(output.bundle.next.length);
    if (output.result.status) assert.equal(output.bundle.established.status, output.result.status);
  } else assert.ok(!output.bundle);
  return output;
};
const reject = (operation, input, message = /^Reasoning error:/) =>
  assert.match(compute({}, { operation, ...input }), message);

test("public reliability operations have strict fields, three reports and no benchmark access", () => {
  const inputs = {
    problem: { problem, compare: { ...problem, domain: "integer" } },
    cases: { problem, split: "t", branches: [{ when: "t>0", steps }] },
    proof: { problem, steps }, strategy: { problem, budget: 1 },
    discover: { expression: "(t-1)^2>=0" },
  };
  for (const [operation, input] of Object.entries(inputs)) {
    const full = read(operation, input, "evidence");
    assert.deepEqual(JSON.parse(compute({}, { operation, ...input })), full);
    assert.ok(full.result.status);
    for (const report of ["compact", "bundle"]) {
      const output = read(operation, input, report);
      assert.equal(output.result.status, full.result.status);
      assert.equal(output.evidence.scope, full.evidence.scope);
      assert.deepEqual(output.result.certificate, full.result.certificate);
      assert.deepEqual(output.result.obligations, full.result.obligations);
    }
    reject(operation, {});
    reject(operation, { ...input, exact: false }, /Unexpected field exact/);
    reject(operation, { ...input, verification: {} }, /Unexpected field verification/);
    assert.match(compute({}, { operation, ...input }, { benchmark: true }), /^Reasoning error:.*benchmark/);
  }
  assert.deepEqual(read("problem", inputs.problem).bundle.established.changedFields, ["domain"]);
  const cases = read("cases", inputs.cases);
  assert.equal(cases.bundle.established.missedSolutionCount, 1);
  assert.deepEqual(cases.bundle.established.witness.point, ["0", "1"]);
  const proof = read("proof", inputs.proof);
  assert.equal(proof.result.status, "incomplete");
  assert.ok(proof.bundle.unresolved.some(item => item.includes("label:1")));
  const discovery = read("discover", inputs.discover);
  assert.equal(discovery.evidence.kind, "exact_certificate");
  assert.equal(discovery.bundle.established.rechecked, true);
  assert.ok(read("discover", { expression: "x<0" }).bundle.unresolved.length);
});

test("proof and strategy distinguish an exact target from an open application", () => {
  const spec = { ...problem, quantifier: "exists", claim: "t^2=2", obligations: [] };
  const { problemId } = read("problem", { problem: spec }).result;
  const input = { problem: spec, problemId, application: { guide: "am-gm", points: [[1, 1], [2, 1]] } };
  for (const operation of ["proof", "strategy"]) {
    const { bundle } = read(operation, input);
    assert.equal(bundle.established.status, "incomplete");
    assert.equal(bundle.established.targetStatus, "established");
    assert.ok(bundle.established.witness);
    assert.match(bundle.unresolved.join(" "), /application/);
    reject(operation, { ...input, problem: { ...spec, quantifier: "forall" } }, /problemId/);
  }
  reject("cases", input, /Unexpected field application/);
  reject("proof", { ...input, budget: 1 }, /Unexpected field budget/);
  reject("strategy", { ...input, budget: 5 }, /budget/);
});

test("automatic real audit catches a lost 37 and an irrational root missed by probes", () => {
  for (const [chain, rational] of [
    [["(x-37)*(x-1)=0", "x=1"], true],
    [["x^2=2", "0*x=1"], false],
  ]) {
    const input = { steps: chain };
    const exact = read("audit", { ...input, exact: true });
    assert.deepEqual(read("audit", input), exact);
    assert.equal(exact.evidence.coverage, "real_cells");
    assert.equal(exact.evidence.checkedCount, undefined);
    const { established } = exact.bundle;
    assert.equal(established.status, "refuted");
    assert.equal(established.cellCount, exact.result.chart.length);
    assert.deepEqual(established.firstFailure, { from: 1, to: 2 });
    assert.equal(established.witness.kind, "lost");
    const { cell, cellIndex } = established.witness;
    assert.deepEqual(cell, exact.result.chart[cellIndex].cell);
    if (rational) assert.deepEqual(cell.point, ["37", "1"]);
    else {
      assert.equal(cell.point, undefined);
      assert.deepEqual(cell.polynomial, ["1", "0", "-2"]);
    }
    const samples = read("audit", { ...input, exact: false });
    assert.equal(samples.evidence.kind, "samples");
    assert.equal(samples.result.status, "sampled_agreement");
    const repair = read("repair", input);
    assert.deepEqual(repair, read("repair", { ...input, domain: "real", exact: true }));
    assert.equal(repair.evidence.coverage, "real_cells");
    assert.equal(repair.result.status, "exact_solution_set");
    assert.deepEqual(repair.bundle.established.witness, established.witness);
    assert.equal(repair.bundle.established.originalStatus, "refuted");
    const { correction, original } = repair.result;
    assert.deepEqual(original.chart, exact.result.chart);
    assert.equal(correction.rechecked, true);
    assert.equal(correction.mismatches, 0);
    assert.equal(correction.solutionCells.length, 2);
    assert.equal(repair.bundle.established.solutionCellCount, 2);
    assert.ok(repair.bundle.unresolved.length);
    for (const report of ["evidence", "compact"]) {
      const output = read("repair", input, report);
      assert.deepEqual(output.result.correction, correction);
      assert.deepEqual(output.result.original.chart, original.chart);
      assert.deepEqual(output.result.unresolved, repair.result.unresolved);
    }
    const probes = read("repair", { ...input, exact: false });
    assert.equal(probes.result.original.evidence, "rational_probes");
    assert.equal(probes.result.status, "no_failure_found");
    assert.ok(probes.bundle.unresolved.length);
  }
});

test("exact audit preserves directional checks, exclusions and unsupported bounds", () => {
  const chain = ["x=1", "x^2=1", "x^4=1", "x^8=1", "x^16=1"];
  const implication = read("audit", { steps: chain, direction: "implies" });
  assert.equal(implication.evidence.kind, "exact_implication");
  assert.equal(implication.result.transitions.length, 4);
  assert.equal(implication.bundle.established.witness.kind, "gained");
  const hole = read("audit", { steps: ["x/x=0", "0*x=1"] });
  assert.equal(hole.result.status, "domain_changed");
  assert.deepEqual(hole.bundle.established.witness.cell.point, ["0", "1"]);
  const empty = read("audit", { steps: chain, assumptions: ["x^2<0"] });
  assert.equal(empty.result.status, "no_eligible_cells");
  assert.equal(empty.bundle.established.eligibleCellCount, 0);
  assert.ok(empty.bundle.unresolved.length);
  const large = { steps: ["x^25=1", "x=1"] };
  const fallback = read("audit", large);
  assert.equal(fallback.evidence.coverage, "rational_probes");
  assert.match(fallback.result.fallback.reason, /degree/i);
  assert.match(fallback.evidence.scope, /unavailable/i);
  const strict = read("audit", { ...large, exact: true });
  assert.equal(strict.result.status, "unsupported");
  assert.equal(strict.result.samples, undefined);
  assert.equal(read("audit", { steps: ["x=x", "bad"] }).result.fallback, undefined);
  for (const extra of [{ points: [[1, 1]] }, { range: [1, 2] }, { domain: "integer" }, { exact: 1 }]) {
    for (const operation of ["audit", "repair"]) reject(operation, { steps: chain, exact: true, ...extra });
  }
  const repair = read("repair", large);
  assert.equal(repair.evidence.coverage, "rational_probes");
  assert.match(repair.evidence.scope, /unavailable/i);
  assert.match(repair.bundle.unresolved.join(" "), /degree/i);
  const strictRepair = read("repair", { ...large, exact: true });
  assert.equal(strictRepair.result.status, "unsupported");
  assert.equal(strictRepair.evidence.coverage, "real_cells");
  assert.equal(strictRepair.result.correction, undefined);
  assert.equal(read("repair", { steps: chain, exact: false }).result.original.evidence, "rational_probes");
});

test("automatic fallback retains earlier exact issues without moving the probe failure or witness", () => {
  for (const operation of ["audit", "repair"]) {
    for (const [steps, status] of [
      [["x^2=2", "x^2=3", "x^26=1"], "refuted"],
      [["(x^2-2)/(x^2-2)=0", "1=0", "x^26=1"], "domain_changed"],
    ]) {
      const probes = read(operation, { steps, exact: false }).result;
      const finite = probes.original ?? probes;
      const issue = { from: 1, to: 2, status, evidence: "real_cells", checkedTransitions: 1 };
      for (const report of ["evidence", "compact", "bundle"]) {
        const { result, evidence, bundle } = read(operation, { steps }, report);
        const scan = result.original ?? result;
        assert.equal(result.status, probes.status);
        assert.equal(scan.status, "refuted");
        assert.equal(evidence.coverage, "rational_probes");
        assert.match(evidence.scope, /exact real cells.*prefix/i);
        assert.doesNotMatch(evidence.scope, /rational probes only/i);
        assert.deepEqual(scan.firstIssue, issue);
        assert.deepEqual(scan.firstFailure, { from: 2, to: 3 });
        assert.deepEqual(scan.transitions, finite.transitions);
        assert.deepEqual(scan.fallback.probeFirstIssue, finite.firstIssue);
        assert.deepEqual(result.fallback, scan.fallback);
        if (!bundle) continue;
        const { established } = bundle;
        assert.deepEqual(established.firstIssue, issue);
        assert.deepEqual(established.firstFailure, scan.firstFailure);
        assert.deepEqual(established.witnessStep, scan.firstFailure);
        assert.equal(established.witnessEvidence, "rational_probes");
        assert.deepEqual(established.witness.point, finite.firstIssue.point);
        assert.match(bundle.next[0], /prefix/);
      }
    }
  }
});

test("an exact issue survives probe agreement or a different probe verdict on the same step", () => {
  for (const operation of ["audit", "repair"]) {
    const steps = ["x^2=2", "x^2=3", "x^26=2"];
    const { result, evidence, bundle } = read(operation, { steps });
    const scan = result.original ?? result;
    const issue = { from: 1, to: 2, status: "refuted", evidence: "real_cells", checkedTransitions: 1 };
    assert.equal(scan.status, "sampled_agreement");
    if (result.original) assert.equal(result.status, "no_failure_found");
    assert.equal(scan.firstFailure, null);
    assert.deepEqual(scan.firstIssue, issue);
    assert.equal(scan.fallback.probeFirstIssue, undefined);
    assert.match(evidence.scope, /status.*probes.*prefix.*refuted/i);
    assert.deepEqual(bundle.established.firstIssue, issue);
    assert.equal(bundle.established.firstFailure, null);
    assert.equal(bundle.established.witness, undefined);
    assert.equal(bundle.established.witnessStep, undefined);
    assert.doesNotMatch(bundle.unresolved.join(" "), /at the witness/);

    const tie = read(operation, { steps: ["(x^2-2)/x=0", "1=0", "x^26=2"] });
    const mixed = tie.result.original ?? tie.result;
    assert.deepEqual(mixed.firstIssue, issue);
    assert.equal(mixed.firstFailure, null);
    assert.deepEqual(mixed.fallback.probeFirstIssue, { from: 1, to: 2, status: "domain_changed", point: [0, 1] });
    assert.deepEqual(tie.bundle.established.witnessStep, { from: 1, to: 2 });
    assert.equal(tie.bundle.established.witness.kind, "domain_change");
    assert.equal(tie.bundle.established.witnessEvidence, "rational_probes");
  }
});

test("explicit modes, matching point witnesses and probe-only coverage gaps are not promoted", () => {
  const steps = ["x^2=2", "x^2=3", "x^26=1"];
  for (const operation of ["audit", "repair"]) {
    for (const options of [{ exact: false }, { range: [0, 1] }, { points: [[1, 1]] }]) {
      const { result, bundle } = read(operation, { steps, ...options });
      const scan = result.original ?? result;
      assert.equal(result.fallback, undefined);
      assert.deepEqual(scan.firstIssue, { from: 2, to: 3, status: "refuted", point: [1, 1] });
      assert.deepEqual(bundle.established.firstIssue, scan.firstIssue);
    }
    const strict = read(operation, { steps, exact: true }).result;
    assert.equal(strict.status, "unsupported");
    assert.equal(strict.fallback, undefined);
    assert.deepEqual((strict.original ?? strict).firstIssue, { from: 1, to: 2, status: "refuted", checkedTransitions: 1 });
    const match = read(operation, { steps: ["x=1", "x=2", "x^26=1"] }).result;
    assert.deepEqual((match.original ?? match).firstIssue, { from: 1, to: 2, status: "refuted", point: [1, 1] });
    assert.equal(match.fallback.probeFirstIssue, undefined);
    const gap = read(operation, { steps: ["x=x", "1=1", "x^26=2"], assumptions: ["x^2=2"] }).result;
    assert.deepEqual((gap.original ?? gap).firstIssue, { from: 1, to: 2, status: "no_eligible_points" });
    assert.equal(gap.fallback.probeFirstIssue, undefined);
  }
});

test("exact repair retains four or more transitions in the original and each replacement", () => {
  const first = "x^2=2";
  const input = {
    steps: [first, "2*x^2=4", "3*x^2=6", "4*x^2=8", "x=1"],
    replacements: [
      [first, "5*x^2=10", "6*x^2=12", "7*x^2=14", "x=2"],
      [first, "8*x^2=16", "9*x^2=18", "10*x^2=20", "x^2-2=0"],
    ],
  };
  const full = read("repair", input, "evidence");
  assert.equal(full.result.status, "replacement_checked");
  assert.deepEqual(full.result.attempts.map(a => a.status), ["refuted", "exact_equivalence"]);
  for (const report of ["compact", "bundle"]) {
    const output = read("repair", input, report);
    assert.equal(output.evidence.coverage, "real_cells");
    assert.equal(output.evidence.omitted, undefined);
    assert.deepEqual(output.result.attempts, full.result.attempts);
    assert.deepEqual(output.result.original.transitions, full.result.original.transitions);
    for (const scan of [output.result.original, ...output.result.attempts]) {
      assert.equal(scan.transitions.length, 4);
    }
  }
});

test("problem binding derives inputs, keeps open obligations and rejects all drift", () => {
  const { problemId } = read("problem", { problem }).result;
  const bound = { problem, problemId };
  for (const [operation, input] of Object.entries({
    analyze: {}, certify: {}, discover: {}, audit: { steps }, repair: { steps, range: [-1, 1] }, grid: { ranges: [[-1, 1]] },
  })) {
    const { result, bundle } = read(operation, { ...bound, ...input });
    assert.equal(result.problemId, problemId);
    assert.deepEqual(result.problem, problem);
    assert.equal(bundle.constraints.problemId, problemId);
    assert.ok(bundle.unresolved.includes(problem.obligations[0]));
    reject(operation, { ...input, problemId });
    reject(operation, { ...input, ...bound, problem: { ...problem, obligations: [] } }, /problemId/);
    reject(operation, { ...input, ...bound, domain: "integer" }, /domain/);
    reject(operation, { ...input, ...bound, assumptions: [] }, /assumptions/);
    if (["analyze", "discover", "certify"].includes(operation)) {
      reject(operation, { ...bound, expression: "t=t" }, /expression/);
    }
  }
  assert.equal(read("audit", { ...bound, steps }).result.variable, "t");
  assert.equal(read("grid", { ...bound, ranges: [[-1, 1]] }).result.excludedCount, 1);
  for (const operation of ["audit", "repair"]) {
    reject(operation, { ...bound, steps, variable: "x" }, /variable/);
    reject(operation, { ...bound, steps: ["t=0", "t=1"] }, /step/i);
  }
  for (const extra of [{ variables: ["x"] }, { constraints: ["t=1"] }, { constraints: [problem.claim, "t>0"] }]) {
    reject("grid", { ...bound, ranges: [[0, 1]], ...extra });
  }
  reject("certify", { ...bound, substitutions: [{ variable: "t", expression: "1" }] }, /substitutions/);
});

test("a stronger certificate never asserts existence or drops a premise's exclusions", () => {
  const spec = { ...problem, claim: "t^2>=0", quantifier: "exists", assumptions: ["1/t>0", "t=0"] };
  for (const operation of ["certify", "discover"]) {
    const output = read(operation, { problem: spec });
    assert.ok(output.result.problemExclusions.length);
    assert.deepEqual(output.result.assumptions, spec.assumptions);
    assert.match(output.evidence.scope, /no existence/i);
    assert.match(output.bundle.unresolved.join(" "), /existence/);
    if (operation === "certify") assert.equal(output.result.status, "certified");
  }
});

test("integer problems require integer coordinates, never automatic real cells", () => {
  const bound = { problem: { ...problem, domain: "integer" } };
  for (const operation of ["audit", "repair"]) {
    reject(operation, { ...bound, steps }, /integer/);
    reject(operation, { ...bound, steps, points: [[1, 2]] }, /integer/);
    assert.equal(read(operation, { ...bound, steps, points: [[4, 2]] }).evidence.kind, "samples");
    assert.equal(read(operation, { ...bound, steps, range: [-1, 1] }).evidence.kind, "bounded_exhaustive");
  }
  for (const operation of ["audit", "repair"]) {
    reject(operation, { ...bound, steps, exact: true }, /real/);
    reject(operation, { domain: "integer", steps }, /integer/);
    assert.equal(read(operation, { domain: "integer", variable: "t", steps, range: [-1, 1] }).evidence.kind,
      "bounded_exhaustive");
  }
  reject("grid", { ...bound, tuples: [[[1, 2]]] }, /integer/);
  assert.equal(read("grid", { ...bound, tuples: [[[4, 2]]] }).result.checkedCount, 1);
});
