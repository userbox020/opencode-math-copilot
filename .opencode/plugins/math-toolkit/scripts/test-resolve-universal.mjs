import assert from "node:assert/strict";
import { prepareProblem } from "../lib/problem.js";
import { resolveUniversal } from "../lib/resolve-universal.js";

const base = { variables: ["x", "y"], domain: "real", quantifier: "forall" };
function run(claim, fields = {}, options = {}) {
  const problem = { ...base, claim, ...fields };
  const prepared = prepareProblem(problem);
  const result = resolveUniversal({ problem, ...options });
  assert.equal(result.problemId, prepared.problemId);
  assert.deepEqual(result.exclusions, prepared.exclusions);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < 41000);
  assert.equal(result.budget, options.budget ?? 3);
  assert.ok(result.attempts.length <= result.budget);
  assert.equal(new Set(result.attempts.map(a => a.method)).size, result.attempts.length);
  assert.deepEqual(result.attempts.filter(a => a.selected).map(a => a.method), [result.method]);
  assert.ok(result.attempts.every(a => a.reason && typeof a.rechecked === "boolean"));
  for (const [i, row] of result.attempts.entries()) {
    const previous = result.attempts[i - 1];
    if (previous && (!previous.rechecked || row.method === "exact_domain")) {
      assert.equal(row.backtrackedFrom, previous.method);
    } else assert.ok(!Object.hasOwn(row, "backtrackedFrom"));
  }
  const domain = result.goals.find(row => row.id === "domain");
  if (domain) assert.deepEqual(result.goals.find(row => row.id === "target").dependsOn, ["domain"]);
  if (domain?.feasibility) {
    const check = result.attempts.find(a => a.method === "exact_domain");
    if (check.selected) {
      assert.equal(check.status, "found");
      assert.equal(domain.feasibility.status, "feasible");
      assert.deepEqual(result.evidence.witness.tuple, domain.feasibility.tuple);
    } else {
      for (const key of ["status", "reason", "rechecked"]) assert.equal(check[key], domain.feasibility[key]);
    }
    if (result.method !== "counterexample") assert.equal(domain.reason, domain.feasibility.reason);
  }
  if (domain?.status === "established" && domain.tuple) {
    const bindings = Object.fromEntries(problem.variables.map((v, i) => [v, domain.tuple[i]]));
    assert.ok(prepared.assumptions.every(c => c.evaluate(bindings)?.holds));
    assert.notEqual(prepared.claim.evaluate(bindings), null);
    if (problem.domain === "integer") assert.ok(domain.tuple.every(([, q]) => q === 1));
  } else if (domain?.status === "established") {
    assert.equal(domain.feasibility.status, "feasible");
    assert.equal(domain.feasibility.rechecked, true);
    assert.ok(domain.feasibility.proof);
  }
  if (["established", "refuted"].includes(result.targetStatus)) {
    assert.equal(result.rechecked, true);
    assert.equal(domain.status, "established");
    assert.equal(result.evidence.rechecked, true);
  }
  return result;
}

const three = { variables: ["x", "y", "z"] };
const symmetric = "x^2+y^2+z^2>=x*y+y*z+z*x";
const chain = run(symmetric, three);
assert.equal(chain.status, "established");
assert.equal(chain.method, "theorem_chain");
assert.equal(chain.evidence.applications.length, 3);
assert.ok(chain.evidence.applications.every(a => a.requirements.every(r => r.status === "satisfied")));
assert.ok(chain.evidence.derivation.every(step => step.checked));
assert.equal(chain.attempts.length, 3);
assert.ok(chain.attempts.some(a => a.method === "discover" && a.rechecked));
assert.deepEqual(chain.unresolved, []);
assert.equal(run(symmetric, three, { budget: 1 }).method, "theorem_chain");
assert.equal(run(symmetric, three, { budget: 4 }).attempts.length, 4);
const direct = run("2*(x^2+y^2)>=(x+y)^2");
assert.equal(direct.status, "established");
assert.equal(direct.evidence.applications.length, 1);

const signs = { assumptions: ["x>=0", "y>=0"] };
const product = run("x*y>=0", signs, { budget: 1 });
assert.equal(product.status, "established");
assert.equal(product.method, "cone_certificate");
assert.ok(product.evidence.terms.length);
assert.deepEqual([...product.evidence.premises].sort(), [1, 2]);
assert.ok(product.evidence.derivation.every(step => step.checked));

const sos = run("x^2+y^2+1>0");
assert.equal(sos.status, "established");
assert.equal(sos.method, "discover");
assert.ok(sos.evidence.certificate.squares.length);
const identity = run("(x-y)/(x-y)=1", { assumptions: ["1/y>0"] });
assert.equal(identity.status, "established");
assert.equal(identity.exclusions.length, 2);
assert.equal(identity.evidence.certificate.rule, "zero residual numerator");

