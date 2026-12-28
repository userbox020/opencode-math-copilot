import { compile } from "./algebra.js";

// Render selected evidence only. Search attempts and user-supplied obligation
// labels are not mathematical steps.
const line = text => String(text).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").trim();
const quote = text => JSON.stringify(line(text));
const vector = values => `(${values.map(fraction).join(", ")})`;
const domainTest = step => step?.checked === true && /^domain_[uvwikj]$/.test(step.rule) && typeof step.result === "string";
const compound = method => method === "compound_solve" || method === "dependent_solve";

const factorText = f => `(${f.factor})${f.multiplicity > 1 ? `^${f.multiplicity}` : ""}`;

function factorProduct(step) {
  const [constant] = step.remainingCoefficients;
  return [...(constant === "1" ? [] : [constant]), ...step.factors.map(factorText)].join("*").replaceAll(" ", "");
}

function factors(step, names, chart) {
  const list = step.factors.map(factorText);
  const plural = list.length === 1 ? "" : "s";
  const label = `factor${plural} ${list.join(", ")}`;
  // Only refer to the next chart if its cuts are exactly these zeros, in order.
  if (chart && list.length === names.size && [...names.keys()].every((id, i) => id === step.factors[i].root)) return label;
  return `${label}; zero${plural} ${step.factors.map(f => names.get(f.root)).join(", ")}`;
}

function fraction(pair) {
  const [p, q] = pair.map(BigInt);
  if (q === 1n) return String(p);
  let a = p < 0n ? -p : p, b = q;
  while (b) [a, b] = [b, a % b];
  return q === a ? String(p / a) : `${p / a}/${q / a}`;
}

function formatMonomial(key) {
  // Sparse keys concatenate sorted variable letters; equation() already uses powers.
  if (!/^[A-Za-z]{2,}$/.test(key)) return key;
  return key.match(/([A-Za-z])\1*/g).map(run => run.length === 1 ? run : `${run[0]}^${run.length}`).join("*");
}

function polynomial(terms) {
  let text = "";
  for (const { coefficient, monomial } of terms) {
    const n = BigInt(coefficient);
    if (!n) continue;
    const magnitude = String(n < 0n ? -n : n);
    text += n < 0n ? (text ? " - " : "-") : (text ? " + " : "");
    text += !monomial ? magnitude : (magnitude === "1" ? "" : `${magnitude}*`) + formatMonomial(monomial);
  }
  return text || "0";
}

function equation(coefficients, variable) {
  const terms = coefficients.map((coefficient, i) => {
    const degree = coefficients.length - 1 - i;
    return { coefficient, monomial: degree > 1 ? `${variable}^${degree}` : degree ? variable : "" };
  });
  return `${polynomial(terms)} = 0`;
}

const isolator = root => `(${fraction(root.lower)}, ${fraction(root.upper)})`;

function cutPolynomial(coefficients, variable) {
  const eq = equation(coefficients, variable);
  if (coefficients.length <= 4) return eq;
  const compact = eq.replaceAll(" ", "");
  const dense = `the polynomial [${coefficients.join(",")}] (descending powers of ${variable})`;
  return dense.length < compact.length ? dense : compact;
}

function cutInterval(root) {
  const plain = isolator(root);
  // Sturm bounds are often dyadic. Factor a common denominator out of
  // the entire open interval, not just its upper endpoint.
  const [a, b] = root.lower.map(BigInt), [c, d] = root.upper.map(BigInt);
  const q = b > d ? b : d;
  if (q < 100n || q % b || q % d) return plain;
  const scale = (q & (q - 1n)) === 0n && q >= 10000n ? `2^${q.toString(2).length - 1}` : String(q);
  const compact = `(${a * (q / b)},${c * (q / d)})/${scale}`;
  return compact.length < plain.length ? compact : plain;
}

// System references are global zero-based indices, even across branches.
// Construct, parameter and obligation reports instead name their cuts.
function cuts(e, variable, add, rationalCuts, referenced, { longCollection, ordinaryChain, summarized, signed }) {
  const names = new Map(), rational = [], groups = new Map();
  let shared;
  for (const [i, root] of (e.roots ?? []).entries()) {
    const id = root.id ?? `r${i + 1}`, value = root.point ? fraction(root.point) : id;
    names.set(root.id ?? i, value);
    // Summaries use rational values directly and need only the named algebraic cuts.
    if (summarized && (root.point || !referenced.has(id))) continue;
    if (root.point) {
      rational.push(`${id}=${value}`);
    } else {
      const part = e.branches?.[root.branch] ?? e;
      const eq = part === e && e.rootPolynomial ? (shared ??= cutPolynomial(e.rootPolynomial, variable))
        : cutPolynomial(part.rootPolynomial ?? root.polynomial, part.parameters?.[0] ?? variable);
      if (!groups.has(eq)) groups.set(eq, []);
      groups.get(eq).push({ id, text: `${id} in ${cutInterval(root)}` });
    }
  }
  // A fully rational chart can name its cuts by value. Mixed charts need
  // the IDs to interleave the fractions and isolated algebraic roots.
  if (rational.length && !rationalCuts) add(`Cuts: ${rational.join(", ")}.`);
  for (const [eq, roots] of groups) {
    let definition = eq;
    let intervals = roots.map(r => r.text).join("; ");
    // Both report forms retain this exact shared Sturm polynomial. Avoid
    // copying a large product of the cuts; still show each answer isolator.
    const reference = "result.evidence.rootPolynomial";
    if ((referenced || longCollection || signed) && groups.size === 1 && eq === shared &&
        eq.length > (signed ? reference.length : ordinaryChain ? 40 : 80)) definition = reference;
    if (!summarized && referenced && groups.size === 1) {
      const shown = roots.filter(r => referenced.has(r.id)).map(r => r.text).join("; ");
      if (!shown && eq === shared && eq.length > 40) {
        add("Other cuts: result.evidence.roots (result.evidence.rootPolynomial).");
        continue;
      }
      const note = shown ? `${shown}; other isolators: result.evidence.roots` : "see result.evidence.roots";
      if (note.length < intervals.length) intervals = note;
    }
    if (signed && roots.length === 1 && intervals === roots[0].text) {
      add(`Isolate one root of ${definition}: ${intervals}.`);
    } else add(`Per interval, one root of ${definition}: ${intervals}.`);
  }
  return names;
}

function unionPieces(cells) {
  const pieces = [];
  for (const cell of cells) {
    const point = cell.kind === "root";
    const lo = point ? cell.root : cell.lower ?? cell.left ?? "-infinity";
    const hi = point ? cell.root : cell.upper ?? cell.right ?? "+infinity";
    const last = pieces.at(-1);
    // Adjacent open intervals alone must leave the intervening hole.
    if (last && last.hi === lo && (last.right || point)) {
      last.hi = hi;
      last.right = point;
    } else pieces.push({ lo, hi, left: point, right: point });
  }
  return pieces;
}

function union(cells, names) {
  const at = ref => names.get(ref) ?? ref;
  return unionPieces(cells).map(({ lo, hi, left, right }) => lo === hi ? `{${at(lo)}}`
    : `${left ? "[" : "("}${at(lo)}, ${at(hi)}${right ? "]" : ")"}`).join(" ∪ ") || "∅";
}

function chartText(step, names, rationalCuts, compact) {
  const rows = step.signs ?? step.truth;
  if (!rows && step.reason === "Isolate all parameter roots by Sturm signs, including zeros of A, B, C, D and assumption boundaries.") {
    return "Sturm cuts include A,B,C,D zeros and assumption boundaries.";
  }
  if (!rows) return step.reason;
  const order = rows[0]?.length > 1 ? ", claim then assumptions" : "";
  const key = step.signs ? "LHS-RHS signs" : "Truth";
  const value = v => v === null ? "?" : v === true ? "T" : v === false ? "F" : v === -1 ? "-" : v === 1 ? "+" : v;
  const entries = rows.map(row => row.map(value).join(","));
  let chart = entries.join(order ? " " : ""), runsLabel = "";
  // Repeat whole input rows only. Auxiliary branch signs need not be
  // constant between cuts, and a run is not a merged solution interval.
  if (chart.length > 16) {
    const runs = [];
    for (let i = 0; i < entries.length;) {
      let j = i + 1;
      while (j < entries.length && entries[j] === entries[i]) j++;
      runs.push(j === i + 1 ? entries[i] : `${j - i}*(${entries[i]})`);
      i = j;
    }
    const compact = runs.join(" ");
    if (compact.length + 6 < chart.length) {
      chart = compact;
      runsLabel = "; runs";
    }
  }
  // Many assumptions are constant for most of a chart. Keep one position
  // per cell in each column, including every undefined position and hole.
  if (order && (compact || chart.length > 30) && rows.every(row => row.length === rows[0].length)) {
    const columns = rows[0].map((_, i) => rows.map(row => value(row[i])).join("")).join(" ");
    if (columns.length + (compact ? 0 : 9) < chart.length + runsLabel.length) {
      chart = columns;
      runsLabel = "; columns";
    }
  }
  const legend = chart.includes("?") ? "; ? = not defined" : "";
  const points = rationalCuts && [...names.values()].join("<");
  const cuts = points ? (compact ? points : `cut${names.size > 1 ? "s" : ""} ${points}`) : "cells";
  if (compact && order) {
    // Slash-separated columns follow the inputs in order, not a list of
    // merged intervals. Keep the row legend for a shorter run encoding.
    const columns = runsLabel === "; columns";
    const format = columns ? "claim/assumptions" : `claim, assumptions${runsLabel}`;
    return `Sturm ${cuts}. ${key} (${format}${legend ? "; ?=undefined" : ""}): ${columns ? chart.replaceAll(" ", "/") : chart}.`;
  }
  if (legend && !order) return `Sturm ${cuts}. ${key}${runsLabel}: ${chart}; ?=undefined.`;
  return `Sturm ${cuts}. ${key}${order}${legend}${runsLabel}: ${chart}.`;
}

