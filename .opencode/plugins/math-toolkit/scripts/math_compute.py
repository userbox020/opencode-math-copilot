"""Bounded, allowlisted SymPy expressions; never evaluate Python source."""

import ast
import io
import json
import math
import re
import sys
import tokenize
from fractions import Fraction


class InputError(ValueError):
    pass


SYMBOLS = set("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ") | {
    "alpha", "beta", "gamma", "theta", "phi", "lambda", "mu", "nu",
    "pi", "oo",
}
OPERATIONS = {
    "simplify", "factor", "expand", "solve", "diff", "integrate",
    "limit", "series", "evalf", "det", "eigenvalues", "check_samples",
}


def bounded_integer(value, name, low, high):
    if type(value) is not int or not low <= value <= high:
        raise InputError(f"{name} must be an integer from {low} to {high}.")
    return value


def number(value, sp):
    if type(value) is int:
        if len(str(abs(value))) > 100:
            raise InputError("Integer constants are limited to 100 digits.")
        return sp.Integer(value)
    if type(value) is float and math.isfinite(value):
        return sp.Float(value)
    raise InputError("Only finite integer and float constants are allowed.")


def expression_tree(source, functions=()):
    if not isinstance(source, str) or not source.strip() or len(source) > 2000:
        raise InputError("Expression must contain 1 to 2000 characters.")
    # Token-based normalization supports conventional ^ and the symbol lambda.
    tokens = []
    for token in tokenize.generate_tokens(io.StringIO(source.strip()).readline):
        kind, text = token.type, token.string
        if kind == tokenize.NAME:
            if text not in SYMBOLS and text not in functions:
                raise InputError("Unknown or forbidden name in expression.")
            if text == "lambda":
                text = "_lambda"
        elif kind == tokenize.NUMBER:
            if sum(char.isdigit() for char in text) > 100:
                raise InputError("Numeric constants are limited to 100 digits.")
            if not re.fullmatch(r"(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?", text):
                raise InputError("Only decimal numeric constants are allowed.")
            # Within 100 digits only scientific notation can underflow before AST translation.
            significand, marker, _ = text.lower().partition("e")
            if marker and float(text) == 0 and re.search(r"[1-9]", significand):
                raise InputError("Nonzero numeric constant would underflow to zero.")
        elif kind == tokenize.OP and text == "^":
            text = "**"
        elif kind in (tokenize.STRING, tokenize.COMMENT):
            raise InputError("Strings and comments are not allowed.")
        # Retain source positions: two-field untokenize can merge `* *` into `**`.
        tokens.append(token._replace(string=text))
    tree = ast.parse(tokenize.untokenize(tokens), mode="eval")
    pending = [(tree, 1)]
    count = 0
    while pending:
        node, depth = pending.pop()
        count += 1
        if count > 500 or depth > 50:
            raise InputError("Expression exceeds 500 AST nodes or depth 50.")
        pending.extend((child, depth + 1) for child in ast.iter_child_nodes(node))
    return tree.body


def expression(source, sp):
    functions = {
        "sin": sp.sin, "cos": sp.cos, "tan": sp.tan, "exp": sp.exp,
        "log": sp.log, "sqrt": sp.sqrt, "abs": sp.Abs, "factorial": sp.factorial,
    }
    constants = {"pi": sp.pi, "E": sp.E, "I": sp.I, "oo": sp.oo}

    def translate(node):
        if isinstance(node, ast.Constant):
            return number(node.value, sp)
        if isinstance(node, ast.Name):
            name = "lambda" if node.id == "_lambda" else node.id
            if name not in SYMBOLS:
                raise InputError("Only allowed symbols may be used as values.")
            return constants[name] if name in constants else sp.Symbol(name)
        if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.UAdd, ast.USub)):
            value = translate(node.operand)
            return value if isinstance(node.op, ast.UAdd) else -value
        if isinstance(node, ast.BinOp) and isinstance(node.op, (ast.Add, ast.Sub, ast.Mult, ast.Div, ast.Pow)):
            left, right = translate(node.left), translate(node.right)
            if isinstance(node.op, ast.Add):
                result = left + right
            elif isinstance(node.op, ast.Sub):
                result = left - right
            elif isinstance(node.op, ast.Mult):
                result = left * right
            elif isinstance(node.op, ast.Div):
                result = left / right
            else:
                if right.is_number:
                    if right.is_real is not True or not bool(sp.Abs(right) <= 1000):
                        raise InputError("Numeric exponent magnitude is limited to 1000.")
                    # Reject nested numeric powers before creating enormous integers.
                    if left.is_Rational and right.is_Integer:
                        bits = max(abs(int(left.p)).bit_length(), int(left.q).bit_length())
                        if bits * abs(int(right)) > 3300:
                            raise InputError("Numeric power is too large.")
                result = left ** right
            if result.is_Rational and max(abs(int(result.p)).bit_length(), int(result.q).bit_length()) > 3300:
                raise InputError("Numeric intermediate is too large.")
            return result
        if isinstance(node, ast.Call):
            if not isinstance(node.func, ast.Name) or node.func.id not in functions:
                raise InputError("Only allowlisted function calls are allowed.")
            if node.keywords or len(node.args) != 1:
                raise InputError("Functions require exactly one positional argument.")
            value = translate(node.args[0])
            if node.func.id == "factorial" and value.is_number:
                if value.is_Integer is not True or not 0 <= value <= 1000:
                    raise InputError("Numeric factorial arguments must be integers from 0 to 1000.")
            return functions[node.func.id](value)
        raise InputError("Forbidden expression syntax.")

    return translate(expression_tree(source, functions))


