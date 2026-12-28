import { domainPartition } from "./domain-partition.js";
import { linearSystem } from "./linear-system.js";
import { system } from "./system.js";

const unknown = reason => ({ status: "unknown", method: "exact_domain", reason, rechecked: false });
const empty = (method, proof) => ({ status: "infeasible", method, proof, rechecked: true,
  reason: "No eligible real assignment. This does not establish the target." });
const found = (method, evidence) => ({ status: "feasible", method, ...evidence, rechecked: true,
  reason: "An exact assignment satisfies the assumptions and all original guards. Nonemptiness only." });

function witness({ problem, assumptions, claim }, method, point) {
  const tuple = point.map(pair => pair.map(Number));
  if (tuple.length !== problem.variables.length ||
      tuple.some(pair => pair.length !== 2 || !pair.every(Number.isSafeInteger) || pair[1] <= 0)) return;
  const bindings = Object.fromEntries(problem.variables.map((v, i) => [v, tuple[i]]));
  if (assumptions.every(a => a.evaluate(bindings)?.holds === true) &&
      typeof claim.evaluate(bindings)?.holds === "boolean") return found(method, { tuple });
}

function linear(prepared, constraints) {
  const { variables } = prepared.problem;
  const result = linearSystem({ variables, constraints });
  if (!result.rechecked) return;
  if (result.status === "infeasible") return empty(result.method, { constraints, contradiction: result.contradiction });
  return witness(prepared, result.method, result.witness ?? result.solution);
}

// Only split explicit disequalities, and require a checked contradiction
// on BOTH strict sides before ruling out the original domain.
function split(prepared, constraints, depth = 0) {
  const i = constraints.findIndex(s => /!=|≠/.test(s));
  if (i < 0) return linear(prepared, constraints);
  if (depth === 3) return;
  const branches = [];
  for (const op of ["<", ">"]) {
    const side = [...constraints];
    side[i] = side[i].replace(/!=|≠/, op);
    const result = split(prepared, side, depth + 1);
    if (result?.status === "feasible") return result;
    if (result?.status === "infeasible") branches.push(result.proof);
  }
  if (branches.length === 2) return empty("linear_split", { split: constraints[i], branches });
}

function coupled(prepared) {
  const { problem: { variables, assumptions }, claim } = prepared;
  const constraints = [...new Set([...assumptions, ...claim.exclusions])];
  if (constraints.length <= 8 && constraints.some(s => /!=|≠/.test(s))) {
    const checked = split(prepared, constraints);
    if (checked) return checked;
  }
  // Preserve the literal subexpressions, including nested guards, but
  // replace the comparison with an identity on its defined domain.
  const original = [...assumptions];
  if (claim.guardPolynomials.length) {
    const [left, right] = prepared.problem.claim.split(/!=|<=|>=|[≤≥≠=<>]/);
    original.push(`0*(${left})=0*(${right})`);
  }
  const result = system({ variables, constraints: original });
  if (result.rechecked && result.status === "infeasible") return empty(result.method, result);
  if (result.rechecked && result.status === "solved" && result.solutionCells.length) {
    return found(result.method, { proof: result });
  }
  return unknown(result.reason ?? "No rechecked eligible assignment within exact domain limits.");
}

function check(prepared) {
  const { variables, assumptions, domain } = prepared.problem;
  if (domain !== "real") return unknown("A real relaxation cannot certify the integer domain.");
  const direct = assumptions.length ? linear(prepared, assumptions)
    : witness(prepared, "rational_point", variables.map(() => [0, 1]));
  if (direct) return direct;
  const partition = domainPartition(prepared);
  if (!partition) return coupled(prepared);
  const method = "independent_real_cells";
  const proof = { ...partition, order: "Per factor: numerator, denominator, then nested guard signs. Claim guards use divisor numerators." };
  if (partition.empty) return empty(method, proof);
  const point = partition.axes.map(({ cell }) => cell.sample ?? cell.point);
  if (point.some(x => !x)) return found(method, { proof });
  return witness(prepared, method, point) ?? unknown("No safe rational tuple passed original evaluation.");
}

export function exactDomain(prepared) {
  try {
    const result = check(prepared);
    return Buffer.byteLength(JSON.stringify(result)) < 9000 ? result : unknown("Domain evidence exceeds the size limit.");
  } catch (error) {
    return unknown(error.message.slice(0, 240));
  }
}
