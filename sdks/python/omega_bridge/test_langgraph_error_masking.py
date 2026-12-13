import os
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from omega_bridge.adapters.langgraph import _format_langgraph_error


class LangGraphErrorMaskingTest(unittest.TestCase):
    def test_includes_class_and_message(self):
        detail = _format_langgraph_error(RuntimeError("missing provider configuration"))
        self.assertEqual(detail, "RuntimeError: missing provider configuration")

    def test_masks_secret_env_values_and_context_tokens(self):
        secret = "sk-or-v1-superSecretToken987654"
        ctx_secret = "typed-planted-deadbeef0123456789"
        os.environ["OPENROUTER_API_KEY"] = secret
        try:
            err = ValueError(f"boom with {secret} and {ctx_secret}")
            detail = _format_langgraph_error(err, {"context": {"token": ctx_secret}})
            self.assertIn("ValueError:", detail)
            self.assertIn("[REDACTED]", detail)
            self.assertNotIn(secret, detail)
            self.assertNotIn(ctx_secret, detail)
        finally:
            os.environ.pop("OPENROUTER_API_KEY", None)


if __name__ == "__main__":
    unittest.main()
