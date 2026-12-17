"""Tests du cog ConnectionManagerWWTest (rév. 15).

Couvre : rendu des aperçus illustrés, mise en page Components V2 (limite des
40 composants, position des boutons), badge de statut transparent, base de
données (connexion / déconnexion / pause plafonnée / listes) et utilitaires.

Lancer :  python -m pytest test/py -q
"""
import io
import time

import discord
import pytest
from conftest import fake_message
from discord import ui
from PIL import Image

MAX_COMPONENTS = 40
PNG_MAGIC = b"\x89PNG\r\n\x1a\n"


def pixels(img):
    getter = getattr(img, "get_flattened_data", None) or img.getdata
    return list(getter())


def walk(item):
    """Tous les composants (récursif) d'une vue / d'un conteneur."""
    for child in getattr(item, "children", []):
        yield child
        yield from walk(child)


def texts(view):
    return [c.content for c in walk(view) if isinstance(c, ui.TextDisplay)]


def custom_ids(view):
    return {getattr(c, "custom_id", None) for c in walk(view)} - {None}


def galleries(view):
    return [c for c in walk(view) if isinstance(c, ui.MediaGallery)]


def connection_layout(m, cog, *, menu_open=False, active=True, is_paused=False, pause_count=0):
    return m.ConnectionLayout(
        cog,
        banner_url="https://cdn.example/banner.png",
        avatar_attachment_url="attachment://avatar.png",
        title_line="## Connexion de Testeur",
        body_markdown="Corps du message de test",
        accent_color=m.COLOR_NORMAL,
        show_pause_button=active,
        is_paused=is_paused,
        pause_count=pause_count,
        menu_open=menu_open,
    )


# ════════════════════════════════════════════════════════════════════
# Aperçus illustrés
# ════════════════════════════════════════════════════════════════════

