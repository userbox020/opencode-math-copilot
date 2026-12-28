// Only called at validated success exits, before any legacy text formatting.
function bounded([lo, hi]) {
  return {
    kind: "bounded_exhaustive", coverage: "integer_range", range: [lo, hi],
    checkedCount: hi - lo + 1, scope: "All integers in this closed range only; not a proof.",
  };
}

function supplied(kind, checkedCount) {
  return {
    kind, coverage: kind, checkedCount,
    scope: `Supplied ${kind} only, counting repeats; no completeness claim or proof.`,
  };
}

// The worker only accepts decimal numeric literals. A float input is enough
// to withhold symbolic precision, even if the displayed answer looks integral.
function floatInput(value) {
  return typeof value === "number" ? !Number.isSafeInteger(value) : /\.|\d[eE][+-]?\d/.test(value);
}

function sympyEvidence({ operation, expression, matrix, point }) {
  const approximate = operation === "evalf" ||
    (operation === "det" || operation === "eigenvalues"
      ? matrix.some(row => row.some(floatInput))
      : floatInput(expression) || (["limit", "series"].includes(operation) && floatInput(point ?? 0)));
  let scope = "SymPy computation only; not a proof. Original-domain restrictions are not tracked.";
  if (operation === "solve") scope += " Unconstrained roots may be complex; check candidates in the original domain.";
  if (operation === "limit") scope += " Right-sided at finite points, not a two-sided check.";
  return { kind: approximate ? "approximate" : "symbolic", scope };
}

function evidenceFor(args, result) {
  switch (args.operation) {
    case "verify": {
      const evidence = result.range ? bounded(result.range)
        : result.mode === "candidates" ? supplied("candidates", result.results.length)
        : supplied("samples", result.checkedCount);
      if (result.status === "counterexample_found") evidence.kind = "counterexample";
      return evidence;
    }
    case "integer_search": return bounded(args.values);
    case "check_candidate":
    case "check_rational": return supplied("candidates", 1);
    case "check_samples": return supplied("samples", result.results.length);
    case "choose":
    case "mod_pow": return { kind: "exact_arithmetic", scope: "Supplied integer arguments only; not a proof." };
    default: return sympyEvidence(args);
  }
}

function compactRows(result) {
  const rows = result.results;
  const samples = new Set();
  result.rowCount = rows.length;
  result.rowCounts = {};
  result.results = [];
  for (const row of rows) {
    result.rowCounts[row.status] = (result.rowCounts[row.status] ?? 0) + 1;
    if (row.sample !== undefined) {
      if (samples.has(row.sample)) continue;
      samples.add(row.sample);
    }
    if (row.status !== "satisfied" && row.status !== "zero" && row.duplicateOf === undefined &&
        result.results.length < 4) result.results.push(row);
  }
  if (samples.size) result.duplicateCount = rows.length - samples.size;
}

const exampleCounts = {
  results: "rowCount", missing: "missingCount", witnesses: "counterexampleCount",
  undefinedPoints: "undefinedCount", lost: "lostCount", gained: "gainedCount", domainChanges: "domainChangeCount",
};

export function calculationReport(args, computed, report) {
  const evidence = evidenceFor(args, computed);
  const compact = report === "compact";
  let result = computed;
  if (compact && typeof computed === "object") {
    result = { ...computed };
    delete result.operation;
    if (result.results) compactRows(result);
  }
  // Some scans already return at most eight examples. Account for those
  // omissions too, using the scan totals rather than the preview lengths.
  if (args.operation === "verify" || args.operation === "check_samples") {
    for (const [key, count] of Object.entries(exampleCounts)) {
      if (!result[key] || result[count] === undefined) continue;
      if (compact && key !== "results") result[key] = result[key].slice(0, 1);
      const omitted = result[count] - result[key].length;
      if (omitted > 0) (evidence.omitted ??= {})[key] = omitted;
    }
  }
  const json = JSON.stringify({ operation: args.operation, evidence, result });
  return json.length < 74000 ? json : "Report error: Result too large to report without truncation.";
}
