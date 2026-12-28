import assert from "node:assert/strict";
import test from "node:test";
import { applicability } from "../lib/applicability.js";

const jensen = {
  guide: "jensen", expression: "(x-1)^2/3 + x/2",
  points: [[-1, 3], [1, 2], [2, 3]], weights: [[1, 6], [1, 3], [1, 2]],
  interval: [[-2, 6], [4, 6]],
};
const ivt = { guide: "intermediate-value-theorem", interval: [[-1, 3], [2, 3]] };

test("Jensen binds exact inputs to the convex variant, without claiming a proof", () => {
  const result = applicability(jensen);
  assert.equal(result.status, "applicable");
  const { guide, ...inputs } = jensen;
  assert.equal(result.guide, guide);
  assert.match(result.variant, /convex/);
  assert.deepEqual(result.inputs, inputs);
  assert.equal(result.requirements.length, 6);
  assert.ok(result.requirements.every(r => r.status === "satisfied" && r.requirement && r.reason));
  assert.match(result.scope, /not a proof/);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
  for (const expression of ["x-x", "1/2", "x^2/2", "x^3-x^3+x"]) {
    assert.equal(applicability({ ...jensen, expression }).status, "applicable");
  }
});

test("missing inputs stay unknown; known violations are not hidden by missing data", () => {
  for (const guide of ["jensen", "am-gm", "cauchy-schwarz", ivt.guide]) {
    const result = applicability({ guide });
    assert.equal(result.status, "unknown");
    assert.ok(result.nextChecks.length);
  }
  const result = applicability({ guide: "jensen", weights: [[-1, 2], [3, 2]] });
  assert.equal(result.status, "violated");
  assert.ok(result.requirements.some(r => r.status === "violated" && /negative/.test(r.reason)));
  assert.ok(result.requirements.some(r => r.status === "unknown"));
});

test("Jensen checks each sign, exact sum, dimensions, interval and quadratic curvature", () => {
  for (const change of [
    { weights: [[-1, 3], [1, 3], [1, 1]] },
    { weights: [[1, 6], [1, 3], [499999, 1000000]] },
    { weights: [[1, 1]] },
    { weights: [[0, 1], [1, 2], [1, 2]], interval: [[0, 1], [1, 1]] },
    { expression: "x^2/(-3)" },
  ]) assert.equal(applicability({ ...jensen, ...change }).status, "violated");
  const singleton = { ...jensen, points: [[1, 2]], weights: [[1, 1]], interval: [[1, 2], [2, 4]] };
  assert.equal(applicability({ ...singleton, expression: "-x^2" }).status, "applicable");
  const { interval, ...partial } = singleton;
  assert.equal(applicability({ ...partial, expression: "-x^2" }).status, "unknown");
});

test("no inference from unsupported criteria, relations, extra variables or hidden holes", () => {
  for (const expression of ["x^3", "x^2=0", "x+y", "1/x", "(1/x)^0", "1/(1/x)"]) {
    assert.equal(applicability({ ...jensen, expression }).status, "unsupported", expression);
  }
  assert.equal(applicability({ guide: "induction" }).status, "unsupported");
});

test("AM–GM permits zero; real vector inequalities require matching dimensions, not signs", () => {
  const points = [[0, 1], [1, 2]];
  const other = [[-1, 2], [-2, 1]];
  assert.equal(applicability({ guide: "am-gm", points }).status, "applicable");
  assert.equal(applicability({ guide: "am-gm", points: other }).status, "violated");
  for (const guide of ["cauchy-schwarz", "triangle-inequality"]) {
    assert.equal(applicability({ guide, points, other }).status, "applicable");
    assert.equal(applicability({ guide, points, other: [[1, 1]] }).status, "violated");
  }
});

test("IVT checks exact inclusive bracketing and continuity on a nondegenerate interval", () => {
  for (const expression of ["x^3", "3*x+1", "2/3-x", "0"]) {
    assert.equal(applicability({ ...ivt, expression }).status, "applicable");
  }
  assert.equal(applicability({ ...ivt, expression: "x^2" }).status, "violated");
  assert.equal(applicability({ ...ivt, expression: "1/x" }).status, "unsupported");
  for (const interval of [[[1, 2], [2, 4]], [[1, 1], [-1, 1]]]) {
    assert.equal(applicability({ ...ivt, expression: "x", interval }).status, "violated");
  }
});

test("reject malformed rationals, invented IDs, irrelevant fields and truth flags", () => {
  for (const points of [[], Array(33).fill([1, 1]), Array(2), [[1]], [[1, 2, 3]], [[0.5, 1]],
    [[1, 0]], [[1, -1]], [[-1000001, 2]], [[1, 1000001]], [["1", 2]]]) {
    assert.throws(() => applicability({ guide: "am-gm", points }));
  }
  for (const change of [{ guide: "Jensen" }, { guide: "__proto__" }, { convex: true }, { other: [[1, 2]] },
    { interval: [[0, 1]] }, { interval: jensen.points }, { expression: "x+" }, { expression: null }]) {
    assert.throws(() => applicability({ ...jensen, ...change }));
  }
});