class TestPreviews:
    def test_every_action_has_a_spec(self, m):
        keys = set(m._preview_defaults())
        expected = {
            "connect", "disconnect", "pause", "resume", "menu", "customize", "connected_list",
            "history", "roblox", "roblox_unlink", "reminders", "report", "players", "admin",
            "force_disconnect", "guide",
        }
        assert expected <= keys
        # Chaque entrée du guide doit pointer vers un aperçu existant.
        for key, label, description in m.GUIDE_ENTRIES:
            assert key in keys, key
            assert label and description

    @pytest.mark.parametrize("key", [
        "connect", "disconnect", "pause", "resume", "menu", "customize", "connected_list", "history",
        "roblox", "roblox_unlink", "reminders", "report", "players", "admin", "force_disconnect", "guide",
    ])
    def test_render_each_preview(self, m, key):
        data = m.render_preview_sync(m.preview_spec(key))
        assert data.startswith(PNG_MAGIC)
        img = Image.open(io.BytesIO(data))
        assert img.size == (m.PREVIEW_WIDTH, m.PREVIEW_HEIGHT)
        # Pleine largeur, sans transparence : Discord arrondit lui-même les angles.
        assert img.mode == "RGB"
        # Jamais de noir pur (règle de design) : le fond est un quasi-noir teinté.
        assert img.getpixel((2, 2)) != (0, 0, 0)
        # Image réellement dessinée (pas un aplat) : beaucoup de couleurs.
        colors = img.resize((300, 150)).getcolors(maxcolors=100_000)
        assert colors is None or len(colors) > 500
        # Poids raisonnable (envoyé à chaque clic).
        assert len(data) < 400_000

    def test_accent_color_is_visible(self, m):
        """La couleur de l'action doit se retrouver dans l'image (pictogramme / puces)."""
        spec = m.preview_spec("disconnect")
        img = Image.open(io.BytesIO(m.render_preview_sync(spec))).convert("RGB")
        r, g, b = (spec.color >> 16) & 255, (spec.color >> 8) & 255, spec.color & 255
        small = img.resize((240, 108))
        close = sum(
            1 for px in pixels(small)
            if abs(px[0] - r) < 40 and abs(px[1] - g) < 40 and abs(px[2] - b) < 40
        )
        assert close > 50

    def test_progress_variant(self, m):
        spec = m.preview_spec(
            "disconnect", title="Encore un peu de patience", kicker="TEMPS MINIMUM",
            progress=0.62, progress_label="6 min sur 10 min", progress_right="Encore 4 min",
        )
        assert spec.progress == pytest.approx(0.62)
        data = m.render_preview_sync(spec)
        assert data.startswith(PNG_MAGIC)
        assert data != m.render_preview_sync(m.preview_spec("disconnect"))

    @pytest.mark.parametrize("value", [-3, 0, 1, 7.5])
    def test_progress_is_clamped(self, m, value):
        data = m.render_preview_sync(m.preview_spec("disconnect", progress=value, progress_label="x"))
        assert data.startswith(PNG_MAGIC)

    def test_long_texts_do_not_crash(self, m):
        long = "Texte extrêmement long " * 30
        spec = m.preview_spec(
            "report", title=long, subtitle=long,
            steps=(long, long, long), chips=(long, "court", long, "encore"),
        )
        assert m.render_preview_sync(spec).startswith(PNG_MAGIC)

    def test_unknown_key(self, m):
        assert m.preview_spec("n_existe_pas") is None

    def test_overrides_are_applied(self, m):
        spec = m.preview_spec("pause", chips=("Pause 1 / 2", "30 min max"))
        assert spec.chips == ("Pause 1 / 2", "30 min max")
        assert spec.key == "pause"

    @pytest.mark.parametrize("glyph", [
        "login", "logout", "pause", "play", "dots", "palette", "users", "history", "link", "unlink",
        "bell", "flag", "gamepad", "shield", "shield_check", "book", "hourglass", "check",
    ])
    def test_glyphs_draw_something(self, m, glyph):
        mask = m.ActionPreviewRenderer.glyph_mask(glyph, 96)
        assert mask.size == (96, 96)
        lit = sum(1 for v in pixels(mask) if v > 128)
        assert 40 < lit < 96 * 96 * 0.8, glyph

    def test_cache_returns_same_bytes(self, m):
        m.PREVIEW_CACHE.clear()
        spec = m.preview_spec("guide")
        first = m.render_preview_sync(spec)
        assert m.PREVIEW_CACHE.get(("hero", spec)) is first
        assert m.render_preview_sync(spec) is first

    def test_cache_is_lru_bounded(self, m):
        cache = m._PreviewCache(max_size=2)
        a, b, c = (m.preview_spec(k) for k in ("pause", "resume", "menu"))
        cache.put(a, b"a")
        cache.put(b, b"b")
        assert cache.get(a) == b"a"      # a devient le plus récent
        cache.put(c, b"c")               # b est évincé
        assert cache.get(b) is None
        assert cache.get(a) == b"a" and cache.get(c) == b"c"

    async def test_build_preview_file(self, m):
        v = await m.build_preview_file("roblox_unlink")
        assert isinstance(v, m.VisualAnswer)
        assert v.filename == "apercu_roblox_unlink.png" and v.steps == []
        files = m.preview_files(v)
        assert [f.filename for f in files] == ["apercu_roblox_unlink.png"]
        assert files[0].fp.read(8) == PNG_MAGIC
        gallery = v.hero_gallery()
        assert gallery.items[0].media.url == "attachment://apercu_roblox_unlink.png"
        assert gallery.items[0].description.startswith("Retirer mon compte Roblox")
        assert m.preview_files(None) == []
        assert await m.build_preview_file("inconnu") is None

    def test_preview_filename_is_sanitised(self, m):
        assert m.preview_filename("Pause") == "apercu_pause.png"
        assert m.preview_filename("../../etc") == "apercu_etc.png"
        assert m.preview_filename("!!!") == "apercu_action.png"

    def test_render_time_is_reasonable(self, m):
        spec = m.preview_spec("connect", subtitle=f"unique {time.time()}")
        start = time.perf_counter()
        m.render_preview_sync(spec)
        assert time.perf_counter() - start < 3.0