def variable_name(args):
    variable = args.get("variable", "x")
    if not isinstance(variable, str) or variable not in SYMBOLS or variable in {"pi", "E", "I", "oo"}:
        raise InputError("Variable must be an allowed nonconstant symbol.")
    return variable


def sample_tree(source, variable):
    tree = expression_tree(source)
    # Validate the entire tree even if an earlier branch is undefined at every sample.
    for node in ast.walk(tree):
        if isinstance(node, ast.Name):
            if node.id != ("_lambda" if variable == "lambda" else variable):
                raise InputError("Only the selected variable is allowed in a sampled residual.")
        elif isinstance(node, ast.Constant):
            if type(node.value) is not int:
                raise InputError("Sampled residuals require integer constants.")
        elif isinstance(node, ast.BinOp) and isinstance(node.op, ast.Pow):
            exponent = node.right
            if isinstance(exponent, ast.UnaryOp) and isinstance(exponent.op, (ast.UAdd, ast.USub)):
                exponent = exponent.operand
            if not isinstance(exponent, ast.Constant) or type(exponent.value) is not int or exponent.value > 16:
                raise InputError("Sampled powers require a literal integer exponent from -16 to 16.")
        elif not isinstance(node, (ast.Load, ast.UnaryOp, ast.UAdd, ast.USub, ast.BinOp,
                                   ast.Add, ast.Sub, ast.Mult, ast.Div, ast.Pow)):
            raise InputError("Sampled residuals support only +, -, *, / and integer powers.")
    return tree


def rational_bits(value):
    return max(value.numerator.bit_length(), value.denominator.bit_length())


def sample_value(node, sample):
    # Substitute at the leaves, never cancelling a denominator symbolically.
    if isinstance(node, ast.Constant):
        return Fraction(node.value)
    if isinstance(node, ast.Name):
        return Fraction(sample)
    if isinstance(node, ast.UnaryOp):
        value = sample_value(node.operand, sample)
        return value if isinstance(node.op, ast.UAdd) else -value
    left = sample_value(node.left, sample)
    right = sample_value(node.right, sample)
    if isinstance(node.op, ast.Add):
        result = left + right
    elif isinstance(node.op, ast.Sub):
        result = left - right
    elif isinstance(node.op, ast.Mult):
        result = left * right
    elif isinstance(node.op, ast.Div):
        result = left / right
    else:
        exponent = int(right)  # sample_tree requires a signed integer literal.
        if not left and exponent <= 0:
            raise ZeroDivisionError
        if rational_bits(left) * abs(exponent) > 3300:
            raise OverflowError
        result = left ** exponent
    if rational_bits(result) > 3300:
        raise OverflowError
    return result


def check_samples(args):
    samples = args.get("samples")
    if not isinstance(samples, list) or not 1 <= len(samples) <= 32:
        raise InputError("Samples must be an array of 1 to 32 integers.")
    for sample in samples:
        bounded_integer(sample, "Sample", -10000, 10000)
    variable = variable_name(args)
    tree = sample_tree(args.get("expression"), variable)
    results = []
    for sample in samples:
        try:
            value = sample_value(tree, sample)
            status, residual = ("nonzero" if value else "zero"), str(value)
        except ZeroDivisionError:
            status, residual = "undefined", None
        except OverflowError:
            status, residual = "unsupported", None
        results.append({"sample": sample, "status": status, "residual": residual})
    counterexamples = [row["sample"] for row in results if row["status"] == "nonzero"]
    zeros = sum(row["status"] == "zero" for row in results)
    if counterexamples:
        summary = "potential_counterexample"
    elif zeros == len(results):
        summary = "all_zero"
    else:
        summary = "partial" if zeros else "inconclusive"
    return {
        "operation": "check_samples", "expression": args["expression"], "variable": variable,
        "results": results, "potentialCounterexamples": counterexamples, "summary": summary,
        "scope": "Samples of residual = 0 only; not proof. Check the original domain for each candidate.",
    }


