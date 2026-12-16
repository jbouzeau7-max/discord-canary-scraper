"""Réponses visuelles (rév. 16) : design, lisibilité, recadrage, galeries.

Ces tests vérifient les RÈGLES de design de façon mesurable :
contrastes WCAG, zone de sécurité des cartes d'étapes, débordements de
texte, poids des fichiers, repli sans police / sans Pillow.
"""
import io

import pytest
from discord import ui
from PIL import Image, ImageChops
from test_connection_manager_ww_flows import FakeInteraction, buttons, text_of, walk

ALL_KEYS = [
    "connect", "disconnect", "pause", "resume", "menu", "customize", "connected_list", "history",
    "roblox", "roblox_unlink", "reminders", "report", "players", "admin", "force_disconnect", "guide",
]


def img(data):
    return Image.open(io.BytesIO(data)).convert("RGB")


def diff_bbox(a, b):
    return ImageChops.difference(img(a), img(b)).getbbox()


# ════════════════════════════════════════════════════════════════════
# Couleurs : contrastes mesurés (WCAG 2.x)
# ════════════════════════════════════════════════════════════════════

class TestContrast:
    def test_contrast_formula(self, m):
        assert m.contrast_ratio((0, 0, 0), (255, 255, 255)) == pytest.approx(21, abs=0.01)
        assert m.contrast_ratio((10, 10, 10), (10, 10, 10)) == pytest.approx(1)

    @pytest.mark.parametrize("key", ALL_KEYS)
    def test_palette_is_readable(self, m, key):
        P = m.palette_for(m.preview_spec(key).color)
        assert m.contrast_ratio(P.text, P.bg) >= 12
        assert m.contrast_ratio(P.text2, P.surface2) >= 4.5
        assert m.contrast_ratio(P.text3, P.stage) >= 4.5
        assert m.contrast_ratio(P.accent_text, P.surface2) >= 4.5
        assert m.contrast_ratio(P.on_accent, P.accent) >= 3.0   # pictogrammes / gros texte
        # Jamais de noir ou de blanc purs.
        for c in (P.bg, P.stage, P.text):
            assert c not in ((0, 0, 0), (255, 255, 255))

    @pytest.mark.parametrize("color", [0x000000, 0x111111, 0x5865F2, 0xF1C40F, 0xFFFFFF, 0x2ECC71, 0x8B0000])
    def test_any_custom_color_stays_readable(self, m, color):
        P = m.palette_for(color)
        assert m.contrast_ratio(P.accent_text, P.surface2) >= 4.5

    def test_ensure_contrast(self, m):
        dark_bg = (20, 20, 25)
        out = m.ensure_contrast((40, 40, 120), dark_bg, 4.5)
        assert m.contrast_ratio(out, dark_bg) >= 4.5
        light_bg = (240, 240, 240)
        assert m.contrast_ratio(m.ensure_contrast((200, 200, 200), light_bg, 4.5), light_bg) >= 4.5


# ════════════════════════════════════════════════════════════════════
# Cartes d'étapes : rien d'important ne sort de la zone de sécurité
# ════════════════════════════════════════════════════════════════════

class TestStepCards:
    @pytest.mark.parametrize("key", ALL_KEYS)
    def test_three_steps_render(self, m, key):
        spec = m.preview_spec(key)
        assert len(spec.steps) == 3 and len(spec.step_glyphs) == 3
        for i in range(3):
            data = m.render_step_sync(spec, i)
            im = Image.open(io.BytesIO(data))
            assert im.size == (m.STEP_CARD_SIZE, m.STEP_CARD_SIZE)
            assert len(data) < 250_000

    def _safe_box(self, m):
        n = m.STEP_CARD_SIZE
        x0, y0, x1, y1 = m.STEP_SAFE_ZONE
        return x0 * n, y0 * n, x1 * n, y1 * n

    @pytest.mark.parametrize("label", [
        "Court", "Ajoute le code au profil", "Une étiquette vraiment très longue qui doit tenir sur deux lignes au plus",
    ])
    def test_label_stays_in_safe_zone(self, m, label):
        """Discord recadre les vignettes d'une galerie : la légende doit rester au centre."""
        base = m.preview_spec("pause", steps=("", "", ""))
        with_label = m.preview_spec("pause", steps=(label, "", ""))
        box = diff_bbox(m.ActionPreviewRenderer.render_step(base, 0),
                        m.ActionPreviewRenderer.render_step(with_label, 0))
        sx0, sy0, sx1, sy1 = self._safe_box(m)
        assert box is not None
        assert box[0] >= sx0 and box[2] <= sx1 and box[1] >= sy0 and box[3] <= sy1, box

    def test_icon_stays_in_safe_zone(self, m):
        a = m.preview_spec("pause", step_glyphs=("check", "check", "check"))
        b = m.preview_spec("pause", step_glyphs=("x", "x", "x"))
        box = diff_bbox(m.ActionPreviewRenderer.render_step(a, 1), m.ActionPreviewRenderer.render_step(b, 1))
        sx0, sy0, sx1, sy1 = self._safe_box(m)
        assert box[0] >= sx0 and box[2] <= sx1 and box[1] >= sy0 and box[3] <= sy1, box

    def test_steps_differ(self, m):
        spec = m.preview_spec("connect")
        cards = {m.render_step_sync(spec, i) for i in range(3)}
        assert len(cards) == 3