# ════════════════════════════════════════════════════════════════════
# Menu de la fiche
# ════════════════════════════════════════════════════════════════════

class TestMenu:
    def test_hint_text(self, m):
        assert "pause" in m.menu_hint_text(is_paused=True, pause_count=1, menu_open=True).lower()
        full = m.menu_hint_text(is_paused=False, pause_count=m.MAX_PAUSES_PER_SESSION, menu_open=True)
        assert "Plus de pause" in full
        one = m.menu_hint_text(is_paused=False, pause_count=m.MAX_PAUSES_PER_SESSION - 1, menu_open=True)
        assert "1 pause restante" in one
        assert "dans le menu" in m.menu_hint_text(is_paused=False, pause_count=0, menu_open=False)
        for args in [(True, 0, True), (False, 0, False), (True, 0, False)]:
            assert m.menu_hint_text(is_paused=args[0], pause_count=args[1], menu_open=args[2]).startswith("-#")

    async def test_closed_menu_has_single_button(self, m, cog):
        rows = m.build_menu_rows(cog, active=True, menu_open=False, is_paused=False, pause_count=0)
        assert len(rows) == 1 and len(rows[0].children) == 1
        assert rows[0].children[0].custom_id == m.CID_MENU

    async def test_open_menu_active_session(self, m, cog):
        rows = m.build_menu_rows(cog, active=True, menu_open=True, is_paused=False, pause_count=0)
        ids = [c.custom_id for r in rows for c in r.children]
        for cid in (m.CID_REPORT, m.CID_PAUSE, m.CID_CUSTOM, m.CID_MENU, m.CID_CONNECTED_LIST,
                    m.CID_HISTORY, m.CID_ROBLOX_MANAGE, m.CID_REMINDERS, m.CID_PLAYERS,
                    m.CID_GUIDE, m.CID_ADMIN):
            assert ids.count(cid) == 1, cid
        assert all(len(r.children) <= 5 for r in rows)

    async def test_open_menu_finished_session(self, m, cog):
        rows = m.build_menu_rows(cog, active=False, menu_open=True, is_paused=False, pause_count=0)
        ids = {c.custom_id for r in rows for c in r.children}
        assert m.CID_PAUSE not in ids and m.CID_CUSTOM not in ids and m.CID_REMINDERS not in ids
        assert m.CID_GUIDE in ids and m.CID_REPORT in ids

    async def test_every_menu_button_is_persistent(self, m, cog):
        """Chaque bouton du menu doit être routé après un redémarrage."""
        persistent = {c.custom_id for c in m.PersistentControlsView(cog).children}
        rows = m.build_menu_rows(cog, active=True, menu_open=True, is_paused=False, pause_count=0)
        for row in rows:
            for button in row.children:
                assert button.custom_id in persistent, button.custom_id

    async def test_apply_menu_rows_keeps_rows_inside_frame(self, m, cog):
        layout = connection_layout(m, cog, menu_open=False)
        # Ancien bug : des lignes laissées HORS du cadre, sous le pied de page.
        layout.add_item(ui.ActionRow(m.ReportButton(cog)))
        rows = m.build_menu_rows(cog, active=True, menu_open=True, is_paused=False, pause_count=1)
        hint = m.menu_hint_text(is_paused=False, pause_count=1, menu_open=True)
        m.apply_menu_rows(layout, rows, hint)

        assert not any(isinstance(c, ui.ActionRow) for c in layout.children)
        container = next(c for c in layout.children if isinstance(c, ui.Container))
        kids = list(container.children)
        row_positions = [i for i, c in enumerate(kids) if isinstance(c, ui.ActionRow)]
        assert len(row_positions) == 3
        assert row_positions == list(range(row_positions[0], row_positions[0] + 3))
        # Les boutons sont AVANT le pied de page…
        assert kids[-1].content.startswith(m.FOOTER_TEXT)
        assert row_positions[-1] < len(kids) - 1
        # … et l'aide juste au-dessus a été mise à jour.
        assert kids[row_positions[0] - 1].content == hint
        assert layout.total_children_count <= MAX_COMPONENTS

    async def test_apply_menu_rows_is_idempotent(self, m, cog):
        layout = connection_layout(m, cog, menu_open=True)
        before = layout.total_children_count
        for open_ in (False, True, False, True):
            rows = m.build_menu_rows(cog, active=True, menu_open=open_, is_paused=False, pause_count=0)
            m.apply_menu_rows(layout, rows, m.menu_hint_text(is_paused=False, pause_count=0, menu_open=open_))
        assert layout.total_children_count == before


