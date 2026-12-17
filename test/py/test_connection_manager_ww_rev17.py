"""Tests de la révision 17 du cog ConnectionManagerWWTest.

Couvre :
  • icônes personnalisées sur TOUS les boutons et menus (jamais d'emoji
    Unicode), y compris avant la synchronisation et sans bibliothèque ;
  • icônes dessinées par le bot (PNG, noms valides, import idempotent) ;
  • icônes de texte : une seule par ligne, pas de doublon, pas sur « -# » ;
  • formulaires Components V2 (Label, choix unique, envoi de fichiers) et
    leur repli sur les anciennes versions de discord.py ;
  • signalement avec catégorie et captures ;
  • liste des connectés avec avatars, historique avec résumé ;
  • relecture des textes : plus de tournures « assistant ».
"""
import ast
import hashlib
import io
import re
import time
from types import SimpleNamespace

import discord
import pytest
from conftest import COG_PATH, fake_message
from discord import ui
from PIL import Image
from test_connection_manager_ww_flows import FakeInteraction, text_of

MAX_COMPONENTS = 40
EMOJI_NAME_RE = re.compile(r"^[A-Za-z0-9_]{2,32}$")


def walk(item):
    for child in getattr(item, "children", []):
        yield child
        yield from walk(child)
    acc = getattr(item, "accessory", None)
    if acc is not None:
        yield acc


def component_emojis(view):
    """(où, emoji) pour chaque bouton, accessoire et option de menu de la vue."""
    found = []
    for c in walk(view):
        if isinstance(c, ui.Button):
            found.append((f"bouton {c.label!r}", c.emoji))
        elif isinstance(c, ui.Select):
            for o in c.options:
                found.append((f"option {o.label!r}", o.emoji))
    return found


def is_custom(emoji):
    return isinstance(emoji, discord.PartialEmoji) and emoji.id is not None


def connection_layout(m, cog, **kw):
    base = dict(banner_url="https://cdn.example/b.png", avatar_attachment_url="attachment://a.png",
                title_line="## Connexion de Testeur", body_markdown="Corps", accent_color=m.COLOR_NORMAL,
                show_pause_button=True, is_paused=False, pause_count=0, menu_open=False)
    base.update(kw)
    return m.ConnectionLayout(cog, **base)


def players(n):
    return [{"name": f"Joueur{i}", "username": f"joueur{i}", "since_min": i, "avatar": f"https://cdn.example/{i}.png",
             "roblox_id": 1000 + i} for i in range(n)]


def every_view(m, cog):
    """Tous les panneaux construits sans réseau ni base de données."""
    views = {
        "fiche (menu fermé)": connection_layout(m, cog),
        "fiche (menu ouvert)": connection_layout(m, cog, menu_open=True),
        "fiche (en pause)": connection_layout(m, cog, is_paused=True, pause_count=1, menu_open=True),
        "fiche (limite)": connection_layout(m, cog, pause_count=m.MAX_PAUSES_PER_SESSION, menu_open=True),
        "rappels (on)": m.ReminderPanel(cog, 1, 2, True, 60),
        "rappels (off)": m.ReminderPanel(cog, 1, 2, False, 30),
        "roblox (aucun)": m.RobloxManagePanel(cog, 1, 2, (None, None, None)),
        "roblox (lié)": m.RobloxManagePanel(cog, 1, 2, (123, "Builderman", "Builder")),
        "vérification": m.RobloxVerificationPrompt(cog, 1, 2, "ABC123", int(time.time()) + 600),
        "personnalisation": m.CustomizeLayout(cog, 1, 2, m.UserPrefs()),
        "guide": m.GuidePanel(cog, current="pause"),
        "guide public": m.GuidePanel(cog, current="guide", public=True),
        "confirmation": m.ActionConfirmLayout(owner_id=1, preview=None, title="T", text="X", color=1,
                                              confirm_label="OK", confirm_emoji=m.E("confirm"),
                                              on_confirm=None),
        "joueurs": m.PlayersPanel(cog, 1, players(6), 12, ["A"], ["B"]),
        "joueurs (vide)": m.PlayersPanel(cog, 1, [], None, [], []),
        "persistant": m.PersistentControlsView(cog),
        "admin": m.AdminPanel(cog, 1, 2),
    }
    for section in ("sessions", "config", "monitor"):
        panel = m.AdminPanel(cog, 1, 2)
        panel.section = section
        panel.rebuild(sessions=[{"name": "Alice", "user_id": 11, "paused": False},
                                {"name": "Bob", "user_id": 12, "paused": True}])
        views[f"admin {section}"] = panel
    return views


