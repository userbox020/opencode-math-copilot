import { isProxy } from "node:util/types";
import { createCompiler } from "./algebra.js";
import { discoverCertificate } from "./discover-certificate.js";
import { prepareProblem } from "./problem.js";
import { realPartition } from "./real-audit.js";

function data(object, key) {
  const field = Object.getOwnPropertyDescriptor(object, key);
  if (!field?.enumerable || !Object.hasOwn(field, "value") || field.value === undefined) {
    throw new Error("Expected own argument data fields.");
  }
  return field.value;
}

function record(value, keys) {
  if (!value || typeof value !== "object" || isProxy(value) || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    throw new Error("Expected a plain argument object.");
  }
  const copy = Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    if (!keys.includes(key)) throw new Error(`Use only ${keys.join(", ")}.`);
    copy[key] = data(value, key);
  }
  return copy;
}

function list(value, name, min, max = 12) {
  if (isProxy(value) || !Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype ||
      value.length < min || value.length > max || Reflect.ownKeys(value).length !== value.length + 1) {
    throw new Error(`${name} must be a dense array of ${min}..${max} items.`);
  }
  return Array.from({ length: value.length }, (_, i) => data(value, i));
}

function identifier(value) {
  if (typeof value !== "string" || !/^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(value)) {
    throw new Error("Use an ASCII id starting with a letter, at most 32 letters, digits, underscores or hyphens.");
  }
  return value;
}

// Syntactic repetition, including a comparison written backwards. Logical
// equivalence alone would misclassify every valid solve step as a duplicate.
function keyOf({ normalized, relation }) {
  const [left, right] = normalized.split(` ${relation} `);
  const reverse = { "=": "=", "!=": "!=", "<": ">", ">": "<", "<=": ">=", ">=": "<=" };
  return left <= right ? normalized : `${right} ${reverse[relation]} ${left}`;
}

function graph(input, prepared, compile, report) {
  const { problem, claim, assumptions } = prepared;
  const nodes = new Map(), claims = new Map(), premises = new Set(assumptions.map(keyOf));
  if (premises.has(keyOf(claim))) report.unresolved.push("Circular assumption: the target is already a premise.");
  if (premises.size !== assumptions.length) report.unresolved.push("Duplicate assumption.");
  for (const value of list(input.nodes, "nodes", 1)) {
    const spec = record(value, ["id", "claim", "dependsOn", "domain", "quantifier"]);
    const id = identifier(spec.id);
    if (nodes.has(id)) throw new Error(`Duplicate node id: ${id}.`);
    const dependsOn = "dependsOn" in spec ? list(spec.dependsOn, "dependsOn", 0).map(identifier) : [];
    if (new Set(dependsOn).size !== dependsOn.length) throw new Error("Use unique dependency ids.");
    if ("domain" in spec && !["real", "integer"].includes(spec.domain)) throw new Error("Invalid node domain.");
    if ("quantifier" in spec && !["forall", "exists", "solve"].includes(spec.quantifier)) {
      throw new Error("Invalid node quantifier.");
    }
    const item = compile(spec.claim, true);
    if (!item.relation || item.variables.some(v => !problem.variables.includes(v))) {
      throw new Error("Node claims must be comparisons using only declared variables.");
    }
    const row = { id, claim: spec.claim, dependsOn, status: "incomplete", checked: false };
    const issues = [];
    if ("domain" in spec && spec.domain !== problem.domain) issues.push("Changed domain.");
    if ("quantifier" in spec && spec.quantifier !== problem.quantifier) issues.push("Changed quantifier.");
    const key = keyOf(item);
    if (premises.has(key)) issues.push("Circular claim repeats an original assumption.");
    if (id !== report.conclusion && key === keyOf(claim)) issues.push("Circular use of the target as a helper.");
    if (claims.has(key)) {
      const other = claims.get(key);
      issues.push(`Duplicate claim of ${other.row.id}.`);
      other.issues.push(`Duplicate claim of ${id}.`);
    }
    const node = { spec, row, issues, item, ancestors: new Set() };
    claims.set(key, node);
    nodes.set(id, node);
    report.nodes.push(row);
  }

  const final = nodes.get(report.conclusion);
  if (!final) report.unresolved.push(`Missing conclusion: ${report.conclusion}.`);
  else if (final.item.normalized !== claim.normalized) final.issues.push("Conclusion does not match the normalized target.");

  // Compute the closure from EVERY node, even disconnected components.
  // A vertex belongs to a cycle iff it occurs in its own strict closure.
  for (const { row, issues, ancestors } of nodes.values()) {
    function visit(id) {
      if (ancestors.has(id) || !nodes.has(id)) return;
      ancestors.add(id);
      nodes.get(id).row.dependsOn.forEach(visit);
    }
    for (const id of row.dependsOn) {
      if (!nodes.has(id)) issues.push(`Missing dependency: ${id}.`);
      else visit(id);
    }
    if (ancestors.has(row.id)) issues.push("Dependency cycle.");
  }
  const reachable = [];
  for (const node of nodes.values()) {
    const { row, issues } = node;
    if (node === final || final?.ancestors.has(row.id)) reachable.push(node);
    else {
      report.unused.push(row.id);
      issues.push("Unused claim.");
    }
    if (issues.length) row.reason = issues.join(" ");
  }
  // In the acyclic part each parent has strictly fewer ancestors.
  reachable.sort((a, b) => a.ancestors.size - b.ancestors.size);
  return { nodes, reachable };
}