// Compare the compiler's parenthesized trees, never just the characters
// left after stripping brackets. A branch sign is not a domain condition.
function matchingGuard(guards, test, normalizedTests) {
  if (guards.has(test)) return test;
  try {
    let normalized = normalizedTests.get(test);
    if (normalized === undefined) {
      normalized = compile(test, true).normalized;
      normalizedTests.set(test, normalized);
    }
    if (guards.has(normalized)) return normalized;
  } catch { /* Keep unfamiliar tests verbatim. */ }
}

function compoundDomain(step, steps, index, normalizedTests) {
  const text = step.reason.replace(/^Keep all assumptions and original guards: all real inputs\. /, "")
    .replace(/^Keep all assumptions and original guards: /, "Guards: ");
  const match = /^Guards: (.+)\. Radicands (F,G(?:,H(?:,I(?:,K)?)?)?); target (W|sqrt\([HJ]\))\.$/.exec(text);
  if (!match) return text.replace("Arguments U,V; W is the opposite value or argument.", "Arguments U,V; target W.");
  const [, list, names, target] = match;
  // When all named radicands were checked, state their common restriction
  // once. Keep every other guard, including J and all original holes.
  const guards = new Set(list.split("; ")), grouped = new Set();
  const count = names.split(",").length;
  if (list.length < 64 && (count < 3 || guards.size !== count) &&
      !steps.some(s => s.checked && (["sqrt_signed_sum", "sqrt_five_sum"].includes(s.rule) ||
        (s.rule === "radical_sign" && s.reason?.startsWith("Negate both sides and reverse any inequality:"))))) return text;
  for (let i = 0; i < count; i++) {
    const test = steps[index + 1 + i];
    if (!domainTest(test) || test.rule !== `domain_${"uvwik"[i]}` || test.reason !== "Require a nonnegative radicand.") return text;
    const guard = matchingGuard(guards, test.result, normalizedTests);
    if (!guard) return text;
    grouped.add(guard);
  }
  for (const guard of grouped) guards.delete(guard);
  const zero = steps[index + count + 1];
  const signed = target === "W" && zero?.rule === "target_zero" && zero.checked === true;
  const other = [...guards].join("; ");
  if (signed) return `Radicands >=0${other ? `; ${other}` : ""}.`;
  return `Radicands ${names} >= 0; target ${target}.` + (other ? ` Guards: ${other}.` : "");
}

// The same principal-sign recursion applies at isolated points and on a
// residual chart. Only the latter uses a conjugate norm as a candidate cut.
function signedOrder(op) {
  return `Signed sum S${op}W=N/D. Off holes sign(S-W)=sign(D)*sign(D*S-N). ` +
    "Recurse on A+sqrt(F)B: zeros and like signs first; else sign(A)*sign(A^2-F*B^2).";
}

function finiteSignedText(reason) {
  const order = /^Finite signed domain: S ([!<>=]+) W=N\/D\. /.exec(reason);
  if (!order || reason.slice(order[0].length) !==
      "Without assumptions the reduced quadratic domain is nonempty with no open interval. " +
      "Identify every point by a vanishing radicand numerator and its derivative sign. Off original holes, sign(S-W)=sign(D)*sign(D*S-N). " +
      "For principal roots in A+sqrt(F)B check zeros and like signs first; for opposite signs use sign(A)*sign(A^2-F*B^2). " +
      "Replay with raw factor witnesses and reverse elimination.") return reason;
  return "Finite nonempty reduced quadratic domain before assumptions. Locate points by radicand numerator zero and derivative sign. " +
    `${signedOrder(order[1])} Replay raw factors; eliminate principal roots in reverse.`;
}

// Both report forms retain the compound reductions in order. A norm is a
// candidate cut, never a replacement for the principal-root comparison.
function signedResidualText({ reason, result, resultRef }, reductions) {
  // Projected traces may share only the residual cut, not the comparison.
  // Never borrow a target-zero test or infer a cut from a missing result.
  if (!result && typeof resultRef === "string") {
    const ref = /^reductions\[(\d+)\]\.claim$/.exec(resultRef);
    const row = ref && reductions?.[ref[1]];
    if (row?.rule !== "sqrt_signed_sum" || row.checked === false || row.rechecked === false || typeof row.claim !== "string") return reason;
    result = row.claim;
  }
  if (!result) return reason;
  const index = reductions?.findIndex(r => r.rule === "sqrt_signed_sum" && r.claim === result && r.checked !== false && r.rechecked !== false);
  const cut = result.length > 32 && index >= 0 ? `result.evidence.reductions[${index}]` : result;
  if (/Norm zero necessary(?: for equality, not sufficient|, not sufficient for equality)\./.test(reason)) {
    return `${reason} Norm cut only: ${cut}.`;
  }
  const order = /^Signed residual: S ([!<>=]+) W=N\/D\. /.exec(reason);
  if (!order || reason.slice(order[0].length) !==
      "Off holes use sign(D)*sign(D*S-N). Split A+sqrt(F)B recursively: check zeros and like signs first; " +
      "for opposite signs use sign(A)*sign(A^2-F*B^2). The norm cut is necessary for equality, not sufficient or equivalent. " +
      "Order is constant between cuts by continuity. Check repeated norm zeros; never assume a sign flip.") {
    const detail = reason.replace("The norm cut is necessary for equality, not sufficient or equivalent. ", "");
    return `${detail} Norm cut only: ${cut}. This is necessary for equality, not sufficient; check signs in the original comparison.`;
  }
  return `${signedOrder(order[1])} Conjugate norm cut: ${cut} (necessary for equality, not sufficient). ` +
    "Continuity fixes order between cuts; test principal roots at repeated zeros, no assumed sign flip.";
}

// Keep actual anchors (including bounds, shares and both sides of a pole)
// verbatim. An equality on a reduced extension can be an input hole.
function radicalText(reason, result, rule) {
  if (reason?.endsWith("original guards and holes.") && reason.includes("reduced extensions")) {
    let short = reason
      .replace("Cancel common signed factors only off the original denominator zeros; those holes remain. ", "Cancel only off holes. ")
      .replace("Cancel common signed factors off original holes only. ", "Cancel only off holes. ")
      .replace("Cancel signed factors only off original holes. ", "Cancel only off holes. ")
      .replace(/On the reduced extensions for (\S+)>=(\S+), affine slopes in \1 are nonnegative with one positive, so the sum strictly increases\./,
        "Reduced extensions, $1>=$2: affine slopes >=0, one >0; sum strictly increasing.")
      .replace("Nonnegative affine slopes (at least one positive) make the sum strictly increasing.", "Affine slopes >=0, one >0; sum strictly increasing.")
      .replace(/([WJ]) has derivative numerator (-?\d+); (W|sqrt\(J\)) is nonincreasing where defined/, "$1' numerator $2; $3 nonincreasing where defined")
      .replace("Thus sum minus target has the sign of ", "Sum-target has sign of ")
      .replace(/; retain (all )?original guards and holes\.$/, "; keep guards and holes.");
    if (rule === "sqrt_signed_sum") {
      short = short
        .replace(/On the reduced extensions for (.+?), the radicands are nonnegative\. With signs \(([-+, ]+)\), the signed radicand slopes in (\S+) are nonnegative with one positive, so the signed sum of principal roots strictly increases\./,
          (_, interval, signs, axis) => `Reduced ${interval}: signed slopes in ${axis} (${signs.replaceAll(" ", "")}) >=0, one >0; principal sum rises strictly.`)
        .replace(/W has (negative|zero) derivative in (\S+) and no interior pole\./, (_, sign, axis) =>
          `W'${sign === "negative" ? "<" : "="}0 in ${axis}; no interior pole.`)
        .replace(/W strictly decreases on each side of the pole (\S+)\. The difference strictly increases on each branch, tending to \+infinity from the left and -infinity from the right at the pole\./,
          "W falls on each side of the pole $1; sum-W rises strictly (+infinity left, -infinity right).")
        .replaceAll(/the principal roots ([-\d, /]+) have signed sum /g, (_, values) => `roots ${values.replaceAll(" ", "")}: signed sum `)
        .replaceAll(/outward root bounds ([-\d, /]+) by squaring give a signed (lower|upper) bound /g,
          (_, bounds, side) => `by squaring, bounds ${bounds.replaceAll(" ", "")}: signed ${side} bound `)
        .replace(/(signed sum [^ ]+=W\. At \S+, roots \S+: )signed sum /, "$1")
        .replace("Thus the signed sum minus W has the sign of ", "Sum-target has sign of ");
    }
    // A direct comparison with the checked rational anchor already gives
    // the cut. Keep the explicit sign argument for reflected and pole tests.
    if (rule === "sqrt_five_sum") {
      const direct = /^([a-zA-Z])(?:[<>]=?|!?=)(\d+|\(-\d+\))\/(\d+)$/.exec(result);
      if (direct) {
        const [, x, p, q] = direct;
        const point = p.replace(/[()]/g, "") + (q === "1" ? "" : `/${q}`);
        short = short.replace(`Sum-target has sign of (${x}-(${point})); keep guards and holes.`, "Keep guards and holes.");
      }
    }
    // A pole cut may contain both anchors and the pole. Print it once,
    // only if it is literally the checked expression compared with zero.
    return short.replace(/Sum-target has sign of (\S+); keep guards and holes\.$/, (all, cut) =>
      result?.startsWith(cut) && /^(?:[<>]=?|!?=)0$/.test(result.slice(cut.length))
        ? (rule === "sqrt_signed_sum" ? "Keep guards and holes." : "Sum-target sign cut; keep guards and holes.") : all);
  }
  if (reason?.startsWith("M>=0 gives A>=Bp. Square ")) {
    return reason.replace("E uses signed P; D,M,R scale by P^2,P^4,P^8.", "Signed P for E; scales D,M,R: P^2,P^4,P^8.")
      .replace("Equality requires R=0. Between residual roots, continuity fixes the comparison on each defined interval, not the signs of E,D,M.",
        "Equality needs R=0; continuity fixes order (not E,D,M signs) between cuts on domain.");
  }
  return reason;
}