# ════════════════════════════════════════════════════════════════════
# Emojis des boutons
# ════════════════════════════════════════════════════════════════════

class TestButtonEmojis:
    def test_every_button_key_has_a_drawn_fallback(self, m):
        for key, raw in m.EMOJIS.items():
            name = m._EMOJI_TAG_RE.fullmatch(raw).group(2)
            assert m.glyph_for_icon(name), key

    def test_every_icon_in_the_file_has_a_drawn_fallback(self, m):
        source = COG_PATH.read_text(encoding="utf-8")
        names = set(re.findall(r'"([A-Z][A-Za-z]+Icon(?:-[a-z]+)?)"', source))
        names |= {icon for _, icon in m._CONTEXT_RULES}
        missing = sorted(n for n in names if m.glyph_for_icon(n) is None)
        assert not missing

    def test_unicode_fallback_is_off(self, m):
        assert m.ALLOW_UNICODE_BUTTON_EMOJIS is False

    @pytest.mark.parametrize("scenario", ["library_icons", "generated_icons", "no_icons"])
    def test_E_never_returns_unicode(self, m, scenario, request):
        request.getfixturevalue(scenario)
        for key in m.EMOJIS:
            emoji = m.E(key)
            assert emoji is None or is_custom(emoji), (key, emoji)
            if scenario != "no_icons":
                assert is_custom(emoji), key

    def test_library_icon_wins_over_drawn_icon(self, m, library_icons):
        library_icons[m.generated_icon_name("refresh")] = "<:vlm_refresh:1600000000000000000>"
        assert m.E("refresh").name.startswith("RefreshIcon")

    def test_drawn_icon_used_when_library_lacks_it(self, m, generated_icons):
        assert m.E("refresh").name == "vlm_refresh"
        assert m.E("prev").name == "vlm_chevron_left"
        assert m.E("confirm").name in ("vlm_check", "CheckmarkLargeBoldIcon3x")

    def test_known_icons_work_before_sync(self, m, monkeypatch):
        """Avant la synchronisation, les emojis écrits en dur dans le fichier servent déjà."""
        saved = dict(m.APP_EMOJI_MAP)
        m.APP_EMOJI_MAP.clear()
        try:
            emoji = m.E("confirm")
            assert is_custom(emoji) and emoji.id == 1539102681895932006
        finally:
            m.APP_EMOJI_MAP.update(saved)

    def test_parse_emoji_turns_unicode_into_custom(self, m, library_icons):
        assert is_custom(m.parse_emoji("▶️"))
        assert is_custom(m.parse_emoji("📝"))
        assert m.parse_emoji("<:Abc:123456789012345678>").id == 123456789012345678

    def test_parse_emoji_drops_unicode_without_icon(self, m, no_icons):
        assert m.parse_emoji("▶️") is None
        assert m.parse_emoji("🦄") is None
        assert m.parse_emoji("") is None and m.parse_emoji(None) is None
        assert m.parse_emoji("<:Missing:000000000000000000>") is None

    @pytest.mark.parametrize("scenario", ["library_icons", "generated_icons"])
    def test_every_component_of_every_panel_is_custom(self, m, cog, scenario, request):
        request.getfixturevalue(scenario)
        problems = []
        for name, view in every_view(m, cog).items():
            for where, emoji in component_emojis(view):
                if emoji is None and where.startswith("option") and name.startswith("admin"):
                    continue   # options de menus admin sans icône (sélecteurs de salons/rôles)
                if not is_custom(emoji):
                    problems.append(f"{name} · {where} · {emoji!r}")
        assert not problems, "\n".join(problems)

    def test_no_unicode_anywhere_even_without_icons(self, m, cog, no_icons):
        """Pire cas (aucun emoji d'application) : pas d'Unicode, et chaque bouton reste lisible."""
        for name, view in every_view(m, cog).items():
            for where, emoji in component_emojis(view):
                assert emoji is None or is_custom(emoji), f"{name} · {where}"
            for c in walk(view):
                if isinstance(c, ui.Button):
                    assert c.label or c.emoji, f"{name} : bouton vide"

    def test_icon_only_buttons_get_a_text_label_without_icons(self, m, cog, no_icons):
        panel = m.PlayersPanel(cog, 1, players(9), None, [], [])
        labels = [c.label for c in walk(panel) if isinstance(c, ui.Button)]
        assert "‹" in labels and "›" in labels

    def test_select_options_have_icons(self, m, cog, library_icons):
        layout = m.CustomizeLayout(cog, 1, 2, m.UserPrefs())
        selects = [c for c in walk(layout) if isinstance(c, ui.Select)]
        assert selects
        for s in selects:
            assert all(is_custom(o.emoji) for o in s.options), s.placeholder
        guide = m.GuidePanel(cog, current="pause")
        options = next(c for c in walk(guide) if isinstance(c, ui.Select)).options
        assert len({o.emoji.id for o in options}) >= 10   # une icône propre à chaque action

    def test_layouts_serialize(self, m, cog, generated_icons):
        """Le JSON envoyé à Discord se construit sans erreur pour chaque panneau."""
        for name, view in every_view(m, cog).items():
            payload = view.to_components()
            assert payload, name
            dumped = repr(payload)
            assert "000000000000000000" not in dumped, name   # aucune icône non résolue


