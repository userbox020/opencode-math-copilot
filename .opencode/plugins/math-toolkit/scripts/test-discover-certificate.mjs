import assert from "node:assert/strict";
import test from "node:test";
import { discoverCertificate } from "../lib/discover-certificate.js";

function check(expression, assumptions = [], status = "certified", domain = "real") {
  const result = discoverCertificate({ expression, assumptions, domain });
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
  assert.equal(result.status, status, `${expression}: ${result.reason ?? result.status}`);
  assert.equal(result.rechecked, status === "certified");
  if (result.rechecked) {
    assert.ok(result.certificate.rule);
    assert.equal(result.attempts.at(-1).method, result.method);
    assert.deepEqual(result.assumptions, assumptions);
    assert.match(result.scope, /No existence or equal-domain claim/);
  } else {
    assert.equal(result.certificate, null);
    assert.match(result.scope, /not a disproof/);
  }
  return result;
}

test("affine LDL recovers shifted and rank-deficient quadratics with exact weights", () => {
  const shifted = check("x^2+y^2+z^2+2xy+2xz+2yz-2x-2y-2z+1>=0");
  assert.equal(shifted.method, "quadratic_ldl");
  assert.equal(shifted.certificate.squares.length, 1);
  assert.deepEqual(shifted.certificate.squares[0].root, [
    { monomial: "x", coefficient: "1" }, { monomial: "y", coefficient: "1" },
    { monomial: "z", coefficient: "1" }, { monomial: "", coefficient: "-1" },
  ]);
  assert.equal(check("x^2+2xy+2y^2+2yz+z^2>=0").certificate.squares.length, 2);
  const weighted = check("0<(2x^2+3xy+2y^2+1)/3");
  assert.equal(weighted.certificate.orientation, "RHS - LHS");
  assert.equal(weighted.certificate.multiplier, "8");
  assert.deepEqual(weighted.certificate.squares.map(s => s.weight), ["1", "7", "8"]);
  assert.equal(weighted.certificate.positive.reason, "nonzero constant");
  for (const expression of ["(x+y+z-1)^2>0", "x^2+3xy+y^2>=0", "x^2+y>=0", "x^2-1>=0", "x>x"]) {
    check(expression, [], "not_certified");
  }
});

test("exact square extraction and bounded repeated rational factors re-expand", () => {
  assert.equal(check("x^4-6x^3+13x^2-12x+4>=0").method, "exact_square");
  assert.equal(check("3*(2x^2-x+5)^2>=0").certificate.squares[0].weight, "3");
  assert.equal(check("4x^4-4x^3+5x^2-4x+1>=0").method, "repeated_rational_root");
  check("(x+2)^2*(3x-1)^2*(x^2+1)>=0");
  check("x^4+2x^2+9>0");
  check("x^4-6x^3+13x^2-12x+3>=0", [], "not_certified");
  check("(x-2)^2*(x^2-1)>=0", [], "not_certified");
  check("(x-2)^2*(x^2+1)>0", [], "not_certified");
});

test("only an entailed affine substitution can discharge the residual", () => {
  const result = check("x^2+y^2>=1/2", ["x+y=1"], "certified", "integer");
  assert.match(result.method, /affine_substitution/);
  assert.match(result.scope, /integer/);
  assert.equal(result.certificate.substitution.assumption, 1);
  const identity = check("4x^2=(1-y)^2", ["z>0", "1-y=2x"]);
  assert.deepEqual(identity.certificate.substitution, {
    assumption: 2, variable: "x", scale: "2",
    numerator: [{ monomial: "", coefficient: "1" }, { monomial: "y", coefficient: "-1" }],
  });
  check("4x^2+y^2>=1/2", ["2x+y=1"]);
  check("x+y=1", ["(x+y-1)/z=0"]);
  for (const assumptions of [[], ["x+y=2"], ["x+y<=1"], ["x+y!=1"], ["(x+y)^2=1"], ["z=1"]]) {
    check("x+y=1", assumptions, "not_certified");
  }
  check("(x+y)^2=x^2+y^2", [], "not_certified");
});