function derivation(step, names, rationalCuts, exclusions, previous, reductions) {
  const { rule, reason, result } = step;
  switch (rule) {
    case "collect_terms": return `${step.source === "claim" ? "Collect" : step.comparison}: ${result}.`;
    case "clear_denominator_square": {
      const quotient = `(${step.numerator})/(${step.denominator})`.replaceAll(" ", "");
      return `${step.source === "claim" ? "" : `${step.comparison}: `}LHS-RHS=${quotient}. Scale by denominator^2>0: ${result}.`;
    }
    case "abs_sign_split":
      return `${step.source === "claim" ? "" : `${step.comparison}: `}R = ${step.right}. If R < 0: ${step.negativeRight}. ${step.nonnegativeRight}`;
    case "difference_of_squares":
      return `${reason} D = ${step.denominator}; (${step.factors.join(")(")}) gives ${result}.`;
    case "constant": return `Constant ${step.polynomial} ${step.identicallyZero ? "= 0" : "!= 0"}.`;
    case "quadratic": return `P=${step.polynomial.replaceAll(" ", "")}: ${quadraticText(step, null, names)}`;
    case "linear":
      return `${step.polynomial} vanishes at ${names.get(step.factors[0].root)}.`;
    case "factor_split": return `${step.polynomial}: ${factors(step, names)}.`;
    case "collect_coefficients": return step.A == null ? reason :
      `${reason.replace(/^Reconstruct the numerator of LHS minus RHS as /, "LHS-RHS numerator: ")} A = ${step.A}, B = ${step.B}, C = ${step.C}.`;
    case "complete_square": return step.D == null ? reason :
      `${reason.replace(/^D = B\^2 - 4\*A\*C\. Verify (.+) before dividing\.$/, "D=B^2-4*A*C. Before division: $1.")} D = ${step.D}.`;
    case "sqrt_monotonicity":
    case "log_monotonicity": {
      const root = rule === "sqrt_monotonicity";
      const prefix = root ? "Principal square root" : "Natural log (log or ln)";
      const start = `${prefix} is strictly increasing for `, end = `. Compare ${result}.`;
      if (result && reason?.startsWith(start) && reason.endsWith(end)) {
        const [guards, identity, extra] = reason.slice(start.length, -end.length).split("; ");
        if (extra === undefined && (!identity || identity === "log(1) = 0") && guards.split(" and ").every(g => exclusions?.includes(g))) {
          return `${root ? "Principal root" : "Natural log"} strictly increasing${identity ? `; ${identity}` : ""}: ${result}.`;
        }
      }
      break;
    }
    case "sqrt_sign_split": {
      // The original guards are already printed. Keep the isolation, the
      // negative branch's truth value and the comparison after squaring.
      const split = /^(Isolate the principal root: .+?\. )?Require (.+?) >= 0\. For (.+?) < 0 the principal root is strictly larger, so the claim is (true|false)\. For \3 >= 0 square both nonnegative sides\. Compare (.+)\.$/.exec(reason);
      if (split) {
        const [, isolation = "", radicand, rhs, negative, comparison] = split;
        if (comparison === result && exclusions?.includes(`${radicand} >= 0`)) {
          return `${isolation}${rhs} < 0: root larger, claim ${negative}; else square nonnegative sides: ${result}.`;
        }
      }
      return reason && result && !reason.includes(result) ? `${reason} Result: ${result}.` : reason;
    }
    case "target_zero": return reason === "Keep W's original guards and zeros; either sign is allowed."
      ? "W: either sign is allowed. Zero test only." : `${reason} Zero test only: ${result}.`;
    case "radical_sign":
    case "cross_term_sign": {
      const order = /^Test sum ([!<>=]+) W\. If W < 0 the sum is strictly larger \((true|false)\)\.$/.exec(reason);
      if (order && result) return `Test sum ${order[1]} W; W < 0: sum larger (${order[2]}). Cut: ${result}.`;
      const negated = /^Negate both sides and reverse any inequality: (-S [!<>=]+ W becomes S ([!<>=]+) -W\.) Below W denotes the negated target\. Test sum \2 W\. If W < 0 the sum is strictly larger \((true|false)\)\.$/.exec(reason);
      if (negated && result) {
        const action = /[<>]/.test(negated[2]) ? "Negate and reverse" : "Negate";
        return `${action}: ${negated[1]} Rename -W to W; W<0: sum larger (${negated[3]}). Cut: ${result}.`;
      }
      if (reason === "The principal root is increasing. Require W and U-V to have compatible signs. If either vanishes, the squared equation together with the cross-term sign forces both to vanish." && result) {
        return `Increasing root: W*(U-V)>=0. Squared equation + cross sign give W=0 iff U=V.`;
      }
      if (result && (reason?.includes("s=sign(D)=sign(U-V)") || reason?.startsWith("Let t=sign(W).") ||
          reason?.startsWith("For s=t nonzero, D^2-W^2="))) return `${reason} Sign cut: ${result}.`;
      const branch = reason?.replace(/(< ?0) (the sum is strictly larger \((true|false)\)\.)$/, (_, sign, suffix, verdict) => {
        const repeated = previous?.checked === true && ["radical_sign", "cross_term_sign"].includes(previous.rule) &&
          previous.reason?.endsWith(`0 ${suffix}`);
        return `${sign}: ${repeated ? "" : "sum larger, "}claim ${verdict}.`;
      }).replace("Squaring leaves nonnegative cross terms; if ", "Square: cross terms >=0. If ")
        .replace("square both sides, 2*sqrt(F*G) vs K = ", "square: 2*sqrt(FG) vs K=")
        .replace("E>=0 gives Q>=H,K=E+2H>=0. Square sqrt(F)+sqrt(G) vs sqrt(Q)-sqrt(H), then sqrt(4FG)+sqrt(4QH) vs K.",
          "E>=0: Q>=H,K=E+2H>=0. Isolate sqrt(H), square: sqrt(4FG)+sqrt(4QH) vs K.")
        .replace("L^2>=4e2, so if ", "L^2>=4e2. If ")
        .replace("Square after subtracting 2(p+r): compare Bp+Cr+8pr with ", "Subtract 2(p+r), square: Bp+Cr+8pr vs ");
      // The factored sign test already gives the actual comparison. Do
      // not repeat large expansions of the squared terms as well.
      if (rule === "cross_term_sign" && result?.length > 64 && result.endsWith(">=0") &&
          /(?:D=K\^2-4FG-4QH |D=E\^2-4e2|M=A\^2-B\^2u-C\^2v-64uv=D\^2-64\(uv\+Qe3\))<0 the sum is strictly larger \((true|false)\)\.$/.test(reason)) return branch;
      if (result && reason === "The sum is nonnegative. Reject a negative W before squaring.") {
        return `Sum >=0: require ${result}.`;
      }
      const square = /^Squaring gives (W\^2-U-V = -?2\*sqrt\(UV\))\. Keep its (nonnegative|nonpositive) sign, including zero\.$/.exec(reason);
      if (square && result) return `Square: ${square[1]} (${square[2]}).`;
      return branch && result && !branch.includes(result) ? `${branch} Test: ${result}.` : branch;
    }
    case "sqrt_sum":
    case "sqrt_difference":
      // K's explicit guarded test is immediately above. Reuse it only
      // when the entire squared operand is exactly that checked expression.
      if (reason === "For K>=0 squaring preserves order and equality." && previous?.checked === true &&
          previous.rule === "cross_term_sign" && previous.reason?.includes("vs K = ") && previous.result?.endsWith(">=0")) {
        const squared = previous.result.slice(0, -3) + "^2";
        if (result?.endsWith(squared)) return `${reason} ${result.slice(0, -squared.length)}K^2.`;
      }
      if (reason === "Square again. Intersect the candidate equation with both sign tests and the original domain to reverse both squarings." && result) {
        return `Keep both signs and guards; square: ${result}.`;
      }
      if (rule === "sqrt_difference" && reason?.startsWith("For K>=0 square nonnegative terms:") && result) {
        // This is a cut, not the answer: negative common signs reverse order.
        return `${reason} Residual cut (as written for s>0): ${result}.`;
      }
      break;
    case "sqrt_triple_sum":
    case "sqrt_four_sum":
    case "sqrt_signed_sum":
    case "sqrt_five_sum": {
      if (rule === "sqrt_signed_sum" && reason?.startsWith("Signed residual:")) {
        return signedResidualText(step, reductions);
      }
      if (rule === "sqrt_signed_sum" && !result) {
        return reason?.startsWith("Finite signed domain:") ? finiteSignedText(reason) : reason;
      }
      let short = radicalText(reason, result, rule);
      if (previous?.checked === true && previous.rule === "radical_sign" &&
          previous.reason?.startsWith("Negate both sides and reverse any inequality:")) {
        short = short.replace("Reduced extensions, ", "Reduced ")
          .replace("affine slopes >=0, one >0; sum strictly increasing.", "affine slopes >=0, one >0: sum strictly increases.")
          .replace(/W' numerator (-?\d+); W nonincreasing where defined with no interior pole\./, "W' numerator $1; W nonincreasing, no interior pole.")
          .replaceAll("the principal roots ", "principal roots ");
      }
      // The signed residual and its exact scale are already given in
      // factored form. Do not repeat hundreds of expanded coefficients.
      if (result?.length > 192 && short?.includes("Signed P for E; scales D,M,R: P^2,P^4,P^8.") &&
          short.includes("Test -R ") && short.includes("R=M^2-2048uvQT")) return short;
      if (result?.length > 64 && short?.startsWith("D>=0: square again, 64FGHQ ") &&
          short.includes("E uses signed P; D scales by P^2, residual by P^4.")) return short;
      if (short !== reason && result) return `${short} Hence ${result}.`;
      break;
    }
    case "sign_chart": return chartText(step, names, rationalCuts);
    case "original_recheck": return step.checkedCells !== undefined && step.included !== undefined
      ? `Rechecked all ${step.checkedCells} cells: ${step.included} kept.`
      : reason;
  }
  return reason && typeof result === "string" && result && !reason.includes(result) ? `${reason} Result: ${result}.` : reason;
}

function sameZeros(quadratic, split) {
  return split?.checked === true && split.rule === "factor_split" && split.polynomial === quadratic.polynomial &&
    split.factors.length === quadratic.roots.length && split.factors.every((f, i) => f.root === quadratic.roots[i]);
}

function quadraticText(step, split, names, chart) {
  const zeros = split ? factors(split, names, chart) : `real zeros: ${step.roots.map(id => names.get(id)).join(", ") || "none"}`;
  const signed = n => n > 0n ? `+${n}` : n < 0n ? `${n}` : "";
  const identity = step.identity.replaceAll(" ", "").replace(
    /^4\*\((-?\d+)\)\*P=\((-?\d+\*[a-zA-Z])\+\((-?\d+)\)\)\^2-\((-?\d+)\)$/,
    (_, a, term, b, d) => `${4n * BigInt(a)}*P=(${term}${signed(BigInt(b))})^2${signed(-BigInt(d))}`);
  return `${identity}. Discriminant ${step.discriminant}; ${zeros}.`;
}

// Show the sign calculation without expanding the same high-degree product
// in the derivation and again in a guarded edit. N/D is the input residual,
// not an extension across any of the original holes.
function guardedReduction(step, next, split, chart, names, shownClaim) {
  const test = /([<>]=?|!?=) 0$/.exec(step.result);
  if (!test) return;
  const factor = next?.rule === "quadratic" && sameZeros(next, split) ? split : next;
  const scale = `D^2>0: N*D${test[1]}0.`;
  if (factor?.checked === true && factor.rule === "factor_split" && next.checked === true &&
      next.polynomial === step.numerator && factor.remainingCoefficients?.length === 1) {
    return [`LHS-RHS=N/D, N=${factorProduct(factor)}. ${scale}`, factor === next ? 1 : 2];
  }
  const quotient = `(${step.numerator})/(${step.denominator})`.replaceAll(" ", "");
  const residual = shownClaim === `${quotient}${test[1]}0` ? "LHS=N/D"
    : quotient.length <= 64 ? `LHS-RHS=N/D=${quotient}` : "Combine LHS-RHS as N/D";
  const start = `${residual}. ${scale}`;
  if (next?.checked !== true || next.polynomial !== step.numerator) return [start, 0];
  if (next.rule === "constant" && quotient.length <= 64) return [start, 1];
  if (next.rule === "linear") {
    // A cleared linear factor can be zero at an excluded input. Keep that
    // point visible unless the chart already identifies the numerator zero.
    const id = next.factors[0].root;
    const at = [...names.keys()].indexOf(id);
    if (at >= 0 && chart?.signs?.[2 * at + 1]?.[0] === 0) return [start, 1];
    return [`${start} N=0 at ${names.get(id)}.`, 1];
  }
  if (next.rule === "quadratic" && factor === next) {
    return [`${start} N: discriminant ${next.discriminant}; zeros: ${next.roots.map(id => names.get(id)).join(", ") || "none"}.`, 1];
  }
  if (factor.rule === "factor_split") {
    return [`${start} N has ${factors(factor, names, chart)}.`, factor === next ? 1 : 2];
  }
  return [start, 0];
}

function linear(e, add) {
  const operations = [];
  for (const s of e.derivation) {
    const row = `R${s.row}`;
    switch (s.op) {
      case "reverse": operations.push(`negate ${row} and reverse its inequality`); break;
      case "pivot": operations.push(`${row} ← (${fraction(s.scale)})${row} to pivot on ${s.variable}`); break;
      case "add": operations.push(`${row} ← ${row} + (${fraction(s.factor)})R${s.source}`); break;
      case "project": operations.push(`eliminate ${s.variable} by pairing ${s.lower} lower and ${s.upper} upper bounds`); break;
      case "back_substitute": operations.push(`take ${s.variable} = ${fraction(s.value)}`); break;
      case "contradiction": operations.push(`input multipliers ${vector(s.multipliers)} give 0 ${s.relation} ${fraction(s.rhs)}`); break;
    }
  }
  if (operations.length) add(`Use input rows in order (numerators of left minus right): ${operations.join("; ")}.`);
  const vars = `(${e.variables.join(", ")})`;
  if (e.contradiction) return "No real solution: the checked row combination is contradictory.";
  if (e.witness) return `Feasible: ${vars} = ${vector(e.witness)} satisfies the constraints. One witness only, not a complete solution set.`;
  const basis = e.parameters.map(p => `${p.name}*${vector(p.direction)}`);
  add(`Rank ${e.rank}; the particular solution${basis.length ? " and independent homogeneous directions were" : " was"} rechecked.`);
  return `${basis.length ? "All real solutions" : "Unique solution"}: ${vars} = ${[vector(e.solution), ...basis].join(" + ")}` +
    (basis.length ? ", with independent real parameters." : ".");
}

function systemCells(e, names) {
  if (!e.solutionCells.length) return "No real solution.";
  return (e.branches ?? [e]).map((part, i) => {
    const cells = e.branches ? e.solutionCells.filter(c => c.branch === i) : e.solutionCells;
    const graph = Object.entries(part.substitution).map(([v, text]) => `${v} = ${text}`);
    return (part.when ? `If ${part.when}: ` : "") + [...graph, `${part.parameters[0]} in ${union(cells, names)}`].join(", ");
  }).join("; ") + ".";
}

function solutionSteps(e, ordinaryChain) {
  const steps = e.derivation ?? [];
  // Collect a complete block of polynomial assumptions in input order,
  // leaving the claim next to the computation of its numerator's zeros.
  const count = e.assumptions?.length;
  if (count && e.rechecked === true && steps.length > count && steps[0].source === "claim" && steps[0].checked === true &&
      ["collect_terms", "clear_denominator_square"].includes(steps[0].rule)) {
    const block = steps.slice(1, count + 1);
    if (block.every((s, i) => s.checked === true && s.rule === "collect_terms" && s.source === `assumption:${i + 1}`)) {
      // The input restrictions and chart already identify these columns.
      if (ordinaryChain) return [steps[0], ...steps.slice(count + 1)];
      const collected = block.map(s => s.result.replaceAll(" ", "")).join("; ");
      return [`Collect assumptions: ${collected}.`, steps[0], ...steps.slice(count + 1)];
    }
  }
  if (e.method !== "rational_substitution" || e.rechecked !== true) return steps;
  // The solver replays each projected conjunction on its own graph. Show it
  // after the two pivot steps, before the cell and tuple rechecks.
  const projected = [];
  for (const child of e.reductions ?? []) {
    if (child.rule !== "rational_substitution" || child.checked === false || child.rechecked === false) continue;
    const conditions = new Set(child.assumptions);
    const when = e.branches?.[child.branch]?.when;
    if (when) conditions.add(when);
    const guard = conditions.size ? ` when ${[...conditions].join(" and ")}` : "";
    projected.push(`After substitution, solve ${child.claim} for ${child.variable}${guard}.`);
  }
  return [...steps.slice(0, 2), ...projected, ...steps.slice(2)];
}

function certificate(c, add) {
  const sub = c.substitution;
  if (sub) add(`Assumption ${sub.assumption} gives ${sub.variable} = (${polynomial(sub.numerator)})/${sub.scale}.`);
  if (!c.squares) return add("After expansion the numerator of left minus right is zero on the original domain.");
  add(`For ${c.orientation}, ${c.clearing} (denominator ${polynomial(c.denominator)}). ` +
    `After substitution and positive scaling by ${c.substitutionMultiplier}, P = ${polynomial(c.polynomial)}.`);
  const sum = c.squares.map(s => `${s.weight}*(${polynomial(s.root)})^2`).join(" + ") || "0";
  add(`Exact expansion gives ${c.multiplier}*P = ${sum} >= 0.`);
  const p = c.positive;
  if (p) add(`Square ${p.square} is strictly positive: ${p.reason}${p.guard ? ` (${p.guard})` : ""}.`);
}

function example(w, variables, names) {
  if (w.tuple) return `(${variables.join(", ")}) = ${vector(w.tuple)}`;
  if (w.polynomial) return `the unique root of ${equation(w.polynomial, variables[0])} in ${isolator(w)}`;
  return `${variables[0]} = ${w.point ? fraction(w.point) : names.get(w.root)}`;
}

function domainAssignment(axes, variables) {
  if (axes?.length !== variables.length) return "";
  const values = [];
  for (const [i, { variable, eligible, cell }] of axes.entries()) {
    if (eligible !== true || variable !== variables[i] || !cell) return "";
    const point = cell.point ?? cell.sample;
    if (point) values.push(`${variable} = ${fraction(point)}`);
    else if (cell.kind === "root" && cell.polynomial && cell.lower && cell.upper) {
      values.push(`${variable} = ${example(cell, [variable])}`);
    } else return "";
  }
  return ` One assignment: ${values.join("; ")}.`;
}

function explainDomain(report, add) {
  const domain = report.goals?.find(goal => goal.id === "domain");
  const check = domain?.feasibility;
  if (check?.rechecked !== true) return;
  if (check.status === "infeasible") {
    add(`Domain (${check.method}): infeasible. ${domain.reason === check.reason && domain.status === "open" ? "" : check.reason}`);
  } else if (check.status === "feasible" && domain.status === "established") {
    const point = check.tuple ? ` ${example(check, report.variables)}.` : domainAssignment(check.proof?.axes, report.variables);
    add(`Domain (${check.method}): ${check.reason}${point}`);
  }
}

// Summarize only a complete chart with an independent check of every cell,
// including omitted ones. Both reports retain the cuts and exact solution
// cells, not necessarily the derivation's individual sign/truth rows.
function checkedChart(e, steps, signed) {
  const chart = steps.at(-2), replay = steps.at(-1);
  if (chart?.rule !== "sign_chart" || chart.checked !== true || replay?.rule !== "original_recheck" ||
      replay.checked !== true || !Array.isArray(e.roots) || !Array.isArray(e.solutionCells)) return;
  const rows = signed ? chart.truth : chart.signs;
  if (!Array.isArray(rows) || rows.length !== 2 * e.roots.length + 1 || chart.cells !== rows.length ||
      replay.checkedCells !== rows.length || replay.included !== e.solutionCells.length ||
      replay.included + replay.omitted !== rows.length ||
      !rows.every(row => Array.isArray(row) && row.length === 1 + e.assumptions.length)) return;
  if (!signed && !e.assumptions.length && rows.length <= 3) return;
  return chart;
}

function explainEvidence(e, report, add, shownClaim, guarded, signed) {
  const variables = report.variables ?? e.variables;
  const variable = e.variable ?? variables[0];
  const target = report.targetStatus;
  if (target === "unsupported" || e.status === "unsupported") return "Unsupported: no conclusion about the target.";
  if (e.grid) {
    add(`Checked ${e.grid.checkedCount} integer tuples in ${e.ranges.map(r => `[${r.join(", ")}]`).join(" × ")}` +
      (e.samples ? ` and ${e.samples.checkedCount} additional samples` : "") + ".");
    if (!e.witness) return "No counterexample in this search; the unrestricted claim remains open.";
  }
  const checked = e.rechecked ?? report.rechecked;
  if (e.rows && checked) {
    const answer = linear(e, add);
    if (e.contradiction && target === "incomplete") return "The conjunction is inconsistent; the original domain remains unresolved.";
    return answer;
  }
  const ordinaryChain = report.chain && report.method === "construct" && e.rechecked === true && target === "established";
  const steps = solutionSteps(e, ordinaryChain);
  // Both report modes retain result.claim, even when the audit failed.
  // Only abbreviate a checked collection of that claim, never an assumption.
  const first = e.derivation?.[0];
  const collectedOp = report.chain && report.quantifier === "solve" && report.method === "construct" &&
    target === "established" && e.status === "solved" && e.rechecked === true && typeof report.claim === "string" &&
    first?.checked === true && first.source === "claim" && first.rule === "collect_terms" &&
    first.result?.length > 160 && first.result.startsWith(first.numerator) &&
    /^ ([<>]=?|!?=) 0$/.exec(first.result.slice(first.numerator.length))?.[1];
  const chart = e.roots?.length && e.roots.every(root => root.id && root.point) &&
    steps.find(step => step.rule === "sign_chart" && step.checked === true &&
      (step.signs ?? step.truth)?.length === 2 * e.roots.length + 1);
  const directSigned = signed && report.method === "compound_solve";
  const summary = target === "established" && (directSigned || (ordinaryChain && first?.checked === true && first.source === "claim" &&
    ["collect_terms", "clear_denominator_square"].includes(first.rule))) && Array.isArray(e.assumptions) &&
    checkedChart(e, steps, signed);
  const referenced = checked && target === "established" && (e.rootPolynomial || summary) && e.solutionCells &&
    (ordinaryChain || guarded || compound(report.method) || report.method === "elementary_solve") &&
    new Set(unionPieces(e.solutionCells).flatMap(({ lo, hi }) => [lo, hi]));
  // Quadratic reductions name numerator zeros even when guards or assumptions exclude them.
  if (summary && ordinaryChain) {
    for (const step of steps) {
      if (step.checked !== true || step.rule !== "quadratic") continue;
      for (const id of step.roots) referenced.add(id);
    }
  }
  const names = cuts(e, e.parameter ?? e.parameters?.[0] ?? variable, add, chart, referenced,
    { longCollection: Boolean(collectedOp), ordinaryChain, summarized: summary, signed });
  // Domain grouping and exclusion suppression can use different guard sets.
  // Share only normalized text within this explanation, never membership.
  const normalizedTests = compound(report.method) ? new Map() : undefined;
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const next = steps[i + 1];
    if (step === summary) {
      add(`${signed ? "Sturm partition" : "Sturm: LHS-RHS signs"}. ${derivation(next)}`);
      i++;
      continue;
    }
    if (step.rule === "sign_chart" && step.checked === true && (ordinaryChain || (compound(report.method) && e.rechecked && e.reductions))) {
      add(chartText(step, names, step === chart, true));
      continue;
    }
    if (collectedOp && step === first) {
      add(`Collect LHS-RHS as P; test P${collectedOp}0.`);
      continue;
    }
    if (collectedOp && step.checked === true && step.rule === "factor_split" && step.polynomial === first.numerator) {
      const zeros = step.factors.map(f => names.get(f.root)).join(", ");
      add(step.remainingCoefficients?.length === 1
        ? `P=${factorProduct(step)}; zeros: ${zeros}.`
        : `Partial factorization of P: ${step.factors.map(factorText).join(", ")}. These factors vanish at ${zeros}.`);
      continue;
    }
    if (guarded && step.checked === true && step.source === "claim" && step.rule === "clear_denominator_square") {
      const reduction = guardedReduction(step, next, steps[i + 2], chart, names, shownClaim);
      if (reduction) {
        add(reduction[0]);
        i += reduction[1];
        continue;
      }
    }
    // Link a collected polynomial directly to its checked zeros. Do not
    // identify a cut with a solution: guards and the input recheck still apply.
    if (step.checked === true && ["collect_terms", "clear_denominator_square"].includes(step.rule) && step.source === "claim" &&
        next?.checked === true && next.polynomial === step.numerator) {
      const comparison = step.result.replaceAll(" ", "");
      const scaled = step.rule === "clear_denominator_square";
      const alreadyShown = !scaled && (step.result === shownClaim || comparison === shownClaim);
      const start = scaled ? `${derivation(step)} ` : alreadyShown ? "" : `Collect: ${comparison}; `;
      // A complete signed factorization gives both the original comparison
      // and the zeros. The chart then checks the factors on the input domain.
      const split = steps[i + 2];
      if (ordinaryChain && !scaled) {
        const factor = next.rule === "quadratic" && sameZeros(next, split) ? split : next;
        const op = /^ ([<>]=?|!?=) 0$/.exec(step.result.slice(step.numerator.length));
        if (factor.rule === "factor_split" && factor.remainingCoefficients?.length === 1 && op && step.result.startsWith(step.numerator)) {
          add(`Factor: ${factorProduct(factor)}${op[1]}0.`);
          i += factor === next ? 1 : 2;
          continue;
        }
      }
      if (next.rule === "linear") {
        const zero = names.get(next.factors[0].root);
        if (!scaled && chart && chart !== summary && chart === steps[i + 2] && (ordinaryChain
          ? chart.signs?.some(row => row[0] === 0)
          : names.size === 1 && chart.signs?.[1].length === 1 && chart.signs[1][0] === 0)) {
          add(`${start}${chartText(chart, names, true, ordinaryChain)}`);
          i += 2;
        } else {
          add(`${start}${scaled ? "Numerator zero" : alreadyShown ? "Zero" : "zero"} ${zero}.`);
          i++;
        }
        continue;
      }
      if (next.rule === "factor_split") {
        const list = factors(next, names, chart && steps[i + 2] === chart);
        add(alreadyShown ? `Checked ${list}.` : `${start}${scaled ? "Numerator " : ""}${list}.`);
        i++;
        continue;
      }
      if (next.rule === "quadratic" && (scaled || step.result.startsWith(step.numerator))) {
        const poly = step.numerator.replaceAll(" ", "");
        const matched = sameZeros(next, split);
        // The checked square identity determines P without reprinting its
        // expanded coefficients (often also the cut polynomial or fix).
        const define = scaled ? `${start}For numerator P:` : alreadyShown ? "For LHS P:"
          : `${ordinaryChain ? "P=LHS-RHS" : `Collect: P=${poly}`}; P${comparison.slice(poly.length)}.`;
        add(`${define} ${quadraticText(next, matched && split, names, chart && steps[i + 3] === chart)}`);
        i += matched ? 2 : 1;
        continue;
      }
    }
    if (step.checked === true && step.rule === "quadratic" && sameZeros(step, next)) {
      add(`P=${step.polynomial.replaceAll(" ", "")}: ${quadraticText(step, next, names, chart && steps[i + 2] === chart)}`);
      i++;
      continue;
    }
    if (report.method === "dependent_solve" && step.rule === "compound_solve" && step.checked === true) {
      if (next?.checked === true && next.rule === "original_domain" &&
          steps.some(s => s.checked === true && s.rule?.startsWith("sqrt_") && step.reason === `Use ${s.rule}.`)) continue;
      const previous = steps[i - 1];
      const repeated = `Solve ${previous?.result} by `;
      if (previous?.checked === true && typeof previous.result === "string" && previous.reason?.includes(previous.result) &&
          step.reason?.startsWith(repeated)) {
        const method = step.reason.slice(repeated.length);
        // The guards and independently checked cell count follow below.
        const replay = steps.at(-1);
        const short = replay?.checked === true && replay.rule === "original_recheck" && steps[i + 1]?.checked === true &&
          steps[i + 1].rule === "original_domain" && /^(\w+) on (\d+) exact cells under the original restrictions\.$/.exec(method);
        add(short && Number(short[2]) === replay.checkedCells ? `Use ${short[1]}.` : `Continue by ${method}`);
        continue;
      }
    }
    // The restrictions line already lists every elementary assumption and guard.
    // Compound reductions also define symbols in this step; keep those definitions.
    if (step.rule === "original_domain" && report.method === "elementary_solve" &&
        (e.exclusions?.length || step.reason === "Keep assumptions; guards: all reals." ||
          step.reason === "Keep all assumptions and original domain conditions: all real inputs.")) continue;
    if (step.checked === true && step.rule === "collect_terms" && step.source === "claim" &&
        (step.result === shownClaim || step.result.replaceAll(" ", "") === shownClaim)) continue;
    // Repeated domain tests have one justification. Branch tests, unlike
    // domain guards, need not all hold (e.g. a negative target for a sum).
    if (compound(report.method) && step.checked === true && step.rule === "original_domain") {
      add(compoundDomain(step, steps, i, normalizedTests));
    } else if (compound(report.method) && step.checked === true && step.rule === "target_zero" &&
        step.reason === "Keep W's original guards and zeros; either sign is allowed." &&
        next?.checked === true && next.rule === "sqrt_signed_sum" &&
        /^(Signed residual|Affine signed chart|Finite signed domain|Complete signed chart):/.test(next.reason)) {
      add(next.result ? "W=0: cut only, no sign restriction." : "W=0: cut only; either sign.");
    } else if (compound(report.method) && domainTest(step)) {
      const tests = new Set([step.result]);
      while (domainTest(steps[i + 1]) && steps[i + 1].reason === step.reason) tests.add(steps[++i].result);
      if (step.reason === "Require a nonnegative radicand." || step.reason === "Require the original log argument to be positive independently.") {
        const guards = new Set(e.exclusions);
        for (const test of tests) if (matchingGuard(guards, test, normalizedTests)) tests.delete(test);
      }
      if (tests.size) add(`${step.reason} ${[...tests].join("; ")}.`);
    } else if (typeof step === "string" && checked) add(step);
    else if (step.checked === true) add(derivation(step, names, step === chart, e.exclusions, steps[i - 1], directSigned ? e.reductions : undefined));
  }
  for (const item of e.obligations ?? []) {
    if (item.status !== "established") continue;
    if (item.id === "completeness") add(`${item.reason} ${item.solutionCells} of ${item.cells} cells satisfy all conditions.`);
    if (item.id === "certificate" && item.rechecked) add(`${item.method}: ${item.reason}`);
    if (item.id === "domain" && item.tuple) {
      add(`The domain is nonempty: ${Object.entries(item.tuple).map(([v, x]) => `${v} = ${fraction(x)}`).join(", ")}.`);
    }
  }
  if (e.emptyDomain || e.status === "empty_domain" || e.obligations?.some(o => o.id === "domain" && o.eligibleCells === 0)) {
    return "No eligible inputs. The domain obligation remains open.";
  }
  if (e.certificate && checked) certificate(e.certificate, add);
  if (e.parameter && e.branches) {
    const answers = [];
    const rules = new Map();
    for (const b of e.branches) {
      if (b.checked !== true) continue;
      const value = b.set ?? (b.kind === "all" ? "all real values" : b.kind === "none" ? "no real solution"
        : b.solutions?.length ? `{${b.solutions.join(", ")}}` : null);
      if (!value) continue;
      let reason = b.reason;
      if (reason) {
        if (!rules.has(reason)) rules.set(reason, b.condition);
        else {
          const reference = `same rule as for ${rules.get(reason)}`;
          if (reference.length < reason.length) reason = reference;
        }
      }
      answers.push(`${b.condition}: ${value}` + (reason ? ` (${reason})` : ""));
    }
    if (!checked || answers.length !== e.branches.length || !answers.length) return "Parameter cases remain unchecked; no complete answer.";
    if (target !== "established") return "Incomplete: the parameter solution remains open.";
    return `Solutions for ${variable} by parameter case:\n${answers.join("\n")}`;
  }
  const complete = checked || e.obligations?.some(o => o.id === "completeness" && o.status === "established");
  const settled = target === "established" || target === "refuted";
  const tuples = e.tuples;
  if (checked && target === "established" && tuples?.length) {
    const points = `(${variables.join(", ")}) in {${tuples.map(vector).join(", ")}}.`;
    if (!e.solutionCells || (tuples.length === e.solutionCells.length && e.solutionCells.every(c => c.kind === "root"))) return points;
    add(`Rational solutions: ${points}`);
  }
  if (e.solutionCells && complete && settled) {
    if (e.substitution !== undefined) return systemCells(e, names);
    return e.solutionCells.length ? `${variable} in ${union(e.solutionCells, names)}.` : "No solution in domain.";
  }
  const witness = e.counterexample ?? e.witness;
  if (witness && (checked || e.targetStatus === target)) {
    const at = example(witness, variables, names);
    if (target === "refuted") return `Refuted: at ${at}, all restrictions hold but the original comparison is false.`;
    if (target === "established" && report.quantifier === "exists") return `Existence established: ${at} satisfies the original comparison and restrictions.`;
  }
  if (target === "refuted" && report.quantifier === "exists") return "Refuted: no eligible assignment satisfies the comparison.";
  if (target === "established" && report.quantifier === "forall" && (checked || e.targetStatus === target)) {
    return "The comparison holds for every assignment satisfying the stated restrictions.";
  }
  return "Incomplete: the target remains open.";
}

