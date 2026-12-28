import assert from "node:assert/strict";
import test from "node:test";
import { argument } from "../lib/argument.js";
import { compute } from "../lib/compute.js";
import { REASONING_FIELDS } from "../lib/reasoning-schema.js";

const base = { variables: ["x"], domain: "real", quantifier: "forall", claim: "x^2>=0" };
const node = (id, claim, ...dependsOn) => ({ id, claim, dependsOn });
const end = (...dependsOn) => node("goal", base.claim, ...dependsOn);
const row = (result, id) => result.nodes.find(item => item.id === id);

function check(nodes, problem = {}, options = {}) {
  const result = argument({ problem: { ...base, ...problem }, nodes, conclusion: "goal", ...options });
  const json = JSON.stringify(result);
  assert.ok(Buffer.byteLength(json) < (result.repair ? 72000 : 35000));
  assert.deepEqual(JSON.parse(json), result);
  return result;
}

test("argument checks a reversed-order chain and a shared-parent DAG under original assumptions", () => {
  const chain = [node("goal", "x ≥ 0", "b"), node("b", "2*x>0", "a"), node("a", "x>=1")];
  const result = check(chain, { claim: "x>=0", assumptions: ["x>1"] });
  assert.equal(result.status, "established");
  assert.equal(result.chainStatus, "established");
  assert.ok(result.nodes.every(item => item.status === "established"));
  assert.deepEqual(result.unresolved, []);
  const dag = [end("left", "right"), node("left", "x^2+1>0", "root"),
    node("right", "x*x>=0", "root"), node("root", "(x-2)^2>=0")];
  assert.equal(check(dag).status, "established");
  assert.equal(check([end()], {}, { problemId: check([end()]).problemId }).status, "established");
  assert.throws(() => check([end()], {}, { problemId: result.problemId }), /problemId/);
});

test("a true target never repairs a false lemma or an unproved parent", () => {
  const bad = check([node("a", "x>0"), node("b", "x^2>0", "a"), end("b")]);
  assert.equal(bad.targetStatus, "established");
  assert.equal(bad.chainStatus, "refuted");
  assert.equal(bad.status, "incomplete");
  assert.ok(row(bad, "a").counterexample.point);
  assert.match(row(bad, "b").reason, /Unproved/);
  assert.match(row(bad, "goal").reason, /Unproved/);
  const falseGoal = check([node("goal", "x^2>0")], { claim: "x^2>0" });
  assert.equal(falseGoal.status, "refuted");
  assert.deepEqual(falseGoal.counterexample.point, ["0", "1"]);
  assert.equal(check([node("goal", "x>=0")], { claim: "x>=0", assumptions: ["x^2=2"] }).status, "refuted");
});

test("cycles, dangling links, missing conclusions and unused nodes cannot establish an argument", () => {
  const loop = [node("a", "x=x", "b"), node("b", "x+1=x+1", "a")];
  for (const final of [end(), end("a")]) {
    const result = check([...loop, final]);
    assert.equal(result.status, "incomplete");
    for (const id of ["a", "b"]) {
      assert.match(row(result, id).reason, /cycle/);
      assert.notEqual(row(result, id).status, "established");
    }
  }
  assert.match(check([end("goal")]).nodes[0].reason, /cycle/);
  assert.match(check([end("absent")]).nodes[0].reason, /Missing dependency/);
  assert.match(check([node("a", "x=x")]).unresolved[0], /Missing conclusion/);
  const unused = check([end(), node("side", "x^25=1", "absent")]);
  assert.equal(unused.targetStatus, "established");
  assert.equal(unused.status, "incomplete");
  assert.deepEqual(unused.unused, ["side"]);
  assert.match(row(unused, "side").reason, /Missing dependency/);
});

test("normalized duplicates, circular premises, domain or quantifier drift and target mismatch", () => {
  const duplicate = check([node("a", "x ≥ 0"), node("b", "(x)>=0", "a"), end("b")]);
  assert.match(row(duplicate, "a").reason, /Duplicate/);
  assert.equal(duplicate.status, "incomplete");
  const circular = check([end()], { assumptions: ["0 <= x^2"] });
  assert.match(circular.unresolved.join(" "), /Circular/);
  assert.equal(circular.status, "incomplete");
  assert.equal(check([node("a", base.claim), end("a")]).status, "incomplete");
  assert.equal(check([node("a", "x>0"), end("a")], { assumptions: ["x>0"] }).status, "incomplete");
  for (const change of [{ quantifier: "exists" }, { domain: "integer" }]) {
    const result = check([{ ...node("a", "x=x"), ...change }, end("a")]);
    assert.equal(result.status, "incomplete");
    assert.match(row(result, "a").reason, /Changed/);
  }
  const mismatch = check([node("goal", "x=x")]);
  assert.equal(mismatch.targetStatus, "established");
  assert.equal(mismatch.status, "incomplete");
  assert.match(mismatch.nodes[0].reason, /normalized target/);
});