class TestLowerIndex:
    def test_index_follows_changes(self, m):
        saved = dict(m.APP_EMOJI_MAP)
        try:
            m.APP_EMOJI_MAP.clear()
            m.APP_EMOJI_MAP["Fancy3x"] = "<:Fancy3x:111111111111111111>"
            assert m._find_app_emoji("fancy") == "<:Fancy3x:111111111111111111>"
            m.APP_EMOJI_MAP["Fancy3x"] = "<:Fancy3x:222222222222222222>"   # même taille, autre valeur
            assert m._find_app_emoji("FANCY") == "<:Fancy3x:222222222222222222>"
            m.APP_EMOJI_MAP.pop("Fancy3x")
            assert m._find_app_emoji("Fancy", generated=False) is None
        finally:
            m.APP_EMOJI_MAP.clear()
            m.APP_EMOJI_MAP.update(saved)


# ════════════════════════════════════════════════════════════════════
# Icônes dessinées par le bot
# ════════════════════════════════════════════════════════════════════

class TestDrawnIcons:
    GLYPHS = None

    @pytest.fixture(autouse=True)
    def _glyphs(self, m):
        type(self).GLYPHS = sorted(set(m.ICON_GLYPHS.values()))

    def test_names_are_valid_discord_emoji_names(self, m):
        for glyph in self.GLYPHS:
            assert EMOJI_NAME_RE.match(m.generated_icon_name(glyph)), glyph

    def test_png_format(self, m):
        for glyph in self.GLYPHS:
            data = m.render_emoji_icon_sync(glyph)
            assert data[:8] == b"\x89PNG\r\n\x1a\n"
            assert len(data) < 256 * 1024   # limite Discord des emojis
            img = Image.open(io.BytesIO(data))
            assert img.size == (128, 128) and img.mode == "RGBA"
            alpha = img.getchannel("A")
            assert alpha.getbbox() is not None, glyph            # quelque chose est dessiné
            for corner in ((0, 0), (127, 0), (0, 127), (127, 127)):
                assert alpha.getpixel(corner) == 0, glyph        # fond transparent

    def test_glyphs_look_different(self, m):
        digests = {}
        for glyph in self.GLYPHS:
            digests.setdefault(hashlib.sha1(m.render_emoji_icon_sync(glyph)).hexdigest(), []).append(glyph)
        duplicates = [g for g in digests.values() if len(g) > 1]
        assert not duplicates

    def test_glyph_fills_a_reasonable_area(self, m):
        for glyph in self.GLYPHS:
            img = Image.open(io.BytesIO(m.render_emoji_icon_sync(glyph)))
            x0, y0, x1, y1 = img.getchannel("A").getbbox()
            w, h = x1 - x0, y1 - y0
            assert max(w, h) >= 60 and min(w, h) >= 14, glyph    # lisible à 22 px

    def test_icon_base_strips_suffixes(self, m):
        assert m._icon_base("RefreshIcon3x") == "RefreshIcon"
        assert m._icon_base("CircleXIcon-secondary") == "CircleXIcon"
        assert m.glyph_for_icon("CircleMinusIcon-primary") == "minus_circle"
        assert m.glyph_for_icon("NopeIcon") is None

    async def test_sync_draws_missing_icons_once(self, m, cog, monkeypatch):
        created = []

        async def fake_create(*, name, image):
            assert EMOJI_NAME_RE.match(name)
            assert image[:4] == b"\x89PNG"
            created.append(name)
            return f"<:{name}:{1700000000000000000 + len(created)}>"

        async def no_sleep(_s):
            return None

        monkeypatch.setattr(cog.bot, "create_application_emoji", fake_create, raising=False)
        monkeypatch.setattr(m.asyncio, "sleep", no_sleep)
        monkeypatch.setattr(m, "KNOWN_ICON_TAGS", {})
        saved = dict(m.APP_EMOJI_MAP)
        m.APP_EMOJI_MAP.clear()
        try:
            source = COG_PATH.read_text(encoding="utf-8")
            await cog._sync_generated_icons(source)
            assert created and len(created) == len(set(created))
            assert all(name.startswith(m.GENERATED_ICON_PREFIX) for name in created)
            first = len(created)
            await cog._sync_generated_icons(source)   # idempotent
            assert len(created) == first
            for key in m.EMOJIS:
                assert is_custom(m.E(key)), key
        finally:
            m.APP_EMOJI_MAP.clear()
            m.APP_EMOJI_MAP.update(saved)

    async def test_sync_does_nothing_with_full_library(self, m, cog, library_icons, monkeypatch):
        calls = []

        async def fake_create(**kw):
            calls.append(kw)

        monkeypatch.setattr(cog.bot, "create_application_emoji", fake_create, raising=False)
        await cog._sync_generated_icons(COG_PATH.read_text(encoding="utf-8"))
        assert calls == []

    async def test_sync_survives_api_errors(self, m, cog, monkeypatch):
        async def failing(**_kw):
            raise discord.HTTPException(SimpleNamespace(status=400, reason="Bad"), "nope")

        async def no_sleep(_s):
            return None

        monkeypatch.setattr(cog.bot, "create_application_emoji", failing, raising=False)
        monkeypatch.setattr(m.asyncio, "sleep", no_sleep)
        monkeypatch.setattr(m, "KNOWN_ICON_TAGS", {})
        saved = dict(m.APP_EMOJI_MAP)
        m.APP_EMOJI_MAP.clear()
        try:
            await cog._sync_generated_icons(COG_PATH.read_text(encoding="utf-8"))   # ne lève pas
            assert not any(k.startswith(m.GENERATED_ICON_PREFIX) for k in m.APP_EMOJI_MAP)
        finally:
            m.APP_EMOJI_MAP.clear()
            m.APP_EMOJI_MAP.update(saved)