// A fallback records a search decision, not a successful mathematical step.
function fallbacks(attempts = []) {
  const notes = [];
  for (const [i, attempt] of attempts.entries()) {
    if (!attempt.backtrackedFrom) continue;
    const prior = attempts.slice(0, i).findLast(a => a.method === attempt.backtrackedFrom);
    if (!prior) continue;
    notes.push(line(`Search: ${prior.method} (${prior.status})${prior.reason ? `: ${prior.reason}` : "."} Fallback: tried ${attempt.method}.`));
  }
  return notes;
}

// These are comparisons with the submitted claim on the original partition,
// not adjacent transitions or replay cells. Equal counts need not be the same
// cells; a definedness change can also lose or gain a solution.
function faultText(rows, unchecked) {
  if (!Array.isArray(rows)) return "";
  const groups = new Map();
  for (const [step, lost, gained, changed] of rows) {
    if ((unchecked && step >= unchecked.from) || !(lost || gained || changed)) continue;
    const key = `${lost}/${gained}/${changed}`;
    if (!groups.has(key)) groups.set(key, { lost, gained, changed, steps: [] });
    groups.get(key).steps.push(step);
  }
  if (!groups.size) return "";
  const label = steps => steps.length === 1 ? `step ${steps[0]}` : `steps ${steps.join(",")} each`;
  const reasons = [...groups.values()].map(({ lost, gained, changed, steps }) => {
    const why = [lost && `lost ${lost}`, gained && `gained ${gained}`,
      changed && `changed definedness on ${changed} cell${changed === 1 ? "" : "s"}`];
    return `${label(steps)} ${why.filter(Boolean).join(", ")}`;
  }).join("; ");
  const individual = groups.size > 1 && [...groups.values()].every(g => g.steps.length === 1);
  const table = "(lost/gained/changed definedness): " + [...groups].map(([counts, { steps }]) =>
    `${individual ? `${steps[0]}:` : label(steps)} ${counts}`).join("; ");
  return `Vs step 1${table.length < reasons.length ? ` ${table}` : `: ${reasons}`}.`;
}

