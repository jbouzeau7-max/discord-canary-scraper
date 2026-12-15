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


    def test_missing_hash_does_not_cause_dispatch_storm(self):
        # Une lecture sans VERSION_HASH (HTML tronqué) ne doit pas passer pour
        # un nouveau build, ni dans un sens ni dans l'autre.
        reads = [("700000", "abcdef012345"), ("700000", None), ("700000", "abcdef012345"), ("700000", None)]
        with patch.object(cog, "_read_build_fast", side_effect=reads), patch.object(
            cog, "_last_force", float("inf")
        ), patch.object(cog, "_dispatch", return_value=(True, "ok")) as dispatch:
            for _ in reads:
                cog._tick_fast()
        self.assertEqual(dispatch.call_count, 1)

    def test_stale_edge_older_build_is_ignored(self):
        reads = [("700002", "bbbbbbbb0000"), ("700001", "aaaaaaaa0000"), ("700002", "bbbbbbbb0000"), ("700003", "cccccccc0000")]
        with patch.object(cog, "_read_build_fast", side_effect=reads), patch.object(
            cog, "_last_force", float("inf")
        ), patch.object(cog, "_dispatch", return_value=(True, "ok")) as dispatch:
            for _ in reads:
                cog._tick_fast()
        builds = [c.args[1]["build"] for c in dispatch.call_args_list]
        self.assertEqual(builds, ["700002", "700003"])
        self.assertEqual(cog._read_last(), "700003:cccccccc0000")

    def test_failed_fast_dispatch_is_retried_next_tick(self):
        reads = [("700010", "dddddddd0000")] * 2
        with patch.object(cog, "_read_build_fast", side_effect=reads), patch.object(
            cog, "_last_force", float("inf")
        ), patch.object(cog, "_dispatch", side_effect=[(False, "HTTP 502"), (True, "ok")]) as dispatch:
            cog._tick_fast()
            cog._tick_fast()
        self.assertEqual(dispatch.call_count, 2, "un build jamais dispatché n'est pas oublié")
        self.assertEqual(cog._read_last(), "700010:dddddddd0000")


class IsNewBuildTests(unittest.TestCase):
    def test_rules(self):
        f = cog._is_new_build
        self.assertTrue(f(None, "700000", None))
        self.assertTrue(f("699999:aaaa", "700000", None))
        self.assertFalse(f("700001:aaaa", "700000", "bbbb"))
        self.assertFalse(f("700000:aaaaaaaa", "700000", None))
        self.assertFalse(f("700000", "700000", "aaaaaaaa"))
        self.assertTrue(f("700000:aaaaaaaa", "700000", "bbbbbbbb"), "re-publication même numéro")
        self.assertFalse(f("700000:aaaaaaaa", None, None))

    def test_standalone_is_newer_build(self):
        sys.path.insert(0, str(ROOT / "scripts"))
        import _canary_common as common

        self.assertTrue(common.is_newer_build(None, "120"))
        self.assertTrue(common.is_newer_build("119", "120"))
        self.assertFalse(common.is_newer_build("121", "120"))
        self.assertFalse(common.is_newer_build("120:abc", "120"))
        self.assertFalse(common.is_newer_build("120", None))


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
