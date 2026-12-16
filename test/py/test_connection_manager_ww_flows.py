"""Parcours interactifs (clics simulés) du cog ConnectionManagerWWTest.

Une fausse interaction enregistre chaque réponse envoyée à Discord : on
vérifie ce que l'utilisateur VOIT (aperçu illustré, confirmation, refus…) et
ce qui change réellement en base.
"""
import time
from types import SimpleNamespace

import discord
from conftest import fake_message
from discord import ui

RT = discord.InteractionResponseType


class FakeResponse:
    def __init__(self):
        self.type = None
        self.calls = []

    def is_done(self):
        return self.type is not None

    async def send_message(self, **kw):
        self._ack(RT.channel_message)
        self.calls.append(("send_message", kw))

    async def edit_message(self, **kw):
        self._ack(RT.message_update)
        self.calls.append(("edit_message", kw))

    async def defer(self, *, ephemeral=False, thinking=False):
        self._ack(RT.deferred_channel_message if thinking else RT.deferred_message_update)
        self.calls.append(("defer", {"ephemeral": ephemeral, "thinking": thinking}))

    async def send_modal(self, modal):
        self._ack(RT.modal)
        self.calls.append(("send_modal", {"modal": modal}))

    def _ack(self, rtype):
        if self.type is not None:
            raise discord.InteractionResponded(SimpleNamespace())
        self.type = rtype


class FakeInteraction:
    def __init__(self, user_id, *, guild_id=None, message=None):
        self.user = SimpleNamespace(id=user_id, display_name=f"user{user_id}", name=f"user{user_id}")
        self.guild = SimpleNamespace(id=guild_id, name="Serveur test") if guild_id else None
        self.channel = SimpleNamespace(id=1, name="salon")
        self.message = message
        self.response = FakeResponse()
        self.sent = []   # (méthode, kwargs) hors response

        async def followup_send(**kw):
            self.sent.append(("followup.send", kw))

        self.followup = SimpleNamespace(send=followup_send)

    async def edit_original_response(self, **kw):
        self.sent.append(("edit_original_response", kw))

    def all_calls(self):
        return self.response.calls + self.sent

    def last_view(self):
        for _name, kw in reversed(self.all_calls()):
            if "view" in kw:
                return kw["view"]
        return None


def walk(item):
    for child in getattr(item, "children", []):
        yield child
        yield from walk(child)


def text_of(view):
    return "\n".join(c.content for c in walk(view) if isinstance(c, ui.TextDisplay))


def buttons(view):
    return [c for c in walk(view) if isinstance(c, ui.Button)]


def attached(kw):
    files = kw.get("files") or kw.get("attachments") or []
    return [f.filename for f in files]


async def noop(_i):
    return None


# ════════════════════════════════════════════════════════════════════
# Panneau « aperçu + confirmation »
# ════════════════════════════════════════════════════════════════════