function describeFailure({ firstFailure: failure, transitions, transitionDefaults, status, faultCells, eligibleCellCount }, faults) {
  const { from, to, condition, reason } = failure;
  const row = Array.isArray(transitions) && transitions.find((t, i) =>
    (t.from ?? i + 1) === from && (t.to ?? i + 2) === to);
  const counts = [];
  // A measured failure inherits zero outcomes from its own chart, never
  // the modal row. A location-only finding needs a matching checked link.
  const onChart = Number.isInteger(eligibleCellCount);
  const measured = onChart && failure.status && failure.status !== "unsupported";
  const eligible = failure.eligibleCount ?? (measured ? eligibleCellCount :
    row?.eligibleCount ?? transitionDefaults?.eligibleCount ?? eligibleCellCount);
  const countAt = key => {
    if (measured) return failure[key] ?? 0;
    if (!row) return failure[key];
    return failure[key] ?? row[key] ?? transitionDefaults?.[key] ?? (onChart ? 0 : undefined);
  };
  for (const [key, label] of [["lostCount", "lost"], ["gainedCount", "gained"], ["domainChangeCount", "changed definedness"]]) {
    const count = countAt(key);
    if (Number.isInteger(count)) counts.push(key === "domainChangeCount" && count === 0 && eligible > 0 ? "same domain" : `${count} ${label}`);
  }
  const location = `First failure: ${from} → ${to}` + (condition ? ` when ${condition}` : "");
  const units = Number.isInteger(eligible) ? `${eligible} eligible cell${eligible === 1 ? "" : "s"}` : "cells, not points";
  // Neither side was defined on any eligible cell. Later lines may still
  // differ from the claim; do not describe this first link as a lost solution.
  if ((failure.status ?? status) === "undefined_only") {
    return `${location} (${units}): both undefined throughout.${faults ? ` ${faults}` : ""}`;
  }
  // Before the first failure the prefix is equivalent to step 1. Share
  // its counts only on an exact match; the witness still belongs to the link.
  if (faults && faultCells.some(([step, lost, gained, changed]) => step === to &&
      lost === countAt("lostCount") && gained === countAt("gainedCount") && changed === countAt("domainChangeCount"))) {
    return `${location} (${units}). ${faults}`;
  }
  if (counts.length) return `${location} (${units}): ${counts.join(", ")}.`;
  return location + (reason && reason !== status ? `: ${reason}` : ".");
}

