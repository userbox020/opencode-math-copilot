import { term } from "./polynomial.js";
import { realPartition } from "./real-audit.js";

const nonzero = numerator => ({ numerator, denominator: term(1n), guardPolynomials: [], relation: "!=" });
const holds = (s, op) => ({ "=": s === 0, "!=": s !== 0, "<": s < 0, "<=": s <= 0,
  ">": s > 0, ">=": s >= 0 })[op];

// Reconstruct eligibility from the separate original factors, not just
// the sign of a simplified residual (which can hide a hole).
function axis(variable, entries) {
  const items = entries.map(({ item }) => ({ ...item, variables: [variable] }));
  const factors = items.flatMap(a => [a.numerator, a.denominator, ...a.guardPolynomials]);
  if (factors.length > 64) throw new Error("Too many original domain factors.");
  const columns = factors.map(p => ({ ...nonzero(p), variables: [variable] }));
  const rows = realPartition([...items, ...columns]).map(({ cell, signs, truth }) => {
    const values = signs.slice(items.length);
    let k = 0, eligible = true;
    for (const [i, item] of items.entries()) {
      const n = values[k++], d = values[k++];
      let defined = d !== 0;
      for (const _ of item.guardPolynomials) if (values[k++] === 0) defined = false;
      const expected = defined ? holds(n * d, item.relation) : null;
      if (expected !== truth[i]) throw new Error("Domain sign recheck failed.");
      eligible &&= expected === true;
    }
    return { cell, signs: values, eligible };
  });
  const assignment = rows.find(r => r.eligible && (r.cell.sample || r.cell.point)) ?? rows.find(r => r.eligible);
  const summary = { variable, factors: entries.map(e => e.source), checkedCount: rows.length };
  return assignment ? { ...summary, ...assignment } : { ...summary, eligible: false, rows };
}

export function domainPartition({ problem: { variables }, assumptions, claim }) {
  const groups = new Map(variables.map(v => [v, []]));
  function add(item, source) {
    const polys = [item.numerator, item.denominator, ...item.guardPolynomials];
    const names = new Set(polys.flatMap(p => [...p.keys()]).join(""));
    if (names.size > 1) return false;
    groups.get([...names][0] ?? variables[0]).push({ item, source });
    return true;
  }
  for (const [i, item] of assumptions.entries()) if (!add(item, `assumption:${i + 1}`)) return;
  // Each original division, reciprocal and zeroth power has its own
  // nonzero test. In particular a product denominator may span axes even
  // though its individual divisors are independent.
  for (const [i, p] of claim.guardPolynomials.entries()) {
    if (!add(nonzero(p), `claimGuard:${i + 1}`)) return;
  }
  const axes = [];
  for (const [variable, entries] of groups) {
    const result = axis(variable, entries);
    if (!result.eligible) return { empty: result };
    axes.push(result);
  }
  return { axes };
}