class TestActionConfirm:
    def make(self, m, on_confirm=noop, **kw):
        return m.ActionConfirmLayout(
            owner_id=10, preview=None, title="Titre", text="Texte", color=m.COLOR_NORMAL,
            confirm_label="Go", on_confirm=on_confirm, **kw,
        )

    async def test_only_owner_can_click(self, m):
        layout = self.make(m)
        stranger = FakeInteraction(99)
        assert await layout.interaction_check(stranger) is False
        name, kw = stranger.response.calls[0]
        assert name == "send_message" and kw["ephemeral"] is True
        assert "autre personne" in text_of(kw["view"])
        assert await layout.interaction_check(FakeInteraction(10)) is True
        assert await layout.interaction_check(FakeInteraction(m.BOT_OWNER_ID)) is True

    async def test_single_use_runs_once(self, m):
        runs = []

        async def on_confirm(i):
            runs.append(i)
            await i.response.edit_message(view=m.NoticeLayout("fait"), attachments=[])

        layout = self.make(m, on_confirm=on_confirm)
        confirm = buttons(layout)[0]
        await confirm.callback(FakeInteraction(10))
        second = FakeInteraction(10)
        await confirm.callback(second)          # double clic
        assert len(runs) == 1
        assert "déjà été confirmée" in text_of(second.last_view())
        assert layout.is_finished()

    async def test_reusable_confirm(self, m):
        runs = []

        async def on_confirm(i):
            runs.append(i)

        layout = self.make(m, on_confirm=on_confirm, single_use=False)
        for _ in range(3):
            await buttons(layout)[0].callback(FakeInteraction(10))
        assert len(runs) == 3 and not layout.is_finished()

    async def test_cancel_removes_preview(self, m):
        layout = self.make(m)
        i = FakeInteraction(10)
        await buttons(layout)[1].callback(i)
        name, kw = i.response.calls[0]
        assert name == "edit_message" and kw["attachments"] == []
        assert "annulée" in text_of(kw["view"])
        assert layout.is_finished()

    async def test_crash_in_action_is_reported_privately(self, m):
        async def boom(_i):
            raise RuntimeError("panne")

        layout = self.make(m, on_confirm=boom)
        i = FakeInteraction(10)
        await buttons(layout)[0].callback(i)    # ne doit pas lever
        name, kw = i.response.calls[0]
        assert name == "send_message" and kw["ephemeral"] is True
        assert "souci" in text_of(kw["view"])

    async def test_timeout_marks_preview_expired(self, m):
        layout = self.make(m)
        origin = FakeInteraction(10)
        layout.origin_interaction = origin
        await layout.on_timeout()
        name, kw = origin.sent[0]
        assert name == "edit_original_response" and kw["attachments"] == []
        assert "expiré" in text_of(kw["view"])


class TestSendEphemeralWithPreview:
    async def _send(self, m, interaction):
        preview = await m.build_preview_file("pause")
        view = m.ActionConfirmLayout(
            owner_id=10, preview=preview, title="T", text="X", color=m.COLOR_NORMAL,
            confirm_label="OK", on_confirm=noop,
        )
        await m.send_ephemeral_with_preview(interaction, view, preview)
        return view

    async def test_fresh_interaction(self, m):
        i = FakeInteraction(10)
        view = await self._send(m, i)
        name, kw = i.response.calls[0]
        assert name == "send_message" and kw["ephemeral"] is True
        assert attached(kw) == ["apercu_pause.png"]
        assert view.origin_interaction is i

    async def test_after_thinking_defer(self, m):
        i = FakeInteraction(10)
        await i.response.defer(ephemeral=True, thinking=True)
        await self._send(m, i)
        name, kw = i.sent[0]
        assert name == "edit_original_response" and attached(kw) == ["apercu_pause.png"]

    async def test_never_overwrites_public_message(self, m):
        """Après un defer « mise à jour », on ne doit PAS éditer le message public."""
        i = FakeInteraction(10)
        await i.response.defer()
        await self._send(m, i)
        name, kw = i.sent[0]
        assert name == "followup.send" and kw["ephemeral"] is True


# ════════════════════════════════════════════════════════════════════
# Guide illustré
# ════════════════════════════════════════════════════════════════════

class TestGuide:
    async def test_open_from_menu(self, m, cog):
        i = FakeInteraction(10)
        await cog.handle_open_guide(i)
        # Acquittement privé immédiat, puis la réponse visuelle complète.
        assert i.response.calls[0] == ("defer", {"ephemeral": True, "thinking": True})
        name, kw = i.sent[0]
        assert name == "edit_original_response"
        assert attached(kw) == ["apercu_guide.png"] + [f"apercu_guide_etape{n}.png" for n in (1, 2, 3)]
        assert isinstance(kw["view"], m.GuidePanel)

    async def test_private_selection_edits_in_place(self, m, cog):
        panel = m.GuidePanel(cog, preview=None)
        i = FakeInteraction(10)
        await panel.show(i, "pause")
        name, kw = i.response.calls[0]
        assert name == "edit_message"
        assert attached(kw)[0] == "apercu_pause.png" and len(attached(kw)) == 4
        assert m.preview_spec("pause").title in text_of(kw["view"])

    async def test_public_selection_answers_privately(self, m, cog):
        panel = m.GuidePanel(cog, preview=None, public=True)
        i = FakeInteraction(10)
        await panel.show(i, "roblox")
        name, kw = i.response.calls[0]
        assert name == "send_message" and kw["ephemeral"] is True   # le message public ne bouge pas
        assert attached(kw)[0] == "apercu_roblox.png"

    async def test_every_guide_entry_opens(self, m, cog):
        for key, _label, _desc in m.GUIDE_ENTRIES:
            i = FakeInteraction(10)
            await m.GuidePanel(cog, preview=None).show(i, key)
            files = attached(i.response.calls[0][1])
            assert files[0] == m.preview_filename(key)
            assert files[1:] == [m.preview_filename(key, f"_etape{n}") for n in (1, 2, 3)]