// Both forms address one-based positions in the submitted chain. A compact
// edit carries no copy of the prefix, so never infer its syntax or its audit.
function editAt(record, position) {
  if (!Number.isInteger(position) || position < 2) return;
  const text = record.format === "submitted_edit" ? record.replacement : record.steps?.[position - 1];
  if (typeof text === "string" && text.trim()) return text;
}

// Both full and brief keep the chain. A legacy steps array is zero-based;
// submitted_edit carries only the replacement. Do not point at the submitted
// line or assume a different replay used the same rewrite.
function checkedEdit(record, stage, position, text) {
  if (text.length <= 56 || record.rechecked !== true) return text;
  const field = record.format === "submitted_edit" ? "replacement" : `steps[${position - 1}]`;
  return `result.chain.${stage}.${field}`;
}

function sameClaim(first, claim) {
  if (first === claim) return true;
  // Legacy prefixes can start with a different spelling of the claim. Use
  // the audit's syntax comparison, not an algebraic simplification of holes.
  try {
    return compile(first, true).normalized === compile(claim, true).normalized;
  } catch {
    return false;
  }
}

function describeRecovery(recovery, claim, guards, evidence) {
  if (recovery?.rechecked !== true || (recovery.status && recovery.status !== "rechecked")) return;
  const { steps, reason, restartAt } = recovery;
  // The rechecked prefix ends at restartAt, which can precede the failed
  // transition. Do not imply that recovery checked the supplied suffix.
  const compact = recovery.format === "submitted_edit";
  if (!compact && (!Array.isArray(steps) || steps.length < 2)) return;
  const fix = editAt(recovery, compact ? restartAt + 1 : steps.length);
  if (!fix) return;
  const prefix = compact || (Number.isInteger(restartAt) && restartAt > 0 && steps.length === restartAt + 1 && sameClaim(steps[0], claim));
  const edit = prefix ? `Rechecked fix${restartAt > 1 ? ` after step ${restartAt}` : ""}: ${checkedEdit(recovery, "recovery", restartAt + 1, fix)}`
    : `Rechecked replacement: ${steps.join(" → ")}`;
  let why = reason;
  // Match only known producer wording; keep other checked reasons verbatim.
  switch (reason) {
    case "Isolate the variable, reversing order for a negative coefficient.":
    case "Isolate; reverse order for a negative coefficient.":
      why = /[<>≤≥]/.test(fix) ? "Isolate; flip order if coefficient < 0." : "Isolate."; break;
    case "Collect the residual and clear nonzero denominators, retaining guards.":
    case "Collect terms and clear denominators; keep guards.": {
      // The collected form above already explains this exact edit.
      const first = evidence.derivation?.[0];
      if (prefix && first?.checked === true && first.rule === "collect_terms" && first.source === "claim" &&
          first.result.replaceAll(" ", "") === fix) {
        why = "";
        break;
      }
      why = prefix && !compact && !guards?.length && !steps.slice(0, restartAt).some(s => s.includes("/"))
        ? "Collect." : "Collect and clear on domain."; break;
    }
    case "Multiply by the positive denominator square and retain all original holes.":
    case "Multiply by the denominator squared; keep guards.": {
      const first = evidence.derivation?.[0];
      const shown = prefix && first?.checked === true && first.source === "claim" && first.rule === "clear_denominator_square" &&
        fix.startsWith(`${first.result.replaceAll(" ", "")}/`);
      why = shown ? "Keep holes." : "Scale by denominator²; keep holes."; break;
    }
    case "Extract a rational linear factor, keeping its zero and the full residual.":
    case "Extract a linear factor without cancelling it.":
      why = "Factor without cancelling."; break;
    case "Move lower-degree terms across the comparison without dividing by a variable.":
    case "Move lower-degree terms to the right.":
      why = "Transpose lower terms."; break;
    case "Regroup powers, preserving values and poles.":
      why = "Regroup powers; keep poles."; break;
    case "Regroup powers and subtract the right side.":
      why = "Regroup powers; subtract RHS."; break;
    case "Squaring preserves zeros; keep guards.":
      why = "Squaring keeps zeros." + (guards?.length ? " Keep guards." : ""); break;
    case "Cubing preserves sign and zeros; keep guards.":
      why = "Cubing keeps signs and zeros." + (guards?.length ? " Keep guards." : ""); break;
    case "Reducing multiplicities by even amounts preserves the residual's sign, zeros and guards.":
    case "Lower powers by even amounts, preserving signs, zeros and poles.":
      why = "Lower powers by pairs; keep signs, zeros and holes."; break;
    case "Multiply by an even power of an original guard, retaining its exclusion.":
      why = "Scale by even guard power; keep holes."; break;
    case "Factor the common variable power from the nonconstant terms without cancelling it.":
      why = "Factor out a power; do not cancel."; break;
    case "Keep one copy of the variable and move the remaining terms across.":
      why = "Keep one variable copy; transpose the rest."; break;
    case "Divide by a strictly positive quadratic without introducing any real holes.":
      why = "Divide by a positive quadratic."; break;
    case "Remove a common positive integer factor from the guarded residual.":
      why = "Divide by a positive factor; keep guards."; break;
    case "Subtract the right side without clearing any denominators.":
      why = "Subtract RHS; keep denominators."; break;
    case "Exchange sides and reverse any inequality.":
      why = /[<>≤≥]/.test(fix) ? "Swap and reverse order." : "Swap sides."; break;
    case "Negate both sides and reverse any inequality.":
      why = /[<>≤≥]/.test(fix) ? "Negate and reverse order." : "Negate both sides."; break;
  }
  const detail = why ? ` ${why}` : "";
  return { fix, text: `${edit}.${detail}`, prefix, detail };
}