# ════════════════════════════════════════════════════════════════════
# Image principale : mise en page
# ════════════════════════════════════════════════════════════════════

class TestHero:
    def test_text_never_overflows_into_mockup(self, m):
        """Titre / sous-titre / pastilles très longs : la colonne de texte ne déborde pas."""
        base = m.preview_spec("report", title="", subtitle="", chips=())
        long = m.preview_spec(
            "report",
            title="Un titre beaucoup trop long pour tenir sur une seule ligne de l'image",
            subtitle="Une explication interminable " * 12,
            chips=("Une pastille assez longue", "Une autre pastille très longue", "Encore une"),
        )
        box = diff_bbox(m.ActionPreviewRenderer.render(base), m.ActionPreviewRenderer.render(long))
        assert box is not None and box[2] <= 600, box      # la maquette commence à x = 608

    def test_mockup_reflects_the_action(self, m):
        """Chaque action a sa propre maquette (pas une image générique)."""
        stages = set()
        for key in ALL_KEYS:
            im = img(m.render_preview_sync(m.preview_spec(key)))
            stage = im.crop((660, 90, 1110, 510)).convert("L").resize((40, 36))
            stages.add(stage.tobytes())
        assert len(stages) == len(ALL_KEYS)

    def test_deterministic(self, m):
        spec = m.preview_spec("history", subtitle="Rendu déterministe")
        assert m.ActionPreviewRenderer.render(spec) == m.ActionPreviewRenderer.render(spec)

    @pytest.mark.parametrize("frac", [0.0, 0.01, 0.5, 0.99, 1.0])
    def test_gauge(self, m, frac):
        spec = m.preview_spec("disconnect", progress=frac, progress_label="x", progress_right="y")
        assert m.render_preview_sync(spec)

    def test_without_any_truetype_font(self, m, monkeypatch):
        """Serveur sans polices : rendu quand même (police intégrée de Pillow)."""
        R = m.ActionPreviewRenderer
        monkeypatch.setattr(m, "_PREVIEW_FONT_CANDIDATES", {k: ("/nulle/part.ttf",) for k in ("bold", "semibold", "medium", "regular")})
        monkeypatch.setattr(R, "_font_cache", {})
        monkeypatch.setattr(R, "_font_warning_done", True)
        spec = m.preview_spec("pause", subtitle="sans police")
        assert R.render(spec) and R.render_step(spec, 0)


# ════════════════════════════════════════════════════════════════════
# Réponse visuelle (galeries + légendes)
# ════════════════════════════════════════════════════════════════════