function realChecks(prepared, reachable, report) {
  const original = [prepared.claim, ...prepared.assumptions];
  const columns = new Map(reachable.map(({ row }, i) => [row.id, original.length + i]));
  let cells, failure;
  try {
    cells = realPartition([...original, ...reachable.map(node => node.item)]);
  } catch (error) {
    // The target can still be decided independently. Never use a partial
    // partition to certify a step or approximate the omitted statements.
    failure = error.message;
    try {
      cells = realPartition(original);
    } catch (targetError) {
      report.targetStatus = "unsupported";
      report.targetReason = targetError.message;
      return () => ({ status: "unsupported", reason: failure });
    }
  }
  const assumed = cells.filter(({ truth }) => prepared.assumptions.every((_, i) => truth[i + 1] === true));
  const eligible = assumed.filter(({ truth }) => truth[0] !== null);
  const solutions = eligible.filter(({ truth }) => truth[0]);
  Object.assign(report, {
    checkedCells: cells.length, assumptionCells: assumed.length, eligibleCells: eligible.length,
    excludedByTarget: assumed.length - eligible.length, solutionCells: solutions.length,
  });
  function example({ cell }) {
    if (cell.point || cell.sample) return { point: cell.point ?? cell.sample };
    report.rootPolynomial = cell.polynomial;
    return { lower: cell.lower, upper: cell.upper };
  }
  const { quantifier } = report;
  if (!eligible.length) {
    report.targetStatus = "incomplete";
    report.targetReason = assumed.length ? "Empty domain after original exclusions." : "No cell satisfies all assumptions.";
  } else if (quantifier === "forall" && solutions.length !== eligible.length) {
    report.targetStatus = "refuted";
    report.targetReason = "Counterexample to the original target.";
    report.counterexample = example(eligible.find(({ truth }) => !truth[0]));
  } else if (quantifier === "exists" && !solutions.length) {
    report.targetStatus = "refuted";
    report.targetReason = "No eligible witness for the original target.";
  } else {
    report.targetStatus = "established";
    if (quantifier === "exists") report.targetWitness = example(solutions[0]);
  }

  return ({ row, ancestors }) => {
    if (failure) return { status: "unsupported", reason: failure };
    if (!eligible.length) return { status: "incomplete", reason: report.targetReason };
    const index = columns.get(row.id);
    const undefinedCells = eligible.filter(({ truth }) => truth[index] === null).length;
    if (quantifier === "exists") {
      // Keep every possible witness until the join, not one independently
      // chosen point per parent and not just the immediate parents' claims.
      const required = [index, ...Array.from(ancestors, id => columns.get(id))];
      const common = eligible.find(({ truth }) => required.every(i => truth[i] === true));
      return common
        ? { status: "established", undefinedCells, witness: example(common), reason: "Common witness for the entire dependency closure." }
        : { status: "refuted", undefinedCells, reason: "No common defined witness for this claim and its dependencies." };
    }
    const parents = row.dependsOn.map(id => columns.get(id));
    if (quantifier === "solve" && !parents.length) parents.push(0);
    for (const cell of eligible) {
      const { truth } = cell, value = truth[index];
      const invalid = reason => ({ status: "refuted", undefinedCells, reason, counterexample: example(cell) });
      if (value === null) return invalid("Claim introduces a hole on the original domain.");
      if (quantifier === "solve") {
        if (parents.some(i => truth[i] !== value)) return invalid(value ? "Gained a solution." : "Lost a solution.");
      } else {
        if (parents.some(i => truth[i] !== true)) return invalid("A premise is false or undefined.");
        if (!value) return invalid("The defined premises do not imply this claim.");
      }
    }
    return { status: "established", undefinedCells, reason: quantifier === "solve"
      ? "Equivalent solution sets on the original domain." : "Defined implication holds on every eligible cell." };
  };
}

function certificateChecks(prepared, report) {
  const { problem } = prepared;
  const checked = new Map();
  function check(item, expression) {
    if (problem.quantifier !== "forall" || problem.assumptions.length || !item.polynomial || item.exclusions.length) {
      return { status: "unsupported", reason: "Outside one real variable, only unconditional polynomial forall certificates are supported." };
    }
    if (!checked.has(item.normalized)) {
      const result = discoverCertificate({ expression, domain: problem.domain });
      checked.set(item.normalized, result.status === "certified" && result.rechecked === true && result.certificate
        ? { status: "established", method: result.method, reason: "Rechecked unconditional polynomial certificate." }
        : { status: "unsupported", reason: "No rechecked unconditional polynomial certificate." });
    }
    return checked.get(item.normalized);
  }
  const target = check(prepared.claim, problem.claim);
  report.targetStatus = target.status;
  report.targetReason = target.reason;
  return ({ item, row }) => check(item, row.claim);
}