test("helpers cannot remove eligible cells; original target and assumption exclusions remain in force", () => {
  const hole = check([node("a", "(1/x)^0=1"), end("a")]);
  assert.equal(hole.targetStatus, "established");
  assert.equal(hole.status, "incomplete");
  assert.equal(row(hole, "a").undefinedCells, 1);
  assert.deepEqual(row(hole, "a").counterexample.point, ["0", "1"]);
  const guarded = check([node("a", "x!=0"), node("goal", "x/x=1", "a")],
    { claim: "x/x=1", assumptions: ["1/(x-2)!=0"] });
  assert.equal(guarded.status, "established");
  assert.equal(guarded.excludedByTarget, 1);
  assert.deepEqual(guarded.exclusions, ["x != 0", "(x - 2) != 0"]);
  const hidden = check([node("a", "x/x=1"), node("goal", "x!=0", "a")], { claim: "x!=0" });
  assert.equal(hidden.status, "refuted");
  assert.deepEqual(hidden.counterexample.point, ["0", "1"]);
});

test("solve compares whole solution sets, including irrational points and nonsolution holes", () => {
  const problem = { quantifier: "solve", claim: "x^2=2" };
  const solve = claim => check([node("a", claim), node("goal", problem.claim, "a")], problem);
  assert.equal(solve("2*x*x=4").status, "established");
  const lost = solve("x^2=-1");
  assert.equal(lost.targetStatus, "established");
  assert.equal(lost.chainStatus, "refuted");
  assert.ok(row(lost, "a").counterexample.lower);
  assert.deepEqual(lost.rootPolynomial, ["1", "0", "-1", "0", "-2"]); // (x²-2)(x²+1)
  assert.match(row(solve("x*(x^2-2)=0"), "a").reason, /Gained/);
  assert.match(row(solve("(x^2-2)/x=0"), "a").reason, /hole/);
  const none = check([node("a", "1=2"), node("goal", "x^2=-1", "a")], { ...problem, claim: "x^2=-1" });
  assert.equal(none.status, "established");
  assert.equal(none.solutionCells, 0);
});

test("exists requires a common witness across the full DAG, not independent branch witnesses", () => {
  const problem = { quantifier: "exists", claim: "x^2=2" };
  const join = claim => check([node("p", "x>0"), node("left", "x!=0", "p"), node("right", claim),
    node("goal", problem.claim, "left", "right")], problem);
  const good = join("x>1");
  assert.equal(good.status, "established");
  assert.ok(row(good, "goal").witness.upper);
  assert.deepEqual(good.witness, row(good, "goal").witness);
  assert.notDeepEqual(good.witness, good.targetWitness);
  const bad = join("x<0");
  assert.equal(bad.targetStatus, "established");
  assert.equal(bad.status, "incomplete");
  assert.equal(bad.witness, undefined);
  assert.match(row(bad, "goal").reason, /No common/);
  const no = check([node("goal", "x^2<0")], { ...problem, claim: "x^2<0" });
  assert.equal(no.status, "refuted");
});

test("empty domains, inconsistent premises, open labels and exact work limits are not proofs", () => {
  for (const quantifier of ["forall", "exists", "solve"]) {
    const empty = check([end()], { quantifier, assumptions: ["x>1", "x<0"] });
    assert.equal(empty.status, "incomplete");
    assert.equal(empty.assumptionCells, 0);
    const hole = check([node("goal", "x/x=1")], { quantifier, claim: "x/x=1", assumptions: ["x=0"] });
    assert.equal(hole.status, "incomplete");
    assert.equal(hole.assumptionCells, 1);
    assert.equal(hole.eligibleCells, 0);
  }
  const open = check([end()], { obligations: ["goal", "already checked"] });
  assert.equal(open.status, "incomplete");
  assert.deepEqual(open.unresolved, ["goal", "already checked"]);
  const cap = check([node("a", "x^25=1"), end("a")]);
  assert.equal(cap.targetStatus, "established");
  assert.equal(cap.status, "unsupported");
  assert.equal(check([node("goal", "x^25=1")], { claim: "x^25=1" }).status, "unsupported");
});