# ════════════════════════════════════════════════════════════════════
# Limite Discord : 40 composants par message
# ════════════════════════════════════════════════════════════════════

class TestComponentLimits:
    @pytest.mark.parametrize("menu_open", [False, True])
    @pytest.mark.parametrize("active", [False, True])
    async def test_connection_layout(self, m, cog, menu_open, active):
        layout = connection_layout(m, cog, menu_open=menu_open, active=active)
        assert layout.total_children_count <= MAX_COMPONENTS

    async def test_customize_layout_with_preview(self, m, cog, guild_id):
        prefs = await self._default_prefs(m, cog, guild_id)
        preview = await m.build_preview_file("customize")
        layout = m.CustomizeLayout(cog, guild_id, 42, prefs, preview=preview)
        assert layout.total_children_count <= MAX_COMPONENTS
        assert len(galleries(layout)) >= 1

    async def test_customize_skips_preview_when_custom_banner(self, m, cog, guild_id):
        prefs = (await self._default_prefs(m, cog, guild_id))._replace(
            custom_banner_url="https://cdn.example/b.png", show_banner=True
        )
        assert await cog._customize_preview(prefs) is None
        plain = (await self._default_prefs(m, cog, guild_id))._replace(custom_banner_url=None)
        assert isinstance(await cog._customize_preview(plain), m.VisualAnswer)

    @staticmethod
    async def _default_prefs(m, cog, guild_id):
        # Valeurs par défaut sans base de données : on lit la valeur par défaut
        # de get_user_prefs quand la connexion est indisponible.
        defaults = getattr(m, "DEFAULT_USER_PREFS", None)
        if defaults is not None:
            return defaults
        fields = {f: None for f in m.UserPrefs._fields}
        for f in m.PREF_BOOL_COLUMNS:
            if f in fields:
                fields[f] = f not in ("compact_mode", "menu_open")
        return m.UserPrefs(**fields)

    async def test_action_confirm_layout(self, m):
        preview = await m.build_preview_file("pause")

        async def noop(_interaction):
            return None

        layout = m.ActionConfirmLayout(
            owner_id=1, preview=preview, title="Titre", text="Texte", color=m.COLOR_NORMAL,
            confirm_label="Confirmer", on_confirm=noop,
        )
        assert layout.total_children_count <= MAX_COMPONENTS
        assert galleries(layout)[0].items[0].media.url == "attachment://apercu_pause.png"
        buttons = [c for c in walk(layout) if isinstance(c, ui.Button)]
        assert [b.label for b in buttons] == ["Confirmer", "Annuler"]

    async def test_action_confirm_without_preview(self, m):
        async def noop(_interaction):
            return None

        layout = m.ActionConfirmLayout(
            owner_id=1, preview=None, title="T", text="X", color=m.COLOR_ERROR,
            confirm_label="OK", on_confirm=noop,
        )
        assert not galleries(layout)

    @pytest.mark.parametrize("current", ["guide", "connect", "pause", "report"])
    async def test_guide_panel(self, m, cog, current):
        preview = await m.build_preview_file(current)
        panel = m.GuidePanel(cog, current=current, preview=preview)
        assert panel.total_children_count <= MAX_COMPONENTS
        select = next(c for c in walk(panel) if isinstance(c, ui.Select))
        values = [o.value for o in select.options]
        assert len(values) == len(set(values)) <= 25
        assert {k for k, _l, _d in m.GUIDE_ENTRIES} <= set(values) | {"guide"}

    async def test_public_guide_never_changes(self, m, cog):
        panel = m.GuidePanel(cog, preview=None, public=True)
        assert panel.timeout is None or panel.timeout >= m.GUIDE_TIMEOUT_SECONDS - 1

    @pytest.mark.parametrize("enabled,interval", [(True, 15), (False, 120), (True, 240)])
    async def test_reminder_panel(self, m, cog, guild_id, enabled, interval):
        panel, preview = await m.ReminderPanel.create(cog, guild_id, 7, enabled, interval)
        assert isinstance(preview, m.VisualAnswer)
        assert panel.total_children_count <= MAX_COMPONENTS
        assert galleries(panel)
        assert any(isinstance(c, m.ReminderCloseButton) for c in walk(panel))

    async def test_admin_panel_home(self, m, cog, guild_id):
        panel = m.AdminPanel(cog, guild_id, next(iter(m.ADMIN_USER_IDS)))
        assert panel.total_children_count <= MAX_COMPONENTS

    @pytest.mark.parametrize("linked", [False, True])
    async def test_roblox_panel(self, m, cog, guild_id, linked):
        profile = (123, "Joueur_1", "Joueur") if linked else (None, None, None)
        preview = await m.build_preview_file("roblox")
        panel = m.RobloxManagePanel(cog, guild_id, 9, profile, preview=preview)
        assert panel.total_children_count <= MAX_COMPONENTS
        assert galleries(panel)
        has_delete = any(isinstance(c, m.RobloxDelButton) for c in walk(panel))
        assert has_delete == linked   # « Retirer » seulement s'il y a un compte

    async def test_notice_layout_with_preview(self, m):
        preview = await m.build_preview_file("disconnect", progress=0.5, progress_label="x")
        layout = m.NoticeLayout("Bonjour", title="Titre", color=m.COLOR_ERROR, preview=preview)
        assert galleries(layout)
        assert any("Bonjour" in t for t in texts(layout))


