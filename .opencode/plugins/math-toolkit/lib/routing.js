// Keep the same order as V2 registration. Maintenance is never implicit.
const inventory = {
  math_doctor: "doctor",
  math_pdf_index_search: "research",
  math_search: "research",
  math_manuscript: "research",
  math_grep: "research",
  math_lean_check: "formal",
  math_lean_verify: "formal",
  math_lean_build: "build",
  math_lean_search: "formal",
  math_pdf_text: "research",
  math_pdf_search: "research",
  math_pdf_corpus_search: "research",
  math_compute: "compute",
  math_comparator: "formal",
  math_status: "reasoning",
  math_reindex: "reindex",
};

function toolsFor(routes) {
  return Object.keys(inventory).filter(name => routes.has(inventory[name]));
}

export function profileToolNames(profile) {
  if (!["reasoning", "compute", "research", "formal"].includes(profile)) return undefined;
  return toolsFor(new Set(["reasoning", profile]));
}

const signals = [
  ["compute", /\b(?:sympy|cas|compute|computations?|calculate|calculations?|symbolic(?:ally)?|numeric(?:al(?:ly)?)?)\b/],
  ["compute", /\b(?:simplify|expand|factori[sz]e|factor(?! of\b)|differentiate|integrate|determinant|eigenvalues?|counter[- ]?examples?)\b/],
  ["compute", /\b(?:check|test|verify|validate) (?:the |my |this |a |proposed |candidate )*(?:solutions?|answers?|roots?|candidates?|algebra)\b/],
  ["research", /\b(?:research|corpus|archive|papers?|manuscripts?|preprints?|literature|pdfs?|(?:la)?tex source)\b/],
  ["research", /\b(?:cite|citations?|quote|quotations?|references?|bibliography|sources?(?! code)|verbatim)\b/],
  ["formal", /\b(?:lean(?: ?4)?|mathlib|comparator(?:challenges)?|formali[sz](?:e|ation)|formal verification|formally verify)\b/],
];

// Require an action, not a passing mention such as "explain lake build".
const build = /(?:^|\b(?:and|also|please|run|use|invoke|can you|could you) )(?:math_lean_build|lake build|(?:re)?build (?:the |a )?(?:lean(?: ?4)?|oai))\b/;
const reindex = /(?:^|\b(?:and|also|please|run|use|invoke|can you|could you) )(?:math_reindex|re-?index|(?:refresh|regenerate|rebuild) (?:the )?(?:(?:corpus|math|manuscript) )?index)\b/;
const boundary = /[;:!?\n()]|\.\s|,(?!\s*(?:or|nor|and)\b)|\b(?:but|however|then|instead use)\b/;
const exclusion = /\b(?:no|not|never|neither|without|avoid|skip|exclude|don't|rather than|instead of)\b(?! (?:only|just)\b)/;

// Startup hint only, not a per-turn prompt hook or an authorization decision.
// Keep positive alternatives together; a negation covers its list until a
// clause boundary ("no Lean or PDFs, but compute ...").
export function routeTask(text) {
  const routes = new Set(["reasoning"]);
  const task = typeof text === "string" ? text.toLowerCase().replaceAll("’", "'")
    .replace(/,(?=[^,.;!?\n]*,\s*(?:or|nor|and)\b)/g, " ") : "";
  for (const clause of task.split(boundary)) {
    const [positive] = clause.trim().replace(/[ \t]+/g, " ").split(exclusion, 1);
    if (build.test(positive)) routes.add("build");
    if (reindex.test(positive)) routes.add("reindex");
    for (const [route, pattern] of signals) {
      if (pattern.test(positive)) routes.add(route);
    }
    for (const name of positive.match(/\bmath_\w+\b/g) ?? []) {
      const route = inventory[name];
      if (route && route !== "build" && route !== "reindex") routes.add(route);
    }
  }
  return toolsFor(routes);
}
