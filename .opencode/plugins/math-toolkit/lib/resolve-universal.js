import { coneCertificate } from "./cone-certificate.js";
import { counterexample } from "./counterexample.js";
import { discoverCertificate } from "./discover-certificate.js";
import { exactDomain } from "./exact-domain.js";
import { eligibleInequalityChain, inequalityChain } from "./inequality-chain.js";
import { prepareProblem } from "./problem.js";
import { theoremChain } from "./theorem-chain.js";

// Ordering cues only. In particular, vanishing at the all-ones tuple does
// not establish a symmetric inequality or discharge a theorem premise.
function methods(prepared) {
  const { problem, problemId, claim, assumptions, exclusions } = prepared;
  const input = { problem, problemId };
  const scan = { method: "counterexample", run: () => counterexample(input) };
  if (claim.relation === "!=") return [scan];
  const discover = { method: "discover", run: () => discoverCertificate({
    expression: problem.claim, domain: problem.domain, assumptions: problem.assumptions,
  }) };
  if (eligibleInequalityChain(prepared)) {
    return [{ method: "inequality_chain", run: () => inequalityChain(input) }, discover, scan];
  }
  if (claim.relation === "=" || ![claim, ...assumptions].every(c => c.polynomial)) return [discover, scan];

  const theorem = { method: "theorem_chain", run: () => theoremChain(input) };
  const cone = { method: "cone_certificate", run: () => coneCertificate(input) };
  const weak = ["<=", ">="].includes(claim.relation);
  const canApply = weak && [claim, ...assumptions].every(c =>
    c.guardPolynomials.every(p => p.size === 1 && p.has("")));
  const canCombine = problem.domain === "real" && !exclusions.length &&
    assumptions.every(c => !["=", "!="].includes(c.relation));
  const terms = [...claim.polynomial];
  const symmetricGap = canApply && claim.variables.length > 1 &&
    terms.some(([key, n]) => new Set(key).size > 1 && (claim.relation === ">=" ? n < 0n : n > 0n)) &&
    terms.reduce((sum, [, n]) => sum + n, 0n) === 0n;
  // Reserve a default-budget slot for a possible refutation. A fourth
  // applicable method is still available when the caller increases budget.
  const proofs = [];
  if (canCombine && assumptions.length) proofs.push(cone);
  if (symmetricGap) proofs.push(theorem);
  proofs.push(discover);
  if (canApply && !symmetricGap) proofs.push(theorem);
  if (canCombine && !assumptions.length) proofs.push(cone);
  proofs.splice(2, 0, scan);
  return proofs;
}

function evaluate({ problem, assumptions, claim }, tuple) {
  if (tuple.length !== problem.variables.length ||
      (problem.domain === "integer" && tuple.some(([, q]) => q !== 1))) return null;
  const bindings = Object.fromEntries(problem.variables.map((v, i) => [v, tuple[i]]));
  if (!assumptions.every(item => item.evaluate(bindings)?.holds === true)) return null;
  return claim.evaluate(bindings)?.holds ?? null;
}

function domainGoal(prepared, witness) {
  const { variables, domain } = prepared.problem;
  const axis = [[0, 1], [1, 1], [-1, 1], [2, 1], [-2, 1]];
  if (domain === "real") axis.push([1, 2], [-1, 2]);
  const count = witness ? 1 : axis.length ** variables.length;
  for (let i = 0; i < count; i++) {
    const tuple = witness ?? variables.map((_, j) => axis[Math.floor(i / axis.length ** j) % axis.length]);
    const holds = evaluate(prepared, tuple);
    if (holds !== null) return { holds, row: {
      id: "domain", status: "established", tuple,
      reason: `Exact tuple ${JSON.stringify(tuple)} in declared order satisfies all assumptions and original guards. This establishes nonemptiness only.`,
    } };
  }
  return { holds: null, row: { id: "domain", status: "open",
    reason: "No eligible tuple found in the finite domain probes. Establish nonemptiness independently; emptiness is not inferred." } };
}