# ════════════════════════════════════════════════════════════════════
# Badge de statut sur l'avatar
# ════════════════════════════════════════════════════════════════════

class TestStatusBadge:
    @pytest.mark.parametrize("status", ["online", "idle", "dnd", "offline"])
    def test_badge_cutout_is_transparent(self, m, status):
        size = 256
        avatar = Image.new("RGBA", (size, size), (200, 30, 200, 255))
        out = m.ConnectionManagerWWTest._draw_status_badge(avatar, getattr(discord.Status, status))
        assert out.size == (size, size) and out.mode == "RGBA"

        badge_d = size * m.STATUS_BADGE_RATIO
        cx = cy = size - badge_d / 2 - size * 0.02
        # Anneau de découpe entre le badge et le reste de l'avatar : transparent.
        ring = int(cx + badge_d * 0.56)
        assert out.getpixel((ring, int(cy)))[3] < 40
        # Pas de gris opaque #313338 (ancienne découpe) n'importe où.
        assert (49, 51, 56, 255) not in set(pixels(out))
        # Le reste de l'avatar est intact.
        assert out.getpixel((10, 10)) == (200, 30, 200, 255)

    def test_badge_colors(self, m):
        avatar = Image.new("RGBA", (256, 256), (255, 255, 255, 255))
        out = m.ConnectionManagerWWTest._draw_status_badge(avatar, discord.Status.online)
        badge_d = 256 * m.STATUS_BADGE_RATIO
        c = int(256 - badge_d / 2 - 256 * 0.02)
        assert out.getpixel((c, c))[:3] == m.STATUS_COLOR_ONLINE[:3]

    def test_offline_ring_is_hollow(self, m):
        avatar = Image.new("RGBA", (256, 256), (255, 255, 255, 255))
        out = m.ConnectionManagerWWTest._draw_status_badge(avatar, discord.Status.offline)
        badge_d = 256 * m.STATUS_BADGE_RATIO
        c = int(256 - badge_d / 2 - 256 * 0.02)
        assert out.getpixel((c, c))[3] == 0   # centre de l'anneau : transparent


