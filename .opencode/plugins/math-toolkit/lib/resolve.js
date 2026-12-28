import { isProxy } from "node:util/types";
import { createCompiler } from "./algebra.js";
import { compoundSolve } from "./compound-solve.js";
import { construct } from "./construct.js";
import { dependentSolve, eligibleDependent } from "./dependent-solve.js";
import { elementarySolve } from "./elementary-solve.js";
import { eliminateSystem } from "./eliminate-system.js";
import { exactDomain } from "./exact-domain.js";
import { obligations } from "./obligations.js";
import { parameterRegions } from "./parameter-regions.js";
import { parameterSolve } from "./parameter-solve.js";
import { prepareProblem } from "./problem.js";
import { recoverChain } from "./recover-chain.js";
import { resolutionReport } from "./resolve-goals.js";
import { resolveUniversal } from "./resolve-universal.js";
import { system } from "./system.js";

const letter = v => typeof v === "string" && /^[A-Za-z]$/.test(v);
const text = v => typeof v === "string" && v.length <= 512 && v.trim().length > 0;
const label = v => text(v) && v.length <= 120 && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(v);

function data(object, key) {
  const field = Object.getOwnPropertyDescriptor(object, key);
  if (!field?.enumerable || !Object.hasOwn(field, "value") || field.value === undefined) {
    throw new Error(`Expected own data field ${key}.`);
  }
  return field.value;
}

function record(value, keys) {
  if (!value || typeof value !== "object" || isProxy(value) || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw new Error("Expected a plain object.");
  const result = Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    if (!keys.includes(key)) throw new Error(`Use only resolve data fields: ${keys.join(", ")}.`);
    result[key] = data(value, key);
  }
  return result;
}

function list(value, name, min, max, valid) {
  if (isProxy(value) || !Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype ||
      value.length < min || value.length > max || Reflect.ownKeys(value).length !== value.length + 1) {
    throw new Error(`Expected a dense ${name} array of ${min}..${max} items.`);
  }
  const result = [];
  for (let i = 0; i < value.length; i++) {
    const item = data(value, i);
    if (!valid(item)) throw new Error(`Invalid ${name} entry ${i + 1}.`);
    result.push(item);
  }
  return result;
}

// Validate the entire envelope before inspecting syntax for dispatch. The
// specialized compilers, not the ordinary polynomial parser, own their IDs.
function request(args) {
  const raw = record(args, ["problem", "problemId", "expression", "variable", "assumptions", "parameter", "steps", "budget"]);
  const { budget = 3, parameter, problemId, variable = "x" } = raw;
  if (!Number.isInteger(budget) || budget < 1 || budget > 4) throw new Error("Use an integer budget of 1..4.");
  if ("problemId" in raw && typeof problemId !== "string") throw new Error("Expected a problemId string.");
  if ("problem" in raw ? "expression" in raw || "variable" in raw || "assumptions" in raw
    : !("expression" in raw) || "problemId" in raw) {
    throw new Error("Use either problem with optional problemId or expression with optional variable and assumptions.");
  }
  if ("parameter" in raw && !letter(parameter)) throw new Error("Expected one parameter letter.");
  const problem = "problem" in raw
    ? record(raw.problem, ["variables", "domain", "quantifier", "claim", "assumptions", "obligations"])
    : { variables: parameter ? [variable, parameter] : [variable], domain: "real", quantifier: "solve",
      claim: raw.expression, assumptions: "assumptions" in raw ? raw.assumptions : [] };
  const { domain, quantifier, claim } = problem;
  const variables = list(problem.variables, "variables", 1, 4, letter);
  if ((variables.length > 1 && new Set(variables).size !== variables.length) ||
      (parameter && (!variables.includes(parameter) || variables.length < 2))) {
    throw new Error("Use distinct variable letters, including the declared parameter if supplied.");
  }
  if (!["real", "integer"].includes(domain) || !["solve", "forall", "exists"].includes(quantifier) || !text(claim)) {
    throw new Error("Expected a real or integer problem with quantifier solve, forall or exists and a comparison claim.");
  }
  const assumptions = "assumptions" in problem ? list(problem.assumptions, "assumptions", 0, 8, text) : [];
  const obligations = "obligations" in problem ? list(problem.obligations, "obligations", 0, 8, label) : [];
  return {
    problem: { variables, domain, quantifier, claim, assumptions, obligations }, budget,
    ...(problemId !== undefined && { problemId }), ...(parameter && { parameter }),
    ...("steps" in raw && { steps: list(raw.steps, "steps", 2, 10, text) }),
  };
}

