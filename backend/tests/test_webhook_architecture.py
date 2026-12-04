import ast
from pathlib import Path


WEATHER_CALL_NAMES = {
    "predict_rain",
    "process_telegram_location",
    "compare_all_apis",
    "send_telegram_document",
}


def _weather_bound_prefixes() -> set[str]:
    """Find every `data.startswith(<prefix>)` branch whose body reaches a weather
    API, by walking the real handler source instead of a hand-copied list."""
    callbacks_path = Path(__file__).parent.parent / "app" / "routers" / "webhook_callbacks.py"
    source = callbacks_path.read_text(encoding="utf-8")
    tree = ast.parse(source)

    # Fixed point: a helper that calls a weather-bound helper is also bound.
    bound_helpers: set[str] = set()
    while True:
        changed = False
        for node in ast.walk(tree):
            if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                continue
            body = ast.dump(ast.Module(body=node.body, type_ignores=[]))
            if node.name in bound_helpers:
                continue
            if any(name in body for name in WEATHER_CALL_NAMES | bound_helpers):
                bound_helpers.add(node.name)
                changed = True
        if not changed:
            break

    prefixes: set[str] = set()

    def startswith_prefixes(node: ast.AST) -> list[str]:
        found = []
        for sub in ast.walk(node):
            if not isinstance(sub, ast.Call):
                continue
            if getattr(sub.func, "attr", None) != "startswith" or not sub.args:
                continue
            arg = sub.args[0]
            if isinstance(arg, ast.Constant) and isinstance(arg.value, str):
                found.append(arg.value)
            elif isinstance(arg, ast.Tuple):
                found.extend(
                    elt.value for elt in arg.elts
                    if isinstance(elt, ast.Constant) and isinstance(elt.value, str)
                )
        return found

    for node in ast.walk(tree):
        if not isinstance(node, ast.If):
            continue
        branch_prefixes = startswith_prefixes(node.test)
        if not branch_prefixes:
            continue
        body = ast.dump(ast.Module(body=node.body, type_ignores=[]))
        if any(name in body for name in WEATHER_CALL_NAMES | bound_helpers):
            prefixes.update(branch_prefixes)

    return prefixes


def test_weather_callbacks_are_acknowledged_before_processing():
    """Issue #22: every callback branch that calls the weather APIs must be
    acked before that work starts, otherwise the query expires with a 400.

    This walks the handler AST, so a newly added weather branch fails the test
    even if nobody updates a prefix list by hand."""
    from app.routers.webhook import ACK_FIRST_CALLBACK_PREFIXES

    discovered = _weather_bound_prefixes()
    assert discovered, "no weather-bound callback branches found; parser is stale"

    missing = sorted(p for p in discovered if p not in ACK_FIRST_CALLBACK_PREFIXES)
    assert not missing, (
        f"Callbacks that hit the weather APIs must ack first: {missing}"
    )


def test_webhook_handlers_never_answer_a_callback_twice():
    """Issue #22: the webhook answers first, so every handler call it makes must
    carry already_answered=True. Covers both the direct await and the
    background_tasks.add_task(handle_callback_query, ...) fallback."""
    webhook_path = Path(__file__).parent.parent / "app" / "routers" / "webhook.py"
    lines = webhook_path.read_text(encoding="utf-8").splitlines()

    assert "await telegram.answer_callback_query(query_id" in "\n".join(lines)

    checked = 0
    for i, line in enumerate(lines):
        if "handle_callback_query" not in line:
            continue
        if "import" in line or "def " in line:
            continue
        checked += 1
        context = " ".join(lines[i:min(len(lines), i + 3)])
        assert "already_answered=True" in context, (
            f"handler call can answer twice: {line.strip()}"
        )

    assert checked >= 2, "expected direct and background handler call sites"
