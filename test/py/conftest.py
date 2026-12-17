"""Fixtures partagées pour les tests du cog ConnectionManagerWWTest.

Le cog est chargé directement depuis son fichier (cogs/ConnectionManagerWWTest.py)
pour ne pas dépendre de la structure de paquets du bot.
"""
import importlib.util
import sys
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

import discord
import pytest
from discord.ext import commands

COG_PATH = Path(__file__).resolve().parents[2] / "cogs" / "ConnectionManagerWWTest.py"


def _load_module():
    name = "connection_manager_ww_under_test"
    if name in sys.modules:
        return sys.modules[name]
    spec = importlib.util.spec_from_file_location(name, COG_PATH)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


@pytest.fixture(scope="session")
def m():
    """Le module du cog."""
    return _load_module()


@pytest.fixture
async def bot():
    b = commands.Bot(command_prefix="?", intents=discord.Intents.none())
    yield b
    await b.close()


@pytest.fixture
async def cog(m, bot):
    """Cog sans base de données (vues, rendu)."""
    return m.ConnectionManagerWWTest(bot)


@pytest.fixture
async def db_cog(m, bot, tmp_path):
    """Cog avec une base SQLite temporaire et le schéma complet appliqué."""
    c = m.ConnectionManagerWWTest(bot)
    c.db_path = str(tmp_path / "test.db")
    await c._ensure_schema()
    yield c
    await c._close_db()


@pytest.fixture
def guild_id(m):
    return next(iter(m.SERVER_CONFIGS))


def fake_message(guild_id: int, message_id: int, author_id: int, ts: int):
    """Assez de surface pour _apply_event (guild.id, id, created_at, author.id)."""
    return SimpleNamespace(
        guild=SimpleNamespace(id=guild_id),
        id=message_id,
        created_at=datetime.fromtimestamp(ts, tz=timezone.utc),
        author=SimpleNamespace(id=author_id),
    )


@pytest.fixture
def library_icons(m):
    """Simule une bibliothèque d'emojis d'application complète (toutes les icônes IC)."""
    import re
    source = COG_PATH.read_text(encoding="utf-8")
    names = set(re.findall(r'"([A-Z][A-Za-z]+Icon(?:-[a-z]+)?)"', source))
    saved = dict(m.APP_EMOJI_MAP)
    m.APP_EMOJI_MAP.clear()
    for i, name in enumerate(sorted(names)):
        key = name.replace("-", "_") + "3x"
        m.APP_EMOJI_MAP[key] = f"<:{key}:{1400000000000000000 + i}>"
    yield m.APP_EMOJI_MAP
    m.APP_EMOJI_MAP.clear()
    m.APP_EMOJI_MAP.update(saved)


@pytest.fixture
def generated_icons(m, monkeypatch):
    """Bibliothèque vide : seules les icônes dessinées par le bot (vlm_…) existent."""
    saved = dict(m.APP_EMOJI_MAP)
    m.APP_EMOJI_MAP.clear()
    monkeypatch.setattr(m, "KNOWN_ICON_TAGS", {})
    for i, glyph in enumerate(sorted(set(m.ICON_GLYPHS.values()))):
        name = m.generated_icon_name(glyph)
        m.APP_EMOJI_MAP[name] = f"<:{name}:{1500000000000000000 + i}>"
    yield m.APP_EMOJI_MAP
    m.APP_EMOJI_MAP.clear()
    m.APP_EMOJI_MAP.update(saved)


@pytest.fixture
def no_icons(m, monkeypatch):
    """Aucun emoji d'application, aucun emoji connu : le pire cas au démarrage."""
    saved = dict(m.APP_EMOJI_MAP)
    m.APP_EMOJI_MAP.clear()
    monkeypatch.setattr(m, "KNOWN_ICON_TAGS", {})
    yield
    m.APP_EMOJI_MAP.clear()
    m.APP_EMOJI_MAP.update(saved)
