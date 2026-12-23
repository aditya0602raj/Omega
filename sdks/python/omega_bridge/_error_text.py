"""The text of an exception, for an answer or a log line: used by bootstrap.py and by the adapters.

An exception often repeats what it refuses. The text keeps the exception's class, the name of the field and what was
expected; the values the caller sent, the values in this process's environment and key-shaped text are [REDACTED].
"""
import json
import os
import re

HIDDEN = "[REDACTED]"
_ENV_CRED_NAME_RE = re.compile(r"(?:KEY|TOKEN|SECRET|PASSWORD|PASS|AUTH|CREDENTIAL)", re.IGNORECASE)
_REDACTED_PATTERNS = (
    (re.compile(r"\b(?:sk-(?:ant-|proj-|or-|agentcc-)?[A-Za-z0-9._-]{8,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b"), HIDDEN),
    (re.compile(r"(?i)(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}"), r"\1 " + HIDDEN),
    (re.compile(r"(?i)\b(api[_-]?key|token|secret|password|passwd|authorization)\s*([=:])\s*([^\s,'\"&;}{]{4,})"), r"\1\2" + HIDDEN),
)
_INPUT_VALUE, _INPUT_TYPE = "input_value=", ", input_type="
# pydantic's own messages that are made from the schema alone (the limit, the pattern, the allowed values). Any other
# type is named without its message, because that message can repeat the value; a new type is therefore left out too.
_SCHEMA_MESSAGES = frozenset("""
    missing extra_forbidden frozen_field frozen_instance invalid_key none_required
    model_type model_attributes_type dataclass_type dataclass_exact_type named_tuple_type
    greater_than greater_than_equal less_than less_than_equal multiple_of finite_number too_short too_long
    string_type string_too_short string_too_long string_pattern_mismatch string_not_ascii enum literal_error
    dict_type list_type tuple_type set_type frozen_set_type iterable_type callable_type is_instance_of is_subclass_of
    bool_type bool_parsing int_type int_parsing int_parsing_size int_from_float float_type float_parsing
    decimal_type decimal_parsing decimal_max_digits decimal_max_places decimal_whole_digits
    bytes_type bytes_too_short bytes_too_long uuid_type uuid_version url_type url_too_long url_scheme
    date_type date_parsing date_from_datetime_parsing date_from_datetime_inexact date_past date_future
    time_type time_parsing time_delta_type time_delta_parsing datetime_type datetime_parsing datetime_from_date_parsing
    datetime_past datetime_future timezone_naive timezone_aware union_tag_not_found
""".split())


# The fixed words of a chat message's `role` and `type`. Every chat run holds some of them, and hiding them would only spoil
# the names in an error (`user_id`, `context`).
_MESSAGE_WORDS = frozenset(("user", "assistant", "system", "developer", "tool", "function", "human", "text", "image", "image_url",
                            "tool_use", "tool_call", "tool_result", "message", "reasoning"))


def caller_strings(*values):
    """The string values (4+ characters) the caller sent, longest first, so error text can be redacted of them."""
    found = set()
    stack = list(values)
    visited = 0
    while stack and visited < 10_000:
        value = stack.pop()
        visited += 1
        if isinstance(value, str):
            if len(value) >= 4 and value not in _MESSAGE_WORDS:
                found.add(value)
        elif isinstance(value, dict):
            stack.extend(value.values())
        elif isinstance(value, (list, tuple)):
            stack.extend(value)
    return sorted(found, key=len, reverse=True)


# What a run request holds of the caller's: its values, never the ids and options, which an error may name.
_REQUEST_VALUES = ("history", "previous", "serverAuthUser", "input", "resume", "context", "configurable")


def run_strings(request):
    """The strings the caller sent with a run. Read it before the run starts: project code can change what it is given."""
    return caller_strings(*(request.get(key) for key in _REQUEST_VALUES))