# ════════════════════════════════════════════════════════════════════
# Utilitaires
# ════════════════════════════════════════════════════════════════════

class TestHelpers:
    @pytest.mark.parametrize("raw,expected", [
        ("#FF5733", 0xFF5733), ("ff5733", 0xFF5733), ("#f53", 0xFF5533), ("0x00ff00", 0x00FF00),
        ("#000000", 0x010101), ("", None), (None, None), ("#GGGGGG", None), ("+12345", None),
        ("12_345", None), ("#12345", None),
    ])
    def test_parse_hex_color(self, m, raw, expected):
        assert m.parse_hex_color(raw) == expected

    @pytest.mark.parametrize("name,ok", [
        ("abc", True), ("Joueur_1", True), ("a" * 20, True), ("ab", False), ("a" * 21, False),
        ("avec espace", False), ("é_accent", False), ("", False), (None, False),
    ])
    def test_roblox_username(self, m, name, ok):
        assert m.is_plausible_roblox_username(name) is ok

    @pytest.mark.parametrize("seconds,expected", [
        (0, "0s"), (59, "59s"), (60, "1min"), (3661, "1h 1min 1s"), (90000, "1j 1h"), (None, None),
    ])
    def test_format_duration(self, m, seconds, expected):
        out = m.ConnectionManagerWWTest._format_duration(seconds)
        if expected is None:
            assert isinstance(out, str) and out
        else:
            assert out == expected

    def test_game_link_is_markdown(self, m):
        link = m._game_markdown_link()
        assert link.startswith("[") and "](" in link and link.endswith(")")

    def test_error_messages_exist(self, m):
        assert m.err("not_configured_guild")

    def test_navigation_emojis(self, m, cog, library_icons):
        """Ancien bug : « Précédent » affichait ✖ et « Suivant » ⋮."""
        panel = m.ConnectedListPanel(cog, 1, 2)
        row = panel.build_nav_row(page=1, max_pages=3)
        buttons = list(row.children)
        emojis = [str(b.emoji) if b.emoji else "" for b in buttons]
        assert emojis[0] != emojis[-1]
        assert str(m.E("prev")) == emojis[0]
        assert str(m.E("next")) == emojis[1]


# ════════════════════════════════════════════════════════════════════
# Base de données
# ════════════════════════════════════════════════════════════════════

