import inspect
import sys
import types
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from omega_bridge import langgraph_auth
from omega_bridge.adapters import langgraph as lg


def _ensure_stubs():
    if "pydantic" not in sys.modules:
        pyd = types.ModuleType("pydantic")
        class BaseModel:
            pass
        pyd.BaseModel = BaseModel
        sys.modules["pydantic"] = pyd
    if "langgraph_sdk" not in sys.modules:
        sdk = types.ModuleType("langgraph_sdk")
        auth_mod = types.ModuleType("langgraph_sdk.auth")
        exc_mod = types.ModuleType("langgraph_sdk.auth.exceptions")
        types_mod = types.ModuleType("langgraph_sdk.auth.types")

        class HTTPException(Exception):
            def __init__(self, status_code=403, detail="Forbidden"):
                super().__init__(detail)
                self.status_code = status_code
                self.detail = detail

        class AuthContext:
            def __init__(self, permissions, user, resource, action):
                self.permissions = permissions
                self.user = user
                self.resource = resource
                self.action = action

        exc_mod.HTTPException = HTTPException
        types_mod.AuthContext = AuthContext
        auth_mod.exceptions = exc_mod
        auth_mod.types = types_mod
        sdk.auth = auth_mod
        sys.modules["langgraph_sdk"] = sdk
        sys.modules["langgraph_sdk.auth"] = auth_mod
        sys.modules["langgraph_sdk.auth.exceptions"] = exc_mod
        sys.modules["langgraph_sdk.auth.types"] = types_mod


class LangGraphParityRowsTest(unittest.TestCase):
    def test_f2_interrupt_frame_includes_subgraph_ns_when_marked(self):
        _ensure_stubs()
        pause = types.SimpleNamespace(id="i-sub-1", value={"question": "Approve?"}, ns=("review:t1", "inner:t2"))
        frame = lg._interrupt_frame([pause], {"pauseMarker": True})
        self.assertEqual(frame["kind"], "interrupt")
        self.assertEqual(frame["pause"], "interrupt")
        self.assertEqual(frame["value"], [{"id": "i-sub-1", "value": {"question": "Approve?"}, "ns": ["review:t1", "inner:t2"]}])

    def test_f3_store_handler_receives_namespace_and_key_and_allows(self):
        _ensure_stubs()
        seen = []

        def handler(ctx, value):
            seen.append((ctx.resource, ctx.action, value["namespace"], value.get("key")))
            return value["namespace"] == ("org", "u1")

        auth = types.SimpleNamespace(_handlers={("store", "put"): [handler], ("store", "search"): [lambda ctx, value: True]})
        user = types.SimpleNamespace(identity="alice", permissions=[])

        # Allowing store handler with parsed namespace & key succeeds
        res = langgraph_auth._decide(auth, {
            "resourceContext": {"kind": "store", "namespace": ["org", "u1"], "key": "prefs"}
        }, user, "store", "put", False)
        self.assertEqual(res, ("allow", {}, {}))
        self.assertEqual(seen[0], ("store", "put", ("org", "u1"), "prefs"))

        # Wrong namespace is denied with 403
        denied = langgraph_auth._decide(auth, {
            "resourceContext": {"kind": "store", "namespace": ["other", "u2"], "key": "prefs"}
        }, user, "store", "put", False)
        self.assertEqual(denied["allow"], False)
        self.assertEqual(denied["status"], 403)

        # Missing namespace on an allowing store handler still fails closed
        with self.assertRaises(ValueError):
            langgraph_auth._decide(auth, {}, user, "store", "search", False)

        # Store handler returning a metadata filter still fails closed
        def filter_handler(ctx, value):
            return {"owner": "alice"}

        auth_filter = types.SimpleNamespace(_handlers={("store", "search"): [filter_handler]})
        with self.assertRaises(ValueError):
            langgraph_auth._decide(auth_filter, {
                "resourceContext": {"kind": "store", "namespace": ["org", "u1"]}
            }, user, "store", "search", False)

    def test_f4_replay_enables_runtime_and_preserves_all_interrupts(self):
        src = inspect.getsource(lg.replay)
        self.assertIn("allow_runtime=True", src)
        self.assertIn("for pause in task.interrupts", src)
        self.assertNotIn("task.interrupts[0]", src)

    def test_f9_seed_bounds_defined(self):
        self.assertGreaterEqual(lg.SEED_SUPERSTEPS_MAX, 1)
        self.assertGreaterEqual(lg.SEED_UPDATES_MAX, 1)


if __name__ == "__main__":
    unittest.main()
