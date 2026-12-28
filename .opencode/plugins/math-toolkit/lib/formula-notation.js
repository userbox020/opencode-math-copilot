// Bounded notation grammar, not a TeX interpreter. No macro expansion or evaluation.
const MAX_TOKENS = 192;
const MAX_DEPTH = 32;
const MAX_MATRIX_SIDE = 8;
const aliases = new Map([
  ["−", "-"], ["×", "*"], ["·", "*"], ["⋅", "*"], ["\\times", "*"], ["\\cdot", "*"],
  ["÷", "/"], ["\\div", "/"], ["\\dfrac", "\\frac"], ["\\tfrac", "\\frac"],
  ["≤", "<="], ["\\le", "<="], ["\\leq", "<="], ["≥", ">="], ["\\ge", ">="], ["\\geq", ">="],
  ["≠", "!="], ["\\ne", "!="], ["\\neq", "!="], ["\\lt", "<"], ["\\gt", ">"],
  ["\\pm", "±"], ["\\mp", "∓"], ["\\in", "∈"], ["\\equiv", "≡"], ["\\approx", "≈"],
  ["\\to", "→"], ["\\rightarrow", "→"], ["\\longrightarrow", "→"], ["->", "→"], ["\\colon", ":"],
  ["\\subseteq", "⊆"], ["\\subset", "⊂"], ["\\setminus", "∖"], ["\\cap", "∩"], ["\\cup", "∪"],
  ["\\ll", "≪"], ["\\sim", "∼"], ["\\simeq", "≃"], ["\\cong", "≅"], ["\\ncong", "≇"],
  ["\\perp", "⊥"], ["\\oplus", "⊕"], ["\\otimes", "⊗"],
  ["\\downarrow", "↓"], ["ℓ", "\\ell"], ["π", "\\pi"], ["∞", "\\infty"], ["√", "\\sqrt"],
  ["∑", "\\sum"], ["∏", "\\prod"], ["∫", "\\int"], ["∂", "\\partial"], ["′", "'"], ["\\prime", "'"],
  ["‖", "\\|"], ["\\ldots", "…"], ["\\cdots", "…"],
]);
for (const [i, letter] of [..."CNQRZ"].entries()) aliases.set("ℂℕℚℝℤ"[i], `font:mathbb:${letter}`);
const functions = new Set("sin cos tan cot sec csc arcsin arccos arctan sinh cosh tanh exp log lg ln sqrt abs min max gcd det dim deg ker Pr".split(" "));
const accents = new Set(["\\hat", "\\widehat", "\\bar", "\\overline", "\\tilde", "\\widetilde", "\\vec", "\\dot", "\\ddot"]);
const binders = new Set(["\\sum", "\\prod", "\\int"]);
const powers = "⁰¹²³⁴⁵⁶⁷⁸⁹";
const subscripts = "₀₁₂₃₄₅₆₇₈₉";
const variable = /^[A-Za-zα-ωΑ-Ω]$/;
const number = /^\d/;
const relation = new Set(["=", "<", ">", "<=", ">=", "!=", "∈", "≡", "≈", "→", "↓", "⊆", "⊂", ":",
  "≪", "∼", "≃", "≅", "≇", "⊥"]);
const sum = new Set(["+", "-", "±", "∓", "∖", "∩", "∪", "⊕"]);
const bars = new Map([["|", "|"], ["\\|", "\\|"], ["\\lvert", "\\rvert"], ["\\lVert", "\\rVert"],
  ["\\left|", "\\right|"], ["\\left\\|", "\\right\\|"]]);
const groups = new Map([["(", ")"], ["[", "]"], ["{", "}"], ["\\left(", "\\right)"], ["\\left[", "\\right]"],
  ["\\bigl(", "\\bigr)"], ["\\bigl[", "\\bigr]"], ["\\langle", "\\rangle"],
  ["\\{", "\\}"], ["\\lfloor", "\\rfloor"], ["\\lceil", "\\rceil"],
  ...[...bars].filter(([open, close]) => open !== close)]);
const closers = new Set(groups.values());
const callOpen = t => t === "(" || t === "\\left(" || t === "\\bigl(";
const symbol = t => typeof t === "string" && (variable.test(t) || /^(?:\\[A-Za-z]+$|font:|op:)/.test(t));
const commands = new Set(("alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau upsilon phi chi psi omega " +
  "Gamma Delta Theta Lambda Xi Pi Sigma Upsilon Phi Psi Omega varepsilon vartheta varpi varrho varsigma varphi " +
  "ell infty partial nabla hbar circ vee wedge ast star emptyset varnothing Re Im aleph beth angle").split(" ").map(name => "\\" + name));