function evaluate(input) {
  const compile = createCompiler();
  const prepared = prepareProblem(input.problem, input.problemId, compile);
  const { problem, problemId, exclusions } = prepared;
  const real = problem.domain === "real" && problem.variables.length === 1;
  const report = {
    scope: real
      ? "Exact real cells satisfying the assumptions where the original target is defined. Solve checks equivalence, not existence. Root bounds isolate a root of rootPolynomial (descending coefficients)."
      : "Independent unconditional polynomial certificates only. No existence or solution-set claim.",
    problemId, domain: problem.domain, quantifier: problem.quantifier, exclusions,
    nodes: [], conclusion: identifier(input.conclusion), unused: [], unresolved: [],
  };
  report.scope += " Only established or refuted rows are checked. firstIssue orders reachable issues by ancestor count, then input order, not chronology. Edges do not prove necessity.";
  const { nodes, reachable } = graph(input, prepared, compile, report);
  const check = real ? realChecks(prepared, reachable, report) : certificateChecks(prepared, report);
  for (const node of reachable) {
    const { row, issues } = node;
    if (issues.length) continue;
    const blocked = row.dependsOn.filter(id => nodes.get(id).row.status !== "established");
    if (blocked.length) {
      row.blockedBy = blocked;
      row.reason = `Unproved dependencies: ${blocked.join(", ")}.`;
    } else {
      Object.assign(row, check(node));
      row.checked = row.status === "established" || row.status === "refuted";
    }
  }
  const first = reachable.find(({ row }) => !row.blockedBy && row.status !== "established");
  if (first) {
    const { id, status, reason } = first.row;
    report.firstIssue = { id, status, reason };
  }
  for (const row of report.nodes) {
    if (row.status !== "established") report.unresolved.push(`${row.id}: ${row.reason}`);
  }
  report.chainStatus = report.nodes.some(row => row.status === "refuted") ? "refuted"
    : report.nodes.some(row => row.status === "unsupported") ? "unsupported"
    : report.unresolved.length ? "incomplete" : "established";
  if (report.chainStatus === "established" && problem.quantifier === "exists") {
    report.witness = nodes.get(report.conclusion).row.witness;
  }
  if (report.targetStatus !== "established") report.unresolved.push(report.targetReason);
  report.unresolved.push(...problem.obligations);
  report.status = report.targetStatus === "refuted" ? "refuted"
    : [report.targetStatus, report.chainStatus].includes("unsupported") ? "unsupported"
    : report.unresolved.length ? "incomplete" : "established";
  return { report, nodes, problem, compile };
}

function overLimit({ report, problem }) {
  return {
    status: "unsupported", targetStatus: "unsupported", chainStatus: "unsupported", scope: report.scope,
    problemId: report.problemId, nodes: [], conclusion: report.conclusion,
    unresolved: ["Argument evidence exceeds the report limit.", ...problem.obligations],
  };
}

function recheck(corrections, { report, nodes, problem, compile }) {
  const changes = new Map();
  for (const value of list(corrections, "corrections", 1, 3)) {
    const patch = record(value, ["id", "claim"]);
    const id = identifier(patch.id);
    if (id === report.conclusion || !nodes.has(id) || changes.has(id)) {
      throw new Error("Use distinct existing non-conclusion ids for corrections.");
    }
    const item = compile(patch.claim, true);
    if (!item.relation || keyOf(item) === keyOf(nodes.get(id).item)) {
      throw new Error("Each correction must change the normalized comparison.");
    }
    changes.set(id, patch.claim);
  }
  const changedIds = [...changes.keys()], affectedIds = [];
  const revisedNodes = Array.from(nodes.values(), ({ spec, ancestors }) => {
    if (changes.has(spec.id) || changedIds.some(id => ancestors.has(id))) affectedIds.push(spec.id);
    return changes.has(spec.id) ? { ...spec, claim: changes.get(spec.id) } : spec;
  });
  // Reachability describes structural impact only. Partitions, duplicate
  // detection and joint witnesses must be rebuilt even outside that set.
  const revised = evaluate({ problem, problemId: report.problemId, nodes: revisedNodes, conclusion: report.conclusion });
  return { changedIds, affectedIds, revised: revised.report };
}

const bytes = value => Buffer.byteLength(JSON.stringify(value));

export function argument(args) {
  const input = record(args, ["problem", "problemId", "nodes", "conclusion", "corrections"]);
  const original = evaluate(input);
  const capped = bytes(original.report) >= 35000;
  const report = capped ? overLimit(original) : original.report;
  if ("corrections" in input) {
    const repair = recheck(input.corrections, original);
    report.repair = repair;
    // Reserve the duplicated variable-size bundle fields plus 2 kB for
    // fixed envelope metadata. Never truncate witnesses to fit a verdict.
    if (capped || bytes(repair.revised) >= 35000 ||
        bytes([report, report.unresolved, report.witness, report.counterexample]) >= 72000) {
      repair.revised = overLimit(original);
    }
  }
  return report;
}
