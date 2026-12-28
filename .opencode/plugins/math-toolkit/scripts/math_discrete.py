"""Exact, bounded integer and rational calculations on decoded JSON requests."""

import math
import operator
from fractions import Fraction


_RELATIONS = (operator.eq, operator.le, operator.ge, operator.ne, operator.lt, operator.gt)
_ARITHMETIC_SCOPE = "Exact integer calculation for the supplied arguments only; not a proof."
_POLYNOMIAL_SCOPE = (
    "Univariate integer polynomial constraints only, on the supplied integer domain only; "
    "not a proof."
)
_RATIONAL_SCOPE = (
    "Polynomial numerator and original denominator only, at the supplied {kind} candidate "
    "only; a zero denominator is undefined. Not a proof."
)


def _polynomial(coefficients, x):
    value = 0
    for coefficient in coefficients:
        value = value * x + coefficient
    return value


def _relation_result(operation, values):
    if not 4 <= len(values) <= 16:
        raise ValueError("Expected lower bound, upper bound, relation and 1 to 13 coefficients.")
    lo, hi, relation, *coefficients = values
    if not 0 <= relation < len(_RELATIONS):
        raise ValueError("Relation code must be from 0 to 5.")
    compare = _RELATIONS[relation]
    if operation == "check_candidate":
        if lo != hi:
            raise ValueError("Candidate bounds must be equal.")
        return compare(_polynomial(coefficients, lo), 0)

    if not 0 <= hi - lo <= 10_000:
        raise ValueError("The inclusive interval must contain 1 to 10001 integers.")
    matches = []
    for x in range(lo, hi + 1):
        if compare(_polynomial(coefficients, x), 0):
            if len(matches) == 128:
                raise ValueError("More than 128 matches; narrow the interval.")
            matches.append(x)
    return {"count": len(matches), "values": matches}


def _check_rational(values, candidate_denominator):
    if type(candidate_denominator) is not int or not 1 <= candidate_denominator <= 1_000_000:
        raise ValueError("candidateDenominator must be an integer from 1 to 1000000.")
    if len(values) < 4:
        raise ValueError("Expected candidate, numerator length and two coefficient lists.")
    x, count, *coefficients = values
    if not 1 <= count <= 13 or not 1 <= len(coefficients) - count <= 13:
        raise ValueError("Numerator and denominator must each have 1 to 13 coefficients.")
    candidate = Fraction(x, candidate_denominator)
    if _polynomial(coefficients[count:], candidate) == 0:
        return "undefined"
    return "satisfied" if _polynomial(coefficients[:count], candidate) == 0 else "violated"


def run_discrete(request):
    """Return operation, result and scope, or raise ValueError for invalid requests."""
    if type(request) is not dict or not {"operation", "values"} <= request.keys():
        raise ValueError("Expected operation and values.")
    operation, values = request["operation"], request["values"]
    allowed = {"operation", "values"}
    if operation == "check_rational":
        allowed.add("candidateDenominator")
    if not request.keys() <= allowed:
        raise ValueError("Unexpected discrete request field.")
    if type(operation) is not str or type(values) is not list or len(values) > 28:
        raise ValueError("Expected an operation name and a list of at most 28 integers.")
    if any(type(v) is not int or not -1_000_000 <= v <= 1_000_000 for v in values):
        raise ValueError("Values must be integers from -1000000 to 1000000.")

    scope = _ARITHMETIC_SCOPE
    if operation == "mod_pow":
        if len(values) != 3 or values[1] < 0 or values[2] <= 0:
            raise ValueError("Expected base, nonnegative exponent and positive modulus.")
        result = str(pow(*values))
    elif operation == "choose":
        if len(values) != 2 or not 0 <= values[1] <= values[0] <= 1000:
            raise ValueError("Expected 0 <= k <= n <= 1000.")
        result = str(math.comb(*values))
    elif operation in ("integer_search", "check_candidate"):
        result = _relation_result(operation, values)
        scope = _POLYNOMIAL_SCOPE
    elif operation == "check_rational":
        result = _check_rational(values, request.get("candidateDenominator", 1))
        scope = _RATIONAL_SCOPE.format(kind="rational" if "candidateDenominator" in request else "integer")
    else:
        raise ValueError("Unknown discrete operation.")
    return {"operation": operation, "result": result, "scope": scope}


def _unique_object(pairs):
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError
    return obj


if __name__ == "__main__":
    import json
    import sys

    try:
        if sys.argv[1:] != ["--stdin"]:
            raise ValueError
        data = sys.stdin.buffer.read(4097)
        if len(data) > 4096:
            raise ValueError
        request = json.loads(data.decode("utf-8"), object_pairs_hook=_unique_object)
        response = {"ok": True, "result": run_discrete(request)}
    except (ValueError, RecursionError, OSError):
        response = {"ok": False, "error": "Invalid discrete request."}
    print(json.dumps(response))