def _hidden_values(caller_values):
    """The caller's strings and this process's environment values, also as an error prints them (stripped or escaped).

    Every environment value of 8 or more characters counts, not only those with a credential's name: the declared-variable
    list (OMEGA_BRIDGE_DEPLOY_DECLARED_ENV) never reaches this process, so a deployed variable cannot be told by its name.
    """
    values = set(caller_values)
    values.update(value for name, value in os.environ.items()
                  if len(value) >= 8 or (len(value) >= 4 and _ENV_CRED_NAME_RE.search(name)))
    forms = set()
    for value in values:
        for form in (value, value.strip()):
            quoted = repr('"' + form + "'")[2:-3]  # As a longer text prints it that holds both kinds of quotes.
            forms.update((form, quoted, repr(form)[1:-1], json.dumps(form)[1:-1], json.dumps(form, ensure_ascii=False)[1:-1]))
    return [form for form in forms if len(form) >= 4]


def _hide(text, values):
    """`text` with every occurrence of the values replaced; values that overlap in it are hidden together."""
    spans = []
    for value in values:
        start = text.find(value)
        while start != -1:
            spans.append((start, start + len(value)))
            start = text.find(value, start + len(value))
    out, end = [], 0
    for start, stop in sorted(spans):
        if start >= end:
            out.extend((text[end:start], HIDDEN))
        end = max(end, stop)
    return "".join(out) + text[end:]


def _hide_input_values(text):
    """pydantic prints the refused value itself, shortened in the middle, so it cannot be found by its text: it is hidden by
    its place, up to the last `, input_type=` of the line, because a value can hold that text too; else to the line's end.
    Plain searches, not a pattern: the caller can choose this text, and its cost must grow only with its length."""
    lines = text.split("\n")
    for index, line in enumerate(lines):
        head, found, rest = line.partition(_INPUT_VALUE)
        if found:
            end = rest.rfind(_INPUT_TYPE)
            tail, again, _ = rest[end:].partition(_INPUT_VALUE) if end != -1 else ("", "", "")
            lines[index] = head + found + HIDDEN + tail + (again + HIDDEN if again else "")
    return "\n".join(lines)


def _validation_text(error, values):
    """A pydantic ValidationError's own text, built from its parts: the field and the expectation are the schema's, so they
    stay readable when a value the caller sent (`user`, for example) is also a part of a field's name. None for any other."""
    if type(error).__module__.partition(".")[0] != "pydantic_core":
        return None
    try:
        problems, title = error.errors(), error.title
        rows = []
        for problem in problems[:20]:
            place, kind, message = [str(part) for part in problem["loc"]], problem["type"], problem["msg"]
            if place[-1:] == ["[key]"]:  # A refused key: here the key itself is the wrong value.
                place[-2:-1] = [HIDDEN]
            if "url" not in problem or kind in ("value_error", "assertion_error"):  # The project's own text.
                message = _hide(message, values)
            elif kind not in _SCHEMA_MESSAGES:
                message = ""
            rows.append(" ".join(part for part in (
                ".".join(place), message, f"[type={kind}, input_value={HIDDEN}, input_type={type(problem['input']).__name__}]") if part))
        return f"{len(problems)} validation error{'' if len(problems) == 1 else 's'} for {title} " + " ".join(rows)
    except Exception:
        return None


def error_text(error, caller_values=()):
    """The masked text of an exception (or of an error's text) without its class name; it can have more than one line."""
    values = _hidden_values(caller_values)
    text = _validation_text(error, values)
    if text is None:
        try:
            text = str(error).strip()
        except Exception:
            return ""
        text = _hide(_hide_input_values(text), values)
    for pattern, replacement in _REDACTED_PATTERNS:
        text = pattern.sub(replacement, text)
    return text


def one_line(text):
    return re.sub(r"[\x00-\x1f\x7f]", " ", " ".join(text.splitlines())).strip()
