"""Tests hors-ligne du cog discord.py (cogs/canary_trigger.py).

discord.py n'est pas installé en CI : un faux module ``discord.ext`` minimal
suffit à importer le cog et à exécuter ses fonctions de tick sans réseau.
"""
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))


def _install_fake_discord():
    if "discord.ext" in sys.modules and getattr(sys.modules["discord"], "_fake", False):
        return

    def passthrough(*_args, **_kwargs):
        return lambda fn: fn

    class _Loop:
        def __init__(self, fn):
            self.fn = fn

        def before_loop(self, fn):
            return fn

        def change_interval(self, **_kwargs):
            pass

        def start(self):
            pass

        def cancel(self):
            pass

    commands = types.SimpleNamespace(
        Cog=object, Bot=object, Context=object, command=passthrough, is_owner=passthrough
    )
    tasks = types.SimpleNamespace(loop=lambda **_kw: _Loop)
    discord = types.ModuleType("discord")
    discord._fake = True
    ext = types.ModuleType("discord.ext")
    ext.commands = commands
    ext.tasks = tasks
    discord.ext = ext
    sys.modules["discord"] = discord
    sys.modules["discord.ext"] = ext


_install_fake_discord()
from cogs import canary_trigger as cog


class CanaryCogTickTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        patches = [
            patch.object(cog, "STATE_FILE", Path(self._tmp.name) / "last"),
            patch.object(cog, "_maybe_user_rollout", return_value=None),
            patch.object(cog, "_maybe_mobile", return_value=None),
            patch.object(cog, "_tick_count", 0),
            patch.object(cog, "_last_force", 0.0),
            patch.object(cog, "_last_scrape_force", 0.0),
            patch.object(cog, "_last_seen_token", None),
            patch.object(cog.time, "sleep", lambda _s: None),
        ]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)

    def test_tick_force_does_not_raise_unbound_local(self):
        # Régression : _last_scrape_force était affecté sans « global » →
        # UnboundLocalError à CHAQUE tick forcé (filet de sécurité inopérant).
        with patch.object(cog, "_read_build_fast", return_value=("700000", "abcdef012345")), patch.object(
            cog, "_dispatch", return_value=(True, "ok")
        ) as dispatch:
            out = cog._tick_force()
        self.assertIn("[NEW] build=", out)
        self.assertEqual(dispatch.call_args_list[0].args[0], cog.DISPATCH_EVENT)
        self.assertGreater(cog._last_scrape_force, 0.0)

    def test_scrape_force_interval_is_respected_after_success(self):
        with patch.object(cog, "_read_build_fast", return_value=("700000", None)), patch.object(
            cog, "_dispatch", return_value=(True, "ok")
        ) as dispatch:
            cog._tick_force()
            first = dispatch.call_count
            cog._tick_force()  # même build, intervalle de force non écoulé
        self.assertEqual(first, 1)
        self.assertEqual(dispatch.call_count, 1, "pas de second scrape forcé immédiat")

    def test_failed_dispatch_keeps_checkpoint(self):
        with patch.object(cog, "_read_build_fast", return_value=("700001", None)), patch.object(
            cog, "_dispatch", return_value=(False, "HTTP 500")
        ):
            out = cog._tick_force()
        self.assertIn("HTTP 500", out)
        self.assertNotEqual(cog._read_last(), cog._state_token("700001", None))

    def test_network_failure_does_not_crash(self):
        with patch.object(cog, "_read_build_fast", return_value=(None, None)), patch.object(
            cog, "_dispatch", return_value=(True, "ok")
        ):
            out = cog._tick_force()
        self.assertIn("build=?", out)


class EnvIntTests(unittest.TestCase):
    def test_invalid_or_empty_values_fall_back_to_default(self):
        for raw in ("", "  ", "abc", "nan", "inf", "-inf", "1e999"):
            with patch.dict("os.environ", {"X_TEST_INT": raw}):
                self.assertEqual(cog._env_int("X_TEST_INT", 900, 60), 900, raw)

    def test_decimal_and_minimum(self):
        with patch.dict("os.environ", {"X_TEST_INT": "2.9"}):
            self.assertEqual(cog._env_int("X_TEST_INT", 5, 2), 2)
        with patch.dict("os.environ", {"X_TEST_INT": "0"}):
            self.assertEqual(cog._env_int("X_TEST_INT", 5, 2), 2)
        with patch.dict("os.environ", {"X_TEST_INT": " 120 "}):
            self.assertEqual(cog._env_int("X_TEST_INT", 5, 2), 120)

    def test_standalone_helper_matches(self):
        sys.path.insert(0, str(ROOT / "scripts"))
        import _canary_common as common

        with patch.dict("os.environ", {"INTERVAL": "0"}):
            self.assertEqual(common.env_int("INTERVAL", 5, 1), 1, "jamais de boucle sans pause")
        with patch.dict("os.environ", {"INTERVAL": "oops"}):
            self.assertEqual(common.env_int("INTERVAL", 5, 1), 5)


if __name__ == "__main__":
    unittest.main()