# ════════════════════════════════════════════════════════════════════
# Icônes de texte
# ════════════════════════════════════════════════════════════════════

TAG = re.compile(r"<a?:\w+:\d+>")


class TestTextIcons:
    def test_variation_selector_emoji_not_doubled(self, m, library_icons):
        """Ancien bug : « ⏸️ » n'était pas reconnu, la ligne recevait deux icônes pause."""
        out = m.full_emojify("## ⏸️ Session en pause")
        assert len(TAG.findall(out)) == 1
        out = m.full_emojify("## 🛠️ Administration")
        assert len(TAG.findall(out)) == 1

    def test_small_lines_stay_clean(self, m, library_icons):
        assert TAG.findall(m.full_emojify("-# Visible par toi seul")) == []

    def test_lists_stay_clean(self, m, library_icons):
        out = m.full_emojify("1. Colle ce code dans ta description Roblox\n• **Sessions** : qui est connecté")
        assert TAG.findall(out) == []

    def test_paragraph_under_illustrated_heading(self, m, library_icons):
        out = m.full_emojify("## Rappels privés\nPendant ta session, un rappel arrive en MP.")
        lines = out.split("\n")
        assert TAG.search(lines[0]) and not TAG.search(lines[1])

    def test_bold_label_with_icon_is_not_redecorated(self, m, library_icons):
        out = m.full_emojify("**<:MedalIcon2x:1539102849882128384> Badges Discord**")
        assert len(TAG.findall(out)) == 1

    def test_unknown_subject_gets_no_icon(self, m, library_icons):
        assert TAG.findall(m.full_emojify("Bonne journée à tous")) == []

    def test_no_double_icon_in_any_panel(self, m, cog, library_icons):
        double = re.compile(r"^(?:#{1,3} |-# )?(?:<a?:\w+:\d+>\s*){2,}", re.M)
        for name, view in every_view(m, cog).items():
            for c in walk(view):
                if isinstance(c, ui.TextDisplay):
                    assert not double.search(c.content), f"{name} : {c.content[:80]!r}"

    def test_drawn_icons_reach_text_too(self, m, generated_icons):
        out = m.emojify("✅ C’est fait")
        assert "vlm_check_circle" in out