# ════════════════════════════════════════════════════════════════════
# Signaler un problème
# ════════════════════════════════════════════════════════════════════

class TestReport:
    async def test_preview_then_form(self, m, cog):
        i = FakeInteraction(10, guild_id=1)
        await cog.handle_report_preview(i)
        assert i.response.calls[0][0] == "defer"
        name, kw = i.sent[0]
        assert name == "edit_original_response" and attached(kw)[0] == "apercu_report.png"
        view = kw["view"]
        assert isinstance(view, m.ActionConfirmLayout)
        # Ouvrir l'aperçu ne consomme pas le délai anti-spam.
        assert 10 not in cog._report_last_sent

        click = FakeInteraction(10, guild_id=1)
        await buttons(view)[0].callback(click)
        name, kw = click.response.calls[0]
        assert name == "send_modal" and isinstance(kw["modal"], m.ReportProblemModal)
        # Formulaire fermé par erreur : on peut le rouvrir.
        again = FakeInteraction(10, guild_id=1)
        await buttons(view)[0].callback(again)
        assert again.response.calls[0][0] == "send_modal"

    async def test_cooldown_is_announced_before_preview(self, m, cog):
        cog._report_last_sent[10] = time.monotonic()
        i = FakeInteraction(10, guild_id=1)
        await cog.handle_report_preview(i)
        name, kw = i.response.calls[0]
        assert name == "send_message" and not attached(kw)
        assert "autre signalement" in text_of(kw["view"])


# ════════════════════════════════════════════════════════════════════
# Pause / reprise (aperçu -> confirmation -> base de données)
# ════════════════════════════════════════════════════════════════════