def compute(args, sp):
    if not isinstance(args, dict):
        raise InputError("Arguments must be a JSON object.")
    operation = args.get("operation")
    if not isinstance(operation, str) or operation not in OPERATIONS:
        raise InputError("Unsupported operation.")
    if operation == "check_samples":
        return check_samples(args)
    if operation in ("det", "eigenvalues"):
        rows = args.get("matrix")
        if not isinstance(rows, list) or not 1 <= len(rows) <= 10:
            raise InputError("Matrix must be a square JSON array of size 1 to 10.")
        if any(not isinstance(row, list) or len(row) != len(rows) for row in rows):
            raise InputError("Matrix must be square and at most 10x10.")
        matrix = sp.Matrix([[number(value, sp) for value in row] for row in rows])
        return matrix.det() if operation == "det" else matrix.eigenvals()
    value = expression(args.get("expression"), sp)
    symbol = sp.Symbol(variable_name(args))
    if operation == "simplify":
        return sp.simplify(value)
    if operation == "factor":
        return sp.factor(value)
    if operation == "expand":
        return sp.expand(value)
    if operation == "solve":
        return sp.solve(value, symbol)
    if operation == "diff":
        return sp.diff(value, symbol)
    if operation == "integrate":
        return sp.integrate(value, symbol)
    if operation == "evalf":
        return value.evalf(15)
    point = args.get("point", 0)
    point = expression(point, sp) if isinstance(point, str) else number(point, sp)
    if operation == "limit":
        return sp.limit(value, symbol, point)
    order = bounded_integer(args.get("order", 6), "order", 1, 50)
    return sp.series(value, symbol, point, order)


def batch_item(item, sp):
    try:
        if not isinstance(item, dict):
            raise InputError("Expected a symbolic batch item.")
        operation = item.get("operation")
        if not isinstance(operation, str) or operation not in OPERATIONS or operation == "check_samples":
            raise InputError("Unsupported batch operation.")
        allowed = {"operation", "matrix" if operation in ("det", "eigenvalues") else "expression"}
        if operation in ("solve", "diff", "integrate", "limit", "series"):
            allowed.add("variable")
        if operation in ("limit", "series"):
            allowed.add("point")
        if operation == "series":
            allowed.add("order")
        if not item.keys() <= allowed:
            raise InputError("Unexpected batch item fields.")
        result = str(compute(item, sp))
        if len(result) > 4096 or len(json.dumps(result, ensure_ascii=True)) > 4096:
            raise InputError("Symbolic result exceeds the batch size limit.")
        return {"ok": True, "result": result}
    except (SyntaxError, tokenize.TokenError):
        return {"ok": False, "error": "Invalid expression syntax."}
    except InputError as error:
        return {"ok": False, "error": str(error)[:300]}
    except Exception:
        return {"ok": False, "error": "Symbolic computation failed."}


def batch_main():
    try:
        payload = sys.stdin.buffer.read(20001)
        if len(payload) > 20000:
            raise InputError("Batch request too large.")
        args = json.loads(payload)
        if not isinstance(args, dict) or set(args) != {"items"}:
            raise InputError("Expected a batch of symbolic items.")
        items = args["items"]
        if not isinstance(items, list) or not 1 <= len(items) <= 12:
            raise InputError("Expected 1 to 12 symbolic items.")
        try:
            import sympy as sp
        except ImportError:
            rows = [{"ok": False, "error": "SymPy is missing."} for _ in items]
        else:
            rows = [batch_item(item, sp) for item in items]
    except Exception:
        rows = {"ok": False, "error": "Invalid symbolic batch request."}
    print(json.dumps(rows, ensure_ascii=True))


def main():
    try:
        if len(sys.argv) != 2:
            raise InputError("Expected one bounded JSON argument object.")
        payload = sys.stdin.buffer.read(20001) if sys.argv[1] == "--stdin" else sys.argv[1]
        if len(payload) > 20000:
            raise InputError("Expected one bounded JSON argument object.")
        args = json.loads(payload)
        try:
            import sympy as sp
        except ImportError:
            raise InputError("SymPy is missing; install it with python -m pip install sympy.") from None
        value = compute(args, sp)
        result = {"ok": True, "result": value if args["operation"] == "check_samples" else str(value)}
    except (SyntaxError, tokenize.TokenError, IndentationError):
        result = {"ok": False, "error": "Invalid expression syntax."}
    except Exception as error:
        # Do not include tracebacks, source snippets, or the original JSON payload.
        message = str(error) if isinstance(error, InputError) else f"Computation failed ({type(error).__name__})."
        result = {"ok": False, "error": message[:300]}
    print(json.dumps(result, ensure_ascii=True))


if __name__ == "__main__":
    if sys.argv[1:] == ["--batch-stdin"]:
        batch_main()
    else:
        main()