# ════════════════════════════════════════════════════════════════════
# Formulaires Components V2
# ════════════════════════════════════════════════════════════════════

def labels(modal):
    return [c for c in modal.children if isinstance(c, ui.Label)]


class TestModals:
    def test_text_field_with_label(self, m):
        item, field = m.text_field("T" * 60, description="D" * 150, placeholder="x", max_length=10)
        assert isinstance(item, ui.Label) and item.component is field
        assert len(item.text) <= 45 and len(item.description) <= 100
        assert isinstance(field, ui.TextInput) and field.max_length == 10

    def test_text_field_fallback(self, m, monkeypatch):
        monkeypatch.setattr(m, "HAS_MODAL_LABEL", False)
        item, field = m.text_field("Titre", description="Aide", max_length=10)
        assert item is field and field.label == "Titre" and field.placeholder == "Aide"

    def test_report_modal_v2(self, m, cog):
        modal = m.ReportProblemModal(cog)
        kinds = [type(lbl.component).__name__ for lbl in labels(modal)]
        assert kinds == ["RadioGroup", "TextInput", "FileUpload"]
        radio = modal.category_input
        assert [o.value for o in radio.options] == [v for v, _, _ in m.REPORT_CATEGORIES]
        assert modal.files_input.max_values == m.REPORT_MAX_FILES
        assert modal.files_input.required is False
        payload = modal.to_components()
        assert len(payload) == 3

    def test_report_modal_values(self, m, cog):
        modal = m.ReportProblemModal(cog)
        assert modal.category is None and modal.attachments == []
        modal.category_input._value = "bug"
        modal.files_input._values = [object()] * 5
        assert modal.category == "bug"
        assert len(modal.attachments) == m.REPORT_MAX_FILES
        modal.category_input._value = "inconnu"
        assert modal.category is None

    def test_report_modal_old_discord_py(self, m, cog, monkeypatch):
        for flag in ("HAS_MODAL_LABEL", "HAS_MODAL_RADIO", "HAS_MODAL_UPLOAD"):
            monkeypatch.setattr(m, flag, False)
        modal = m.ReportProblemModal(cog)
        assert [type(c).__name__ for c in modal.children] == ["TextInput"]
        assert modal.description_input.label
        assert modal.category is None and modal.attachments == []

    @pytest.mark.parametrize("factory, attr, max_len", [
        (lambda m, cog: m.RobloxManageModal(cog, 1, 2), "roblox_username_input", 20),
        (lambda m, cog: m.HexColorModal(cog, 1, 2), "hex_input", 8),
        (lambda m, cog: m.CustomBannerModal(cog, 1, 2), "url_input", 500),
    ])
    def test_single_field_modals_have_help(self, m, cog, factory, attr, max_len):
        modal = factory(m, cog)
        (lbl,) = labels(modal)
        assert lbl.component is getattr(modal, attr)
        assert lbl.description and len(lbl.description) <= 100
        assert getattr(modal, attr).max_length == max_len
        modal.to_components()

    def test_admin_modal_descriptions(self, m):
        async def handler(_i, _v):
            return None
        modal = m.AdminInputModal("Limites", [
            ("A", "1", "1", True, "Aide A"),
            ("B", "2", "", False),
        ], handler)
        lbls = labels(modal)
        assert [lb.description for lb in lbls] == ["Aide A", None]
        assert len(modal._inputs) == 2

    async def test_report_preview_mentions_capture(self, m, cog, guild_id):
        inter = FakeInteraction(5, guild_id=guild_id)
        await cog.handle_report_preview(inter)
        assert "capture" in text_of(inter.last_view())


