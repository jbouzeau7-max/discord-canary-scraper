"""Tests rapides et sans réseau de la cadence trigger-mobile."""
import ast
import py_compile
import unittest
from pathlib import Path

from cogs.mobile_trigger_policy import mobile_dispatch_due


ROOT = Path(__file__).resolve().parents[1]
COG = ROOT / "cogs" / "canary_trigger.py"


class MobileTriggerPolicyTests(unittest.TestCase):
    def test_dispatch_immediate_when_never_attempted(self):
        self.assertTrue(mobile_dispatch_due(100.0, 0.0, 0.0, 300.0, 45.0))

    def test_successful_dispatch_respects_interval(self):
        self.assertFalse(mobile_dispatch_due(250.0, 100.0, 100.0, 300.0, 45.0))
        self.assertTrue(mobile_dispatch_due(400.0, 100.0, 100.0, 300.0, 45.0))

    def test_failed_attempt_has_shorter_retry_backoff(self):
        self.assertFalse(mobile_dispatch_due(130.0, 0.0, 100.0, 300.0, 45.0))
        self.assertTrue(mobile_dispatch_due(145.0, 0.0, 100.0, 300.0, 45.0))

    def test_recent_success_wins_over_old_attempt(self):
        self.assertFalse(mobile_dispatch_due(350.0, 200.0, 100.0, 300.0, 45.0))

    def test_cog_compiles_without_network_or_runtime(self):
        py_compile.compile(str(COG), doraise=True)

    def test_mobile_is_not_in_slow_extras_batch(self):
        tree = ast.parse(COG.read_text(encoding="utf-8"))
        extras = next(
            node for node in tree.body
            if isinstance(node, ast.Assign)
            and any(isinstance(target, ast.Name) and target.id == "EXTRA_EVENTS" for target in node.targets)
        )
        values = [elt.value for elt in extras.value.elts]
        self.assertNotIn("trigger-mobile", values)

    def test_mobile_dispatch_is_explicit_and_rate_limited(self):
        source = COG.read_text(encoding="utf-8")
        self.assertIn('mobile = _maybe_mobile()', source)
        self.assertIn('_dispatch("trigger-mobile")', source)
        self.assertIn('MOBILE_TRIGGER_INTERVAL_SECONDS', source)
        self.assertIn('MOBILE_TRIGGER_RETRY_SECONDS', source)


if __name__ == "__main__":
    unittest.main()