const bindable = t => typeof t === "string" && (variable.test(t) || (commands.has(t) && t !== "\\infty" && t !== "\\partial" && t !== "\\beth"));
const marker = t => t === "marker:*" || t === "marker:+" || t === "marker:×";
const invalid = Symbol("invalid formula");
function requireSyntax(ok) {
  if (!ok) throw invalid;
}

function tokenize(text) {
  const tokens = [];
  const lexer = /\s+|\\(?:begin|end)\{[pbBvV]?matrix\}|\\mathop\{\s*\\mathrm\{[A-Za-z]+\}\s*\}(?:\\nolimits)?|\\(?:mathbb|mathbf|mathcal|mathrm|mathsf|mathfrak|operatorname)\s*(?:\{\s*[A-Za-z]+\s*\}|[A-Za-z])|\\(?:[A-Za-z]+|[,;:! \\{}|])|[A-Za-z]+|\d+(?:\.\d+)?|⁻?[⁰¹²³⁴⁵⁶⁷⁸⁹]+|₋?[₀-₉]+|[<>!]=|->|[_^]\s*(?:\{\s*(?:[*+×]|\\times)\s*\}|[*+×]|\\times\b)|./uy;
  const productContext = /[\d+*=<>^_\/\\:!&⁰-⁹₀-₉²³-]/.test(text);
  let depth = 0;
  while (lexer.lastIndex < text.length) {
    const raw = lexer.exec(text)?.[0];
    requireSyntax(raw && tokens.length < MAX_TOKENS);
    if (/^(?:\s+|\\(?:[,;:! ]|quad|qquad|enspace|thinspace))$/.test(raw)) continue;
    if (raw === "\\displaystyle" && !tokens.length) continue;
    if (raw.length > 1 && (raw[0] === "^" || raw[0] === "_")) {
      tokens.push(raw[0], raw.includes("*") ? "marker:*" : raw.includes("+") ? "marker:+" : "marker:×");
      continue;
    }
    if (powers.includes(raw.at(-1)) || subscripts.includes(raw.at(-1))) {
      const digits = powers.includes(raw.at(-1)) ? powers : subscripts;
      tokens.push(digits === powers ? "^" : "_");
      const negative = raw[0] === "⁻" || raw[0] === "₋";
      if (negative) tokens.push("-");
      tokens.push([...raw.slice(negative ? 1 : 0)].map(d => digits.indexOf(d)).join(""));
      continue;
    }
    let token = aliases.get(raw) ?? raw;
    if (token === "≅" && tokens.at(-1) === "\\not") {
      tokens.pop();
      token = "≇";
    }
    if (raw === "\\left" || raw === "\\right" || raw === "\\bigl" || raw === "\\bigr") {
      const bracket = text.slice(lexer.lastIndex).match(/^\s*([()[\]]|\\?\|)/);
      requireSyntax(bracket);
      token = raw + bracket[1];
      lexer.lastIndex += bracket[0].length;
    }
    if (groups.has(token)) requireSyntax(++depth <= MAX_DEPTH);
    if (closers.has(token)) requireSyntax(--depth >= 0);
    const style = token.match(/^\\(mathbb|mathbf|mathcal|mathrm|mathsf|mathfrak|operatorname|mathop)[\s{]/);
    if (style) {
      const name = token.match(/[A-Za-z]+(?=\s*\}|\s*$)/)[0];
      token = style[1] === "mathop" || style[1] === "operatorname" ? `op:${name}` : `font:${style[1]}:${name}`;
      if (token === "font:mathrm:d") token = "d";
    } else if (functions.has(token.replace(/^\\/, "")) || binders.has("\\" + token)) {
      token = "\\" + token.replace(/^\\/, "");
    } else if (/^[A-Za-z]{2,}$/.test(token)) {
      // Juxtaposition needs a mathematical context. Never split prose into variables.
      const differential = tokens.includes("\\int") && /^[A-Za-z]d[A-Za-z]$/.test(token);
      requireSyntax(differential || (token.length === 2 && productContext &&
        !/^(if|is|by|we|go|an|as|at|in|on|of|or|to|it|be|so|no|do|he|us)$/i.test(token)));
      tokens.push(...token);
      continue;
    } else if (token === "\\frac") {
      const short = text.slice(lexer.lastIndex).match(/^\s*(\d)(\d)/);
      if (short) {
        tokens.push(token, "{", short[1], "}", "{", short[2], "}");
        lexer.lastIndex += short[0].length;
        continue;
      }
    }
    tokens.push(token);
  }
  requireSyntax(!depth && tokens.length <= MAX_TOKENS);
  return tokens;
}

