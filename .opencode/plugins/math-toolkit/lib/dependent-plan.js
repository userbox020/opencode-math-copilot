import { isDeepStrictEqual as same } from "node:util";
import { compile } from "./algebra.js";
import { compoundCompiler, reduceCompound } from "./compound-reduction.js";
import { firstCompoundChart } from "./compound-solve.js";
import { construct } from "./construct.js";
import { elementaryCompiler, reduceClaim, Unsupported } from "./elementary-reduction.js";
import { prepareProblem } from "./problem.js";
import { realPartition } from "./real-audit.js";

const comparison = /!=|<=|>=|[≤≥≠=<>]/;
const named = /(?:sqrt|log|ln|exp)\s*\(/;
const maxDepth = 4, maxNodes = 32;

function split(text) {
  const match = comparison.exec(text);
  const sides = text.split(comparison).map(s => s.trim());
  if (sides.length !== 2 || sides.some(s => !s)) throw new Unsupported("Expected one whole comparison.");
  const relation = ({ "≤": "<=", "≥": ">=", "≠": "!=" })[match[0]] ?? match[0];
  return { sides, relation };
}

// A prefix and a final ')' alone would also match exp(x)+(1).
function call(text) {
  const prefix = /^(exp|log|ln)\s*\(/.exec(text);
  if (!prefix) return;
  let depth = 1;
  for (let i = prefix[0].length; i < text.length; i++) {
    if (text[i] === "(") depth++;
    if (text[i] !== ")" || --depth) continue;
    if (i !== text.length - 1) return;
    const arg = text.slice(prefix[0].length, i).trim();
    if (!arg) throw new Unsupported("Empty function argument.");
    return { name: prefix[1], arg };
  }
  throw new Unsupported("Unclosed function argument.");
}

function rational(text) {
  if (/[A-Za-z]\s*[A-Za-z(]/.test(text)) throw new Unsupported("Use single letters and explicit products.");
  return compile(text, true);
}

// Keep ordinary literal powers (and their zero-power guards) in algebra.
function powerPair(sides) {
  const pair = sides.map(s => /^(?:\d+|\(\s*\d+(?:\s*\/\s*\d+)?\s*\))\s*\^\s*\(([\s\S]*)\)$/.exec(s));
  return pair.every(Boolean) && pair.some(m => !/^[+-]?\s*\d+$/.test(m[1].trim()));
}

function primitive(text) {
  if (!named.test(text) && !powerPair(split(text).sides)) return { rule: "construct", item: rational(text) };
  let item;
  try {
    item = elementaryCompiler()(text);
  } catch (error) {
    if (!(error instanceof Unsupported)) throw error;
    return { rule: "compound_solve", item: compoundCompiler()(text) };
  }
  reduceClaim(item); // Reject unsupported function pairs before dispatch.
  return { rule: "elementary_solve", item };
}

function plan(text, seen = new Set()) {
  if (seen.size > maxDepth || seen.size >= maxNodes || seen.has(text)) {
    throw new Unsupported("Dependent reduction cycle or depth limit.");
  }
  seen.add(text);
  const { sides, relation } = split(text);
  const calls = sides.map(call);
  const inverse = calls.map(c => c && c.name !== "exp" ? call(c.arg) : null);
  let rule, reason, args;
  if (inverse.some(c => c?.name === "exp")) {
    rule = "log_exp_inverse";
    reason = "For each defined real A, exp(A) > 0 and log(exp(A)) = A. Keep every guard on A.";
    args = sides.map((s, i) => inverse[i]?.name === "exp" ? inverse[i].arg : s);
  } else if (sides.every((s, i) => s === "1" || calls[i]?.name === "exp") &&
      (calls.some(c => c && named.test(c.arg)) || powerPair(calls.map(c => c?.arg ?? "0")))) {
    rule = "exp_monotonicity";
    reason = "exp is strictly increasing on the reals and exp(0) = 1. Preserve order and definedness.";
    args = calls.map(c => c ? c.arg : "0");
  } else {
    if (seen.size === 1) throw new Unsupported("Expected a nested whole-side exponential reduction.");
    const { rule, item } = primitive(text);
    return { text, rule, item, relation, normalized: item.normalized, variables: item.variables, exclusions: item.exclusions };
  }
  const child = plan(args.join(` ${relation} `), seen);
  const guards = [...child.exclusions];
  const normalized = split(child.normalized).sides.map((s, i) => {
    if (rule === "exp_monotonicity") return calls[i] ? `exp(${s})` : "1";
    if (inverse[i]?.name !== "exp") return s;
    guards.push(`exp(${s}) > 0`);
    return `${calls[i].name}(exp(${s}))`;
  }).join(` ${relation} `);
  return { text, rule, reason, child, relation, normalized, variables: child.variables, exclusions: guards };
}

export function prepareDependent(problem, problemId) {
  let first = true;
  const prepared = prepareProblem(problem, problemId, text => {
    if (!text.trim() || text.length > 512 || !comparison.test(text)) throw new Error("Expected a comparison of 1..512 characters.");
    try {
      if (!first) return rational(text);
      first = false;
      return plan(text);
    } catch (error) {
      throw new Unsupported(error.message);
    }
  });
  const { variables, domain, quantifier } = prepared.problem;
  if (variables.length !== 1 || domain !== "real" || quantifier !== "solve") {
    throw new Unsupported("Dependent solving requires one real variable and quantifier solve.");
  }
  return prepared;
}

function ensure(ok) {
  if (!ok) throw new Error("Dependent reduction and original-input replay disagree.");
}

// Independently lift the child comparison back to the two original sides.
// Only remove whitespace after the leaf parser has validated all tokens.
function lift(parent, child, guards) {
  const original = split(parent.text), reduced = split(child.text);
  ensure(original.relation === reduced.relation);
  const normalized = split(child.normalized).sides;
  let changed = false;
  for (const [i, side] of original.sides.entries()) {
    const src = side.replace(/\s/g, ""), arg = reduced.sides[i].replace(/\s/g, "");
    if (parent.rule === "exp_monotonicity") {
      if (src === "1") ensure(arg === "0");
      else {
        ensure(src === `exp(${arg})`);
        changed = true;
      }
    } else if (src !== arg) {
      ensure(parent.rule === "log_exp_inverse" && (src === `log(exp(${arg}))` || src === `ln(exp(${arg}))`));
      guards.add(`exp(${normalized[i]}) > 0`);
      changed = true;
    }
  }
  ensure(changed);
}

// Different constructions can give different isolators of the same ordered
// squarefree roots. Verify sign changes at the reported exact fractions.
function signAt(polynomial, point) {
  const [x, q] = point.map(BigInt);
  ensure(q > 0n);
  let n = 0n, d = 1n;
  for (const coefficient of polynomial) {
    n = n * x + BigInt(coefficient) * d;
    d *= q;
  }
  return n < 0n ? -1 : n > 0n ? 1 : 0;
}

function before([a, b], [c, d]) {
  return BigInt(a) * BigInt(d) < BigInt(c) * BigInt(b);
}

// Keep the primitive's actual checks, not newly minted checked flags. Only
// the final coverage summary is replaced by the parent's replay.
export function childSteps(result) {
  const steps = result.derivation;
  ensure(result.rechecked === true && steps.every(step => step.checked === true));
  ensure(steps.at(-1)?.rule === "original_recheck" && steps.at(-2)?.rule === "sign_chart");
  return steps.slice(0, -1).map(step => step.rule === "constant" && !step.reason
    ? { ...step, reason: step.identicallyZero ? "The polynomial vanishes identically." : "A nonzero constant has no roots." }
    : step);
}

// Recompute truth on every leaf cell, including omissions. Neither the leaf's
// checked flags nor a list of candidate roots establishes coverage.
function coverage(leaf, prepared, report, steps) {
  const { item, rule } = leaf;
  // Rebuild the paired strategy and primary union from the leaf, not its report.
  const compound = rule === "compound_solve" && item.kind === "sqrt"
    ? firstCompoundChart({ claim: item, problem: prepared.problem, assumptions: prepared.assumptions }) : null;
  const reduction = compound?.reduction ?? (rule === "compound_solve" ? reduceCompound({ claim: item, problem: prepared.problem })
    : rule === "elementary_solve" ? reduceClaim(item) : { columns: [item], truth: row => row.truth[0] });
  ensure(steps.every(step => step.checked === true && step.reason));
  if (rule === "construct") {
    // Construction owns its exact polynomial rendering and factor witnesses.
    // Replay those from the original child rather than parsing display text.
    const replay = construct({ problem: { ...prepared.problem, claim: leaf.text } });
    ensure(same(steps, childSteps(replay)));
  } else {
    const expected = reduction.steps ?? [reduction.step];
    ensure(steps.length === expected.length + 2 && steps[0].rule === "original_domain");
    ensure(expected.every((step, i) => same(steps[i + 1], { ...step, checked: true })));
  }
  const columns = compound?.cuts ?? [...reduction.columns, ...prepared.assumptions];
  const original = compound?.original;
  const rows = compound?.rows ?? realPartition(columns);
  const chart = steps.at(-1);
  ensure(chart.rule === "sign_chart" && chart.cells === rows.length);
  if (rule !== "construct") ensure(chart.truth.length === rows.length);
  let eligible = 0, included = 0, cuts = 0, polynomial, previous;
  for (const [i, row] of rows.entries()) {
    const { cell } = row;
    const claim = reduction.truth(row), assumptions = row.truth.slice(reduction.columns.length, columns.length);
    if (original) {
      const raw = row.signs.slice(columns.length);
      ensure(same(original.evaluate(raw), { claim, assumptions }));
      if (claim !== null && original.exactOrder) ensure(original.exactOrder(raw) === reduction.exactOrder(row.signs));
    }
    if (rule !== "construct") ensure(same(chart.truth[i], [claim, ...assumptions]));
    if (cell.kind === "root") {
      const root = report.roots[cuts++];
      ensure(root.id === `r${cuts}` && root.claim === claim && same(root.assumptions, assumptions));
      ensure(same(root.point, cell.point));
      if (previous) ensure(before(previous, root.point ?? root.lower));
      previous = root.point ?? root.upper;
      if (!cell.point) {
        polynomial = cell.polynomial;
        ensure(before(root.lower, root.upper) && signAt(polynomial, root.lower) * signAt(polynomial, root.upper) === -1);
      }
    }
    if (claim === null || !assumptions.every(t => t === true)) continue;
    eligible++;
    if (!claim) continue;
    const solution = report.solutionCells[included++];
    ensure(solution.kind === cell.kind);
    if (cell.kind === "root") ensure(solution.root === `r${cuts}`);
    else {
      ensure(solution.open === true && solution.lower === (cuts ? `r${cuts}` : "-infinity"));
      ensure(solution.upper === (i === rows.length - 1 ? "+infinity" : `r${cuts + 1}`));
    }
  }
  ensure(rows.length === report.cellCount && cuts === report.roots.length && same(polynomial, report.rootPolynomial));
  ensure(eligible === report.eligibleCellCount && included === report.solutionCells.length);
  return eligible ? "established" : "open";
}

export function replayDependent(prepared, report) {
  const { problem, claim, problemId, exclusions } = prepared;
  ensure(report.problemId === problemId && report.variable === problem.variables[0] && report.expression === problem.claim);
  ensure(report.relation === claim.relation && same(report.assumptions, problem.assumptions));
  const path = [];
  for (let part = claim; part; part = part.child) {
    ensure(path.length <= maxDepth && !path.includes(part));
    path.unshift(part);
  }
  const nodes = report.dependencies;
  ensure(nodes.length === path.length && nodes.length <= maxNodes);
  const status = coverage(path[0], prepared, report, report.derivation.slice(path.length, -1));
  const empty = status === "open";
  ensure(report.emptyDomain === empty && report.status === (empty || problem.obligations.length ? "incomplete" : "solved"));
  ensure(same(report.unresolved.slice(0, problem.obligations.length), problem.obligations));
  ensure(report.unresolved.length === problem.obligations.length + Number(empty));
  const replay = report.derivation.at(-1);
  ensure(replay.rule === "original_recheck" && replay.checkedCells === report.cellCount &&
    replay.included === report.solutionCells.length && replay.omitted === report.cellCount - replay.included);
  const guards = new Set(path[0].item.exclusions);
  for (const [i, part] of path.entries()) {
    const node = nodes[i], step = report.derivation[path.length - i - 1];
    ensure(node.id === `dep:${i + 1}` && same(node.dependsOn, i ? [`dep:${i}`] : []));
    ensure(node.claim === part.text && node.rule === part.rule && node.status === status);
    ensure(step.rule === part.rule && (empty || node.reason === step.reason));
    if (i) {
      ensure(step.comparison === part.text && step.result === path[i - 1].text);
      lift(part, path[i - 1], guards);
    }
  }
  for (const item of prepared.assumptions) for (const guard of item.exclusions) guards.add(guard);
  ensure(same([...guards], exclusions) && same(report.exclusions, exclusions));
}