test("other domains require independent unconditional polynomial forall certificates", () => {
  const problem = { variables: ["x", "y"], claim: "(x-y)^2>=0" };
  const nodes = [node("a", "x^2+y^2>=0"), node("goal", problem.claim, "a")];
  const result = check(nodes, problem);
  assert.equal(result.status, "established");
  assert.ok(result.nodes.every(item => item.method));
  assert.equal(check(nodes, { ...problem, domain: "integer" }).status, "established");
  assert.equal(check(nodes, { ...problem, quantifier: "exists" }).status, "unsupported");
  assert.equal(check(nodes, { ...problem, assumptions: ["x>0"] }).status, "unsupported");
  assert.equal(check([node("a", "x/y=x/y"), nodes[1]], problem).status, "unsupported");
  assert.equal(check([node("a", "x>y"), nodes[1]], problem).status, "unsupported");
});

test("reject invalid ids, malformed fields, sparse or oversized lists and supplied verdicts without invoking getters", () => {
  for (const id of ["", "é", "a b", "a".repeat(33), 1]) assert.throws(() => check([end()], {}, { conclusion: id }));
  const limit = Array.from({ length: 12 }, (_, i) => node(`n${i}`, `x+${i}=x+${i}`));
  limit[11] = end(...limit.slice(0, 11).map(item => item.id));
  assert.equal(check(limit).status, "established");
  for (const nodes of [[], [...limit, node("extra", "x=x")], [end(), end()], [end("a", "a")],
    [end(...Array.from({ length: 13 }, (_, i) => `a${i}`))], [node("a", "y=1")], [node("a", "x")],
    [{ ...end(), domain: "complex" }], [{ ...end(), quantifier: "some" }], [{ ...end(), checked: true }],
    [{ ...end(), evidence: {} }], [{ ...end(), dependsOn: undefined }], [Object.create(end())],
    [new Proxy(end(), {})], new Array(1), Object.assign([end()], { status: "established" })]) {
    assert.throws(() => check(nodes));
  }
  assert.throws(() => check([end()], {}, { status: "established" }));
  let read = false;
  const getter = { enumerable: true, get() { read = true; return "goal"; } };
  assert.throws(() => check([Object.defineProperty(end(), "id", getter)]));
  assert.throws(() => check(Object.defineProperty([end()], 0, getter)));
  assert.throws(() => argument(Object.defineProperty({ problem: base, nodes: [end()] }, "conclusion", getter)));
  assert.equal(read, false);
});

test("firstIssue follows dependencies with stable ties; blockers are direct and not refutations", () => {
  const nodes = [end("left", "right", "ok"), node("left", "x^2>0", "root"),
    node("right", "x<0"), node("ok", "x=x"), node("root", "x>0")];
  const result = check(nodes);
  assert.deepEqual(result.firstIssue, { id: "right", status: "refuted", reason: row(result, "right").reason });
  assert.equal(check([...nodes].reverse()).firstIssue.id, "root");
  assert.deepEqual(row(result, "goal").blockedBy, ["left", "right"]);
  assert.deepEqual(row(result, "left").blockedBy, ["root"]);
  for (const id of ["goal", "left"]) {
    const item = row(result, id);
    assert.equal(item.status, "incomplete");
    assert.equal(item.checked, false);
    assert.equal(item.counterexample, undefined);
  }
  for (const id of ["right", "root", "ok"]) {
    assert.equal(row(result, id).checked, true);
    assert.equal(row(result, id).blockedBy, undefined);
  }
  assert.match(result.scope, /not chronology.*necessity/);
  assert.equal(check([end()]).firstIssue, undefined);
});

test("simultaneous corrections preserve the original and expose a previously blocked secondary error", () => {
  const nodes = [end("b", "c"), node("b", "x^2>0", "a"), node("c", "x=x", "a"), node("a", "x>0")];
  const original = check(nodes);
  const corrections = [{ id: "a", claim: "x*x>=0" }];
  const { repair, ...unchanged } = check(nodes, {}, { corrections, problemId: original.problemId });
  assert.deepEqual(unchanged, original);
  assert.equal(original.firstIssue.id, "a");
  assert.deepEqual(repair.changedIds, ["a"]);
  assert.deepEqual(repair.affectedIds, ["goal", "b", "c", "a"]);
  const { revised } = repair;
  assert.equal(revised.problemId, original.problemId);
  assert.equal(revised.firstIssue.id, "b");
  assert.equal(revised.chainStatus, "refuted");
  assert.equal(revised.targetStatus, "established");
  assert.equal(revised.status, "incomplete");
  assert.deepEqual(row(revised, "b").counterexample.point, ["0", "1"]);
  assert.deepEqual(row(revised, "goal").blockedBy, ["b"]);
  assert.equal(row(revised, "c").status, "established");
  corrections.push({ id: "b", claim: "x=x" }, { id: "c", claim: "x^2+1>0" });
  const fixed = check(nodes, {}, { corrections });
  assert.equal(fixed.repair.revised.status, "established");
  assert.equal(fixed.repair.revised.firstIssue, undefined);
  assert.equal(fixed.chainStatus, "refuted");
  assert.deepEqual(check(nodes), original);
  const open = check(nodes, { obligations: ["independent check"] }, { corrections });
  assert.equal(open.repair.revised.chainStatus, "established");
  assert.equal(open.repair.revised.status, "incomplete");
  assert.deepEqual(open.repair.revised.unresolved, ["independent check"]);
  assert.equal(open.unresolved.at(-1), "independent check");
});