function describeReplay(replay, unchecked, fix, shortSuccess, concise) {
  if (!replay) return "";
  const { status, replacedStep, checkedTransitions, firstFailure, unverifiedSuffix } = replay;
  const replacement = editAt(replay, replacedStep);
  const compact = replay.format === "submitted_edit";
  const show = replacement && replacement !== fix ? ` with ${checkedEdit(replay, "replay", replacedStep, replacement)}` : "";
  if (concise && firstFailure && !show && !unverifiedSuffix && !replay.reason &&
      (status === "refuted" || status === "domain_changed")) {
    return `Replay ${replacedStep} alone: ${status} at ${firstFailure.from} → ${firstFailure.to}.`;
  }
  if (status === "exact_equivalence" && replay.rechecked === true && !firstFailure && !unverifiedSuffix &&
      Number.isInteger(replacedStep) && replacedStep > 1 && Number.isInteger(checkedTransitions) &&
      checkedTransitions >= replacedStep - 1 && (!compact || replacement)) {
    if (shortSuccess) return `Replay: step ${replacedStep} only${show}; all ${checkedTransitions} links preserve domain and solutions.`;
    return compact ? `Replay: step ${replacedStep} only${show}; all ${checkedTransitions} transitions rechecked equivalent (domain and solutions).`
      : `Corrected replay: after replacing only step ${replacedStep}${show}, all ${checkedTransitions} transitions preserve domain and solutions.`;
  }
  const at = firstFailure ? ` First residual issue: ${firstFailure.from} → ${firstFailure.to}.` : "";
  const detail = unverifiedSuffix ? ` Unchecked replay steps ${unverifiedSuffix.from}..${unverifiedSuffix.to}: ` +
    (unchecked?.reason === unverifiedSuffix.reason ? "same cause." : unverifiedSuffix.reason)
    : replay.reason ? ` ${replay.reason}` : "";
  const change = replacedStep ? ` (edit ${replacedStep} only${show})` : "";
  return `Replay${change}: ${status === "exact_equivalence" ? "equivalence unconfirmed" : status}.${at}${detail}`;
}

// Wire coverage defaults are not proof of equivalence. In particular a
// one-edit replay can fail even though the subsequent batch was verified.
function verifiedIteration(iteration, links) {
  return iteration?.rechecked === true && iteration.status === "exact_equivalence" &&
    !iteration.firstFailure && !iteration.unverifiedSuffix &&
    Number.isInteger(iteration.checkedTransitions) && (!links || iteration.checkedTransitions === links.length) &&
    Array.isArray(iteration.changes) && iteration.changes.length > 1 && iteration.changes.every(c => Number.isInteger(c.step) &&
      c.step > 1 && c.step <= iteration.checkedTransitions + 1 && typeof c.replacement === "string" && c.replacement.trim());
}

function describeIteration(iteration, unchecked, concise, verified) {
  if (!iteration) return "";
  const { changes, reusedFromStep, checkedTransitions, firstFailure, unverifiedSuffix } = iteration;
  const later = changes.slice(1);
  const reused = later.filter(c => c.replacement === changes[0].replacement);
  const distinct = later.filter(c => c.replacement !== changes[0].replacement);
  const positions = edits => `${edits.length === 1 ? "step" : "steps"} ${edits.map(c => c.step).join(", ")}`;
  // Only compare spelling. The same mathematics can have different text;
  // neither different syntax nor an independent source is implied here.
  const unique = new Set(changes.map(c => c.replacement)).size === changes.length;
  const edits = (distinct.length ? (verified
    ? ` Checked ${distinct.length === 1 ? "a distinct rewrite" : "other rewrites"} at ${positions(distinct)} (by text).`
    : ` Other text at ${positions(distinct)}.`) : "") +
    (reused.length ? ` Reused the ${verified ? "checked " : ""}rewrite from step ${reusedFromStep} at ${positions(reused)}.` : "");
  if (verified) {
    if (concise && distinct.length && !reused.length) {
      return `Other text at ${positions(distinct)}. Fresh audit: all ${checkedTransitions} links equivalent.`;
    }
    if (distinct.length > 1 && unique) {
      return `Textually distinct rewrites at ${positions(distinct)}. Fresh audit: all ${checkedTransitions} links equivalent.`;
    }
    if (distinct.length === 1 && !reused.length && distinct[0].step === changes[0].step + 1) {
      return `Textually distinct rewrite at step ${distinct[0].step}. All ${checkedTransitions} corrected transitions equivalent on fresh audit.`;
    }
    return `Iterative correction:${edits} All ${checkedTransitions} corrected transitions equivalent on fresh audit.`;
  }
  const why = unchecked && firstFailure?.reason === unchecked.reason ? "same cause" : firstFailure?.reason?.replace(/\.$/, "");
  const at = firstFailure ? ` Remaining issue: ${firstFailure.from} → ${firstFailure.to}${why ? `: ${why}` : ""}.` : "";
  const tail = unverifiedSuffix ? ` Unchecked steps ${unverifiedSuffix.from}..${unverifiedSuffix.to}.` : "";
  const reason = !iteration.reason || iteration.reason === firstFailure?.reason ? "" : ` ${iteration.reason}`;
  const status = iteration.status === "exact_equivalence" ? "equivalence unconfirmed" : iteration.status;
  return `Iterative correction: ${status}.${edits}${at}${reason}${tail}`;
}

