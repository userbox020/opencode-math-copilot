import { recommendTask, routeTaskV3 } from "./intent-v3.js";
import { profileToolNames, routeTask } from "./routing.js";

const actions = {
  problem: "Record the original constraints and goal; flag problem drift before using a reformulation.",
  cases: "Split the original domain into cases and check coverage, overlaps and missing branches.",
  proof: "Track proof obligations and report unresolved dependencies; a complete checklist is not a verified proof.",
  strategy: "Suggest a recovery strategy for the stalled proof; check its hypotheses and remaining obligations.",
  discover: "Search for a certificate within the supported bounds; check it against the original claim. Failure to find one is inconclusive.",
  analyze: "Check the parsed expression, original domain, assumptions and exclusions before proceeding.",
  certify: "Check an exact certificate for the encoded claim and domain only; retain original exclusions.",
  audit: "Check supported univariate steps exactly over the reals, retaining domain exclusions. Use exact: true to forbid probes; distinguish exact results from bounded checks and samples.",
  repair: "Recheck proposed corrections within the original bounds; report unresolved contradictions.",
  grid: "Check the finite multivariable grid; distinguish exhaustive enumeration from sampled tuples.",
  applicability: "Check the named guide's hypotheses for the supplied data; unknown conditions remain open.",
  batch: "Group independent calculations; inspect each result and its evidence separately.",
  statement: "Locate the indexed TeX statement or proof location; confirm the match in the original source.",
  witness: "Recheck the reported counterexample against the original domain, hypotheses and conclusion.",
};