function parse(tokens) {
  let i = 0, depth = 0;
  const peek = (offset = 0) => tokens[i + offset];
  const take = () => tokens[i++];
  const eat = t => peek() === t && ++i;
  const expect = t => requireSyntax(eat(t));
  const isAtom = t => groups.has(t) || number.test(t) || (symbol(t) &&
    t !== "\\pmod" && !closers.has(t)) || t === "…" || bars.has(t) || /^\\begin\{/.test(t);
  const differential = () => peek() === "d" && bindable(peek(1));

  function list(close) {
    const items = [expression()];
    while (eat(",")) items.push(expression());
    expect(close);
    return items;
  }

  function matrix(open) {
    const plain = open === "[";
    const cells = [];
    let width, rows = 0;
    do {
      if (plain) expect("[");
      let cols = 0;
      do {
        requireSyntax(++cols <= MAX_MATRIX_SIDE);
        cells.push(expression());
      } while (eat(plain ? "," : "&"));
      if (plain) expect("]");
      width ??= cols;
      requireSyntax(cols === width && ++rows <= MAX_MATRIX_SIDE);
    } while (eat(plain ? "," : "\\\\"));
    expect(plain ? "]" : open.replace("begin", "end"));
    const kind = open.match(/\{([vV])matrix\}/)?.[1] ?? "";
    return [`${kind}matrix:${rows}:${width}`, ...cells];
  }

  function script(op) {
    if (marker(peek())) {
      const mark = take();
      requireSyntax(!number.test(peek()) && peek() !== "*" && !(mark === "marker:+" && (symbol(peek()) || peek() === "+")));
      return mark;
    }
    const negative = eat("-");
    let arg;
    if (eat("{")) {
      if (!negative && op === "^" && eat("⊕")) {
        const count = take();
        requireSyntax(/^\d+$/.test(count) || variable.test(count));
        expect("}");
        return ["copies", count];
      }
      const items = list("}");
      arg = items.length === 1 ? items[0] : ["indices", ...items];
    } else {
      arg = take();
      requireSyntax(number.test(arg) || variable.test(arg) || commands.has(arg) || arg?.startsWith("font:"));
    }
    return negative ? ["-", arg] : arg;
  }

  function binder(op, integral, stop) {
    eat("\\limits");
    let lower, upper;
    while (peek() === "^" || peek() === "_") {
      if (take() === "^") {
        requireSyntax(!upper);
        upper = script();
      } else {
        requireSyntax(!lower);
        lower = script();
      }
    }
    requireSyntax(!marker(lower) && !marker(upper));
    if (op === "\\int") {
      const body = expression(true);
      requireSyntax(differential());
      take();
      return ["bind:int", take(), null, lower ?? null, upper ?? null, body];
    }
    const constraint = Array.isArray(lower) ? lower[0] : null;
    const name = constraint ? lower[1] : lower;
    requireSyntax(bindable(name) && (!constraint || ["=", "∈", ">=", ">", "<", "<="].includes(constraint)));
    return ["bind:" + op.slice(1), name, constraint, constraint ? lower[2] : null, upper ?? null, product(integral, stop)];
  }

  // Leibniz notation keeps the differentiation variable, kind and order.
  function derivativeKind(a) {
    const top = a[0] === "*" ? a[1] : a;
    return top[0] === "^" ? top[1] : top;
  }

  function quotient(a, b) {
    const kind = derivativeKind(a);
    if ((kind !== "d" && kind !== "\\partial") || b[0] !== "*" || b[1] !== kind) return ["/", a, b];
    const top = a[0] === "*" ? a[1] : a;
    const order = top[0] === "^" ? top[2] : "1";
    const bottom = b[2], power = bottom[0] === "^";
    const name = power ? bottom[1] : bottom;
    requireSyntax(bindable(name) && order === (power ? bottom[2] : "1"));
    const body = a[0] === "*" ? a[2] : factor();
    return ["derivative:" + kind, order, name, body];
  }

  function atom(integral, stop) {
    const groupStart = i;
    const t = take();
    if (binders.has(t)) return binder(t, integral, stop);
    if (/^\\begin\{/.test(t) || (t === "[" && peek() === "[")) return matrix(t);
    if (t === "\\{") return ["set", ...list("\\}")];
    if (t === "\\langle") return ["angle", ...list("\\rangle")];
    if (bars.has(t)) {
      const close = bars.get(t);
      const body = expression(false, close);
      expect(close);
      return [t.endsWith("\\|") || t === "\\lVert" ? "norm" : "abs", body];
    }
    if (groups.has(t)) {
      const group = expression();
      if (peek() === "," && (t === "[" || callOpen(t))) {
        take();
        const right = expression(), end = take();
        requireSyntax((end === groups.get(t) || (t === "(" && end === "]") || (t === "[" && end === ")")) && (t === "[" || end === "]" ||
          ["∈", "⊆", "⊂", "→", ":"].includes(tokens[groupStart - 1])));
        return ["interval:" + t.at(-1) + end.at(-1), group, right];
      }
      expect(groups.get(t));
      return t === "\\lfloor" || t === "\\lceil" ? [t, group] : group;
    }
    if (t === "\\frac") {
      requireSyntax(peek() === "{");
      const a = atom();
      requireSyntax(peek() === "{");
      return quotient(a, atom());
    }
    if (t === "\\binom") {
      // Bare TeX arguments consume one token, not a whole adjacent product.
      const arg = () => {
        requireSyntax(peek() === "{" || /^\d$/.test(peek()) || variable.test(peek()));
        return atom();
      };
      return ["binom", arg(), arg()];
    }
    if (accents.has(t)) return [t, atom()];
    if (t === "\\sqrt" && eat("[")) {
      const root = expression();
      expect("]");
      requireSyntax(peek() === "{");
      return ["root", root, atom()];
    }
    if (t === "\\partial" && eat("_")) {
      const name = script();
      requireSyntax(bindable(name));
      return ["derivative:\\partial", "1", name, factor(integral, stop)];
    }
    requireSyntax(number.test(t) || t === "…" || variable.test(t) || commands.has(t) ||
      functions.has(t?.slice(1)) || /^(?:font:|op:)/.test(t));
    return t;
  }

  function factor(integral, stop) {
    requireSyntax(++depth <= MAX_DEPTH);
    const first = peek();
    let value = atom(integral, stop);
    const callable = symbol(first) && (typeof value === "string" || accents.has(first));
    const fn = functions.has(first?.slice(1)) || first?.startsWith("op:");
    let called = false, scripts = new Set();
    for (;;) {
      if (peek() === "^" && peek(1) === "{" && peek(2) === "'" && peek(3) === "}") {
        i += 4;
        value = ["prime", value];
      } else if (peek() === "^" || peek() === "_") {
        const op = take();
        requireSyntax(!scripts.has(op));
        scripts.add(op);
        value = [op, value, script(op)];
      } else if (eat("'")) {
        value = ["prime", value];
      } else if (eat("!")) {
        value = ["factorial", value];
      } else if (!called && callable && (callOpen(peek()) || fn)) {
        const args = callOpen(peek()) ? list(groups.get(take())) : [groups.has(peek()) ? atom() : factor(integral, stop)];
        // sin² x is (sin x)²; sin⁻¹ x need not mean a reciprocal.
        const power = fn && value[0] === "^" && /^[1-9]\d*$/.test(value[2]);
        value = power ? ["^", ["call", value[1], ...args], value[2]] : ["call", value, ...args];
        called = true;
        scripts = new Set();
      } else break;
    }
    depth--;
    return value;
  }

  function product(integral = false, stop) {
    const sign = ["+", "-", "±", "∓"].includes(peek()) && take();
    let value = factor(integral, stop);
    if (sign) value = [sign, value];
    while (peek() !== stop && (peek() === "*" || peek() === "/" || peek() === "⊗" || isAtom(peek()))) {
      if (integral && differential()) break;
      requireSyntax(!number.test(peek()) || !number.test(tokens[i - 1]));
      const op = isAtom(peek()) ? "*" : take();
      let right = factor(integral, stop);
      if (op === "/" && (right === "d" || right === "\\partial") && derivativeKind(value) === right && bindable(peek())) {
        const name = take();
        right = ["*", right, eat("^") ? ["^", name, script()] : name];
      }
      value = op === "/" ? quotient(value, right) : [op, value, right];
    }
    return value;
  }

  function expression(integral = false, stop) {
    let value = product(integral, stop);
    while (sum.has(peek()) || relation.has(peek())) {
      const op = take();
      requireSyntax(!sum.has(op) || !sum.has(peek()));
      const index = (op === "∼" || op === "⊕") && eat("_") ? script() : null;
      const right = relation.has(op) ? expression(integral, stop) : product(integral, stop);
      if (op === ":") requireSyntax(relation.has(right[0]));
      value = index ? ["indexed:" + op, value, index, right] : [op, value, right];
    }
    return value;
  }

  // Some indexed displays are lists of assertions, modular congruences or
  // limits. Validate their syntax but don't infer scope or rename their terms.
  let opaque = false;
  if (eat("\\lim")) {
    expect("_");
    const limit = script();
    requireSyntax(limit[0] === "→" && bindable(limit[1]));
    opaque = true;
  }
  const tree = expression();
  const terms = [tree];
  while (eat(",")) terms.push(expression());
  if (terms.length > 1) {
    requireSyntax(terms.some(term => relation.has(term[0])));
    opaque = true;
  }
  if (eat("\\pmod")) {
    requireSyntax(tree[0] === "≡");
    atom();
    opaque = true;
  }
  requireSyntax(i === tokens.length);
  return opaque ? null : tree;
}

function substantive(node) {
  if (typeof node === "string") return node.startsWith("font:");
  return Array.isArray(node) && (!(node.length === 2 && sum.has(node[0])) || substantive(node[1]));
}

// Parentheses and recursive calls have independent bounds. Also cap left-deep
// operator chains before computing a fingerprint for each proper subtree.
function checkDepth(node, depth = 0) {
  if (!Array.isArray(node)) return;
  requireSyntax(depth < MAX_DEPTH);
  for (let i = 1; i < node.length; i++) checkDepth(node[i], depth + 1);
}

export function parseFormula(text, allowExact) {
  if (!text || text.length > 256) return;
  try {
    const tree = parse(tokenize(text));
    if (!tree) return allowExact ? ["exact", text] : undefined;
    checkDepth(tree);
    if (substantive(tree)) return tree;
  } catch (error) {
    if (error !== invalid) throw error;
  }
}

function baseName(node) {
  while (Array.isArray(node) && (["_", "^", "prime"].includes(node[0]) || accents.has(node[0]))) node = node[1];
  return typeof node === "string" ? node : undefined;
}

export function fingerprint(tree, nested = false) {
  const literal = nested ? undefined : JSON.stringify(tree);
  if (tree[0] === "exact") return { structure: literal, literal, names: [], bound: [] };
  const fixed = new Set(), names = new Map(), scope = [], bound = new Set();
  // Collect names before substituting, so f+f(x) and g+f(x) remain distinct.
  function collect(node) {
    if (!Array.isArray(node)) return;
    const [op, first] = node;
    if (op === "call" || op === ":" || op === "prime") fixed.add(baseName(first));
    if (op.startsWith("derivative:") && typeof node[3] === "string" && node[3] !== node[2]) fixed.add(node[3]);
    for (let i = 1; i < node.length; i++) collect(node[i]);
  }
  collect(tree);

  function shape(node) {
    if (!Array.isArray(node)) {
      const binding = scope.lastIndexOf(node);
      if (binding >= 0) return ["bound", scope.length - 1 - binding];
      if (!variable.test(node) || fixed.has(node)) return node;
      if (!names.has(node)) names.set(node, names.size);
      return names.get(node);
    }
    const [op, name, constraint, lower, upper, body] = node;
    if (op.startsWith("bind:")) {
      // A declaration scopes only its body. Its own limits see the outer
      // environment; de Bruijn distances also distinguish nested shadowing.
      const bounds = [shape(lower), shape(upper)];
      bound.add(name);
      scope.push(name);
      const value = shape(body);
      scope.pop();
      return [op, constraint, ...bounds, value];
    }
    return [op, ...node.slice(1).map(shape)];
  }

  // Only the outer subtraction of L-R=0, never a rearrangement of terms.
  const root = !nested && tree[0] === "=" && tree[2] === "0" && tree[1][0] === "-" && tree[1].length === 3
    ? ["=", tree[1][1], tree[1][2]] : tree;
  const structure = JSON.stringify(shape(root));
  return { literal, structure, names: [...names.keys()], bound: [...bound] };
}

export function* subtrees(tree) {
  // Only parsed proper descendants; never index a token window, an opaque
  // display, or part of a function's name as a stand-alone expression.
  if (!Array.isArray(tree) || tree[0] === "exact") return;
  for (let i = tree[0] === "call" ? 2 : 1; i < tree.length; i++) {
    const child = tree[i];
    if (substantive(child)) yield child;
    yield* subtrees(child);
  }
}