const cyclic = "x^2/y+y^2/z+z^2/x>=x+y+z";
const positive = { ...three, assumptions: ["x>0", "y>0", "z>0"] };
const rational = run(cyclic, positive);
assert.equal(rational.status, "established");
assert.equal(rational.method, "inequality_chain");
assert.ok(rational.evidence.applications.every(a => a.rechecked));
assert.ok(rational.evidence.derivation.every(step => step.checked));
assert.equal(rational.exclusions.length, 3);
assert.deepEqual(rational.unresolved, []);
assert.equal(run("x/y+y/x>=2", { assumptions: ["x>0", "y>0"] }, { budget: 1 }).status, "established");
const missing = run(cyclic, { ...three, assumptions: ["x>0", "y>0"] }, { budget: 2 });
assert.equal(missing.status, "refuted");
assert.equal(missing.method, "counterexample");
assert.equal(missing.attempts[0].method, "inequality_chain");
assert.match(missing.attempts[0].reason, /strict|positive/i);
assert.equal(missing.attempts[1].backtrackedFrom, "inequality_chain");
assert.equal(run(`${cyclic}+1`, positive).status, "refuted");
const emptySigns = run(cyclic, { ...three, assumptions: [...positive.assumptions, "x<0"] });
assert.equal(emptySigns.status, "incomplete");
assert.equal(emptySigns.method, "inequality_chain");
assert.equal(emptySigns.goals[0].feasibility.status, "infeasible");

const falseClaim = run("x*y>=0", { assumptions: ["x>0"] });
assert.equal(falseClaim.status, "refuted");
assert.equal(falseClaim.method, "counterexample");
assert.ok(falseClaim.attempts.some(a => !a.rechecked));
assert.ok(falseClaim.evidence.witness.tuple);
assert.equal(falseClaim.evidence.exhaustive, false);
const integer = { variables: ["x"], domain: "integer" };
const point = run("x/x=2", integer);
assert.equal(point.status, "refuted");
assert.notEqual(point.evidence.witness.point[0], "0");
assert.equal(run("x^2>=0", integer).status, "established");
const miss = run("x!=37", integer);
assert.equal(miss.status, "incomplete");
assert.equal(miss.rechecked, false);
assert.equal(miss.evidence.status, "not_found_in_bounds");
assert.ok(miss.unresolved.length);

const squares = "x^2+y^2>=0";
const irrational = { assumptions: ["x^2=2"] };
const blocked = run(squares, irrational, { budget: 1 });
assert.equal(blocked.targetStatus, "incomplete");
assert.equal(blocked.stopReason, "budget");
assert.equal(blocked.attempts[0].rechecked, true);
assert.equal(blocked.goals[0].status, "open");
const algebraic = run(squares, irrational);
assert.equal(algebraic.status, "established");
assert.equal(algebraic.method, "discover");
assert.deepEqual(algebraic.attempts.map(a => a.method), ["discover", "exact_domain"]);
assert.ok(!algebraic.goals[0].tuple);
assert.ok(algebraic.goals[0].feasibility.proof);
assert.deepEqual(algebraic.evidence, blocked.evidence);
assert.deepEqual(algebraic.unresolved, []);
const fixedAxis = run(squares, { assumptions: ["x^2=2", "y=0"] });
assert.equal(fixedAxis.targetStatus, "established");
assert.equal(fixedAxis.goals[0].feasibility.status, "feasible");
assert.ok(fixedAxis.goals[0].feasibility.proof);
assert.deepEqual(fixedAxis.goals.find(g => g.id === "target").dependsOn, ["domain"]);
assert.deepEqual(fixedAxis.unresolved, []);
const distant = run("(x-y)/(x-y)=1", { assumptions: ["x=37", "3*y=1"] }, { budget: 2 });
assert.equal(distant.status, "established");
assert.deepEqual(distant.goals[0].tuple, [[37, 1], [1, 3]]);
assert.equal(distant.goals[0].feasibility.status, "feasible");
const remote = { assumptions: ["x=37", "3*y=1"] };
const falseIdentity = "(x-y)/(x-y)=2";
assert.equal(run(falseIdentity, remote, { budget: 1 }).stopReason, "budget");
const violation = run(falseIdentity, remote, { budget: 2 });
assert.equal(violation.status, "refuted");
assert.deepEqual(violation.attempts.map(a => a.method), ["discover", "exact_domain"]);
assert.equal(violation.method, "exact_domain");
assert.equal(violation.evidence.problemId, violation.problemId);
assert.equal(violation.evidence.exhaustive, false);
assert.deepEqual(violation.evidence.witness.tuple, [[37, 1], [1, 3]]);
assert.deepEqual(violation.unresolved, []);
assert.equal(run("x!=37", remote).status, "refuted");
const laterViolation = run("x*y>=0", { assumptions: ["x=3"] });
assert.equal(laterViolation.status, "refuted");
assert.equal(laterViolation.method, "counterexample");
assert.equal(laterViolation.goals[0].feasibility.status, "feasible");
const pole = run("(x-y)/(x-y)=2", { assumptions: ["x=37", "y=37"] });
assert.equal(pole.status, "incomplete");
assert.equal(pole.goals[0].feasibility.status, "infeasible");
const unknown = run(squares, { ...irrational, domain: "integer" });
assert.equal(unknown.status, "incomplete");
assert.equal(unknown.goals[0].feasibility.status, "unknown");
assert.equal(unknown.goals[0].status, "open");
assert.equal(unknown.rechecked, false);
for (const [claim, assumptions] of [
  ["x^2+y^2>=0", ["x>0", "x<0"]],
  ["(x-y)/(x-y)=1", ["x=1", "y=1"]],
]) {
  const open = run(claim, { assumptions });
  assert.equal(open.targetStatus, "incomplete");
  assert.equal(open.goals.find(g => g.id === "domain").status, "open");
  assert.equal(open.goals[0].feasibility.status, "infeasible");
  assert.equal(open.rechecked, false);
  assert.ok(open.unresolved.length);
}
const obligations = ["external lemma", "remaining sign check"];
const conditional = run(squares, { ...irrational, obligations });
assert.equal(conditional.status, "incomplete");
assert.equal(conditional.targetStatus, "established");
assert.deepEqual(conditional.unresolved, obligations);
const labeled = run(symmetric, { ...three, obligations });
assert.equal(labeled.status, "incomplete");
assert.equal(labeled.targetStatus, "established");
assert.deepEqual(labeled.unresolved, obligations);
assert.deepEqual(labeled.goals.filter(g => g.status === "open").map(g => g.label), obligations);
assert.deepEqual(run("x*y>=0", { obligations }).unresolved, obligations);