class TestPauseFlow:
    MSG_ID = 555_000

    async def _session(self, m, db_cog, guild_id, uid=40, *, monkeypatch):
        start = int(time.time()) - 3600
        await db_cog._apply_event(fake_message(guild_id, 9000 + uid, uid, start), uid, "connect")
        await db_cog._write(
            "UPDATE connections SET connection_msg_id=? WHERE guild_id=? AND user_id=?",
            (self.MSG_ID, guild_id, uid),
        )
        db_cog._ready_guilds.add(guild_id)
        edits = []

        async def fake_build(*_a, **_k):
            return SimpleNamespace(_pending_files=[])

        async def fake_edit(message, layout, files=None):
            edits.append(message)
            return True

        monkeypatch.setattr(db_cog, "_build_connect_layout", fake_build)
        monkeypatch.setattr(db_cog, "_edit_layout_safe", fake_edit)
        return SimpleNamespace(id=self.MSG_ID), edits

    async def _click_pause(self, db_cog, guild_id, message, uid=40):
        i = FakeInteraction(uid, guild_id=guild_id, message=message)
        await db_cog.handle_pause_toggle(i)
        return i

    async def test_pause_then_resume(self, m, db_cog, guild_id, monkeypatch):
        message, edits = await self._session(m, db_cog, guild_id, monkeypatch=monkeypatch)

        i = await self._click_pause(db_cog, guild_id, message)
        assert i.response.calls[0] == ("defer", {"ephemeral": True, "thinking": True})
        name, kw = i.sent[0]
        assert name == "edit_original_response"
        assert attached(kw) == ["apercu_pause.png"] + [f"apercu_pause_etape{n}.png" for n in (1, 2, 3)]
        preview_view = kw["view"]
        assert "Pause 1/2" in text_of(preview_view)
        # Rien n'a changé tant que l'utilisateur n'a pas confirmé.
        paused, *_ = await db_cog.get_pause_state(guild_id, 40)
        assert not paused

        confirm = FakeInteraction(40, guild_id=guild_id)
        await buttons(preview_view)[0].callback(confirm)
        paused, paused_at, _secs, count = await db_cog.get_pause_state(guild_id, 40)
        assert paused and count == 1 and paused_at is not None
        assert edits == [message]                                   # fiche publique mise à jour
        assert "en pause" in text_of(confirm.sent[-1][1]["view"])
        assert confirm.sent[-1][1]["attachments"] == []             # l'aperçu disparaît

        # Reprise : nouvel aperçu « resume »
        db_cog._pause_toggle_last_click.clear()
        i2 = await self._click_pause(db_cog, guild_id, message)
        _name, kw2 = i2.sent[0]
        assert attached(kw2)[0] == "apercu_resume.png"
        confirm2 = FakeInteraction(40, guild_id=guild_id)
        await buttons(kw2["view"])[0].callback(confirm2)
        paused, _at, _secs, count = await db_cog.get_pause_state(guild_id, 40)
        assert not paused and count == 1
        assert "repris" in text_of(confirm2.sent[-1][1]["view"])

    async def test_stale_preview_changes_nothing(self, m, db_cog, guild_id, monkeypatch):
        """Deux aperçus ouverts : seul le premier confirmé agit."""
        message, _ = await self._session(m, db_cog, guild_id, monkeypatch=monkeypatch)
        a = await self._click_pause(db_cog, guild_id, message)
        b = await self._click_pause(db_cog, guild_id, message)
        await buttons(a.sent[0][1]["view"])[0].callback(FakeInteraction(40, guild_id=guild_id))
        db_cog._pause_toggle_last_click.clear()
        late = FakeInteraction(40, guild_id=guild_id)
        await buttons(b.sent[0][1]["view"])[0].callback(late)
        assert "changé entre-temps" in text_of(late.sent[-1][1]["view"])
        paused, _at, _secs, count = await db_cog.get_pause_state(guild_id, 40)
        assert paused and count == 1

    async def test_other_member_cannot_pause(self, m, db_cog, guild_id, monkeypatch):
        message, _ = await self._session(m, db_cog, guild_id, monkeypatch=monkeypatch)
        i = await self._click_pause(db_cog, guild_id, message, uid=41)
        assert "Seule la personne" in text_of(i.last_view())
        assert not any(attached(kw) for _n, kw in i.all_calls())

    async def test_pause_limit(self, m, db_cog, guild_id, monkeypatch):
        message, _ = await self._session(m, db_cog, guild_id, monkeypatch=monkeypatch)
        await db_cog._write(
            "UPDATE connections SET pause_count=? WHERE guild_id=? AND user_id=?",
            (m.MAX_PAUSES_PER_SESSION, guild_id, 40),
        )
        i = await self._click_pause(db_cog, guild_id, message)
        assert "déjà utilisé" in text_of(i.last_view())


# ════════════════════════════════════════════════════════════════════
# Rappels
# ════════════════════════════════════════════════════════════════════

class TestReminderPanel:
    async def test_other_member_is_refused(self, m, cog):
        panel, _ = await m.ReminderPanel.create(cog, 1, 10, True, 60)
        stranger = FakeInteraction(11)
        assert await panel.interaction_check(stranger) is False
        assert "autre personne" in text_of(stranger.last_view())

    async def test_close_removes_image(self, m, cog):
        panel, _ = await m.ReminderPanel.create(cog, 1, 10, True, 60)
        close = next(b for b in buttons(panel) if isinstance(b, m.ReminderCloseButton))
        i = FakeInteraction(10)
        await close.callback(i)
        name, kw = i.response.calls[0]
        assert name == "edit_message" and kw["attachments"] == []