test("denominator squares respect negative signs, strictness and poles", () => {
  const result = check("(x+1)^2/(-(x-2)^2)<=0");
  assert.match(result.method, /denominator_square/);
  assert.match(result.certificate.clearing, /squared/);
  assert.ok(result.exclusions.some(guard => guard.includes("x - 2")));
  check("1/(-x^2)<0");
  check("1/(x-2)^2>0");
  check("(x^2+1)/(x-1)^2>0");
  check("x/x>0");
  check("x^2/(-3)<=0");
  check("((x+y)/(x-y))^2>=0");
  for (const expression of ["1/x>=0", "1/(-x^2)>0", "(x+1)^2/(-(x-2)^2)>=0", "x^2/(x-2)^2>0"]) {
    check(expression, [], "not_certified");
  }
});

test("rational products reconstruct both oriented factors and preserve all guards", () => {
  const ratio = "(x^2+y^2)/(x-1)^2";
  const negative = "((x-y+z-1)^2+(x+y-z)^2)/(-(x-1)^2)";
  for (const expression of [`${ratio}>=0`, `${negative}<=0`, "(-x^2-y^2)/(-(x-1)^2)>=0"]) {
    const result = check(expression);
    assert.match(result.method, /denominator_square\+sos_product/);
    assert.equal(result.certificate.squares.length, 2);
    assert.ok(result.exclusions.some(guard => guard.includes("x - 1")));
    check(expression, ["x=1"], "not_certified");
  }
  const weighted = check("(2x^2+3xy+2y^2)/(2z^2+3z+2)>=0");
  assert.equal(weighted.certificate.multiplier, "64");
  assert.deepEqual(weighted.certificate.squares.map(s => s.weight), ["1", "7", "7", "49"]);
  const conditional = check("(2x*y+z^2)/(x-1)^2>=0", ["2x=y"]);
  assert.match(conditional.method, /affine_substitution\+denominator_square\+sos_product/);
  assert.equal(conditional.certificate.substitutionMultiplier, "8");
  const guarded = check("(x^2+y^2+1)/(1/(1/(x-1)))^2>0");
  assert.ok(guarded.exclusions.some(guard => guard === "(x - 1) != 0"));
  assert.ok(guarded.certificate.positive.guard);
  for (const expression of [`${ratio}<=0`, `${negative}>=0`, `${ratio}>0`, `${negative}<0`,
    "(x^2+y^2)/(x-1)>=0", "(2x*y+z^2)/(x-1)^2>=0"]) {
    check(expression, [], "not_certified");
  }
  check("(x^2+y^2+z^2+w^2+1)/((x-1)^2+y^2+z^2+w^2+1)>=0", [], "unsupported");
});

test("all original guards survive cancellation, reciprocals, powers and assumptions", () => {
  const result = check("1/(1/x)=x", ["1/(1/y)=y", "z^0=1"]);
  for (const x of ["x", "y", "z"]) assert.ok(result.exclusions.includes(`${x} != 0`));
  assert.ok(result.exclusions.some(guard => guard.includes("1 / x")));
  assert.ok(check("(x^2-1)/(x-1)=x+1").exclusions.some(guard => guard.includes("x - 1")));
  check("1/(1/x)^2>=0", ["x=0"], "not_certified");
  check("1/(1/x)=0", ["x=0"], "not_certified");
  check("x=y", ["x=y", "1/(1/(x-y))=z"], "not_certified");
  check("1/(1/x)=1-y", ["x+y=1"]);
  check("1/(1/x)=1-y", ["x+y=2"], "not_certified");
});

test("unsupported input, arithmetic limits and caller-supplied proofs fail closed", () => {
  const expression = "x^2>=0";
  for (const args of [
    null, {}, { expression: "x" }, { expression: "1=" }, { expression, domain: "complex" },
    { expression, assumptions: Array(9).fill("x>0") }, { expression, assumptions: new Array(1) },
    { expression, assumptions: ["y"] }, { expression, assumptions: ["a+b+c+d=1"] },
    { expression, assumptions: [1] }, { expression, certificate: {} }, { expression, rechecked: true },
    { expression, substitutions: [{ variable: "x", expression: "0" }] },
    { expression: "x".repeat(513) }, { expression: "x^33>=0" }, { expression: "(x+y+z)^24>=0" },
    { expression: "x^32/(x+1)>=0" }, { expression: "(12345678901234567890*x)^8>=0" },
    { expression: "1/(x-x)>=0" },
  ]) {
    const result = discoverCertificate(args);
    assert.equal(result.status, "unsupported");
    assert.equal(result.rechecked, false);
    assert.equal(result.certificate, null);
    assert.match(result.scope, /not a disproof/);
  }
  let read = false;
  assert.equal(discoverCertificate({ get expression() { read = true; return expression; } }).status, "unsupported");
  assert.equal(read, false);
});