test("a fresh exists join needs a common witness; a changed helper also invalidates independent duplicates", () => {
  const problem = { quantifier: "exists", claim: "x^2=2" };
  const nodes = [node("goal", problem.claim, "l", "r"), node("l", "x!=0", "p"), node("r", "x<0"), node("p", "x>0")];
  const fix = claim => check(nodes, problem, { corrections: [{ id: "p", claim }] });
  const good = fix("x<1");
  assert.equal(good.firstIssue.id, "goal");
  assert.equal(row(good, "goal").checked, true);
  assert.equal(good.witness, undefined);
  assert.deepEqual(good.repair.affectedIds, ["goal", "l", "p"]);
  const { revised } = good.repair;
  assert.equal(revised.status, "established");
  assert.deepEqual(revised.witness, row(revised, "goal").witness);
  assert.ok(revised.witness.lower && revised.rootPolynomial);
  assert.deepEqual(revised, check([...nodes.slice(0, 3), node("p", "x<1")], problem));
  const bad = fix("x>1").repair.revised;
  assert.equal(bad.chainStatus, "refuted");
  assert.match(bad.firstIssue.reason, /No common/);
  const duplicate = fix("0>x").repair.revised;
  assert.equal(duplicate.status, "incomplete");
  assert.match(row(duplicate, "r").reason, /Duplicate/);
  assert.deepEqual(row(duplicate, "goal").blockedBy, ["l", "r"]);
});

test("repairs cannot erase graph defects, changed domains, target exclusions or work limits", () => {
  const corrections = [{ id: "a", claim: "x=x" }];
  for (const nodes of [
    [end(), node("a", "x>0")], [node("a", "x>0")], [end("a"), node("a", "x>0", "absent")],
    [end("a"), node("a", "x>0", "b"), node("b", "x!=0", "a")],
    [end("a"), { ...node("a", "x>0"), domain: "integer" }],
    [end("a"), { ...node("a", "x>0"), quantifier: "exists" }],
    [node("goal", "x>=0", "a"), node("a", "x>0")],
  ]) {
    const { revised } = check(nodes, {}, { corrections }).repair;
    assert.equal(revised.status, "incomplete");
    assert.ok(revised.unresolved.length);
    assert.ok(revised.nodes.filter(item => item.status !== "established").every(item => !item.checked));
  }
  const guarded = check([node("goal", "x/x=1", "a"), node("a", "x>1")],
    { claim: "x/x=1", assumptions: ["1/(x-2)!=0"] }, { corrections: [{ id: "a", claim: "x!=0" }] });
  assert.deepEqual(guarded.repair.revised.exclusions, guarded.exclusions);
  assert.equal(guarded.repair.revised.excludedByTarget, 1);
  const capped = check([end("a"), node("a", "x>0")], {}, { corrections: [{ id: "a", claim: "x^25=1" }] });
  assert.equal(capped.chainStatus, "refuted");
  assert.equal(capped.repair.revised.status, "unsupported");
  assert.equal(capped.repair.revised.firstIssue.status, "unsupported");
  assert.equal(row(capped.repair.revised, "a").checked, false);
});

