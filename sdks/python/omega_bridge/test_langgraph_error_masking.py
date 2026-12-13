import os
import unittest

from omega_bridge.adapters.langgraph import _format_langgraph_error


class LangGraphErrorMaskingTests(unittest.TestCase):
    def test_formats_exception_class_and_message(self):
        detail = _format_langgraph_error(RuntimeError("missing OPENROUTER_API_KEY in graph"))
        self.assertEqual(detail, "RuntimeError: missing OPENROUTER_API_KEY in graph")

    def test_masks_env_secrets_and_thread_state_values(self):
        secret_key = "sk-fixture-canary-9988776655"
        ctx_secret = "ctx-secret-value-443322"
        old = os.environ.get("TEST_BRIDGE_API_KEY")
        os.environ["TEST_BRIDGE_API_KEY"] = secret_key
        try:
            detail = _format_langgraph_error(
                ValueError(f"auth failed with {secret_key} and {ctx_secret}"),
                {"context": {"token": ctx_secret}},
            )
            self.assertIn("ValueError:", detail)
            self.assertNotIn(secret_key, detail)
            self.assertNotIn(ctx_secret, detail)
            self.assertIn("[REDACTED]", detail)
        finally:
            if old is None:
                os.environ.pop("TEST_BRIDGE_API_KEY", None)
            else:
                os.environ["TEST_BRIDGE_API_KEY"] = old


if __name__ == "__main__":
    unittest.main()
