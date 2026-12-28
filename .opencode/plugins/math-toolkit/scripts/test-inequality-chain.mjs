import assert from "node:assert/strict";
import { test } from "node:test";
import { compile } from "../lib/algebra.js";
import { eligibleInequalityChain, inequalityChain } from "../lib/inequality-chain.js";
import { prepareProblem } from "../lib/problem.js";

const spec = (claim, variables = "xyz", assumptions = [...variables].map(v => `${v}>0`)) => ({
  variables: [...variables], domain: "real", quantifier: "forall", claim, assumptions,
});
const cyclic = spec("x^2/y+y^2/z+z^2/x>=x+y+z");
const pair = spec("x^2/u+y^2/v>=(x+y)^2/(u+v)", "xyuv", ["u>0", "v>0"]);
const reciprocal = spec("x/y+y/x>=2", "xy");

function applied(problem, numerator = 1, denominator = 1) {
  const prepared = prepareProblem(problem);
  assert.equal(eligibleInequalityChain(prepared), true);
  const result = inequalityChain({ problem, problemId: prepared.problemId });
  assert.equal(result.status, "applied", result.unresolved.join("; "));
  assert.equal(result.problemId, prepared.problemId);
  assert.equal(result.rechecked, true);
  assert.match(result.scope, /Conditional/);
  assert.deepEqual(result.exclusions, prepared.exclusions);
  assert.deepEqual(result.weight, { numerator: String(numerator), denominator: String(denominator) });
  assert.ok(result.applications.length >= 2);
  const ids = new Set();
  for (const row of result.derivation) {
    assert.ok(row.id && !ids.has(row.id) && row.rule && row.reason && row.claim && row.checked === true);
    assert.ok(row.dependsOn.every(id => ids.has(id)));
    ids.add(row.id);
    if (row.application) {
      const application = result.applications[row.application - 1];
      assert.equal(application.rechecked, true);
      assert.equal(application.comparison, row.claim);
      assert.equal(compile(row.claim, true).relation, ">=");
    }
  }
  assert.equal(result.derivation.at(-1).claim, prepared.claim.normalized);
  assert.ok(Buffer.byteLength(JSON.stringify(result)) < 28000);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
  return result;
}

function open(problem, extra = {}) {
  const result = inequalityChain({ problem, ...extra });
  assert.ok(["incomplete", "unsupported"].includes(result.status));
  assert.equal(result.rechecked, false);
  assert.deepEqual(result.applications, []);
  assert.deepEqual(result.derivation, []);
  assert.ok(result.unresolved.length);
  return result;
}

test("cyclic and permuted squares telescope through checked two-weight bounds", () => {
  const result = applied(cyclic);
  const bounds = result.derivation.filter(row => row.rule === "weighted_cauchy");
  assert.equal(bounds.length, 2);
  assert.ok(bounds[1].claim.includes(bounds[0].claim.split(" >= ")[1]));
  assert.ok(bounds.every(row => result.derivation.at(-1).dependsOn.includes(row.id)));
  assert.equal(applied(spec("b^2/a+d^2/c+a^2/d+c^2/b>=d+c+b+a", "abcd")).applications.length, 6);
  applied(spec("3*(x+y+z)/7<=3*(z^2/y+x^2/z+y^2/x)/7"), 3, 7);
});

test("unrestricted numerators, mirrored signs, positive scaling and reordered sums", () => {
  const result = applied(pair);
  assert.equal(result.derivation.filter(row => row.rule === "strict_sign").length, 2);
  const mirrored = applied(spec("5*(b+a)^2/(v+u)<=5*b^2/v+5*a^2/u", "vuab", ["0<2*u", "-v<0"]), 5);
  assert.match(mirrored.derivation.at(-1).reason, /RHS - LHS/);
  applied(spec("1/a+1/b+1/c>=9/(a+b+c)", "abc"));
  applied(spec("a^2/u+b^2/v+u^2/a>=(a+b+u)^2/(u+v+a)", "abuv", ["u>0", "v>0", "a>0"]));
});

test("reciprocal gaps replay a square and positive product with all guards retained", () => {
  assert.equal(applied(reciprocal).method, "reciprocal_bound");
  applied(spec("6/5<=3*(p/q+q/p)/5", "qp"), 3, 5);
  const guarded = applied(spec("x/y+y/x+0/z>=2"));
  assert.ok(guarded.exclusions.includes("z != 0"));
  open(spec("x/y+y/x+0/z>=2", "xyz", ["x>0", "y>0"]));
  open(spec("x/y+y/x+0/(x-y)>=2", "xy"));
});

test("weak, missing, opposite and disguised signs cannot discharge denominator obligations", () => {
  for (const assumptions of [[], ["u>0"], ["u>0", "v>=0"], ["u>0", "v!=0"], ["u>0", "v<0"],
    ["u>0", "u+v>0"], ["u>0", "v+0/x>0"]]) {
    open({ ...pair, assumptions, obligations: ["v > 0"] });
  }
  open({ ...cyclic, assumptions: ["x>0", "y>0", "z>=0"] });
  open({ ...reciprocal, assumptions: ["x<0", "y<0"] });
});

test("changed coefficients, residuals, denominators, orientation and strictness do not pass replay", () => {
  for (const claim of ["x^2/u+y^2/v>=(x+y)^2/(u+2*v)", "x^2/u+y^2/v>=(x+2*y)^2/(u+v)",
    "x^2/u+y^2/v>=(x+y)^2/(u+v)+x-y", "x^2/u+y^2/v<=(x+y)^2/(u+v)",
    "x^2/u+y^2/v>(x+y)^2/(u+v)", "x^2/u+y^2/v>=(x+y)^2/(u-v)"]) {
    open({ ...pair, claim });
  }
  open(spec("x^2/y+y^2/z+z^2/x>=x+y+2*z"));
  open(spec("x/y+y/x>=3", "xy"));
  open(spec("x/y+y/x<=2", "xy"));
});

test("routing excludes identities, polynomial targets, strict claims and other quantifiers", () => {
  for (const problem of [spec("x/y+y/x=(x^2+y^2)/(xy)"), spec("x/y+y/x>=y/x+x/y"),
    spec("x^2+y^2>=2xy"), spec("x^2+0/y>=0"), spec("x/y+y/x>2"), { ...pair, quantifier: "exists" }]) {
    assert.equal(eligibleInequalityChain(prepareProblem(problem)), false);
    open(problem);
  }
  open(pair, { problemId: prepareProblem(cyclic).problemId });
  open(cyclic, { applications: [{ rechecked: true }] });
  let read = false;
  const result = inequalityChain({ get problem() { read = true; return cyclic; } });
  assert.equal(read, false);
  assert.equal(result.status, "unsupported");
});