export function explainResolution(report) {
  const { evidence: e = {}, chain, status, targetStatus } = report;
  const steps = [];
  const add = text => { if (text) steps.push(`${steps.length + 1}. ${line(text)}`); };
  const claim = report.claim ?? e.claim ?? e.expression ?? e.constraints;
  const task = { solve: "Solve", forall: "Check for all", exists: "Check existence of" }[report.quantifier] ?? "Check";
  const unknowns = e.parameter && e.variable ? `${e.variable} with parameter ${e.parameter}` : report.variables.join(", ");
  // Both report forms retain result.claim. For long submitted expressions,
  // print the checked reduction rather than another copy of the input.
  const first = e.derivation?.[0];
  const guarded = chain && report.method === "construct" && e.rechecked === true &&
    first?.checked === true && first.source === "claim" && first.rule === "clear_denominator_square";
  const signed = e.rechecked === true && ((report.method === "compound_solve" && e.method === "sqrt_signed_sum") ||
    (report.method === "dependent_solve" && e.derivation?.some(s => s.checked === true && s.rule === "sqrt_signed_sum")));
  // Projection removes the solver's input copy. Keep short claims inline
  // when rendering that trace independently of the original solution.
  const signedLimit = e.expression === undefined ? 32 : 20;
  const refer = typeof report.claim === "string" && first?.checked === true && (
    (claim.length > (chain && e.rechecked === true ? 24 : 80) && first.source === "claim" &&
      ["collect_terms", "clear_denominator_square"].includes(first.rule)) ||
    (claim.length > (signed ? signedLimit : 64) && report.method === "compound_solve" &&
      first.rule === "original_domain" && e.rechecked === true) ||
    (claim.length > (signed ? signedLimit : 48) && report.method === "dependent_solve" && first.comparison === claim && typeof first.result === "string"));
  const shownClaim = refer ? "result.claim" : Array.isArray(claim) ? claim.join("; ") : claim;
  const action = signed && task === "Solve" && report.domain === "real" ? "Real" : `${task} ${report.domain}`;
  const heading = `${action} ${unknowns}: ${shownClaim}`;
  const conditions = new Set(report.assumptions);
  // Compound domain steps list the guards and define the branch symbols.
  const domain = compound(report.method) &&
    e.derivation?.find(s => s.rule === "original_domain" && s.checked === true);
  const guards = report.exclusions === e.exclusions ? e.exclusions : [...new Set([...(report.exclusions ?? []), ...(e.exclusions ?? [])])];
  // A dependent solve can add outer guards to those of the reduced claim.
  // Subtract only exact members of the checked inner list, not substrings.
  const inner = /^(?:Keep all assumptions and original guards:|Original guards:|Keep) (.+?)\. (?:Radicands|Arguments|Repeated radicand|W is) /.exec(domain?.reason);
  const printed = new Set(inner?.[1].split("; "));
  for (const guard of guards ?? []) if (!printed.has(guard)) conditions.add(guard);
  const guardOnly = guarded && !report.assumptions?.length;
  const given = [...conditions].join("; ");
  if (given && (chain?.faultCells?.length || e.method === "sqrt_signed_sum" || signed) && heading.length + given.length <= 140) {
    add(`${heading}, given ${given}.`);
  } else {
    add(`${heading}.`);
    if (given) add(`${guardOnly ? "Guards" : "Input restrictions"}: ${given}.`);
  }
  if ((e.rows || e.substitution !== undefined) && report.assumptions?.length) add("Number the assumptions first, then the claim.");
  explainDomain(report, add);
  const answer = explainEvidence(e, report, add, shownClaim, guarded, signed);
  const failure = chain?.firstFailure, recovery = chain?.recovery;
  const chainStatus = chain?.status ?? report.chainStatus;
  const supplied = chainStatus && chainStatus !== "not_supplied";
  const unchecked = chain?.unverifiedSuffix ?? chain?.uncheckedSteps;
  const faults = supplied && faultText(chain?.faultCells, unchecked);
  let failureText, separateFaults, correction, uncheckedText, correctionText;
  const verified = verifiedIteration(chain?.iteration, chain?.transitions);
  const cause = failure?.reason ?? chain?.reason;
  if (supplied) {
    // The verdict appears in the summary, separately from any corrected replay.
    if (failure) failureText = describeFailure(chain, faults);
    if (faults && !failureText?.endsWith(faults)) {
      separateFaults = faults;
    } else if (faults && chain.faultCells.length === 1 && failure.from === 1) {
      // The first link already names both steps for a single matching fault.
      failureText = failureText.replace(`). Vs step 1: step ${failure.to} `, "): ");
    }
    add(failureText);
    add(separateFaults);
    if (unchecked) {
      const end = unchecked.to ?? unchecked.through;
      const range = unchecked.from === end ? `step ${end}` : `steps ${unchecked.from} through ${end}`;
      const boundary = unchecked.unsupportedStep && (chainStatus !== "unsupported" || unchecked.from !== end || unchecked.unsupportedStep !== end)
        ? ` (unsupported step ${unchecked.unsupportedStep})` : "";
      const repeated = failure?.reason === unchecked.reason && failureText?.endsWith(`: ${unchecked.reason}`);
      const why = unchecked.reason === "Unsupported word or function; use single letters and explicit products."
        ? "Unsupported word or function." : unchecked.reason;
      uncheckedText = `Unchecked supplied ${range}${boundary}${repeated ? "." : `: ${why}`}`;
      add(uncheckedText);
    }
    if (!failure && cause && cause !== chainStatus && cause !== unchecked?.reason) add(`Chain audit: ${quote(cause)}.`);
    correction = describeRecovery(recovery, claim, guards, e);
    // The submitted verdict stays separate from any corrected replay.
    const batch = chain?.iteration;
    const revised = correction?.prefix && !unchecked && verified &&
      chain.replay?.firstFailure && !chain.replay.unverifiedSuffix && !chain.replay.reason &&
      ["refuted", "domain_changed"].includes(chain.replay.status) && batch.changes[0].replacement === correction.fix &&
      batch.changes[0].step === recovery.restartAt + 1 && chain.replay?.replacedStep === batch.changes[0].step &&
      editAt(chain.replay, batch.changes[0].step) === correction.fix;
    const nonlinear = report.method === "construct" && e.rechecked === true &&
      e.derivation?.some(s => s.checked === true && (s.rule === "quadratic" || s.rule === "factor_split"));
    const dense = revised && (guarded || nonlinear || report.assumptions?.length || correction.fix.length > 56);
    const concise = dense || (revised && batch.changes.length > 2);
    const separateEdits = revised && batch.changes[1].step > batch.changes[0].step + 1;
    if (correction) {
      const explicitFault = faults && !batch && targetStatus === "established" && (guarded || nonlinear);
      correctionText = correction.text + (concise || separateEdits || explicitFault ? "" : " This does not validate the original chain.");
    } else if (recovery?.status === "incomplete" && recovery.reason) {
      correctionText = `Recovery incomplete: ${recovery.reason}`;
    }
    const replay = describeReplay(chain?.replay, unchecked, correction?.fix, (guarded || nonlinear) && correction, concise);
    if (concise && recovery.restartAt > 1 && correction.fix.length <= 56) {
      // The prefix fix and the sole edit in this replay were matched above.
      // The next line is the independent audit, not a second replay verdict.
      const edit = correction.fix.length > 20 ? "result.chain.recovery" : correction.fix;
      add(`Rechecked fix: ${edit}.${correction.detail} ${replay}`);
    } else {
      add(correctionText);
      add(replay);
    }
    add(describeIteration(batch, unchecked, dense, verified));
  }
  const open = new Set([...(report.unresolved ?? []), ...(e.unresolved ?? [])]);
  if (e.reason) open.add(e.reason);
  // Do not quote the same audit finding again. Label goals below still
  // contribute their own quoted data, even if a label matches the finding.
  const explainedFailure = cause && (!failure || cause === chainStatus || cause === unchecked?.reason || failureText?.endsWith(`: ${cause}`));
  const explained = item => supplied && ((item.id === "chain:suffix" && unchecked) ||
    (item.id === "chain" && explainedFailure && (cause === chainStatus || item.reason?.endsWith(`: ${cause}`))));
  for (const goal of report.goals ?? []) if (explained(goal)) open.delete(goal.reason);
  for (const item of [...(report.goals ?? []), ...(e.obligations ?? [])]) {
    if (explained(item)) continue;
    if (["open", "incomplete", "unsupported"].includes(item.status) && item.reason &&
        !open.has(`${item.id}: ${item.reason}`)) open.add(item.reason);
  }
  if (open.size) add(`Unresolved items (quoted data): ${[...open].map(quote).join("; ")}.`);
  const verdict = supplied && status === targetStatus && chainStatus === "exact_equivalence"
    ? `Overall and target: ${status}` : `Overall: ${status}; target: ${targetStatus}`;
  const summary = verdict + (supplied ? `; supplied chain: ${chainStatus}` : "") + ".";
  const text = [...steps, ...fallbacks(report.attempts), `Final answer: ${answer}`, ...(status !== targetStatus || supplied ? [summary] : [])].join("\n");
  if (Buffer.byteLength(text) <= 7000) return text;
  const notice = "\nDerivation and answer exceed the text limit. See structured evidence, goals and unresolved items for cases and restrictions.";
  if (!supplied && !compound(report.method)) return summary + notice;
  const audit = [failureText, separateFaults, uncheckedText,
    correctionText, describeReplay(chain?.replay, undefined, correction?.fix),
    describeIteration(chain?.iteration, undefined, false, verified)].filter(Boolean);
  // A large derivation or label does not invalidate a checked solve. Root
  // IDs in the answer still refer to the exact structured isolators.
  const final = targetStatus === "established" && e.rechecked && e.solutionCells && (report.method === "construct" || compound(report.method))
    ? `\nFinal answer: ${answer}` : "";
  const limit = final ? "Derivation details exceed the text limit. See structured evidence, goals and unresolved items for exact roots and restrictions." : notice.trim();
  const fallback = [...audit.map(line), limit].join("\n");
  const minimal = [separateFaults || failureText, unchecked && `Unchecked from step ${unchecked.from}.`]
    .filter(Boolean).map(line).join("\n");
  for (const details of [fallback, `${minimal}\n${limit}`]) {
    const withAnswer = supplied ? `${details}${final}\n${summary}` : `${summary}\n${details}${final}`;
    if (Buffer.byteLength(withAnswer) <= 7000) return withAnswer;
  }
  if (Buffer.byteLength(`${minimal}${notice}\n${summary}`) <= 7000) return `${minimal}${notice}\n${summary}`;
  return summary + notice;
}