# ════════════════════════════════════════════════════════════════════
# Signalement : catégorie et pièces jointes
# ════════════════════════════════════════════════════════════════════

class FakeAttachment:
    def __init__(self, filename, size=1000, content_type="image/png", fail=False):
        self.filename, self.size, self.content_type, self.fail = filename, size, content_type, fail

    async def to_file(self, *, filename=None, **_kw):
        if self.fail:
            raise discord.HTTPException(SimpleNamespace(status=404, reason="Gone"), "gone")
        return discord.File(io.BytesIO(b"data"), filename=filename or self.filename)


class FakeOwner:
    def __init__(self):
        self.sent = []

    async def send(self, **kw):
        self.sent.append(kw)


class TestReportFiles:
    async def test_collect_sorts_and_limits(self, m):
        atts = [FakeAttachment("shot.PNG"), FakeAttachment("log.txt", content_type="text/plain"),
                FakeAttachment("huge.png", size=m.REPORT_MAX_FILE_BYTES + 1), FakeAttachment("x.png")]
        files, images, others, missing = await m.ConnectionManagerWWTest._collect_report_files(atts)
        assert [f.filename for f in files] == ["piece_1.png", "piece_2.txt"]
        assert images == ["piece_1.png"] and others == ["piece_2.txt"]
        assert missing == 1   # trop lourd ; le 4e est au-delà de la limite de 3

    async def test_collect_handles_broken_download(self, m):
        files, images, others, missing = await m.ConnectionManagerWWTest._collect_report_files(
            [FakeAttachment("a.png", fail=True), FakeAttachment("noext", content_type="application/octet-stream")])
        assert missing == 1 and files[0].filename == "piece_2.bin" and others == ["piece_2.bin"]

    async def test_owner_receives_category_and_gallery(self, m, cog, guild_id, monkeypatch):
        owner = FakeOwner()
        monkeypatch.setattr(cog.bot, "get_user", lambda _uid: owner)
        inter = FakeInteraction(77, guild_id=guild_id)
        ok, wait = await cog.send_report_to_owner(
            inter, "Le chrono a continué", category="time",
            attachments=[FakeAttachment("a.png"), FakeAttachment("b.log", content_type="text/plain")])
        assert ok and wait is None
        (kw,) = owner.sent
        assert [f.filename for f in kw["files"]] == ["piece_1.png", "piece_2.log"]
        view = kw["view"]
        assert "Mon temps de session" in text_of(view)
        gallery = next(c for c in walk(view) if isinstance(c, ui.MediaGallery))
        assert gallery.items[0].media.url == "attachment://piece_1.png"
        assert any(isinstance(c, ui.File) for c in walk(view))
        assert view.total_children_count <= MAX_COMPONENTS
        # Cooldown : un second envoi immédiat est refusé.
        ok2, wait2 = await cog.send_report_to_owner(inter, "encore")
        assert not ok2 and wait2 > 0

    async def test_modal_submit_confirms_files(self, m, cog, guild_id, monkeypatch):
        owner = FakeOwner()
        monkeypatch.setattr(cog.bot, "get_user", lambda _uid: owner)
        modal = m.ReportProblemModal(cog)
        modal.description_input._value = "Ça bug"
        modal.category_input._value = "bug"
        modal.files_input._values = [FakeAttachment("a.png")]
        inter = FakeInteraction(78, guild_id=guild_id)
        await modal.on_submit(inter)
        assert "1 fichier joint" in text_of(inter.last_view())
        assert owner.sent and "Un bouton ou une commande" in text_of(owner.sent[0]["view"])


