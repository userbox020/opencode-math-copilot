import assert from "node:assert/strict";
import test from "node:test";
import { certify } from "../lib/certificates.js";

function check(expression, options = {}, status = "certified") {
  const result = certify({ expression, ...options });
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
  assert.equal(result.status, status, `${expression}: ${result.reason ?? result.status}`);
  if (status === "certified") assert.ok(result.certificate.rule);
  else assert.equal(result.certificate, null);
  return result;
}

test("factored and expanded identities require an exactly zero numerator", () => {
  const result = check("(x-y)*(x^2+xy+y^2)=x^3-y^3", { domain: "integer" });
  assert.deepEqual(result.certificate.numerator, []);
  assert.match(result.scope, /integer/);
  check("(x-y)*(x^2+xy+y^2)=x^3-y^3+1", {}, "not_certified");
  check("x*(x-1)*(x+1)*(x-2)*(x+2)=0", {}, "not_certified");
  check("999999999999999999999999=1000000000000000000000000", {}, "not_certified");
});

test("rational identities retain original holes, including nested divisions and zero powers", () => {
  const result = check("(x^2-1)/(x-1)=x+1");
  assert.match(result.scope, /both original sides are defined/);
  assert.match(result.exclusions[0], /x - 1/);
  const nested = check("1/(x/y)=y/x");
  assert.ok(nested.exclusions.includes("y != 0"));
  assert.ok(nested.exclusions.some(s => s.includes("x / y")));
  assert.ok(check("(1/x)^0=1").exclusions.includes("x != 0"));
  check("x/x=0", {}, "not_certified");
  for (const expression of ["x/(x-x)=x/(x-x)", "1/(1/(x-x))=0", "(1/0)^0=1"]) {
    assert.notEqual(certify({ expression }).status, "certified");
  }
});

test("orientation and strictness use exact signs, not just squares", () => {
  const result = check("x^2/(-3)<=0");
  assert.equal(result.certificate.orientation, "RHS - LHS");
  assert.equal(result.certificate.scale, "3");
  assert.deepEqual(result.certificate.numerator, [{ monomial: "xx", coefficient: "1" }]);
  for (const expression of ["x^2/(-3)>=0", "x^2>0", "-x^2<0", "x*y>=0", "0>0", "1<0"]) {
    check(expression, {}, "not_certified");
  }
  for (const expression of ["1=1", "1/(-2)<0", "x>=x", "x^2*y^4+3>0", "-x^4-1<0"]) check(expression);
  check("1/x>=0", {}, "unsupported");
});

test("small binomial certificates specify a checkable square and remainder", () => {
  const { certificate } = check("(a+b)^2>=4ab");
  assert.equal(certificate.multiplier, "4");
  assert.deepEqual(certificate.root, [
    { monomial: "a", coefficient: "2" }, { monomial: "b", coefficient: "-2" },
  ]);
  assert.deepEqual(certificate.remainder, []);
  check("4ab<=(a+b)^2");
  check("9*x^4-12*x^2*y+4*y^2>=0");
  check("x^2+2*x+2>0");
  check("(a+b)^2>4ab", {}, "not_certified");
  check("(a+b)^2>=5ab", {}, "not_certified");
  check("x^2+2*x+1>0", {}, "not_certified");
});

test("supplied SOS must expand exactly, with no extraneous variables or poles", () => {
  const expression = "2*x^2+2*y^2>=0";
  const result = check(expression, { squares: ["x+y", "x-y"] });
  assert.equal(result.certificate.roots.length, 2);
  check(expression, { squares: ["x+y", "x+y"] }, "not_certified");
  check(expression, { squares: ["x+y", "x-y", "z-z"] }, "unsupported");
  check(expression, { squares: ["x+y", "x-y", "x/x-1"] }, "unsupported");
  check("x^2/4+1>0", { squares: ["x/2", "1"] });
  check("0>=-x^2/4", { squares: ["x/(-2)"] });
  check("x^2>0", { squares: ["x"] }, "not_certified");
  check("x^2>=0", { squares: ["x=0"] }, "unsupported");
  check("x^2>=0", { squares: ["x+1"] }, "not_certified");
});

test("substitutions are exact, conditional, simultaneous and not recursive", () => {
  const substitutions = [{ variable: "y", expression: "1-x" }];
  const result = check("x+y=1", { substitutions });
  assert.deepEqual(result.substitutions, substitutions);
  assert.match(result.scope, /Conditional.*simultaneously once/);
  check("x+y=1", {}, "not_certified");
  check("x+y=2", { substitutions }, "not_certified");
  check("x=y", { substitutions: [
    { variable: "x", expression: "y" }, { variable: "y", expression: "1" },
  ] }, "not_certified");
  check("4*y^2=x^2", { substitutions: [{ variable: "y", expression: "x/2" }] });
  check("y^2>=0", { substitutions: [{ variable: "y", expression: "x/2" }], squares: ["x/2"] });
  const guarded = check("1/(1/y)=1-x", { substitutions });
  assert.ok(guarded.exclusions.includes("y != 0"));
  check("1/(1/y)=0", { substitutions: [{ variable: "y", expression: "0" }] }, "not_certified");
  for (const invalid of [
    [...substitutions, ...substitutions], [{ variable: "xy", expression: "0" }],
    [{ variable: "z", expression: "x" }], [{ variable: "y", expression: "1/x" }],
    [{ variable: "y", expression: "1/(1/x)" }], [{ variable: "y", expression: "x=1" }],
    [{ ...substitutions[0], proof: "ok" }],
  ]) check("x+y=1", { substitutions: invalid }, "unsupported");
});

test("reject malformed, oversized, or caller-certified claims", () => {
  const expression = "x^2>=0";
  const { certificate } = check(expression);
  for (const args of [
    null, {}, { expression: "x" }, { expression: "1=" }, { expression: "1)+(2=3" },
    { expression, certificate }, { expression, domain: "complex" }, { expression, status: "certified" },
    { expression: "x".repeat(513) }, { expression: "x^33>=0" },
    { expression, squares: Array(9).fill("x") }, { expression, squares: new Array(2) },
    { expression, squares: [] }, { expression, squares: ["x^32"] },
    { expression: "x^32>=0", substitutions: [{ variable: "x", expression: "y^2" }] },
    { expression, substitutions: Array(5).fill({ variable: "x", expression: "y" }) },
  ]) assert.equal(certify(args).status, "unsupported");
  let read = false;
  assert.equal(certify({ get expression() { read = true; return expression; } }).status, "unsupported");
  assert.equal(read, false);
});