const origin = run("x+y>=1", {}, { budget: 1 });
assert.equal(origin.status, "refuted");
assert.equal(origin.targetStatus, "refuted");
assert.equal(origin.stopReason, "evidence");
assert.equal(origin.method, "domain_counterexample");
assert.equal(origin.attempts[0].status, "found");
assert.equal(origin.attempts[0].rechecked, true);
assert.equal(origin.evidence.problemId, origin.problemId);
assert.equal(origin.evidence.exhaustive, false);
assert.deepEqual(origin.evidence.witness.tuple, [[0, 1], [0, 1]]);
assert.deepEqual(origin.evidence.witness.tuple, origin.goals.find(g => g.id === "domain").tuple);
assert.equal(run("x+y>=1").method, "counterexample");
const second = run("x+y>=1", { obligations }, { budget: 2 });
assert.equal(second.status, "refuted");
assert.deepEqual(second.attempts.map(a => [a.method, a.selected, a.rechecked]), [
  ["discover", false, false], ["domain_counterexample", true, true],
]);
assert.deepEqual(second.unresolved, obligations);

const interval = { assumptions: ["x>=0", "x<1"] };
const fractional = run("1/x>=3", interval, { budget: 1 });
assert.equal(fractional.status, "refuted");
assert.deepEqual(fractional.evidence.witness.tuple, [[1, 2], [0, 1]]);
const mixed = run("x+y>=3", { assumptions: ["x=2", "2*y=1"] });
assert.equal(mixed.status, "refuted");
assert.deepEqual(mixed.evidence.witness.tuple, [[2, 1], [1, 2]]);
const guarded = run("1/x>=3", { ...interval, domain: "integer" }, { budget: 1 });
assert.equal(guarded.goals.find(g => g.id === "domain").status, "open");
assert.notEqual(guarded.status, "refuted");
const nonzero = run("x/x=2", integer, { budget: 1 });
assert.equal(nonzero.status, "refuted");
assert.deepEqual(nonzero.evidence.witness.tuple, [[1, 1]]);

const exhausted = run("x*y>=0", {}, { budget: 1 });
assert.equal(exhausted.status, "incomplete");
assert.equal(exhausted.stopReason, "budget");
assert.equal(exhausted.attempts.length, 1);
assert.equal(exhausted.attempts[0].rechecked, false);
assert.throws(() => run("x=y", {}, { problemId: chain.problemId }), /problemId/);
for (const budget of [0, 5, 1.5, "1"]) assert.throws(() => run("x=y", {}, { budget }), /budget/);
console.log("Universal resolution tests passed.");