class TestDatabase:
    async def test_schema(self, db_cog):
        names = {r["name"] for r in await db_cog._read("SELECT name FROM sqlite_master WHERE type='table'")}
        for table in ("connections", "session_history", "reminder_preferences", "ww_events", "ww_checkpoint"):
            assert table in names

    async def test_connect_then_disconnect(self, m, db_cog, guild_id):
        start = int(time.time()) - 3600
        status, _ = await db_cog._apply_event(fake_message(guild_id, 1001, 5, start), 5, "connect")
        assert status == "connexion"
        # Même message rejoué : ignoré.
        status, _ = await db_cog._apply_event(fake_message(guild_id, 1001, 5, start), 5, "connect")
        assert status == "relecture"
        status, _ = await db_cog._apply_event(fake_message(guild_id, 1002, 5, start + 5), 5, "connect")
        assert status == "deja_connecte"

        status, snap = await db_cog._apply_event(
            fake_message(guild_id, 1003, 5, start + 1800), 5, "disconnect"
        )
        assert status == "deconnexion"
        assert snap is not None
        rows = await db_cog._read("SELECT * FROM session_history WHERE guild_id=? AND user_id=?", (guild_id, 5))
        assert len(rows) == 1
        assert rows[0]["duration_effective_seconds"] == 1800
        assert rows[0]["end_reason"] == m.END_REASON_MANUAL

    async def test_disconnect_too_short(self, m, db_cog, guild_id):
        start = int(time.time()) - 100
        await db_cog._apply_event(fake_message(guild_id, 2001, 6, start), 6, "connect")
        status, snap = await db_cog._apply_event(fake_message(guild_id, 2002, 6, start + 60), 6, "disconnect")
        assert status == "trop_court"
        assert snap["remaining"] == m.MIN_SESSION_SECONDS - 60
        # La session reste active.
        rows = await db_cog._read("SELECT connected FROM connections WHERE guild_id=? AND user_id=?", (guild_id, 6))
        assert rows[0]["connected"] == 1

    async def test_disconnect_without_session(self, db_cog, guild_id):
        status, _ = await db_cog._apply_event(fake_message(guild_id, 3001, 7, int(time.time())), 7, "disconnect")
        assert status == "deconnexion_sans_session"

    async def test_auto_disconnect_after_max_duration(self, m, db_cog, guild_id):
        start = int(time.time()) - int(m.AUTO_DISCONNECT_HOURS * 3600) - 600
        await db_cog._apply_event(fake_message(guild_id, 4001, 8, start), 8, "connect")
        later = start + int(m.AUTO_DISCONNECT_HOURS * 3600) + 300
        status, _ = await db_cog._apply_event(fake_message(guild_id, 4002, 8, later), 8, "connect")
        assert status == "connexion"   # l'ancienne session a été clôturée automatiquement
        rows = await db_cog._read("SELECT end_reason FROM session_history WHERE user_id=?", (8,))
        assert [r["end_reason"] for r in rows] == [m.END_REASON_AUTO]

    async def _start_paused_session(self, m, db_cog, guild_id, uid, *, connected_ago, paused_ago):
        now = int(time.time())
        await db_cog._apply_event(fake_message(guild_id, 5000 + uid, uid, now - connected_ago), uid, "connect")
        await db_cog._write(
            "UPDATE connections SET paused=1, paused_at=?, pause_count=1 WHERE guild_id=? AND user_id=?",
            (now - paused_ago, guild_id, uid),
        )

    async def test_connected_list_caps_running_pause(self, m, db_cog, guild_id):
        """Ancien bug : une pause oubliée était décomptée au-delà de 30 min."""
        await self._start_paused_session(m, db_cog, guild_id, 11, connected_ago=3 * 3600, paused_ago=2 * 3600)
        view = await db_cog.build_connected_list_view(guild_id, 11)
        joined = "\n".join(texts(view))
        expected = db_cog._format_duration(3 * 3600 - m.MAX_PAUSE_DURATION_SECONDS)
        assert f"**{expected}**" in joined
        assert "en pause" in joined
        assert "**1** en pause" in joined
        assert view.total_children_count <= MAX_COMPONENTS

    async def test_connected_list_pagination(self, m, db_cog, guild_id):
        now = int(time.time())
        n = m.PAGE_SIZE_CONNECTED_LIST + 3
        for uid in range(100, 100 + n):
            await db_cog._apply_event(fake_message(guild_id, 6000 + uid, uid, now - 1000), uid, "connect")
        first = await db_cog.build_connected_list_view(guild_id, 100, page=0)
        assert any(f"**{n}** en cours" in t for t in texts(first))
        last = await db_cog.build_connected_list_view(guild_id, 100, page=99)   # bornée
        assert any("page 2/2" in t for t in texts(last))
        for view in (first, last):
            assert view.total_children_count <= MAX_COMPONENTS

    async def test_connected_list_empty(self, m, db_cog, guild_id):
        view = await db_cog.build_connected_list_view(guild_id, 1)
        assert isinstance(view, m.NoticeLayout)

    async def test_lists_do_not_take_write_lock(self, db_cog, guild_id):
        """Ouvrir les listes ne doit plus bloquer les écritures (et inversement)."""
        async with db_cog._db_write_lock:
            await db_cog.build_connected_list_view(guild_id, 1)
            await db_cog.build_history_view(guild_id, 1)

    async def test_history(self, m, db_cog, guild_id):
        start = int(time.time()) - 7200
        await db_cog._apply_event(fake_message(guild_id, 7001, 12, start), 12, "connect")
        await db_cog._apply_event(fake_message(guild_id, 7002, 12, start + 3600), 12, "disconnect")
        view = await db_cog.build_history_view(guild_id, 12)
        joined = "\n".join(texts(view))
        assert "**1h**" in joined and "record" in joined
        assert "Déconnexion manuelle" in joined
        empty = await db_cog.build_history_view(guild_id, 999)
        assert isinstance(empty, m.NoticeLayout)

    async def test_user_prefs_roundtrip(self, m, db_cog, guild_id):
        prefs = await db_cog.get_user_prefs(guild_id, 20)
        assert isinstance(prefs, m.UserPrefs)
        # Les réglages sont stockés sur la ligne de session : sans session, rien n'est écrit.
        assert await db_cog.set_user_prefs(guild_id, 20, {"show_banner": False}) is False
        await db_cog._apply_event(fake_message(guild_id, 8020, 20, int(time.time()) - 60), 20, "connect")
        assert await db_cog.set_user_prefs(
            guild_id, 20,
            {"show_banner": False, "custom_color": 0x123456, "card_style": "inconnu",
             "custom_banner_url": "http://pas-https.example/x.png"},
        )
        prefs = await db_cog.get_user_prefs(guild_id, 20)
        assert not prefs.show_banner
        assert prefs.custom_color == 0x123456
        assert prefs.card_style == "classic"        # valeur hors liste ignorée
        assert prefs.custom_banner_url is None      # http:// refusé

    async def test_user_prefs_rejects_unknown_columns(self, db_cog, guild_id):
        """Liste blanche : une colonne inconnue n'atteint jamais la requête SQL."""
        await db_cog.set_user_prefs(guild_id, 21, {"user_id; DROP TABLE connections": 1})
        rows = await db_cog._read("SELECT COUNT(*) AS n FROM connections")
        assert rows[0]["n"] >= 0

    async def test_reminder_defaults(self, m, db_cog, guild_id):
        enabled, interval = await db_cog.get_reminder_preferences(guild_id, 30)
        assert isinstance(enabled, bool)
        assert interval in m.REMINDER_MINUTES