class TestVisualAnswer:
    async def test_full_answer(self, m):
        v = await m.build_visual("roblox", steps=True)
        assert isinstance(v, m.VisualAnswer)
        names = [f.filename for f in v.files()]
        assert names == ["apercu_roblox.png", "apercu_roblox_etape1.png", "apercu_roblox_etape2.png", "apercu_roblox_etape3.png"]
        # Fichiers NEUFS à chaque appel (un discord.File est consommé après envoi).
        a, b = v.files(), v.files()
        assert all(x is not y for x, y in zip(a, b))
        assert a[0].description and "Associer" in a[0].description
        gal = v.steps_gallery()
        assert [it.description for it in gal.items] == [
            "Étape 1 sur 3 — Donne ton pseudo",
            "Étape 2 sur 3 — Ajoute le code au profil",
            "Étape 3 sur 3 — Clique sur Vérifier",
        ]
        assert all(it.media.url.startswith("attachment://apercu_roblox_etape") for it in gal.items)

    async def test_gauge_answer_has_no_steps(self, m):
        v = await m.build_visual("disconnect", steps=True, progress=0.4)
        assert v.steps == [] and v.steps_gallery() is None

    async def test_add_preview_parts(self, m):
        v = await m.build_visual("pause", steps=True)
        for part, expected in (("hero", 1), ("steps", 1), ("all", 2)):
            c = ui.Container()
            m.add_preview(c, v, part)
            assert sum(isinstance(x, ui.MediaGallery) for x in c.children) == expected
        c = ui.Container()
        m.add_preview(c, None)
        assert list(c.children) == []

    async def test_without_pillow(self, m, monkeypatch, cog):
        """Pillow absent : aucune image, mais tous les panneaux fonctionnent en texte."""
        monkeypatch.setattr(m, "PIL_AVAILABLE", False)
        m.PREVIEW_CACHE.clear()
        assert await m.build_visual("pause", steps=True) is None
        panel = m.GuidePanel(cog, current="pause", preview=None)
        assert "Mettre en pause" in text_of(panel)
        assert "1 · Tu confirmes" in text_of(panel)     # étapes en texte

    async def test_confirm_layout_order(self, m):
        """Comme une réponse illustrée : image d'abord, texte, puis les étapes en images."""
        v = await m.build_visual("pause", steps=True)

        async def noop(_i):
            return None

        layout = m.ActionConfirmLayout(owner_id=1, preview=v, title="Titre", text="Texte",
                                       color=m.COLOR_NORMAL, confirm_label="OK", on_confirm=noop)
        container = next(c for c in layout.children if isinstance(c, ui.Container))
        kinds = [type(c).__name__ for c in container.children]
        assert kinds[0] == "MediaGallery"
        assert kinds.index("MediaGallery", 1) > kinds.index("TD")
        assert kinds.index("ActionRow") > kinds.index("MediaGallery", 1)
        assert layout.total_children_count <= 40


# ════════════════════════════════════════════════════════════════════
# Guide : carrousel Précédent / Suivant
# ════════════════════════════════════════════════════════════════════

class TestGuideCarousel:
    async def test_nav_wraps_around(self, m, cog):
        order = [k for k, _l, _d in m.GUIDE_ENTRIES]
        first = m.GuidePanel(cog, current=order[0], preview=None)
        prev_btn, next_btn = [b for b in buttons(first) if isinstance(b, m.GuideNavButton)]
        assert prev_btn.target() == order[-1] and next_btn.target() == order[1]
        intro = m.GuidePanel(cog, current="guide", preview=None)
        prev_btn, next_btn = [b for b in buttons(intro) if isinstance(b, m.GuideNavButton)]
        assert next_btn.target() == order[0] and prev_btn.target() == order[-1]

    async def test_next_shows_next_action(self, m, cog):
        order = [k for k, _l, _d in m.GUIDE_ENTRIES]
        panel = m.GuidePanel(cog, current=order[2], preview=None)
        nxt = [b for b in buttons(panel) if isinstance(b, m.GuideNavButton)][1]
        i = FakeInteraction(5)
        await nxt.callback(i)
        name, kw = i.response.calls[0]
        assert name == "edit_message"
        assert kw["attachments"][0].filename == m.preview_filename(order[3])
        assert f"Action 4 sur {len(order)}" in text_of(kw["view"])
        assert panel.is_finished()

    async def test_public_guide_has_no_nav(self, m, cog):
        panel = m.GuidePanel(cog, preview=None, public=True)
        assert not any(isinstance(b, m.GuideNavButton) for b in walk(panel))

    @pytest.mark.parametrize("key", [k for k in ALL_KEYS])
    async def test_every_page_within_limits(self, m, cog, key):
        v = await m.build_visual(key, steps=True)
        panel = m.GuidePanel(cog, current=key, preview=v)
        assert panel.total_children_count <= 40
        assert len(v.files()) <= 10