function checkDomain(prepared) {
  let feasibility, holds = null;
  try {
    feasibility = exactDomain(prepared);
    if (feasibility.status === "feasible" && feasibility.rechecked) {
      if (feasibility.tuple) holds = evaluate(prepared, feasibility.tuple);
      if (feasibility.tuple ? holds === null : !feasibility.proof) {
        throw new Error("No eligible exact witness or checked domain proof.");
      }
    }
  } catch (error) {
    feasibility = { status: "unknown", method: "exact_domain", reason: error.message, rechecked: false };
  }
  const { status, reason, rechecked, tuple } = feasibility;
  const established = status === "feasible" && rechecked === true;
  return {
    holds, row: { id: "domain", status: established ? "established" : "open", reason, feasibility,
      ...(established && tuple && { tuple }) },
  };
}

function attempt({ method, run }, prepared) {
  let evidence;
  try {
    evidence = run();
  } catch (error) {
    evidence = { status: "unsupported", reason: error.message, rechecked: false };
  }
  const { status, unresolved, witness } = evidence;
  const checked = evidence.rechecked === true;
  const tuple = witness?.tuple ?? (witness?.point && [witness.point.map(Number)]);
  const fromDomain = method === "domain_counterexample" || method === "exact_domain";
  const refutes = (fromDomain || (method === "counterexample" && checked)) && status === "found" &&
    evidence.problemId === prepared.problemId && !!tuple && evaluate(prepared, tuple) === false;
  if (fromDomain) evidence.rechecked = refutes;
  const proves = checked && (method === "discover"
    ? status === "certified" && !!evidence.certificate
    : evidence.problemId === prepared.problemId && evidence.derivation?.length > 0 &&
      evidence.derivation.every(step => step.checked === true) &&
      ((["theorem_chain", "inequality_chain"].includes(method) && status === "applied" && evidence.applications?.length > 0) ||
       (method === "cone_certificate" && status === "certified" && Array.isArray(evidence.terms))));
  const reason = refutes ? "A rechecked eligible tuple violates the original claim."
    : proves ? {
      theorem_chain: "Checked template hypotheses and exact reconstruction of the target gap.",
      inequality_chain: "Checked the inequality chain, its sign premises and exact reconstruction of the target gap.",
      cone_certificate: "Checked all factor signs and reconstructed the polynomial gap.",
      discover: "Exact reconstruction of the identity or weighted squares on the original domain.",
    }[method]
    : evidence.reason ?? unresolved?.at(-1) ?? "No rechecked evidence for the original target.";
  const row = { method, status, reason, selected: false, rechecked: proves || refutes };
  return { row, evidence, proves, refutes, tuple, reason };
}

