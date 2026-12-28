import { profileToolNames, routeTask } from "./routing.js";

// This is a public startup hint, not a prompt parser or permission check.
// Bound both the legacy pass and the extra rules before doing any rewriting.
const hintLimit = 8192;
const researchTools = new Set(profileToolNames("research").filter(name => name !== "math_status"));

function normalize(hint) {
  return hint.toLowerCase().replaceAll("’", "'").replace(/\s+/g, " ")
    .replace(/[−–]/g, "-").replace(/×|·|\\(?:times|cdot)\b/g, "*")
    .replace(/÷|\\div\b/g, "/").replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]+/g, n => `^${n.normalize("NFKC")}`)
    .replace(/\\(?:left|right)\b/g, "").replace(/[{[]/g, "(").replace(/[}\]]/g, ")")
    .trim();
}

// A tool restriction applies across punctuation, including to formulas in a
// later sentence. Don't mistake "without replacement" or "not divisible" for one.
const refusal = /\b(?:no|not|never|neither|without|avoid|skip|exclude|don't|rather than|instead of)\b(?! (?:only|just)\b)/;
const modifier = /^(?:(?:please|any|all|the|a|an|want|need|use|using|run|running|call|calling|invoke|invoking|rely on|relying on|resorting to|external|automated|math|of|doing|performing) ){0,8}/;
const noTools = /^(?:tools?|tool calls?|plugins?)\b/;
const noCompute = /^(?:math_compute|cas|sympy|calculators?|comput\w*|calculat\w*|evaluat\w*|solv\w*|(?:double-)?check\w*|verify\w*|confirm\w*|validat\w*|test(?:ing)?|arithmetic|symbolic\w*|numeric\w*)\b/;
const noResearch = /^(?:research|search(?:es|ing)?)\b/;
const otherTool = /^(?:code|python|lean|pdfs?|mathlib|sources?|citations?|retrieval|look(?:ing)? up|math_\w+)\b/;

function restriction(text) {
  if (/\b(?:tool[- ]free|tools? (?:are |is )?(?:forbidden|disabled|not allowed))\b/.test(text)) return { all: true };
  let compute = /\b(?:by hand|manually|mental math|pencil and paper|reasoning only|calculator[- ]free|(?:calculators?|cas|computation) (?:is |are )?(?:forbidden|not allowed))\b/.test(text);
  let research = false;
  for (const part of text.split(refusal).slice(1)) {
    // Follow a negated list only while it actually names tools.
    const items = part.trim().split(/, *(?:(?:or|and|nor) )?| (?:or|and|nor) /, 10);
    for (const [index, item] of items.entries()) {
      const target = item.replace(modifier, "");
      const tool = target.match(noTools) ?? target.match(noCompute) ?? target.match(noResearch) ?? target.match(otherTool);
      if (!tool) break;
      // A new request after a comma ("no citations, search for ...") isn't a list item.
      const rest = target.slice(tool[0].length);
      const standalone = !rest || /^(?:[.;:!?]| (?:please|but|then|however|allowed|tools?)\b)/.test(rest);
      if (index && !standalone) break;
      if (noTools.test(target)) return { all: true };
      if (noCompute.test(target)) compute = true;
      // Leave specific exclusions (citations, named tools, individual lookups) to routeTask.
      if (standalone && noResearch.test(target)) research = true;
      if (rest) break;
    }
  }
  return { compute, research };
}

const software = /\b(?:software|programming|debug\w*|refactor\w*|implement\w*|compile\w*|source code|code (?:review|snippet|example)|script|api|sql|json|yaml|regex|python|java(?:script)?|typescript|css|html|npm|git)\b/;
const scholarly = [
  /\b(?:search(?: for)?|look (?:up|for)|find|locate|retrieve) (?:the |an? |some )?(?:(?:prior|related|published|known|recent|original) work|(?:(?:prior|related|published|known|recent|original) )?(?:results|articles?|publications?|theorems?)) (?:on|about|concerning)\b/gi,
  /\bwho (?:(?:(?:first|originally) )?proved|was the first to prove)\b/gi,
  /\b(?:where|when|in which journal) (?:was|were|is|are) (?:\w+ ){0,6}(?:theorems?|lemmas?|proofs?|results?|articles?) (?:(?:first|originally) )?published\b/gi,
  /\b(?:(?:find|locate|retrieve|look up|give|provide) (?:me )?(?:a |the )?|what(?:'s| is) the )doi\b/gi,
];

function researchHint(hint, blocked) {
  // Disambiguate only the incidental word, retaining other requests in the hint.
  let text = hint.replace(/[ \t]+/g, " ")
    .replace(/\b((?:write|compose|create|generate) (?:me )?(?:an? |the )?(?:\w+ ){0,2})quot(?:e|ation)s?(?= for\b)/gi, "$1")
    .replace(/\b(?:explain|describe|define|what (?:is|are)) (?:\w+ ){0,2}references?(?: (?:in|to) \w+)?\b/gi, phrase =>
      software.test(phrase.toLowerCase()) ? phrase.replace(/\breferences?\b/i, "refs") : phrase);
  // Keep inferred signals inside their clause so legacy list negation still applies.
  // Even a vetoed lookup's subject ("the heat equation") isn't a computation.
  let retrieval = false;
  for (const pattern of scholarly) {
    text = text.replace(pattern, match => {
      retrieval = true;
      return blocked ? match : `${match} math_search`;
    });
  }
  return { text, retrieval };
}

// Avoid treating examples, software literals or incidental quantities as tasks.
const exposition = [
  /\b(?:conceptual\w*|intuiti\w*|definition|define|meaning|explain|describe|overview|history|prove|proofs?|(?:show|demonstrate|justify) (?:that|why)|why (?:is|does|do|are))\b/,
  /\b(?:what (?:does|do) .{0,60}\bmean|tell me about|teach me|in words|summari[sz]e|translate|rewrite|format|typeset|transcribe)\b/,
  /^what are (?:prime numbers|integers|divisors|permutations|combinations|sequences|equations)\b/,
  /^(?:what(?:'s| is| are) (?:an? |the difference between )|differentiate between )[^?0-9=+*^]+[?.]?$/,
];
const nonMath = [
  software,
  /\b(?:logs|http|(?:port|error) \d+|versions?|release|config\w*|timeout|pixels?|px|bytes?|[kmg]ib|unit tests?|runtime|const|console|printf)\b|\breturn .{1,40};|==|!=|=>|:=|\+\+|--\w|```/,
  /\b(?:write|generate|show|fix|run) (?:me )?(?:some |the |a )?(?:code|function|program|query)\b|\blet \w+ *= *[^;]{1,60};/,
  /\b(?:agenda|schedule|meeting|calendar|remind\w*|appointment|itinerary|shopping list|email|newsletter|paragraph|sentence|essay|poem|story|joke|lyrics|wording|grammar|headline)\b/,
  /\b(?:phone number|address|zip code|order id|invoice number|tracking number|expand on|factor in|integrate with|prime minister|(?:tv|world) series)\b/,
];
const separateTask = /(?:^|[;.!?:,] |\b(?:and|then|also|please|but) )(?:compute|calculate|evaluate|solve|simplify|factor(?:i[sz]e)?|differentiate|integrate|(?:check|verify|confirm|validate|double-check) (?:my|the|this|whether|that)|how many|how much|find (?:the value|a counterexample)|(?:use )?(?:sympy|cas))\b/;
const exactQuestion = /(?:^|[;.!?:,] |\b(?:and|then|also|but) )is [+-]?\d+(?: *[./] *\d+)? the exact (?:answer|result|solution|value)\b/;

// Match requests, not mentions of roots, solutions or steps in exposition.
// A separate verification clause can accompany a literature request.
const algebraChecks = [
  /^(?:check|verify|validate|double-check|test) (?:(?:my|this|these|the|each|all|both) )?(?:algebraic (?:steps?|transformations?)|(?:candidate|proposed) (?:roots?|solutions?)|(?:roots|solutions) (?:in|on|over|against|within)|completeness of (?:my|the|this) solution set)\b/,
  /^is (?:my|this|the) (?:algebraic (?:step|transformation) (?:valid|correct|equivalent)|solution set (?:complete|exhaustive))\b/,
  /^(?:are (?:these|the|both) equations equivalent|do (?:these|the|both) equations have the same (?:solutions|roots|solution set)|are these all (?:the )?(?:roots|solutions))\b/,
  /^(?:look for|check for|identify|detect) (?:any )?(?:lost|missing|extraneous|spurious) (?:solutions?|roots?)\b/,
];
const algebraPredicates = [
  /^(?:my|this|the) (?:solution set is (?:complete|exhaustive)|algebraic step is (?:valid|correct))\b/,
  /^(?:these|the|both) equations are equivalent\b/,
  /^(?:i|we|(?:this|the|my) (?:step|transformation)|cancellation|squaring(?: both sides)?|dividing by [a-z]) (?:loses?|lost|miss(?:ed)?|introduce[ds]?|create[ds]?|add(?:s|ed)?|preserves?) (?:an? |any |all |the )?(?:extraneous |spurious |valid )?(?:roots?|solutions?)\b/,
];

function algebraRequest(text) {
  if (/\b(?:business|sales|marketing|cooking|recipes?|ingredients?)\b/.test(text)) return false;
  return text.split(/[;.!?:,] |\b(?:and|then|also|but) /).some(clause => {
    const request = clause.replace(/^(?:(?:can|could|would) you )?(?:please )?/, "");
    if (algebraChecks.some(pattern => pattern.test(request))) return true;
    const predicate = request.replace(/^(?:did|does|will|(?:check|verify|confirm|determine) (?:if|whether|that)) /, "");
    return predicate !== request && algebraPredicates.some(pattern => pattern.test(predicate));
  });
}

const quantity = /\d+(?:\.\d+)?|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|dozen|half|twice|triple)\b/g;
const question = /\b(?:how (?:many|much|far|long|fast|old|large|likely)|what(?:'s| is| are| number| fraction| percent| proportion| amount| value| time| price| distance| speed)|which (?:number|integer|value)|find|determine|evaluate|solve|count|work out|value of)\b/;
const verification = [
  /\b(?:my|the|proposed|candidate|this|that|your) (?:final )?(?:answer|result|solution|root|value|calculation)\b.{0,48}\b(?:right|wrong|correct|valid|work\w*|off)\b/,
  /\b(?:check|verify|confirm|validate|test|double-check) (?:my |this |the |a )?(?:(?:final|exact) )?(?:answer|result|solution|work(?! (?:on|for|in)\b)|equation|identity|equality|value|guess|conjecture)\b/,
  exactQuestion,
];
const numericCheck = /\b(?:is (?:that|this|it) (?:right|correct)|did i get .{0,24}right|am i (?:right|correct)|does .{0,32}(?:work(?! as\b)|satisfy)|is .{0,32}(?:correct|the right answer|a solution|a root)|i got .{0,36}(?:verify|check|confirm))\b/;
const numberTheory = [
  /\b(?:integers?|divisors?|divisible|divisibility|divides|multiples? of|remainders?|mod(?:ulo)?|congruent|coprime|relatively prime|prime (?:numbers?|factors?|factorization))\b/,
  /\b(?:gcd|lcm|greatest common (?:factor|divisor)|least common multiple|perfect (?:square|cube)|last (?:\w+ )?digits?|sum of (?:the )?digits?)\b/,
];
const counting = [
  /\b(?:how many|(?:number|count) of) (?:\w+ ){0,2}(?:ways|arrangements|permutations|combinations|subsets|paths|pairs|triples|strings)\b/,
  /\b(?:probability (?:of|that)|expected value|binomial coefficient|factorial|permutations?|combinations? of|choose \d+)\b/,
];
const sequences = /\b(?:sequence|progression|recurrence|fibonacci|series|(?:next|missing|nth|\d+(?:st|nd|rd|th)) (?:term|number)|partial sum)\b|(?:\b\d{1,16} *, *){2}\d/;
const geometry = /\b(?:triangles?|rectangles?|squares?|circles?|polygons?|hexagons?|trapezoids?|parallelograms?|cubes?|prisms?|spheres?|cylinders?|cones?|hypotenuse|radii|radius|diameter|circumference|perimeter|diagonal|angles?|side lengths?|coordinates?|midpoint|slope|area of|volume of|distance between)\b/;
const quantities = [
  /\b(?:sum|product|difference|quotient|ratio|average|mean|median|total|altogether|remaining|left over|fraction|percent\w*|discount|interest|profit|costs?|price|speed|distance)\b|%/,
  /\b(?:per (?:hour|minute|second|day|item)|equally|times|plus|minus|divided by|multiplied by|squared|cubed|power of|square root|cube root|prime|even|odd|digits?)\b/,
  /\b(?:arrange\w*|rolls?|dice|coins?|marbles?|at random|without replacement|probability|odds|chance)\b/,
];
const wordProblem = /\b(?:each|more than|less than|as many|as much|twice|triple|(?:how many )?remain\w*|left|gives?|gave|spent|bought|sold|shared|split|contains?|holds?|travels?|what number)\b/;

function mathematical(text) {
  // Dates, years and dotted versions alone aren't operands.
  const t = text.replace(/\b(?:\d{4}[-/]\d\d?[-/]\d\d?|\d\d?[-/]\d\d?[-/]\d{4}|\d+\.\d+\.\d+)\b/g, " ")
    .replace(/\b(?:in|since|from|during|by|of) (?:19|20)\d\d\b/g, " ");
  const numbers = t.match(quantity)?.length ?? 0;
  const asking = question.test(t);
  if (verification.some(pattern => pattern.test(t)) || (numbers && numericCheck.test(t))) return true;

  // Require operands on both sides; a bare slash or hyphen in prose is weak.
  if (/(?:\d[a-z]?|\b[a-z]|\)) *(?:[=<>≤≥≠≈+*^]|\\(?:leq?|geq?|equiv)\b) *[-+]?(?:\d|[a-z]\b|\(|\\)/.test(t)) return true;
  if (/\b\d+ *x *\d+\b|^[a-z] *[-/] *\d|(?:\d|\b[a-z]|\)) *[-/] *(?:[a-z]\b|\()/.test(t)) return true;
  if (/\\(?:d?frac|sqrt|binom|sum|int)\b|√|\b(?:sin|cos|tan|log|ln|sqrt|gcd|lcm) *\(/.test(t)) return true;
  if ((asking || /^[\d\s.,+*/^%()!?$-]+$/.test(t)) && /(?:\d|\)) *[-/] *\d|\d!/.test(t)) return true;
  if (numberTheory.some(pattern => pattern.test(t)) || counting.some(pattern => pattern.test(t))) return true;
  if ((numbers || asking) && (sequences.test(t) || geometry.test(t))) return true;
  if (numbers && quantities.some(pattern => pattern.test(t))) return true;
  if (numbers >= 2 && wordProblem.test(t)) return true;
  if (asking && /\b(?:equations?|inequalit(?:y|ies)|polynomials?|roots?|zeros?|derivative|integral|limit|maximum|minimum|values? of [a-z]|[xyz] for|for [xyz])\b/.test(t)) return true;
  return numbers > 0 && /\bhow (?:many|much|far|long|fast|old)\b/.test(t);
}

export function routeTaskV2(text) {
  const hint = typeof text === "string" ? text.slice(0, hintLimit) : "";
  const task = normalize(hint);
  const block = restriction(task);
  if (block.all) return routeTask("");

  // Let the legacy list parser also see the final comma in "no Lean, PDFs or CAS".
  const research = researchHint(hint, block.research);
  const listed = research.text.replace(/,([ \t]*)(lean|pdfs?|mathlib|cas|sympy|calculators?|comput\w*|research|search(?:es|ing)?|math_\w+)(?= (?:or|nor|and) )/gi, ",$1$2,");
  const legacy = routeTask(listed);
  const explicit = /\bmath_compute\b/.test(task) && legacy.includes("math_compute");
  const otherRoute = legacy.some(name => name !== "math_status" && name !== "math_compute");
  const algebra = algebraRequest(task);
  const contextOnly = (otherRoute || research.retrieval || exposition.some(pattern => pattern.test(task)))
    && !separateTask.test(task) && !exactQuestion.test(task) && !algebra;
  const skipCompute = block.compute || (!explicit && (nonMath.some(pattern => pattern.test(task)) || contextOnly));
  // Delegate grouping, deduplication and registration order to the same inventory.
  const names = !skipCompute && !legacy.includes("math_compute") && (algebra || mathematical(task))
    ? routeTask(`math_compute; ${listed}`) : legacy;
  return names.filter(name => !(skipCompute && name === "math_compute") && !(block.research && researchTools.has(name)));
}
