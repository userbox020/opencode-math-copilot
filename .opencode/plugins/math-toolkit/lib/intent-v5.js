import { recommendTaskV4, routeTaskV4 } from "./intent-v4.js";

const actions = {
  repair: "Recheck lost or extraneous solutions against the original domain. Use exact: true to forbid fallback to samples.",
  construct: "Construct the solution set on the original domain. Keep excluded points and endpoint conditions; state where completeness remains open.",
  system: "Check linear feasibility by elimination. Recheck each tuple against the original constraints; a feasible witness alone does not establish completeness.",
  apply: "Match the theorem to the goal, check the substitution and every hypothesis, and report any remaining gap.",
  argument: "Trace dependencies between claims. Flag cycles and unsupported steps; a dependency check alone is not a proof.",
  counterexample: "Seek a counterexample satisfying all hypotheses. Report the search bounds and minimize only within them; a miss on bounded samples is not a proof.",
  domain_check: "Check the elementary claim with the supplied data and domain. State bounds, assumptions and unsupported cases; bounded samples are not a proof.",
  resolve: "Compare supported strategies under the original assumptions. Check the target and derivation chain separately; a correct result does not validate an invalid step.",
  witness: "Recheck the supplied counterexample against the original domain, hypotheses and conclusion.",
};
const limit = 6;
const tag = /\b(?:math_compute|operation)[:= "'`]+(construct|system|apply|argument|counterexample|domain_check|repair|resolve)\b/g;
const negative = /\b(?:no|not|never|neither|without|avoid|skip|exclude|don't|rather than|instead of)\b(?! (?:only|just)\b)/;
const exclusive = /\b(?:only (?:(?:use|using) )?reasoning|reasoning[- ]only|only by hand|by hand only|no tools?|tool[- ]free)\b/;
const manual = /\b(?:by hand|manually|mental math|pencil and paper|calculator[- ]free|tool[- ]free|(?:tools?|calculators?|cas|computation) (?:is |are )?(?:forbidden|disabled|not allowed))\b/g;
const verb = /(?:please )?(?:math_compute(?=[:=])|operation|construct|solve|compare|backtrack|apply|instantiate|match|use|repair|fix|recover|restore|remove|eliminate|derive|determine|detect|minimi[sz]e|seek|track|trace|inspect|audit|analy[sz]e|check|verify|test|validate|confirm|find|search|look|locate|retrieve|compute|calculate|evaluate|differentiate|formalize|run|is|are|does)\b/;
const boundary = new RegExp(String.raw`[;!?\n]|\.\s|\b(?:but|however|then)\b|(?:, *|(?<!\boperation|\bmath_compute): +)(?=${verb.source})`);
const conjunction = new RegExp(String.raw`\b(?:and|also) (?=${verb.source})`);
const nonMath = /\b(?:software|programming|debug\w*|refactor\w*|implement\w*|code|script|api|sql|regex|python|java(?:script)?|typescript|npm|git|database|server|package\w*|unit tests?|compiler|runtime|business|marketing|project management|sequence of events)\b/;
const exposition = /^(?:explain|describe|define|tell me about|teach me|what (?:does|is an?|are)|how (?:do|can) i|prove|give a proof)\b/;
const lookup = /^(?:find|look up|search(?: for)?|retrieve|locate|show|give me|identify) (?:\w+ ){0,3}(?:papers?|literature|articles?|manuscripts?|sources?|references?|lemmas?|theorems?|statements?|proof locations?|methods?|strategies|formulas?|techniques?)\b/;
const searchTag = /\b(?:math_search|theorem search|mode[:= "'`]+(?:statement|theorem|formula|graph|method))\b/;
const check = /^(?:check|verify|confirm|validate|test|recheck|double-check|is|are|does|do)\b/;
const solve = /^(?:solve|construct|compute|calculate|find|give|derive|determine|obtain|list|get)\b/;
const relation = /(?:[a-z0-9)²³}|]) *(?:[<>]=?|[=≤≥]|\\(?:leq?|geq?)\b) *[-+]?(?:\d|[a-z]\b|[(|\\])/;
const theorem = /\b(?:theorem|lemma|am[- ]?gm|jensen|cauchy[- ]schwart?z|arithmetic[- ]geometric mean)\b/;
const counter = /\bcounter[- ]?examples?\b/;
const elementary = [
  /\b(?:divisibility|divisible|divisor of|divides?|multiple of|binomial|choose \d+)\b|\\binom\b/,
  /\b(?:(?:finite|partial|arithmetic|geometric) sums?|sum (?:from|of the first)|sequences?|(?:arithmetic|geometric) progressions?|recurrences?|(?:nth|\d+(?:st|nd|rd|th)) term)\b|∑|\\sum\b/,
  /\b(?:derivatives?|monotonic(?:ity|ally)?|monotone|(?:strictly )?(?:increasing|decreasing) (?:on|over|function|sequence))\b/,
  /\b(?:matrix (?:products?|multiplication)|product of (?:\w+ ){0,3}matrices|dot[- ]products?|inner products?)\b/,
  /\b(?:finite (?:sample space|probabilit(?:y|ies))|probability (?:of|that)|(?:dice|coin|urn|card) probability)\b/,
];

function intent(request) {
  if (searchTag.test(request)) return;
  if (lookup.test(request) && !/^(?:find|search for) (?:a )?counter[- ]?examples?\b/.test(request)) return;
  if (/^(?:repair|fix|correct|recover|restore|remove|discard|eliminate|resolve)\b/.test(request)
      && /\b(?:lost|missing|extraneous|spurious|extra|excluded|dropped|introduced by|exact)\b/.test(request)
      && /\b(?:solutions?|roots?|values?)\b/.test(request)) return "repair";
  if (counter.test(request)) {
    if (check.test(request)) return "witness";
    if (/^(?:find|construct|seek|generate|give|provide|produce|look for|search for|minimi[sz]e|shrink)\b/.test(request)) return "counterexample";
  }
  if (/^(?:apply|instantiate|match|use)\b/.test(request) && theorem.test(request)
      && !/\b(?:statement|notation|formula|source|reference|paper|manuscript)\b/.test(request)) return "apply";
  if (/^(?:check|verify|audit|inspect|track|trace|validate|analy[sz]e|detect|find|identify|test|is|does)\b/.test(request)
      && /\b(?:(?:argument|proof|derivation|inference)s?|circular reasoning)\b/.test(request)
      && /\b(?:dependenc(?:y|ies)|cycles?|acyclic|cyclic|circular(?:ity)?|unsupported (?:claims?|steps?))\b/.test(request)
      && !/^(?:trace|find) (?:the )?proof dependencies\b/.test(request)) return "argument";
  if ((solve.test(request) || check.test(request) || /^(?:eliminate|perform|use|reduce|assess|test)\b/.test(request))
      && (/\b(?:linear (?:systems?|constraints?|feasibility|programs?)|systems? of (?:linear )?(?:equations|inequalities)|simultaneous (?:linear )?equations|(?:elementary|gaussian|linear|variable|by) elimination|row reduction)\b/.test(request)
        || (/\bfeasib(?:le|ility)\b/.test(request) && (relation.test(request) || /\b(?:constraints|equations|inequalities)\b/.test(request)))
        || (/\bsystem\b/.test(request) && (relation.test(request) || /\bfeasib(?:le|ility)\b/.test(request)))
        || (/^solve\b/.test(request) && request.split(/,|\band\b/).filter(item => relation.test(item)).length > 1)
        || (/^eliminate [a-z]\b/.test(request) && relation.test(request)))) return "system";
  if (/^compare (?:the )?solution strategies\b|^backtrack (?:a |the )?failed derivation\b/.test(request)
      || (/^solve\b/.test(request) && (
        /\b(?:parameter[- ]dependent|parametric|radical|logarithmic|exponential) (?:equations?|inequalit(?:y|ies))\b/.test(request)
        || (/\b(?:sqrt|log|ln|exp) *\(/.test(request) && /[=<>≤≥≠]/.test(request))))) return "resolve";
  if (solve.test(request)
      && (/\b(?:solution sets?|(?:all|complete|exact) (?:real |exact )?(?:solutions?|roots?)|(?:polynomial|rational|quadratic|linear|absolute[- ]value|univariate) (?:equations?|inequalit(?:y|ies)))\b/.test(request)
        || (/^solve\b/.test(request) && (relation.test(request) || /\b(?:equations?|inequalit(?:y|ies)|polynomials?)\b/.test(request)))
        || (/^find\b/.test(request) && /\b(?:roots?|solutions?|values? of [a-z])\b/.test(request) && relation.test(request)))) return "construct";
  if (/^differentiate\b(?! between)|^multiply (?:\w+ ){0,3}matrices\b|^sum .{1,40} from \d|^\d+ choose \d/.test(request)) return "domain_check";
  if ((solve.test(request) || check.test(request) || /^(?:evaluate|assess|what is|how many|sum)\b/.test(request))
      && elementary.some(pattern => pattern.test(request))) return "domain_check";
}

const checks = {
  system: "Keep zero-divisor branches during elimination. Substitute every recovered tuple into all original equations and check completeness.",
  parameter: "Split by coefficient sign (positive, negative and zero) before division; reverse inequalities for negative divisors.",
  functions: "Check the original domain and signs before squaring or taking logs; substitute candidates back into the original comparison.",
  universal: "Check exact feasibility of the hypotheses first; distinguish a nonempty domain from a vacuous claim. Bounded samples are not a proof.",
  poles: "Retain original poles after cancellation and check zero-divisor branches before dividing.",
};

// Advice only. Keep these checks local to affirmative requests, never the
// whole hint: a source lookup or declined task may mention the same risks.
function solvingChecks(request, explicit) {
  const risks = [];
  if (!explicit && /\b(?:papers?|books?|articles?|sources?|references?|lemmas?|theorems?|methods?|tutorials?|examples?|proofs?)\b/.test(request)) return risks;
  const comparison = /[=<>≤≥]|\\(?:leq?|geq?)\b|\b(?:equations?|inequalit(?:y|ies))\b/.test(request);
  if ((explicit || check.test(request)) && comparison
      && /\b(?:universal|forall|for (?:all|every) (?:real )?(?:[a-z]|reals?|real numbers?))\b|∀/.test(request)
      && !/\b(?:candidates?|solutions?|roots?|steps?|derivations?|counter[- ]?examples?|samples?|grid)\b/.test(request)) {
    risks.push("universal");
  }
  if (explicit || /^solve\b/.test(request) || (solve.test(request) && /\b(?:solutions?|roots?|solution set)\b/.test(request))) {
    const system = /\b(?:systems?|simultaneous equations)\b/.test(request)
      || request.split(/,|\band\b/).filter(item => relation.test(item)).length > 1;
    if (system && (/\b(?:non[- ]?linear|quadratic|polynomial|rational) (?:real )?(?:systems?|equations?)\b/.test(request)
        || (comparison && /[²³]|(?:\^|\*\*) *[2-9]|\b[a-z] *[*/×·] *(?:[a-z]\b|\()|\b(?:xy|yx|xz|zx|yz|zy)\b/.test(request)))) risks.push("system");
    if (comparison && /\b(?:parameters?|parametric|parameteri[sz]ed)\b/.test(request)) risks.push("parameter");
    if (comparison && /√|\b(?:sqrt|log|ln|exp) *[({]|\b(?:square[- ]root|radical|log(?:arithmic)?|exponential) (?:equations?|inequalit(?:y|ies))\b/.test(request)) risks.push("functions");
  }
  return risks;
}

function requests(part, prior, advice) {
  const request = part.trim().replace(/^(?:(?:can|could|would) you )?(?:please )?(?:use math_compute to )?/, "");
  if (nonMath.test(request) || exposition.test(request)) return [];
  if (advice && !prior) {
    // Consume only a complete list of operation names, never a task or tool veto.
    const names = request.replace(/\.$/, "").split(/ (?:or|and) /).map(item =>
      item.match(/^(?:(?:use|using) )?(?:the )?(?:operations?:? )?`?(resolve|system|construct|apply|argument|counterexample|domain_check|repair)`?(?: operations?)?$/)?.[1]);
    if (names.every(Boolean)) return names;
  }
  const tags = [...request.matchAll(tag)].map(match => match[1])
    .filter(kind => kind !== "resolve" || !(lookup.test(request) || searchTag.test(request)));
  if (!tags.length && prior && /^(?:apply|instantiate) (?:it|that|this)\b/.test(request) && theorem.test(prior.at(-1) ?? "")) return ["apply"];
  let kind = tags.length ? undefined : intent(request);
  if (advice && !lookup.test(request) && !searchTag.test(request)) {
    if (!tags.length && /\b(?:operation|math_compute)[:= "'`]+(?:problem|cases|proof|strategy|discover|analyze|certify|audit|grid|applicability|batch|verify)\b/.test(request)) return [];
    if (tags.includes("resolve") || (!tags.length && (!kind || ["system", "construct", "resolve"].includes(kind)))) {
      const risks = solvingChecks(request, tags.length > 0);
      if (risks.length && !tags.length) kind = "resolve";
      if (prior) for (const risk of risks) advice.resolve.add(risk);
    }
    if (prior && /\brational (?:equation|inequalit|system)|\/ *[(a-z]|\\frac\b/.test(request)) {
      for (const op of ["construct", "resolve"]) if (kind === op || tags.includes(op)) advice[op].add("poles");
    }
  }
  return tags.length ? tags : kind ? [kind] : [];
}

// Replace only recognized requests, not their subject matter: e.g. "match
// Jensen to x² ≥ 0" is neither a formula lookup nor a second calculation.
// V4 still decides lane eligibility, inventory order and signal follow-ups.
function prepare(task, advice) {
  const hint = typeof task === "string" ? task.slice(0, 8192).toLowerCase()
    .replaceAll("’", "'").replace(/[–‑]/g, "-").replace(/[ \t]+/g, " ").replace(/`(math_\w+)`/g, "$1") : "";
  const kinds = new Set(), declined = new Set();
  if (exclusive.test(hint)) return { text: "reasoning only", kinds };
  const parts = [];
  let changed = false;
  for (const clause of hint.split(boundary)) {
    const index = clause.search(negative);
    const positive = index < 0 ? clause : clause.slice(0, index);
    let restriction = clause.slice(positive.length);
    if (restriction) {
      const rest = restriction.replace(negative, "").trim();
      const refused = requests(rest, undefined, advice);
      if (refused.length && !/\bmath_\w+/.test(rest) && !/^(?:(?:use|using) )?(?:tools?|plugins?|cas|calculator|research|search\b(?! for))\b/.test(rest)) {
        for (const kind of refused) declined.add(kind);
        const next = rest.search(negative);
        restriction = next < 0 ? "" : rest.slice(next);
        changed = true;
      }
    }
    for (const part of positive.split(conjunction)) {
      const found = requests(part, parts, advice);
      if (!found.length) {
        parts.push(part);
        continue;
      }
      changed = true;
      for (const kind of found) kinds.add(kind);
      parts.push((part.match(/\bmath_(?:pdf_\w+|manuscript|grep|lean_(?:check|verify|search)|comparator)\b/g) ?? []).join(" "));
    }
    parts[parts.length - 1] += ` ${restriction}`;
  }
  if (!changed) return { text: task, kinds };
  parts.push(...new Set(hint.match(manual) ?? []));
  for (const kind of declined) kinds.delete(kind);
  if (declined.has("repair")) parts.push("no operation: repair");
  if (kinds.size) parts.push("math_compute");
  const text = parts.map(part => part.trim()).filter(Boolean).join(";");
  return { text: text.length <= 8192 ? text : "no tools", kinds };
}

function stepFor(kind, advice) {
  let action = actions[kind];
  for (const risk of advice[kind] ?? []) action += ` ${checks[risk]}`;
  if (kind === "witness") return { tool: "math_compute", operation: "verify", mode: "counterexample", action };
  return { tool: "math_compute", operation: kind, action };
}

function priority(step) {
  if (step.tool !== "math_compute") return 2;
  return ["counterexample", "discover", "strategy"].includes(step.operation) ? 1 : 0;
}

export function routeTaskV5(task) {
  return routeTaskV4(prepare(task).text);
}

export function recommendTaskV5(task, registeredNames, signal) {
  const advice = { resolve: new Set(), construct: new Set() };
  const { text, kinds } = prepare(task, advice);
  const registered = new Set(registeredNames);
  const plan = recommendTaskV4(text, registered, signal);
  let steps = plan.steps;
  if (kinds.size && plan.recommended.includes("math_compute")) {
    const combined = [...kinds].map(kind => stepFor(kind, advice));
    for (const step of steps) {
      if (step.tool === "math_compute" && !step.operation) continue;
      if (!combined.some(other => other.tool === step.tool && other.operation === step.operation && other.mode === step.mode)) combined.push(step);
    }
    steps = combined.sort((a, b) => priority(a) - priority(b));
  }
  if (steps === plan.steps && steps.length <= limit) return plan;
  const bounded = steps.slice(0, limit);
  const recommended = [...new Set(bounded.map(step => step.tool))];
  return {
    recommended,
    available: recommended.filter(name => registered.has(name)),
    deferred: recommended.filter(name => !registered.has(name)),
    steps: bounded,
    scope: plan.scope + (steps.length > limit ? " Only the first six suggestions are shown; retain remaining obligations." : ""),
  };
}