const followUp = new Map([
  ["domain_missing", "analyze"], ["step_refuted", "repair"], ["hypotheses_unknown", "applicability"],
  ["counterexample_found", "witness"], ["source_missing", "statement"],
]);
const research = profileToolNames("research");
const negative = /\b(?:no|not|never|neither|without|avoid|skip|exclude|don't|rather than|instead of)\b(?! (?:only|just)\b)/;
const software = /\b(?:software|programming|debug\w*|refactor\w*|implement\w*|code|script|api|sql|json|yaml|regex|python|java(?:script)?|typescript|css|html|npm|git|database|server|unit tests?|package manager|switch statement|test coverage|tls|ssl|business|marketing|recipes?)\b/;
const explanation = /^(?:explain|describe|define|what (?:does|is an?|are)|how (?:do|can) i|tell me about|prove|give a proof)\b/;
const statement = /\b(?:(?:theorem|lemma|proposition|corollary|indexed|exact|tex) statements?|statements? (?:of|for)|proof (?:locations?|pointers?)|where .{0,80}\b(?:proved|proven|stated)|where (?:is|can i find) (?:the |its )?proof|proof of (?:the |a )?(?:theorem|lemma|proposition|corollary))\b/;
const statementPart = /\b(?:hypothes(?:is|es)|conclusions?)\b/;
const statementType = /\b(?:theorems?|lemmas?|propositions?|corollaries)\b/;
const certificate = /\b(?:sums?[- ]of[- ]squares|sos|factori[sz]ation) certificates?\b/;
const theorem = /\b(?:theorem|lemma|inequality|guide|am[- ]gm|jensen|cauchy[- ]schwarz|triangle inequality|ivt|mvt|rolle|holder|hölder|bernoulli)\b/;
const check = /^(?:check|verify|test|validate|confirm|determine|is|are|does|do|can (?:i|we) (?:apply|use))\b/;
const verb = /(?:please )?(?:preserve|detect|split|track|plan|suggest|discover|parse|analy[sz]e|certify|audit|repair|fix|correct|enumerate|batch|check|verify|find|search|look|locate|retrieve|compute|calculate|solve|evaluate|test|confirm|validate|formalize|run|use|is|are|does|where)\b/;
const boundary = new RegExp(String.raw`[;!?\n]|\.\s|(?:, *|(?<!\boperation|\bmath_compute): +)(?=${verb.source})|\b(?:but|however|then)\b`);
const conjunction = new RegExp(String.raw`\b(?:and|also) (?=${verb.source})`);
const reasoningOnly = /\b(?:only (?:(?:use|using) )?reasoning|reasoning[- ]only|only by hand|by hand only)\b/;
const manual = /\b(?:by hand|manually|mental math|pencil and paper|reasoning only|calculator[- ]free|tool[- ]free|(?:tools?|calculators?|cas|computation) (?:is |are )?(?:forbidden|disabled|not allowed))\b/g;
const relation = /(?:\b[a-z]|\d|[)²³]) *(?:[<>]=?|[=≤≥≡]|\\(?:leq?|geq?|equiv)\b) *[-+]?(?:\d|[a-z]\b|[(\\])/;

function intent(request, prior) {
  const lookupPart = statementPart.test(request) && (statementType.test(request) || theorem.test(request));
  if (/^what are\b/.test(request) && lookupPart) return "statement";
  if (explanation.test(request)) return;
  const explicit = request.match(/\b(?:math_compute|operation)[:= "'`]+(problem|cases|proof|strategy|discover|analyze|certify|audit|repair|grid|applicability|batch)\b/);
  if (explicit) return explicit[1];
  if (/\b(?:math_search|mode)[:= "'`]+statement\b/.test(request)) return "statement";
  const lookupFormula = statementType.test(request) && (/\b(?:formulas?|formulae)\b/.test(request)
    || (/\b(?:in|inside|within|containing|with)\b/.test(request) && /[=^²³≤≥]/.test(request)));
  if (/^(?:find|search|look|retrieve|locate|show|give|quote|fetch|where|what is|which|identify|get|provide)\b/.test(request)
      && (statement.test(request) || lookupPart || lookupFormula)) return "statement";
  if (prior.has("audit") && /^(?:repair|fix|correct) (?:it|the (?:error|mistake|failed step)|that step)\b/.test(request)) return "repair";
  if (prior.has("statement") && check.test(request) && /\b(?:its|the) (?:hypotheses|conditions|applicability)\b/.test(request)) return "applicability";
  if (/^(?:preserve|keep|record|track|check|verify|detect|identify|flag|find)\b/.test(request)
      && /\b(?:original (?:problem(?:'s)? )?(?:constraints|assumptions|conditions)|problem drift|drift from the original problem)\b/.test(request)) return "problem";
  if (/^split\b.{0,64}\binto (?:\w+ ){0,2}cases\b/.test(request)
      || (/^(?:check|verify|find|detect|identify|audit)\b/.test(request)
        && /\b(?:missing (?:cases|branches)|case (?:split|coverage)|cases (?:are )?exhaustive)\b/.test(request))) return "cases";
  if (/^(?:track|list|check|verify|audit|identify|is|are)\b/.test(request)
      && /\b(?:proof obligations?|proof completeness|completeness of (?:\w+ ){0,2}proof|proof (?:is )?complete)\b/.test(request)) return "proof";
  if (/^(?:plan|find|suggest|propose|recommend|give|recover)\b/.test(request)
      && (/\b(?:alternative|another|different) (?:proof )?strategy\b/.test(request)
        || (/\bproof\b/.test(request) && /\b(?:recover(?:y)?|stuck|stalled)\b/.test(request)))) return "strategy";
  if (/^(?:find|discover|search for|construct|generate)\b/.test(request) && certificate.test(request)) return "discover";
  if ((check.test(request) || /^certify\b/.test(request))
      && (certificate.test(request) || /\b(?:polynomial (?:identity|identities|equality)|rational equality|sums?[- ]of[- ]squares|identity certificate|(?:provided|supplied|given|this|my) certificate)\b/.test(request)
        || (prior.has("discover") && /^(?:check|verify|certify) (?:it|the certificate)\b/.test(request)))) return "certify";
  if (/^certify (?:this |the |a |an )?(?:identity|equality|substitution)\b/.test(request)) return "certify";
  if (relation.test(request) && (/^certify\b/.test(request)
      || (check.test(request) && /\b(?:identity|equality)\b/.test(request)))) return "certify";
  if (/^audit (?:these|those|the|my|our) steps[.:]?$/.test(request)) return "audit";
  if (/\b(?:derivations?|chain of (?:equations|equalities|steps)|algebraic steps|proof steps|(?:exact )?real (?:algebraic )?steps?|steps? (?:exactly )?over the reals)\b/.test(request)
      || /\bcancellation steps?(?: (?:(?:is|are|was|were) )?(?:valid|correct|legal|justified))?\.?$/.test(request)
      || (/^(?:repair|fix|correct|audit)\b/.test(request) && /\bsteps?\b/.test(request) && relation.test(request))) {
    if (/^(?:repair|fix|correct)\b/.test(request)) return "repair";
    if (check.test(request) || /^audit\b/.test(request)) return "audit";
  }
  if (/^(?:enumerate|check|verify|search|test|count|find|scan|exhaust)\b/.test(request)
      && /\b(?:grid|multivari(?:ate|able)|(?:integer|ordered|bounded|finite) (?:pairs|triples|tuples|points)|(?:finite|bounded) box|cartesian product|two[- ]variable|x and y|[a-z], *[a-z](?=\)))\b/.test(request)) return "grid";
  if (check.test(request) && theorem.test(request)
      && /\b(?:hypotheses|assumptions|conditions|requirements|applicability|application|apply|applies|applicable|can (?:i|we) use)\b/.test(request)) return "applicability";
  if (/^(?:batch|group|run|perform|do|evaluate|calculate|compute|check)\b/.test(request)
      && /\b(?:batch|multiple|several|independent|these|two|three|\d+) (?:of )?(?:independent |exact )?(?:calculations|computations|operations|expressions|sums)\b/.test(request)) return "batch";
  if (/^(?:parse|analy[sz]e|inspect|identify|find|determine|check|what is)\b/.test(request)
      && /\b(?:expressions?|domains?|denominator exclusions?|excluded values?|domain restrictions?)\b/.test(request)) return "analyze";
  if (/^(?:parse|analy[sz]e) /.test(request) && /[+*/^=²³]|\\(?:frac|sqrt)\b/.test(request)) return "analyze";
}

function stepFor(kind) {
  const action = actions[kind];
  if (kind === "statement") return { tool: "math_search", mode: "statement", action };
  if (kind === "witness") return { tool: "math_compute", operation: "verify", mode: "counterexample", action };
  return { tool: "math_compute", operation: kind, action };
}

const key = step => [step.tool, step.operation, step.mode].join("/");
const lane = step => research.includes(step.tool) ? 0 : step.tool === "math_compute" ? 1 : 2;

function classify(text, signal) {
  const hint = typeof text === "string" ? text.slice(0, 8192).toLowerCase()
    .replaceAll("’", "'").replace(/[–‑]/g, "-").replace(/[ \t]+/g, " ").replace(/`(math_\w+)`/g, "$1") : "";
  // Exclusive reasoning rules out retrieval and signal follow-ups as well as computation.
  if (reasoningOnly.test(hint)) return { names: ["math_status"], plan: recommendTask("", []) };
  const parts = [];
  const extra = new Map();
  const vetoes = hint.match(manual) ?? [];
  const declined = new Set();
  let changed = false;
  for (const clause of hint.split(boundary)) {
    const index = clause.search(negative);
    const positive = index < 0 ? clause : clause.slice(0, index);
    let restriction = clause.slice(positive.length);
    if (restriction) {
      vetoes.push(restriction);
      const rest = restriction.replace(negative, "").trim();
      const refused = intent(rest.replace(/^(?:use |run |call )/, ""), extra);
      if (refused) {
        declined.add(refused);
        // A formula in a declined operation isn't a standalone V3 problem.
        // Preserve actual tool vetoes, including any later in this clause.
        if (!/\bmath_\w+/.test(rest)) {
          const nextVeto = rest.search(negative);
          restriction = [...(rest.match(manual) ?? []), nextVeto < 0 ? "" : rest.slice(nextVeto)].join(" ");
          changed = true;
        }
      }
    }
    for (const part of positive.split(conjunction)) {
      const request = part.trim().replace(/^(?:(?:can|could|would) you )?(?:please )?(?:use math_(?:compute|search) to )?/, "");
      const chatter = software.test(request);
      const sharedDerivation = /^(?:audit|check|verify)$/.test(request)
        && /\band (?:repair|fix|correct) .{0,48}\bderivation\b/.test(positive) && !software.test(positive);
      const kind = !chatter && (sharedDerivation ? "audit" : intent(request, extra));
      if (!kind && !chatter && !(explanation.test(request) && /\b(?:batch|calculations|derivation|sum of squares|polynomial identity|domain|expression)\b/.test(request))) {
        parts.push(part);
        continue;
      }
      changed = true;
      if (kind && !extra.has(kind)) extra.set(kind, parts.length);
      // Keep independent, explicitly named tools, not the mathematical subject
      // (a formula inside a statement lookup is not a calculation).
      const names = kind ? request.match(/\bmath_(?:pdf_\w+|manuscript|grep|lean_(?:check|verify|search)|comparator)\b/g) : [];
      parts.push([...(names ?? []), ...(part.match(manual) ?? []), ""].join(" "));
    }
    parts[parts.length - 1] += restriction;
  }
  const next = followUp.get(signal);
  if (next && !extra.has(next)) extra.set(next, parts.length);
  const legacy = changed ? parts.join(";") : hint;
  const names = routeTaskV3(legacy);
  const plan = recommendTask(legacy, names);
  if (!extra.size) return { names, plan };

  // Let V3 apply the same global vetoes to newly inferred lanes. Only the
  // bounded public hint is inspected; neither probe is a tool invocation.
  const probe = `find a lemma; check candidates; ${vetoes.join(";")}`;
  const allowed = probe.length <= 8192 ? routeTaskV3(probe) : [];
  const steps = plan.steps.filter(step => step.tool !== "math_status");
  const inventory = new Set(names);
  const order = new Map();
  for (const [kind, position] of extra) {
    const step = stepFor(kind);
    if (declined.has(kind) || !allowed.includes(step.tool)) continue;
    if (step.tool === "math_search") {
      for (const name of allowed) if (research.includes(name)) inventory.add(name);
    } else inventory.add(step.tool);
    if (steps.some(s => key(s) === key(step))) continue;
    // Preserve V3's lane order, interleaving new actions with earlier V3
    // requests in that lane. The full-hint plan still decides eligibility.
    if (plan.steps.some(s => lane(s) === lane(step))) {
      for (const prior of recommendTask(parts.slice(0, position).join(";"), []).steps) {
        if (!order.has(key(prior))) order.set(key(prior), order.size);
      }
    }
    order.set(key(step), order.size);
    steps.push(step);
  }
  if (steps.length) plan.steps = steps.sort((a, b) => lane(a) - lane(b)
    || (order.get(key(a)) ?? Infinity) - (order.get(key(b)) ?? Infinity));
  const ordered = routeTask([...inventory].join("; ")).filter(name => inventory.has(name));
  return { names: ordered, plan };
}

export function routeTaskV4(text) {
  return classify(text).names;
}

export function recommendTaskV4(text, registeredNames, signal) {
  const { plan } = classify(text, signal);
  const registered = new Set(registeredNames);
  const recommended = [...new Set(plan.steps.map(step => step.tool))];
  let scope = plan.scope;
  if (followUp.has(signal) || signal === "certificate_accepted" || signal === "unsupported") {
    scope += " The user-provided signal is advisory, not a verification receipt.";
    if (signal === "certificate_accepted") scope += " Stop redundant checking only if the target and scope have been checked; retain all explicit obligations.";
    if (signal === "unsupported") scope += " Report the limitation; do not infer success or repeat an unsupported check.";
  }
  return {
    recommended,
    available: recommended.filter(name => registered.has(name)),
    deferred: recommended.filter(name => !registered.has(name)),
    steps: plan.steps,
    scope,
  };
}