# ════════════════════════════════════════════════════════════════════
# Intégration légère du cog
# ════════════════════════════════════════════════════════════════════

class TestCogWiring:
    def test_guide_command_registered(self, m):
        cmds = {c.name: c for c in m.ConnectionManagerWWTest.__cog_commands__}
        assert "tguide" in cmds
        assert "taide" in cmds["tguide"].aliases

    def test_command_names_unique(self, m):
        names = []
        for c in m.ConnectionManagerWWTest.__cog_commands__:
            names += [c.name, *c.aliases]
        assert len(names) == len(set(names))

    async def test_persistent_view_custom_ids_unique(self, m, cog):
        ids = [c.custom_id for c in m.PersistentControlsView(cog).children]
        assert len(ids) == len(set(ids))
        assert m.CID_GUIDE in ids

    async def test_prewarm_fills_cache(self, m, cog):
        m.PREVIEW_CACHE.clear()
        await cog._prewarm_previews()
        for key in ("guide", "report", "pause", "roblox_unlink"):
            spec = m.preview_spec(key)
            assert m.PREVIEW_CACHE.get(("hero", spec)) is not None, key
            assert m.PREVIEW_CACHE.get(("step", spec, 2)) is not None, key
        # Les rappels (pastilles dynamiques) sont déjà prêts : ouvrir le panneau ne rend rien.
        before = len(m.PREVIEW_CACHE)
        for enabled in (True, False):
            for minutes in m.REMINDER_MINUTES:
                await m.ReminderPanel.create(cog, 1, 2, enabled, minutes)
        assert len(m.PREVIEW_CACHE) == before

    def test_old_duplicate_roblox_flow_removed(self, m):
        assert not hasattr(m, "RobloxVerificationStartButton")

    def test_roblox_modal_length_matches_roblox_rules(self, m, cog):
        modal = m.RobloxManageModal(cog, 1, 2) if m.RobloxManageModal.__init__.__code__.co_argcount <= 4 else None
        if modal is None:
            pytest.skip("signature différente")
        field = modal.roblox_username_input
        assert isinstance(field, ui.TextInput)
        assert field.max_length == 20