# ════════════════════════════════════════════════════════════════════
# Listes : avatars et résumé
# ════════════════════════════════════════════════════════════════════

class FakeAsset:
    def __init__(self, url):
        self.url = url

    def replace(self, **kw):
        return FakeAsset(f"{self.url}?size={kw.get('size')}")


class TestLists:
    def test_avatar_thumb_url(self, m):
        user = SimpleNamespace(display_avatar=FakeAsset("https://cdn.example/a.png"))
        assert m._avatar_thumb_url(user) == "https://cdn.example/a.png?size=64"
        assert m._avatar_thumb_url(None) is None
        assert m._avatar_thumb_url(SimpleNamespace()) is None

        class Broken:
            url = "https://cdn.example/b.png"

            def replace(self, **_kw):
                raise ValueError

        assert m._avatar_thumb_url(SimpleNamespace(display_avatar=Broken())) == "https://cdn.example/b.png"

    async def test_connected_list_full_page_with_avatars(self, m, db_cog, guild_id, monkeypatch):
        now = int(time.time())
        n = m.PAGE_SIZE_CONNECTED_LIST
        for uid in range(200, 200 + n):
            await db_cog._apply_event(fake_message(guild_id, 8000 + uid, uid, now - 900), uid, "connect")
        await db_cog._write("UPDATE connections SET paused=1, paused_at=? WHERE guild_id=? AND user_id=200",
                            (now - 60, guild_id))
        monkeypatch.setattr(db_cog.bot, "get_user", lambda uid: SimpleNamespace(
            display_name=f"Membre {uid}", display_avatar=FakeAsset(f"https://cdn.example/{uid}.png")))
        view = await db_cog.build_connected_list_view(guild_id, 200)
        sections = [c for c in walk(view) if isinstance(c, ui.Section)]
        assert len(sections) == n
        assert all(isinstance(s.accessory, ui.Thumbnail) for s in sections)
        assert view.total_children_count <= MAX_COMPONENTS
        joined = text_of(view)
        assert f"**{n - 1}** en cours · **1** en pause" in joined
        assert "Membre 201" in joined

    async def test_history_summary(self, m, db_cog, guild_id):
        start = int(time.time()) - 20000
        await db_cog._apply_event(fake_message(guild_id, 9001, 31, start), 31, "connect")
        await db_cog._apply_event(fake_message(guild_id, 9002, 31, start + 3600), 31, "disconnect")
        await db_cog._apply_event(fake_message(guild_id, 9003, 31, start + 7200), 31, "connect")
        await db_cog._apply_event(fake_message(guild_id, 9004, 31, start + 7200 + 1800), 31, "disconnect")
        view = await db_cog.build_history_view(guild_id, 31)
        joined = text_of(view)
        assert "**2** sessions" in joined
        assert "**1h 30min** au total" in joined and "record : **1h**" in joined
        assert "page" not in joined   # une seule page : pas de « page 1/1 »


