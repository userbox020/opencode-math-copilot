import { routeTaskV2 } from "./intent-v2.js";
import { profileToolNames, routeTask } from "./routing.js";

const research = profileToolNames("research").filter(name => name !== "math_status");
const formal = [...profileToolNames("formal").filter(name => name !== "math_status"), "math_lean_build"];
const negation = /\b(?:no|not|never|neither|without|avoid|skip|exclude|don't|rather than|instead of)\b(?! (?:only|just)\b)/;
const modifiers = /^(?:(?:please|any|all|the|a|an|want|need|use|using|run|running|call|calling|invoke|invoking|rely on|relying on|external|automated|math|of|doing|performing) ){0,8}/;

// A new mode can add a lane V2 didn't infer. Apply exclusions to the union,
// not just the words in the clause that happened to trigger the inference.
function exclusions(hint) {
  const blocked = new Set();
  if (/\b(?:tool[- ]free|tools? (?:are |is )?(?:forbidden|disabled|not allowed))\b/.test(hint)) blocked.add("*");
  if (/\b(?:by hand|manually|mental math|pencil and paper|reasoning only|calculator[- ]free|(?:calculators?|cas|computation) (?:is |are )?(?:forbidden|not allowed))\b/.test(hint)) blocked.add("math_compute");
  for (const part of hint.split(negation).slice(1)) {
    const items = part.trim().split(/, *(?:(?:or|and|nor) )?| (?:or|and|nor) | *\/ */);
    for (const [i, item] of items.entries()) {
      const target = item.replace(modifiers, "");
      const word = target.match(/^[\w-]+/)?.[0] ?? "";
      // "No calculator, search for ..." starts a new request, not a list.
      if (i && /^ (?!please\b|but\b|then\b|tools?\b)/.test(target.slice(word.length))) break;
      if (/^(?:tools?|plugins?)$/.test(word)) blocked.add("*");
      else if (/^(?:research|search(?:es|ing)?|retrieval)$/.test(word)) research.forEach(name => blocked.add(name));
      else if (/^(?:lean4?|mathlib|formali[sz]\w*)$/.test(word)) formal.forEach(name => blocked.add(name));
      else if (/^(?:cas|sympy|calculators?|comput\w*|calculat\w*|evaluat\w*|solv\w*|arithmetic|symbolic\w*|numeric\w*)$/.test(word)) blocked.add("math_compute");
      else if (/^pdfs?$/.test(word)) research.filter(name => name.startsWith("math_pdf_")).forEach(name => blocked.add(name));
      else if (word.startsWith("math_")) blocked.add(word);
      else if (!/^(?:code|python|sources?|citations?)$/.test(word)) break;
      if (target !== word) break;
    }
  }
  return blocked;
}

const searchActions = {
  formula: "Compare notation and structure, including renamed variables; check the source.",
  method: "Compare techniques, applicability conditions and pitfalls.",
  theorem: "Locate a theorem or lemma and check its hypotheses in the source.",
  graph: "Separate indexed references from suggestions; neither establishes proof dependencies.",
};
const verifyActions = {
  candidates: "Check proposed values against original denominators and hypotheses; not completeness.",
  solutions: "Check completeness over the entire stated finite domain, retaining original denominators.",
  counterexample: "Seek a defined counterexample satisfying all hypotheses; report bounds or samples.",
  step: "Compare before and after for lost or extraneous solutions and denominator exclusions.",
};
const actions = {
  math_status: "Reason directly; no tool call needed.",
  math_doctor: "Review local toolkit health.",
  math_search: "Locate relevant manuscripts and confirm claims against sources.",
  math_manuscript: "Check the manuscript citation or section.",
  math_grep: "Locate exact wording in local sources.",
  math_pdf_index_search: "Check indexed PDF excerpts only.",
  math_pdf_text: "Check text on the specified PDF pages.",
  math_pdf_search: "Locate a passage in the selected PDF.",
  math_pdf_corpus_search: "Check bounded PDF candidates for matching passages.",
  math_compute: "Choose an exact operation where possible; preserve original domain constraints.",
  math_lean_search: "Look up relevant Lean declarations and compare their types.",
  math_lean_verify: "Trusted Lean only: require independent expectedType, axiom policy and a math-lean-verify/v1 receipt with proof.status verified.",
  math_lean_check: "Trusted Lean only: compilation is not proof verification.",
  math_lean_build: "Trusted build only; compilation does not verify the target.",
  math_comparator: "Check the existing challenge's solution-validation result.",
  math_reindex: "Refresh the manuscript index only if explicitly authorized.",
};

const leads = /\b(?:lean )?formali[sz]ation (?:leads?|links?|suggestions?|pointers?)\b/;
const software = /\b(?:software|debug\w*|refactor\w*|implement\w*|code review|programming|javascript|typescript|python|api|sql|npm|git|package manager|business|recipe|marketing)\b/;
const retrieval = /\b(?:search|look up|look for|retrieve|locate|match|find|suggest|recommend|identify|which|what|give me)\b/;
const expression = /[=^²³∑∫√]|\\(?:frac|sqrt|sum|int|prod)\b|\b[a-z] *[+*/-] *[a-z0-9]\b/;
const explicitCompute = /^(?:compute|calculate|evaluate|solve|simplify|factor|differentiate|integrate|check|verify|test|confirm|validate|double-check|how many|how much|is \d|find (?:the value|a counterexample))\b/;
const counterexampleRequest = /^(?:find|look for|search for|give(?: me)?) (?:a |any )?(?:bounded )?counter[- ]?examples?\b/;
const candidateStatement = /^[a-z] *= *[+-]?\d+(?: *\/ *\d+)? (?:is valid|satisfies (?:the |this )?(?:original )?equation)\b/;

function searchModes(request, modes) {
  const lookup = retrieval.test(request);
  const mode = request.match(/\b(?:math_search|mode)[:= "'`]+(formula|method|theorem|graph)\b/);
  if (mode) return modes.add(mode[1]);
  if (counterexampleRequest.test(request)) return;
  if (leads.test(request) || /\b(?:(?:theorem|lemma|proof) (?:graph|dependenc(?:y|ies))|dependenc(?:y graph|ies) (?:of|for) (?:\w+ ){0,4}(?:theorem|lemma|proof)|(?:trace|map|show) (?:the )?dependencies)\b/.test(request)) return modes.add("graph");
  const pair = lookup && request.match(/\b(theorem|lemma|proof strategy) and (?:(?:its|a|the) )?(theorem|lemma|proof strategy)\b/);
  if (pair) {
    for (const item of pair.slice(1)) modes.add(item === "proof strategy" ? "method" : "theorem");
    return;
  }
  if (/\bmethod search\b/.test(request) || (lookup && /\b(?:techniques?|strateg(?:y|ies)|methods?)\b/.test(request))) return modes.add("method");
  if (/\b(?:theorem|lemma) search\b/.test(request)
      || (lookup && /\b(?:lemmas?|theorems?)\b/.test(request) && !/^what (?:is|are)\b/.test(request))) return modes.add("theorem");
  if (/\b(?:formula[- ](?:search|match\w*)|(?:structural|notational) match\w*)\b/.test(request)
      || (lookup && /\b(?:structurally|renamed variables|same (?:shape|structure|form)|similar formulas?|formulas? (?:like|matching|similar to)|(?:containing|with) (?:the |this )?formula)\b/.test(request))
      || (/\b(?:search|match|look up|locate|retrieve|find occurrences)\b/.test(request)
        && (expression.test(request) || /\b(?:formulas?|formulae|notation)\b/.test(request)))) modes.add("formula");
}

function verifyModes(request, modes) {
  if (counterexampleRequest.test(request)) return modes.add("counterexample");
  if (!/^(?:check|verify|validate|confirm|test|double-check|find|look for|search for|identify|detect|determine|enumerate|are|is|do|does|did|will|have|has|seek|give|math_compute)\b/.test(request)) return;
  if (/^(?:find|look for|search for|give) (?:\w+ ){0,3}(?:papers?|articles?|manuscripts?|lemmas?|theorems?|methods?|techniques?|strategies|strategy)\b/.test(request)) return;
  const check = request.match(/^(?:check|verify|confirm|validate|test|double-check) (?:whether|if|that) /);
  if (check && candidateStatement.test(request.slice(check[0].length))) modes.add("candidates");
  if (/\bcounter[- ]?examples?\b/.test(request)) modes.add("counterexample");
  if (/\b(?:algebraic (?:steps?|transformations?)|(?:this|the|my) (?:step|transformation) (?:loses?|preserves?|introduces?)|equations (?:are )?equivalent|same (?:solutions?|roots?|solution set)|(?:extraneous|spurious) (?:solutions?|roots?)|(?:lost|loses?|introduce[ds]?|create[ds]?) (?:an? |any |all )?(?:extra )?(?:solutions?|roots?)|mode[:= ]+step)\b/.test(request)) modes.add("step");
  if (/\b(?:completeness|complete|exhaustive|all (?:the )?(?:integer )?(?:solutions?|roots?)|missing (?:solutions?|roots?)|(?:solutions|roots) (?:in|on|over|within)|mode[:= ]+solutions)\b/.test(request)
      && /\b(?:solutions?|roots?)\b/.test(request)) modes.add("solutions");
  if (/\b(?:candidates?|proposed (?:values?|roots?|solutions?)|(?:these|my|both) (?:roots|solutions)|(?:a|the) (?:root|solution) of)\b/.test(request)) modes.add("candidates");
}

// Only the bounded public hint enters the classifiers. No hint text is
// retained in the plan, even for unrecognized names or malformed input.
function classify(text) {
  const hint = typeof text === "string" ? text.slice(0, 8192).toLowerCase().replaceAll("’", "'").replace(/[ \t]+/g, " ") : "";
  const blocked = exclusions(hint.replace(/\s+/g, " "));
  const search = new Set(), verify = new Set(), named = new Set();
  if (blocked.has("*")) return { names: ["math_status"], search, verify, named };
  // A standalone assertion isn't a request to verify the embedded assignment.
  const statement = hint.trim().match(candidateStatement);
  if (statement && /^\.?$/.test(hint.trim().slice(statement[0].length))) return { names: ["math_status"], search, verify, named };
  // Retrieval of formalization leads is not itself a request to use Lean.
  const base = routeTaskV2(hint.replace(new RegExp(leads, "g"), "graph leads"));
  let separateCompute = false;
  let excludedLookup = false;
  for (const clause of hint.split(/[;!?\n]|\.\s|:(?= (?:find|which|search|check|verify|compute|calculate|formalize)\b)|,(?! *(?:or|nor|and)\b)|\b(?:but|however|then)\b/)) {
    const [positive, ...negative] = clause.split(negation);
    if (negative.some(part => /\b(?:search for|look up|find|locate|retrieve) \S/.test(part))) excludedLookup = true;
    for (const name of positive.match(/\bmath_\w+\b/g) ?? []) named.add(name);
    if (/\bcomparator(?:challenges)?\b/.test(positive)) named.add("math_comparator");
    for (const part of positive.split(/\b(?:and|also) (?=(?:check|verify|find|search|look|compute|calculate|solve|evaluate|test|confirm|validate|is|are)\b)/)) {
      const request = part.trim().replace(/^(?:(?:can|could|would) you )?(?:please )?/, "");
      if (!request || software.test(request) || /^(?:define|describe|explain|what (?:does|is an?|are)|how (?:do|can) i|prove|give a proof)\b/.test(request)) continue;
      searchModes(request, search);
      verifyModes(request, verify);
      if (explicitCompute.test(request)) separateCompute = true;
    }
  }
  if (search.size && !blocked.has("math_search")) base.push("math_search");
  if (verify.size) base.push("math_compute");
  if ((search.size || excludedLookup) && !separateCompute && !verify.size && !named.has("math_compute")) blocked.add("math_compute");
  // Expand inferred names through the legacy groups in registration order.
  const names = routeTask(base.join("; ")).filter(name => name === "math_status" || !blocked.has(name));
  return { names, search, verify, named };
}

export function routeTaskV3(text) {
  return classify(text).names;
}

export function recommendTask(text, registeredNames) {
  const { names, search, verify, named } = classify(text);
  const registered = new Set(registeredNames);
  const steps = [];
  function add(tool, details = {}) {
    if (names.includes(tool)) steps.push({ tool, action: actions[tool], ...details });
  }
  const explicitResearch = research.filter(name => named.has(name) && names.includes(name));
  if (search.size) {
    for (const mode of search) add("math_search", { mode, action: searchActions[mode] });
  } else if (!explicitResearch.length) add("math_search");
  for (const name of explicitResearch) if (name !== "math_search" || !search.size) add(name);
  if (verify.size) {
    for (const mode of verify) add("math_compute", { operation: "verify", mode, action: verifyActions[mode] });
  } else add("math_compute");
  const explicitFormal = formal.filter(name => named.has(name) && names.includes(name));
  if (!explicitFormal.length) {
    add("math_lean_search");
    add("math_lean_verify");
  } else for (const name of explicitFormal) add(name);
  for (const name of ["math_doctor", "math_lean_build", "math_reindex"]) {
    if (!explicitFormal.includes(name)) add(name);
  }
  if (!steps.length) add("math_status");
  const recommended = [...new Set(steps.map(step => step.tool))];
  return {
    recommended,
    available: recommended.filter(name => registered.has(name)),
    deferred: recommended.filter(name => !registered.has(name)),
    steps,
    scope: "Advisory only; no execution or change to startup registration.",
  };
}
