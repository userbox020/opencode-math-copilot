import assert from "node:assert/strict";
import { test } from "node:test";
import { applyTheorem } from "../lib/apply-theorem.js";
import { prepareProblem } from "../lib/problem.js";
import { theoremChain } from "../lib/theorem-chain.js";

const spec = (claim, variables = "xyz", assumptions = []) => ({
  variables: [...variables], domain: "real", quantifier: "forall", claim, assumptions,
});
const cyclic = spec("x^2+y^2+z^2>=xy+yz+zx");
const fraction = (n, d = 1) => ({ numerator: String(n), denominator: String(d) });

function applied(problem, guide, count, expectedWeight) {
  const { problemId } = prepareProblem(problem);
  const result = theoremChain({ problem, problemId });
  assert.equal(result.status, "applied", result.unresolved.join("; "));
  assert.equal(result.problemId, problemId);
  assert.equal(result.rechecked, true);
  assert.match(result.scope, /Conditional/);
  assert.equal(result.applications.length, count);
  for (const row of result.applications) {
    assert.equal(row.guide, guide);
    assert.equal(row.rechecked, true);
    assert.equal(row.provenance, "local_guide");
    assert.ok(row.requirements.length && row.requirements.every(r => r.status === "satisfied"));
    if (expectedWeight) assert.deepEqual(row.weight, expectedWeight);
    const replay = applyTheorem({
      problem: { ...problem, claim: row.comparison }, guide, substitutions: row.substitutions,
    });
    assert.equal(replay.status, "applied");
    assert.deepEqual(replay.conclusion.scale, fraction(1));
  }
  assert.ok(result.derivation.every(step => step.checked === true && step.rule && step.reason));
  assert.ok(result.derivation.at(-1).reason.includes(result.target));
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < 34000);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
  return result;
}

function open(args, status) {
  const result = theoremChain(args);
  assert.equal(result.status, status);
  assert.equal(result.rechecked, false);
  assert.deepEqual(result.applications, []);
  assert.deepEqual(result.derivation, []);
  assert.ok(result.unresolved.length);
  return result;
}

test("infer three midpoint gaps, with exact half weights or reversed unit weights", () => {
  const result = applied(cyclic, "jensen", 3, fraction(1, 2));
  const pairs = result.applications.map(row => row.substitutions.map(s => s.expression).join(""));
  assert.deepEqual(pairs.sort(), ["xy", "xz", "yz"]);
  assert.match(result.derivation.at(-1).reason, /1\/2 \* G1 \+ 1\/2 \* G2 \+ 1\/2 \* G3/);
  const reversed = applied(spec("(x+y+z)^2<=3*(x^2+y^2+z^2)"), "jensen", 3, fraction(1));
  assert.match(reversed.derivation.at(-1).reason, /RHS - LHS/);
});

test("four variables, nonuniform rational weights and nontrivial scaling", () => {
  applied({ ...spec("4*(a^2+b^2+c^2+d^2)>=(a+b+c+d)^2", "abcd"), domain: "integer" },
    "jensen", 6, fraction(1));
  const result = applied(spec("(2*x^2+5*y^2+3*z^2)/7 >= (4*x*y+6*y*z)/7"), "jensen", 2);
  assert.deepEqual(result.applications.map(row => row.weight), [fraction(2, 7), fraction(3, 7)]);
});

test("cyclic quartic gaps use explicit two-coordinate Cauchy applications", () => {
  applied(spec("(x^2+y^2+z^2)*(x^2+y^2+z^2)>=(x*y+y*z+z*x)^2"),
    "cauchy-schwarz", 3, fraction(1));
  applied(spec("(a^2+b^2+c^2+d^2)^2>=(ab+bc+cd+da)^2", "abcd"),
    "cauchy-schwarz", 6, fraction(1));
});

test("direct instances are replayed with explicit substitutions, scaling and sign evidence", () => {
  const result = applied(spec("6*x*y<=3*(x+y)^2/2", "xy", ["0<=x", "y>0"]), "am-gm", 1, fraction(3, 2));
  assert.deepEqual(result.applications[0].requirements.map(r => r.assumption), [1, 2]);
  applied(spec("((x+y)/2)^2<=(x^2+y^2)/2", "xy"), "jensen", 1, fraction(1, 4));
  applied(spec("((x+1)^2+y^2)*(z^2+x^2)>=((x+1)*z+y*x)^2"), "cauchy-schwarz", 1, fraction(1));
});

test("missing or reversed signs cannot be supplied by a label or bypassed via Jensen", () => {
  for (const assumptions of [[], ["x>0"], ["x>=0", "y<0"], ["x>=0", "y!=0"]]) {
    const problem = { ...spec("(x+y)^2>=4xy", "xy", assumptions), obligations: ["y>=0"] };
    const result = open({ problem }, "incomplete");
    assert.ok(result.unresolved.includes("(y) >= 0"));
  }
});

test("a partial summation, wrong orientation or extra residual never suffices", () => {
  for (const claim of [
    "x^2+y^2+z^2>=xy+yz", "x^2+y^2>=xy+yz+zx", "x^2+y^2+z^2<=xy+yz+zx",
    "x^2+y^2+z^2>=xy+yz+zx+1", "4*(x^2+y^2+z^2)>=(x+y+z)^2",
    "(x^2+y^2+z^2)^2>=(xy+yz+zx)^2+x^4", "x-x>=0",
  ]) open({ problem: spec(claim) }, "incomplete");
});

test("strict targets, guarded inputs, non-universal goals and drift are unsupported", () => {
  for (const claim of ["x^2+y^2+z^2>xy+yz+zx", "xy+yz+zx<x^2+y^2+z^2", "x^2=y^2",
    "x^2+y^2+z^2+0/x>=xy+yz+zx", "x^2+y^2+z^2>=xy+yz+zx+z^0-1"]) {
    open({ problem: spec(claim) }, "unsupported");
  }
  open({ problem: { ...cyclic, assumptions: ["z+0/x>=0"] } }, "unsupported");
  open({ problem: { ...cyclic, quantifier: "exists" } }, "unsupported");
  const { problemId } = prepareProblem(cyclic);
  open({ problem: { ...cyclic, assumptions: ["z>0"] }, problemId }, "unsupported");
});

test("reject caller-supplied evidence, substitutions, proxies and accessors without invoking them", () => {
  for (const extra of [{ guide: "jensen" }, { applications: [] }, { substitutions: [] },
    { evidence: "retrieved theorem" }, { problemId: undefined }]) {
    open({ problem: cyclic, ...extra }, "unsupported");
  }
  let read = false;
  open({ get problem() { read = true; return cyclic; } }, "unsupported");
  open(new Proxy({ problem: cyclic }, { ownKeys() { read = true; return []; } }), "unsupported");
  assert.equal(read, false);
});