# ════════════════════════════════════════════════════════════════════
# Relecture des textes
# ════════════════════════════════════════════════════════════════════

def user_strings():
    """Chaînes visibles par les membres (hors docstrings, logs, SQL, exceptions)."""
    tree = ast.parse(COG_PATH.read_text(encoding="utf-8"))
    parents = {ch: node for node in ast.walk(tree) for ch in ast.iter_child_nodes(node)}

    def is_doc(node):
        p = parents.get(node)
        if isinstance(p, ast.Expr):
            gp = parents.get(p)
            body = getattr(gp, "body", None)
            return bool(body) and body[0] is p
        return False

    def in_log(node):
        n = node
        while n in parents:
            n = parents[n]
            if isinstance(n, ast.Call):
                f = n.func
                if isinstance(f, ast.Attribute) and f.attr in (
                        "execute", "_read", "_write", "executescript", "warning", "info", "debug", "error", "exception"):
                    return True
                if isinstance(f, ast.Name) and f.id.endswith("Error"):
                    return True
            if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                break
        return False

    out, seen = [], set()
    for node in ast.walk(tree):
        if isinstance(node, ast.JoinedStr) and not (is_doc(node) or in_log(node)):
            out.append("".join(v.value if isinstance(v, ast.Constant) else "{}" for v in node.values))
            seen.update(id(v) for v in node.values)
        elif (isinstance(node, ast.Constant) and isinstance(node.value, str) and id(node) not in seen
              and not (is_doc(node) or in_log(node))):
            out.append(node.value)
    return [s for s in out if re.search(r"[a-zà-ÿ]{3,} [a-zà-ÿ’']{2,}", s)
            and not re.match(r"\s*(SELECT|INSERT|UPDATE|CREATE|DELETE|PRAGMA|ALTER|WITH|DROP)\b", s)]


BANNED = [
    "exactement", "n'hésite", "n’hésite", "voici", "en toute confiance", "à votre disposition", "votre ",
    " vous ", "petit rappel", "rien n'a été perdu", "rien n’a été perdu", "comme les autres",
    "prend vie", "immersif", "sans cesse", "au cœur", "momentanément", "merci de patienter",
]


class TestCopy:
    def test_no_assistant_phrasing(self):
        hits = [(w, s[:90]) for s in user_strings() for w in BANNED if w in s.lower()]
        assert not hits

    def test_no_em_dash_in_user_text(self):
        hits = [s[:90] for s in user_strings() if "—" in s and "|" not in s]
        assert not hits

    def test_no_shouting(self):
        shouting = [s[:60] for s in user_strings()
                    if re.search(r"\b[A-ZÀ-Ý]{4,}(?: [A-ZÀ-Ý]{2,}){2,}\b", s.replace("KML", ""))]
        assert not shouting

    def test_guide_texts_are_short(self, m):
        for key, _label, desc in m.GUIDE_ENTRIES:
            assert len(desc) <= 60, key
        for key, spec in m._preview_defaults().items():
            assert len(spec.subtitle) <= 95, key