test("reject malformed corrections, normalized no-ops and problem or structure changes without traps", () => {
  const nodes = [end("a"), node("a", "x>=0")];
  const request = { problem: base, nodes, conclusion: "goal" };
  const patch = { id: "a", claim: "x=x" };
  let calls = 0;
  const trap = () => { calls++; throw new Error("unexpected trap"); };
  const getter = { enumerable: true, get: trap };
  const proxy = value => new Proxy(value, { get: trap, ownKeys: trap, getPrototypeOf: trap, getOwnPropertyDescriptor: trap });
  for (const corrections of [
    undefined, null, {}, [], [patch, patch, patch, patch], [patch, patch], new Array(1),
    Object.assign([patch], { status: "established" }), Object.defineProperty([patch], 0, getter),
    proxy([patch]), [proxy(patch)], [Object.create(patch)], [Object.defineProperty({ ...patch }, "claim", getter)],
    [Object.defineProperty({ ...patch }, "id", { enumerable: false })], [{ ...patch, [Symbol()]: 1 }],
    [{ claim: "x=x" }], [{ id: "a" }], [{ ...patch, id: "missing" }], [{ ...patch, id: "goal" }],
    ...["status", "checked", "dependsOn", "domain", "problem", "quantifier", "assumptions", "conclusion"]
      .map(key => [{ ...patch, [key]: true }]),
    ...["x>=0", "(x) ≥ 0", "0<=x", "x", "y=0", "", undefined, proxy({})].map(claim => [{ ...patch, claim }]),
  ]) {
    const args = { ...request, corrections };
    assert.throws(() => argument(args));
    assert.match(compute({}, { operation: "argument", ...args }), /^Reasoning error:/);
  }
  assert.throws(() => argument(Object.defineProperty({ ...request }, "corrections", getter)));
  assert.match(compute({}, Object.defineProperty({ operation: "argument", ...request }, "corrections", getter)), /^Reasoning error:/);
  assert.equal(calls, 0);
  const problemId = check(nodes).problemId;
  assert.throws(() => check(nodes, { assumptions: ["x>1"] }, { problemId, corrections: [patch] }), /problemId/);
  assert.throws(() => check([...nodes, nodes[1]], {}, { corrections: [patch] }), /Duplicate node/);
});

test("public compute restricts corrections to argument and keeps original verdicts in every report", () => {
  const corrections = [{ id: "a", claim: "x=x" }];
  const args = { operation: "argument", problem: base, nodes: [end("a"), node("a", "x>0")], conclusion: "goal", corrections };
  const schema = REASONING_FIELDS.corrections;
  assert.deepEqual([schema.minItems, schema.maxItems], [1, 3]);
  assert.deepEqual(schema.items.required, ["id", "claim"]);
  assert.equal(schema.items.additionalProperties, false);
  for (const report of ["evidence", "compact", "bundle"]) {
    const json = compute({}, { ...args, report });
    assert.ok(Buffer.byteLength(json) < 74000);
    const { result, bundle, evidence } = JSON.parse(json);
    assert.equal(evidence.kind, "argument");
    assert.equal(result.chainStatus, "refuted");
    assert.deepEqual(row(result, "goal").blockedBy, ["a"]);
    assert.equal(result.repair.revised.status, "established");
    if (report === "bundle") {
      assert.equal(bundle.established.chainStatus, "refuted");
      assert.deepEqual(bundle.unresolved, result.unresolved);
    }
  }
  assert.match(compute({}, { ...args, report: "brief" }), /^Reasoning error:/);
  for (const operation of ["resolve", "problem", "repair", "analyze", "simplify"]) {
    assert.match(compute({}, { operation, corrections }), /corrections/);
  }
});

test("large evidence fails closed without losing the original report or overflowing the bundle", () => {
  const missing = Array.from({ length: 12 }, (_, i) => `missing${i}`.padEnd(32, "z"));
  const make = spaces => Array.from({ length: 12 }, (_, i) =>
    node(i ? `n${i}` : "goal", "\u3000".repeat(spaces) + (i ? `x=${i}` : base.claim), ...missing));
  const problem = { ...base, obligations: Array(8).fill("字".repeat(120)) };
  const request = { operation: "argument", problem, conclusion: "goal", report: "bundle" };
  const corrections = [{ id: "n1", claim: "x=x" }];
  const capped = check(make(500), problem, { corrections });
  assert.equal(capped.status, "unsupported");
  assert.equal(capped.repair.revised.status, "unsupported");
  assert.deepEqual(capped.repair.changedIds, ["n1"]);
  assert.deepEqual(capped.unresolved.slice(1), problem.obligations);
  const size = Buffer.byteLength(JSON.stringify(check(make(0), problem)));
  const nodes = make(Math.floor((33000 - size) / 36));
  const before = check(nodes, problem);
  assert.equal(before.status, "incomplete");
  const json = compute({}, { ...request, nodes, corrections });
  assert.ok(Buffer.byteLength(json) < 74000);
  const { result, bundle } = JSON.parse(json);
  assert.equal(result.repair.revised.status, "unsupported");
  assert.match(result.repair.revised.unresolved[0], /limit/);
  assert.deepEqual(result.nodes, before.nodes);
  assert.deepEqual(bundle.unresolved, before.unresolved);
});