// Only paired whole-side powers with a nonliteral exponent need the
// elementary compiler. Let algebra retain its integer-power guards (0^0
// included); elementarySolve checks positivity and equality of the bases.
function exponentialPair(expression) {
  const sides = expression.split(/!=|<=|>=|[≤≥≠=<>]/);
  if (sides.length !== 2) return false;
  const power = /^(?:\d+|\(\s*\d+(?:\s*\/\s*\d+)?\s*\))\s*\^\s*\(([\s\S]*)\)$/;
  const matches = sides.map(side => power.exec(side.trim()));
  return matches.every(Boolean) && matches.some(match => !/^[+-]?\s*\d+$/.test(match[1].trim()));
}

function syntax(claim, assumptions) {
  let elementary = false, absolute = false;
  for (let i = -1; i < assumptions.length; i++) {
    const expression = i < 0 ? claim : assumptions[i];
    // Named calls and whole-side power pairs both require parentheses.
    if (!expression.includes("(")) continue;
    // Require explicit multiplication before parentheses. In particular a
    // declared f must not silently turn f(x) into a product.
    for (const [name] of expression.matchAll(/[A-Za-z]+(?=\s*\()/g)) {
      if (name === "abs") absolute = true;
      else if (["sqrt", "log", "ln", "exp"].includes(name)) elementary = true;
      else return "ambiguous";
    }
    const power = expression.indexOf("^");
    if (!elementary && power >= 0 && expression.includes("^", power + 1) && exponentialPair(expression)) elementary = true;
  }
  return elementary ? "elementary" : absolute ? "abs" : "ordinary";
}

function unsupported(reason, prepared) {
  const evidence = { status: "unsupported", reason, scope: "No conclusion.", rechecked: false };
  return {
    targetStatus: "unsupported", reason, evidence, method: "none", attempts: [], stopReason: "unsupported",
    problemId: prepared?.problemId, exclusions: prepared?.exclusions, rechecked: false,
  };
}

function attempt(method, evidence, reason, rechecked = evidence.rechecked === true) {
  return { method, status: evidence.status, reason: evidence.reason ?? reason, rechecked, selected: false };
}

// Dependencies also appear as goals. The child claim is already explicit
// in the edge and step result. Keep replay's matching reasons and child trace.
function dependencyText(evidence) {
  const { dependencies, derivation } = evidence;
  for (const [i, row] of dependencies.entries()) {
    const step = derivation[dependencies.length - i - 1];
    if (row.status !== "established" || step?.checked !== true ||
        step.rule !== row.rule || step.reason !== row.reason) continue;
    if (i === 0) {
      const prefix = `Solve ${row.claim} by `;
      const leaf = row.reason.startsWith(prefix) &&
        /^(\w+) on (\d+) exact cells under the original restrictions\.$/.exec(row.reason.slice(prefix.length));
      if (leaf && Number(leaf[2]) === evidence.cellCount) step.reason = row.reason = `Use ${leaf[1]}.`;
    } else if (row.rule === "exp_monotonicity") {
      step.reason = row.reason = "exp strictly increases; exp(0)=1. Keep guards.";
    } else if (row.rule === "log_exp_inverse") {
      step.reason = row.reason = "exp(A)>0; log(exp(A))=A. Keep A's guards.";
    }
  }
  derivation.at(-1).reason = "Replay to input on all cells, including guards and omissions.";
}

// Use the same cell conventions across resolve methods, after solver replay.
// Parameter charts describe fibers or equations, not truth on the unknown's axis.
function constructionText(method, evidence) {
  if (evidence.status === "unsupported") {
    evidence.scope = "No conclusion or sampling.";
    return;
  }
  if (!evidence.rechecked) return;
  if (method === "parameter_solve" || method === "parameter_regions") {
    const fibers = method === "parameter_regions";
    evidence.scope = fibers
      ? "Exact real fibers; no audit or formal proof."
      : "Exact per admitted cell; audit separate. Not a formal proof.";
    const cuts = "Ordered parameter cuts; [p,q]=p/q.";
    evidence.interpretation = fibers
      ? `${cuts} Open isolators: rootPolynomial. It and endpoint fractions use descending powers. ` +
        "Intervals run from -infinity through endpoints to +infinity; points test endpoints. True: solution; false: defined nonsolution; null: undefined."
      : `Solve for ${evidence.variable}. ${cuts}` +
        (evidence.rootPolynomial ? " Open isolators: rootPolynomial (descending powers)." : "");
    for (const step of evidence.derivation) {
      if (step.rule === "original_recheck") step.reason = fibers
        ? "Replay omissions, guards, endpoint order and interval signs per branch. Eligibility needs definedness, not truth."
        : "Replay guarded cuts and omissions under assumptions; check slopes, signs and root counts.";
    }
    return;
  }
  evidence.scope = "Exact on domain; informal.";
  evidence.interpretation = evidence.roots.length
    ? (evidence.exclusions.length ? "Cuts may be holes; " : "") + "[p,q]=p/q." +
      (evidence.rootPolynomial ? " One root per open isolator; rootPolynomial high to low." : "")
    : "No cuts.";
  if (method === "dependent_solve") return dependencyText(evidence);
  for (const step of evidence.derivation) {
    if (step.rule === "sign_chart") {
      step.reason = "Sturm cells: claim" + (evidence.assumptions.length ? ", then assumptions" : "") +
        (evidence.exclusions.length ? "; null=undefined." : ".");
    }
    if (method === "construct") {
      if (step.rule === "clear_denominator_square" && step.reason === "Scale by D^2 > 0; retain all holes.") {
        step.reason = "Scale by D²>0; keep holes.";
      }
      if (step.rule === "quadratic" && step.reason === "Discriminant checks root count.") {
        step.reason = "Root count by discriminant.";
      }
      if (step.rule === "linear" || step.rule === "factor_split") step.reason = "Check product; keep guards.";
      if (step.rule === "original_recheck") step.reason = "Repartition all with guards." +
        (step.reason.includes("max(L-R,-L-R)") ? " For abs use max(L-R,-L-R)." : "");
    }
    if (method !== "elementary_solve") continue;
    if (step.rule === "original_domain") step.reason = evidence.exclusions.length
      ? "Keep assumptions and exclusions." : "Keep assumptions; guards: all reals.";
    if (step.rule === "original_recheck") step.reason = "Replay guarded input cross-products on all cells.";
  }
}

function construction(method, evidence, problem) {
  constructionText(method, evidence);
  const { eligibleCellCount, rechecked, status, unresolved } = evidence;
  const complete = rechecked === true && !evidence.emptyDomain && eligibleCellCount > 0 && (status === "solved" ||
    (status === "incomplete" && problem.obligations.length && unresolved.every(s => problem.obligations.includes(s))));
  const targetStatus = complete ? "established" : status === "unsupported" ? "unsupported" : "incomplete";
  const reason = complete ? `${evidence.cellCount} cells replayed.`
    : evidence.reason ?? unresolved.at(-1) ?? "Incomplete construction.";
  return { method, evidence, targetStatus, reason, rechecked: rechecked === true };
}

// A pair on opposite sides still belongs to the elementary compiler.
// Dispatch before binding the ID: only the selected grammar can replay it.
function solveFunctions(base) {
  const { problem } = base;
  // Wrapped power pairs have just one named call per side. Explicitly
  // nested exponentials also belong here when planning hits its depth cap.
  if (/exp\s*\(/.test(problem.claim) && (/exp\s*\(\s*exp\s*\(/.test(problem.claim) || eligibleDependent(problem))) {
    return construction("dependent_solve", dependentSolve(base), problem);
  }
  const multiple = problem.claim.split(/!=|<=|>=|[≤≥≠=<>]/).some(side =>
    side.match(/(?:sqrt|log|ln|exp)\s*\(/g)?.length > 1);
  const evidence = multiple ? compoundSolve(base) : elementarySolve(base);
  return construction(multiple ? "compound_solve" : "elementary_solve", evidence, problem);
}

function partition(base, compile) {
  const evidence = obligations(base, text => compile(text, true));
  evidence.scope = "Claim with assumptions and guards; not a formal proof.";
  const goals = evidence.obligations;
  const domain = goals.find(row => row.id === "domain");
  const complete = goals.find(row => row.id === "completeness");
  const targetStatus = evidence.targetStatus === "unsupported" ? "unsupported"
    : domain?.eligibleCells > 0 && complete?.status === "established" ? evidence.targetStatus : "incomplete";
  const reason = targetStatus === "incomplete" ? domain?.reason : goals.find(row => row.id === "target")?.reason;
  return {
    method: "obligations", targetStatus, evidence, goals, rechecked: false,
    reason: reason ?? complete?.reason ?? goals[0].reason,
  };
}

// Compare two complete sign charts by their ordered cells, not by a vote or
// the literal choice of isolating bounds. Both index the original cuts.
function sameValues(a, b) {
  return a === b || (a && b && a.length === b.length && a.every((v, i) => v === b[i]));
}

function agrees(a, b) {
  if (a.eligibleCellCount !== b.obligations.find(row => row.id === "domain").eligibleCells ||
      !sameValues(a.rootPolynomial, b.rootPolynomial) || a.roots.length !== b.roots.length ||
      a.solutionCells.length !== b.solutionCells.length) return false;
  for (let i = 0; i < a.roots.length; i++) {
    const x = a.roots[i], y = b.roots[i];
    if (x.id !== y.id || x.claim !== y.claim || !sameValues(x.point, y.point) ||
        !sameValues(x.assumptions, y.assumptions)) return false;
  }
  return a.solutionCells.every((x, i) => {
    const y = b.solutionCells[i];
    return x.kind === y.kind && x.root === y.root && x.open === y.open && x.lower === y.lower && x.upper === y.upper;
  });
}

// After the independent audits and recoverChain's own size limits, encode
// each surviving array only if the submitted text reproduces it verbatim.
function shareSubmittedEdit(stage, steps, index, length) {
  const lines = stage?.steps;
  if (!Number.isInteger(index) || index < 1 || index >= steps.length ||
      lines?.length !== length || typeof lines[index] !== "string" ||
      lines.some((line, i) => i !== index && line !== steps[i])) return;
  const edit = { format: "submitted_edit", replacement: lines[index] };
  // Only these members change; include JSON escaping, keys and delimiters.
  if (Buffer.byteLength(JSON.stringify({ steps: lines })) - Buffer.byteLength(JSON.stringify(edit)) < 32) return;
  delete stage.steps;
  Object.assign(stage, edit);
}

function compactAudit(chain, steps, assumptions, problemId) {
  const { transitions, recovery, replay, unverifiedSuffix } = chain;
  if (!transitions.length) return;
  if (problemId && chain.problemId === problemId) {
    delete chain.problemId;
    chain.problemIdRef = "result.problemId";
  }
  chain.scope = (assumptions.length ? "Real-cell test: same domain and solutions under assumptions"
    : "Real-cell domain & solution test") +
    (unverifiedSuffix ? `; steps 1..${transitions.length + 1} only` : "") + "." +
    (recovery ? " Fixes neither validate input nor solve the target." : "");
  if (recovery) shareSubmittedEdit(recovery, steps, recovery.restartAt, recovery.restartAt + 1);
  if (replay) shareSubmittedEdit(replay, steps, replay.replacedStep - 1, steps.length);
}

// The algebra compilers stop at named functions, syntax errors and chart
// limits. Their one exception is single-letter calls, parsed as products.
// Never give them that step or anything after it. Extend an earlier native
// failure's range without replacing its reason, witnesses or recovery.
function auditSteps(base, steps, parameter, prepared, compile) {
  const cut = steps.findIndex(step => step.includes("(") && /(?:^|[^A-Za-z])[A-Za-z]\s*\(/.test(step));
  const prefix = cut < 0 ? steps : steps.slice(0, cut);
  let reason = "Ambiguous single-letter call; use *.";
  let from = prefix.length + 1;
  if (prefix.length === 1) {
    // There is no transition to send to either checker. Still bind step 1.
    try {
      if (compile(prefix[0], true).normalized !== prepared.normalized.claim) {
        throw new Error("The first step must match the original normalized claim.");
      }
    } catch (error) {
      if (!parameter) throw error;
      reason = error.message;
      from = 1;
    }
  }
  if (!parameter) {
    const boundary = cut < 0 ? undefined : { from, to: steps.length, reason };
    const chain = prefix.length >= 2 ? recoverChain({ ...base, steps }, compile, boundary)
      : { status: "unsupported", reason, verifiedPrefixLength: 0, transitions: [], unverifiedSuffix: boundary };
    compactAudit(chain, steps, base.problem.assumptions, prepared.problemId);
    return chain;
  }
  const args = { ...base, ...(prefix.length >= 2 && { steps: prefix }) };
  const evidence = parameterSolve({ ...args, parameter }, compile);
  if (cut < 0) return evidence;
  const chain = evidence.chain ??= { status: "unsupported", reason };
  if (chain.uncheckedSteps) chain.uncheckedSteps.through = steps.length;
  else if (chain.unverifiedSuffix) chain.unverifiedSuffix.to = steps.length;
  else {
    chain.checkedTransitions = chain.links?.length ?? (chain.firstFailure ? chain.firstFailure.to - 1 : chain.transitions ?? 0);
    chain.uncheckedSteps = { from: Math.min(from, chain.checkedTransitions + 2), through: steps.length, unsupportedStep: from, reason };
  }
  if (chain.status === "exact_equivalence") {
    chain.status = "unsupported";
    chain.reason = reason;
  }
  return evidence;
}

function solveOne(input, base, prepared, compile, kind, chain) {
  const { problem, steps, budget } = input;
  const attempts = [];
  if (steps && !chain) {
    chain = auditSteps(base, steps, undefined, prepared, compile);
    const failure = chain.firstFailure;
    const reason = failure?.reason === chain.status ? `Step ${failure.to}.` : failure?.reason ?? "Exact audit.";
    attempts.push(attempt("recover_chain", chain, reason, chain.recovery?.rechecked === true));
    if (budget === 1) {
      attempts[0].selected = true;
      return resolutionReport(input, {
        method: "recover_chain", attempts, stopReason: "budget", evidence: chain, targetStatus: "incomplete",
        reason: "Budget spent; solve target separately.",
        scope: "Audit only.", rechecked: false,
        problemId: prepared.problemId, exclusions: prepared.exclusions,
      }, chain);
    }
  }
  const direct = kind === "elementary" ? solveFunctions(base) : construction("construct", construct(base, compile), problem);
  // The target goal already gives the cell count. This attempt is the
  // independent construction, not a recheck of the submitted derivation.
  const solvedAfterAudit = attempts.length > 0 && direct.targetStatus === "established";
  attempts.push(attempt(direct.method, direct.evidence, solvedAfterAudit ? "All cells." : direct.reason));
  let chosen = direct;
  // A recovered chain and a fresh construction already cover distinct
  // obligations. Otherwise compare with the original-fraction partition,
  // which can still succeed if the transformed derivation exceeds a limit.
  const compare = kind === "ordinary" && (!steps || direct.targetStatus === "unsupported");
  if (compare && attempts.length < budget) {
    const other = partition(base, compile);
    attempts.push(attempt(other.method, other.evidence, `Real partition: ${other.reason}`));
    if (direct.targetStatus === "unsupported") attempts.at(-1).backtrackedFrom = direct.method;
    if (direct.evidence.rechecked && other.evidence.solutionCells) {
      if (!agrees(direct.evidence, other.evidence)) {
        chosen = { ...direct, targetStatus: "incomplete", reason: "Exact partitions differ; check coverage and cuts." };
      } else {
        attempts.at(-1).reason = "Cuts, domain, solutions agree.";
      }
    } else if (direct.targetStatus === "unsupported" && other.targetStatus !== "unsupported") {
      chosen = other;
    }
  }
  attempts.find(a => a.method === chosen.method).selected = true;
  const stopReason = chosen.targetStatus === "established" ? "evidence"
    : compare && attempts.length >= budget && !attempts.some(a => a.method === "obligations") ? "budget" : chosen.targetStatus;
  return resolutionReport(input, {
    ...chosen, attempts, stopReason, problemId: prepared?.problemId, exclusions: prepared?.exclusions,
  }, chain);
}

const positive = e => e.rechecked === true && ["unique", "parametric", "solved", "feasible"].includes(e.status);

function checkSystemDomain(prepared, attempts, budget) {
  const { problem: { variables, assumptions }, claim } = prepared;
  const constraints = [...new Set([...assumptions, ...claim.exclusions])];
  if (!constraints.length) return { eligible: true };
  let domain;
  // Reuse the successful solver on the smaller conjunction. If the only
  // possible variable pivot was in the claim, go straight to exactDomain.
  const eliminated = attempts.at(-1).method === "eliminate_system";
  const pivot = prepared.assumptions.some(item => item.relation === "=" &&
    [...item.numerator.keys()].some(key => variables.every(v => key.includes(v))));
  if (attempts.length < budget && (!eliminated || pivot) && constraints.length <= 8 && constraints.every(text)) {
    domain = (eliminated ? eliminateSystem : system)({ variables, constraints });
    attempts.push(attempt(eliminated ? "eliminate_domain" : "system_domain", domain,
      `Assumptions and guards only: ${domain.scope}`));
  }
  const known = domain && (positive(domain) || (domain.status === "infeasible" && domain.rechecked === true));
  if (!known && attempts.length < budget) {
    const exact = exactDomain(prepared);
    const row = attempt("exact_domain", exact, "Assumptions and claim guards only.");
    if (domain) row.backtrackedFrom = attempts.at(-1).method;
    attempts.push(row);
    domain = exact;
  } else if (!known) {
    return { eligible: false, stopReason: "budget", domain };
  }
  const eligible = positive(domain) && (known || !!domain.tuple || !!domain.proof);
  const status = eligible ? "feasible" : domain.rechecked === true && domain.status === "infeasible"
    ? "infeasible" : "unknown";
  const reason = domain.reason ?? `Assumptions and claim guards: ${status}.`;
  const tuple = domain.tuple ?? domain.witness ?? domain.solution;
  const feasibility = known ? { status, reason, method: domain.method, rechecked: domain.rechecked } : domain;
  const goal = {
    id: "domain", status: eligible ? "established" : "open", feasibility, reason,
    ...(eligible && tuple && { tuple }),
  };
  return { eligible, domain, goal };
}

function solveSystem(prepared, budget) {
  const { problem, problemId, exclusions } = prepared;
  const { variables, assumptions, quantifier } = problem;
  if (assumptions.length >= 8) return unsupported("System limit: 8 comparisons including claim.",
    { problemId, exclusions });
  const args = { variables, constraints: [...assumptions, problem.claim] };
  let method = "system", evidence = system(args), stopReason;
  const attempts = [attempt(method, evidence, evidence.scope)];
  if (evidence.status === "unsupported") {
    if (attempts.length < budget) {
      method = "eliminate_system";
      evidence = eliminateSystem(args);
      attempts.push({ ...attempt(method, evidence, evidence.scope), backtrackedFrom: "system" });
    } else stopReason = "budget";
  }
  attempts.at(-1).selected = true;
  const rechecked = evidence.rechecked === true;
  let eligible = positive(evidence), reason = evidence.reason ?? evidence.scope;
  let targetStatus = evidence.status === "unsupported" ? "unsupported" : "incomplete";
  const goals = [];
  if (eligible) {
    if (quantifier === "solve" && evidence.status === "feasible") {
      reason = "One feasible witness, not a complete solution set.";
    } else targetStatus = "established";
  } else if (rechecked && evidence.status === "infeasible") {
    // A contradiction in the assumptions is not a nonvacuous negative
    // answer. Check their feasibility without imposing the claim itself.
    const check = checkSystemDomain(prepared, attempts, budget);
    eligible = check.eligible;
    stopReason = check.stopReason;
    if (check.domain) evidence.domainEvidence = check.domain;
    if (check.goal) goals.push(check.goal);
    if (eligible) targetStatus = quantifier === "exists" ? "refuted" : "established";
    else reason = "Infeasible conjunction; original domain not proven nonempty.";
  }
  return {
    method, problemId, exclusions, evidence, targetStatus, reason, eligible, attempts, goals, rechecked,
    stopReason: stopReason ?? (eligible ? "evidence" : targetStatus),
  };
}

export function resolve(args, compile = createCompiler()) {
  return solveRequest(request(args), compile);
}

// Reuse the size-checked report, or its unchanged answer fields for brief.
export function resolveWithJSON(args, compile, report = "evidence") {
  const input = request(args);
  input.returnJSON = report;
  return solveRequest(input, compile);
}

function solveRequest(input, compile) {
  const { problem, problemId, steps, parameter, budget } = input;
  const { variables, domain, quantifier, claim, assumptions } = problem;
  const base = { problem, ...(problemId !== undefined && { problemId }) };
  const kind = syntax(claim, assumptions);
  const single = domain === "real" && variables.length === 1;
  const solve = single && quantifier === "solve";
  if (kind === "ambiguous" || (kind !== "ordinary" && !solve)) {
    return resolutionReport(input, unsupported("Unsupported or ambiguous call; use * and supported whole-side functions."));
  }
  let prepared;
  if (kind === "ordinary") {
    try {
      prepared = prepareProblem(problem, problemId, text => compile(text, true));
    } catch (error) {
      if (problemId !== undefined) throw error;
      return resolutionReport(input, unsupported(error.message));
    }
    base.problemId = prepared.problemId;
  }
  let chain;
  if (steps && (kind !== "ordinary" || (!solve && !parameter))) {
    chain = { status: "unsupported", reason: "Audits require real polynomial/rational solves or supported parameter equations." };
  }
  if (parameter) {
    const item = prepared.claim;
    const regions = item.relation !== "=" || !item.polynomial ||
      item.guardPolynomials.some(p => p.size !== 1 || !p.has(""));
    const evidence = regions ? parameterRegions({ ...base, parameter })
      : steps ? auditSteps(base, steps, parameter, prepared, compile) : parameterSolve({ ...base, parameter }, compile);
    const chosen = construction(regions ? "parameter_regions" : "parameter_solve", evidence, problem);
    const attempts = [{ ...attempt(chosen.method, evidence, chosen.reason), selected: true }];
    return resolutionReport(input, {
      ...chosen, attempts, problemId: prepared.problemId, exclusions: prepared.exclusions,
      stopReason: chosen.targetStatus === "established" ? "evidence" : chosen.targetStatus,
    }, chain ?? evidence.chain);
  }
  if (solve) return solveOne(input, base, prepared, compile, kind, chain);
  if (quantifier === "forall" && !single) {
    if ([prepared.claim, ...prepared.assumptions].some(item => !item.variables.length)) {
      return resolutionReport(input, unsupported("Universal checks need a variable per comparison.", prepared), chain);
    }
    return resolutionReport(input, resolveUniversal({ ...base, budget }), chain);
  }
  if (single) {
    const chosen = partition(base, compile);
    const attempts = [{ ...attempt(chosen.method, chosen.evidence, chosen.reason), selected: true }];
    return resolutionReport(input, {
      ...chosen, attempts, exclusions: prepared.exclusions,
      stopReason: ["established", "refuted"].includes(chosen.targetStatus) ? "evidence" : chosen.targetStatus,
    }, chain);
  }
  const result = domain === "real" ? solveSystem(prepared, budget)
    : unsupported("Integer solve/exists unsupported.", prepared);
  return resolutionReport(input, result, chain);
}