export function resolveUniversal({ problem: spec, problemId: expected, budget = 3 }) {
  if (!Number.isInteger(budget) || budget < 1 || budget > 4) throw new Error("Use an integer budget of 1..4.");
  const prepared = prepareProblem(spec, expected);
  const { problem, problemId, exclusions } = prepared;
  const { variables, domain, quantifier, obligations } = problem;
  const supported = quantifier === "forall" && (variables.length > 1 || domain === "integer");
  const choices = supported ? methods(prepared) : [{
    method: "scope", run: () => ({ status: "unsupported", rechecked: false,
      reason: "This resolver requires a multivariable or integer universal problem." }),
  }];
  let domainCheck = supported ? domainGoal(prepared) : null;
  const results = [];
  let backtrackedFrom;
  while (choices.length && results.length < budget) {
    let choice = choices.shift();
    let result;
    if (choice.method === "exact_domain") {
      domainCheck = checkDomain(prepared);
      const { status, reason, rechecked, tuple } = domainCheck.row.feasibility;
      if (domainCheck.holds === false) {
        // Replay the violation inside this attempt, even in the last budget slot.
        result = attempt({ method: choice.method, run: () => ({
          status: "found", problemId, witness: { tuple }, exhaustive: false,
        }) }, prepared);
      } else {
        result = { row: { method: choice.method, status, reason, rechecked, selected: false } };
      }
      if (status !== "feasible" || results.some(r => r.proves)) {
        // Another conditional proof cannot repair a missing premise.
        const scan = choices.find(c => c.method === "counterexample");
        choices.length = 0;
        if (status === "unknown" && scan) choices.push(scan);
      } else if (results.length + 2 === budget) {
        // One satisfying assignment is not a proof. Preserve the last
        // counterexample slot if the other strategies have failed.
        const scan = choices.findIndex(c => c.method === "counterexample");
        if (scan > 0) choices.unshift(...choices.splice(scan, 1));
      }
    } else {
      // Do not discard a known violation when the scan is outside the budget
      // or the tuple mixes halves with integers outside the scan's sample axis.
      if (domainCheck?.holds === false) {
        const { tuple } = domainCheck.row;
        const mixed = tuple.some(([, q]) => q !== 1) && tuple.some(([p]) => Math.abs(p) > 1);
        if (choice.method === "counterexample" ? mixed : results.length + 1 === budget) {
          choice = { method: "domain_counterexample", run: () => ({
            status: "found", problemId, witness: { tuple }, exhaustive: false,
          }) };
        }
      }
      result = attempt(choice, prepared);
    }
    if (backtrackedFrom) result.row.backtrackedFrom = backtrackedFrom;
    results.push(result);
    if (result.refutes) {
      if (choice.method === "exact_domain") break;
      const feasibility = domainCheck.row.feasibility;
      domainCheck = domainGoal(prepared, result.tuple);
      if (feasibility) domainCheck.row.feasibility = feasibility;
      break;
    }
    if (choice.method === "inequality_chain" && !result.proves) {
      // A missing sign can make the rational bound false. Keep the scan
      // available even with the two slots previously used by discover + scan.
      choices.reverse();
    }
    // With no probe witness an exact assignment can also refute a failed
    // conjecture, independently of whether a certificate was available.
    const blocked = result.proves && domainCheck.row.status === "open";
    if (blocked) result.row.reason += " Initial probes did not establish nonemptiness.";
    if (domainCheck?.row.status === "open" && !domainCheck.row.feasibility && (blocked || domain === "real")) {
      choices.unshift({ method: "exact_domain" });
    }
    backtrackedFrom = blocked || !result.row.rechecked ? result.row.method : undefined;
  }
  // Prefer a decomposition that actually uses the supplied signs, then a
  // named theorem with checked hypotheses, then a generic algebraic proof.
  const proofs = results.filter(r => r.proves);
  const proof = proofs.find(r => r.evidence.premises?.length) ??
    proofs.find(r => r.evidence.applications?.length) ?? proofs[0];
  const violation = results.find(r => r.refutes);
  // A bounded miss is useful only as a search record.
  const best = violation ?? proof ?? results.find(r => r.row.status === "not_found_in_bounds") ??
    results.find(r => r.evidence && r.row.status !== "unsupported") ?? results[0];
  best.row.selected = true;
  const domainRow = domainCheck?.row;
  const conflict = proof && (violation || domainCheck.holds === false);
  const targetStatus = conflict ? "incomplete" : violation ? "refuted"
    : proof && domainRow.status === "established" ? "established"
    : best.row.status === "unsupported" ? "unsupported" : "incomplete";
  const status = targetStatus === "established" && obligations.length ? "incomplete" : targetStatus;
  const rechecked = targetStatus === "established" || targetStatus === "refuted";
  const reason = conflict ? "Checked evidence disagrees on the original claim. No conclusion."
    : proof && domainRow.status === "open" ? "The conditional certificate does not establish nonemptiness."
    : rechecked || targetStatus === "unsupported" ? best.reason
    : "Neither a universal certificate nor an eligible counterexample was established. A finite miss is inconclusive.";
  const goals = [
    ...(domainRow ? [domainRow] : []),
    { id: "target", status: targetStatus, reason, ...(domainRow && { dependsOn: ["domain"] }) },
    ...obligations.map((label, i) => ({ id: `label:${i + 1}`, status: "open", label,
      reason: "Supply an independent justification; a label is not evidence." })),
  ];
  const unresolved = [...obligations];
  if (domainRow?.status === "open") unresolved.push(domainRow.reason);
  if (!rechecked) unresolved.push(reason);
  for (const item of best.evidence.unresolved ?? []) if (!unresolved.includes(item)) unresolved.push(item);
  const report = {
    status, targetStatus, method: best.row.method, problemId, variables, domain, quantifier, exclusions,
    scope: "Only the encoded claim where all assumptions hold and every original expression is defined. Finite probes cannot prove universality or emptiness. Not a formal proof.",
    goals, budget, attempts: results.map(r => r.row), evidence: best.evidence, rechecked, unresolved,
    stopReason: conflict ? "disagreement" : rechecked ? "evidence" : choices.length ? "budget" : "uncertainty",
  };
  if (Buffer.byteLength(JSON.stringify(report)) >= 41000) {
    throw new Error("Universal evidence exceeds the report limit. Simplify without dropping assumptions or guards.");
  }
  return report;
}
