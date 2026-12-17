"""
ConnectionManagerWW_TEST.py — Cog Discord de gestion des connexions multi-serveurs.
VERSION DE TEST — commandes renommées, fichier renommé.
Révision 17 : icônes personnalisées partout, formulaires V2, textes réécrits (voir plus bas).

Cette version utilise les Components V2 de Discord (nécessite discord.py >= 2.6).

── OPTIMISATION CONCURRENCE / BASE DE DONNÉES ──
Le bot doit pouvoir traiter des commandes ?tc / ?td venant de PLUSIEURS
serveurs et PLUSIEURS utilisateurs EN MÊME TEMPS sans jamais mélanger les
données ni bloquer les autres utilisateurs pendant qu'une requête est en
cours. Pour ça :
  • Deux connexions SQLite persistantes (aiosqlite) sont ouvertes au
    démarrage : un rédacteur et un lecteur en lecture seule. WAL permet au
    lecteur de continuer pendant les écritures sans ouvrir une connexion
    à chaque requête.
  • Des verrous dédiés sérialisent les opérations sur chaque connexion ;
    les écritures passent par une transaction validée avant confirmation.
  • En complément, un verrou PAR (guild_id, user_id) évite qu'un même
    utilisateur ne déclenche deux fois la même commande en parallèle
    (double message, double clic), sans jamais bloquer les autres
    utilisateurs ou les autres serveurs.
  • Toutes les requêtes utilisent des paramètres liés (jamais de
    concaténation de chaînes), donc aucun risque de collision de données
    entre deux exécutions simultanées.

── BADGE DE STATUT DISCORD (PIL) ──
Le badge de statut (en ligne / inactif / ne pas déranger / hors ligne) est
composé par-dessus l'avatar exactement comme sur le vrai profil Discord :
en bas à droite de l'avatar, avec les mêmes formes et couleurs officielles :
    🟢 cercle plein vert   (#23A55A) → en ligne
    🌙 croissant jaune     (#F0B232) → inactif (idle)
    🔴 cercle rouge à tiret(#F23F43) → ne pas déranger (dnd)
    ⚪ anneau gris creux   (#80848E) → hors ligne / invisible
Un contour de la couleur de fond du message (gris Discord "blurple dark",
#313338) est ajouté autour du badge pour reproduire l'effet de découpe visible
sur le vrai Discord.

── AVATAR DECORATION (composée avec PIL) ──
Discord expose la décoration d'avatar d'un utilisateur via l'attribut
`avatar_decoration` (disponible uniquement après un vrai fetch_user, comme
la bannière). Une décoration est une image carrée transparente valant
exactement 1.2x la taille de l'avatar, centrée par-dessus celui-ci — c'est
donc ainsi qu'elle est composée ici.

── NOTE TECHNIQUE SUR LA DÉTECTION DE LA BANNIÈRE / DÉCORATION ──
Discord ne renvoie JAMAIS ces deux champs sur les objets utilisateur mis en
cache (bot.get_user, Member, etc.) : ils ne sont présents que dans la
réponse d'un vrai appel HTTP GET /users/{id}, donc uniquement via
`await bot.fetch_user(user_id)`. Ce cog fait donc systématiquement ce
fetch avant de construire le layout.

── INFOS ROBLOX DU JEU (API OFFICIELLE) ──
Le message de connexion inclut un paragraphe développé (plusieurs phrases
qui s'enchaînent) avec les statistiques réelles du jeu Roblox, récupérées
via l'API officielle games.roblox.com :
    • joueurs actuellement en jeu (playing)
    • nombre total de visites (visits)
    • date de création de l'expérience (created)
    • date de dernière mise à jour (updated)
    • créateur (creator.name)

── COULEURS DYNAMIQUES DU CONTAINER ──
    🟢 vert   : première connexion de l'utilisateur sur ce serveur
    🔵 bleu   : connexion normale (cas le plus courant)
    🟣 violet : connexion "premium" (rôle premium détecté sur le membre)
    🟡 jaune  : administrateur (permission "administrator" détectée)
    🔴 rouge  : message d'erreur ou déconnexion

── MENU D'OPTIONS (Components V2) + PERSONNALISATION ──
Sous le message de connexion, SEUL un bouton emoji (sans label) est visible
en état replié :
    [⚙️ Options (emoji seul)]
Un clic sur « Options » déplie DEUX lignes de boutons (ActionRow V2) :
    Ligne 1 : [Signaler]  [Mettre en pause]  [🎨 Personnaliser]  [✖️]
    Ligne 2 : [Connectés]  [Historique]  [Roblox]

NOUVEAU : trois fonctionnalités ont été ajoutées dans ce menu :
    • « Connectés » : panneau PRIVÉ paginé listant les sessions ACTIVES
      sur le serveur (nom Discord, durée effective, indicateur de pause).
    • « Historique » : panneau PRIVÉ paginé des 10 dernières sessions
      TERMÉNÉES du CLIQUEUR (début, fin, durée effective, temps en pause,
      nombre de pauses, motif de fin). Archivées dans une table SQLite
      séparée « session_history » — l'historique n'est fiable qu'à partir
      de l'activation de cette table.
    • « Roblox » : panneau PRIVÉ pour associer / modifier / supprimer /
      consulter un pseudo Roblox (même mécanisme que ?tc <pseudo>).

ASSOCIATION ROBLOX : une nouvelle association exige désormais un code
temporaire placé dans la description publique du profil, puis vérifié
auprès de l'API Roblox avant l'enregistrement.

L'état (déplié / replié) est stocké en base (colonne menu_open) : il survit
donc aux rafraîchissements automatiques du message et aux redémarrages.
Le bouton « Signaler un problème » est désormais CACHÉ dans le menu Options
(comme demandé) : il n'apparaît plus en permanence sur le message.
« Personnaliser » ouvre un panneau éphémère 100 % Components V2 qui permet de
régler, PAR UTILISATEUR ET PAR SERVEUR (enregistré en base) :
    • la couleur du container (liste de couleurs OU code hexadécimal)
    • afficher / masquer : badges, rôle, bannière, tag de serveur, infos Roblox
Chaque changement met à jour le message de connexion (rafraîchissement
« debounced » pour ne pas recomposer l'avatar à chaque clic).
Les anciens embeds (erreurs, signalements DM) sont aussi passés en V2.

── CORRECTIONS APPLIQUÉES DANS CETTE VERSION ──
    • Interblocage SQLite corrigé : _read/_write n'appellent plus
      _ensure_schema (qui reprenait le verrou déjà détenu) ; la migration
      est faite UNIQUEMENT dans cog_load.
    • « Perte de pause » corrigé : la fiche de déconnexion utilise un
      instantané (finish_session) calculé AVANT la remise à zéro des
      pauses, au lieu de relire des pauses déjà à zéro.
    • « discord.File consommé » corrigé : les pièces jointes sont stockées
      sous forme de BYTES réutilisables (propriété _pending_files), et un
      NOUVEAU discord.File est recréé à chaque accès pour permettre
      d'envoyer PUIS d'éditer le même message sans réutiliser un fichier
      fermé.
    • Acquittement immédiat des callbacks : defer() immédiat dans
      ReportProblemModal.on_submit, handle_menu_toggle, et les nouveaux
      boutons Connectés / Historique / Roblox, pour respecter la limite
      Discord de 3 s et éliminer l'erreur « Cette interaction a échoué ».
    • Ouverture du menu OPTIMISÉE : utilise ui.LayoutView.from_message
      pour ne modifier QUE les lignes de boutons (sans reconstruire
      l'avatar ni faire d'appel réseau) — changement d'interface quasi
      instantané.
    • _notify_callback_error / _ack_ephemeral gèrent le cas où
      l'interaction a déjà été acquittée (defer) via edit_original_response.
    • wipe_user_for_guild supprime AUSSI l'historique session_history
      pour ce serveur (politique explicite).

── RÉVISION 17 ──
  • Boutons et menus : uniquement des emojis personnalisés. Une icône
    absente de ta bibliothèque est dessinée par le bot (même style, trait
    arrondi) et importée une fois comme emoji d'application « vlm_… ».
    Avant la synchro, les emojis déjà écrits dans ce fichier servent.
    (Pour revenir aux emojis Unicode : ALLOW_UNICODE_BUTTON_EMOJIS = True.)
  • Formulaires Components V2 : titre + aide sous chaque champ (Label),
    signalement avec choix du sujet (RadioGroup) et captures (FileUpload),
    reçues en galerie par le propriétaire. Repli automatique sur les
    anciennes versions de discord.py.
  • Liste des connectés avec l'avatar de chaque membre (Section +
    Thumbnail) et le nombre de pauses ; historique avec total et record.
  • Icônes de texte : une seule par section, plus de doublons (« ⏸ ⏸ »),
    rien sur les petites lignes « -# » ni sur les listes.
  • Textes relus un par un : phrases courtes, plus de tournures
    « assistant », plus de vouvoiement, moins de tirets.

── RÉPONSES VISUELLES (révision 16) ──
Les images arrivent en haut de la réponse, comme les réponses illustrées
des assistants modernes ; chacune s'ouvre en grand avec sa légende :
  • image principale : titre + explication, et une MAQUETTE du résultat
    (la fiche après l'action : chrono gelé, compte lié, liste…) ;
  • galerie « Ce qui va se passer » : 3 cartes d'étapes légendées ;
  • guide illustré parcourable (Précédent / Suivant) ;
  • design : quasi-noir teinté, grille de 8 px, contrastes ≥ 4,5:1 vérifiés
    par les tests, zone de sécurité contre le recadrage de Discord.

── APERÇUS ILLUSTRÉS DES ACTIONS (révision 15) ──
Avant chaque action importante, le bot montre une IMAGE qui explique
exactement ce qui va se passer, puis demande confirmation :
    • Pause / Reprise : chrono gelé, durée max, pauses restantes ;
    • Signaler un problème : où part le message, délai entre deux envois ;
    • Retirer le compte Roblox : ce qui change (et ce qui ne change pas) ;
    • Déconnexion forcée (administration) : membre concerné, irréversible.
Les panneaux Personnaliser / Roblox / Rappels / Administration ont une
image d'en-tête, et « ?td » trop tôt affiche une BARRE DE PROGRESSION du
temps minimum. Un « Guide illustré » (bouton Guide du menu, ou ?tguide)
présente chaque action avec son image. Les images sont dessinées en
vectoriel avec PIL (aucun fichier externe), rendues hors de la boucle
asyncio, mises en cache et pré-calculées au démarrage.

── CORRECTIONS (révision 15) ──
    • Boutons Précédent / Suivant : icônes corrigées (une croix et trois
      points étaient affichés à la place des flèches).
    • Temps affiché sur la fiche et dans « Connectés » : la pause en cours
      est plafonnée à la durée max (comme le calcul réel de session).
    • Menu Options : les boutons restent DANS le cadre de la fiche (ils
      passaient sous le pied de page) et l'indication au-dessus est à jour.
    • Panneaux « Connectés » / « Historique » : lecture sur la connexion de
      lecture (ne bloquent plus les écritures des autres membres).
    • Messages d'information (code Roblox envoyé en MP…) : n'apparaissent
      plus avec un titre rouge « Erreur ».
    • Fiche de déconnexion : retour à la ligne manquant, préférences de
      bannière respectées.
    • Badge de statut : découpe réellement transparente (plus d'anneau
      gris foncé en thème clair) et bords lissés.
    • Statut Roblox « en jeu » dans un jeu non visible : affiché « en jeu »
      au lieu de « indisponible ».
    • Panneau Roblox : boutons en double fusionnés ; suppression confirmée.
    • Refus d'accès aux panneaux : message clair au lieu de « un souci est
      survenu ».
    • Lectures de fichiers bloquantes déplacées hors de la boucle asyncio.
    • Rappels privés : bouton Fermer + vérification du propriétaire.
    • Lien du jeu : lu depuis ROBLOX_GAME_CONFIG (plus d'URL en dur).

── REPRISE ──
Les commandes simples conservées dans les deux salons sont relues dans leur ordre Discord.
Le point initial est créé à l’installation ; le journal SQLite empêche les doubles écritures.

── AUDIT DE FIABILITÉ ──
    • Avis d'erreur / éphémères : ne remplacent plus JAMAIS le message
      public après un defer() « mise à jour » (_send_private_notice).
    • Fuite mémoire corrigée : les layouts publics (avec les octets de
      l'avatar) ne sont plus gardés à vie dans le ViewStore de discord.py
      (ConnectionLayout.detach_from_store) — les clics restent routés par
      custom_id vers PersistentControlsView.
    • Panneaux Connectés / Historique : boutons de pagination réellement
      affichés (build_nav_row), pages éditées sur place, plus de crash
      int(None) sur les dates manquantes.
    • Concurrence : purge des verrous sans waiter, boucle de fond qui
      revérifie la session SOUS le verrou, on_member_remove verrouillé,
      fetch_user dédupliqué, stats Roblox protégées contre l'avalanche.
    • cog_unload : attend la fin de la boucle/tâches, ne rouvre plus la
      base, ferme SQLite sous verrou, retire les vues persistantes.
    • Sécurité : salon de log sans mentions, pseudos échappés, couleur
      hexadécimale et pseudo Roblox validés strictement.
    • Robustesse : GIF longs échantillonnés à la source (mémoire),
      taille max de téléchargement, menu Options d'une fiche terminée
      refermable, association Roblox possible sans session préalable.

Le reste (logique de connexion/déconnexion, boucle d'auto-déconnexion) est
identique à l'original, à l'exception des noms de commandes, du nom de
fichier, et du support anglais (supprimé : uniquement le français).
"""

from __future__ import annotations

import asyncio
import collections
import io
import logging
import math
import os
import re
import unicodedata
import secrets
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from typing import Dict, List, NamedTuple, Optional, Sequence, Tuple

import aiohttp
import aiosqlite
import discord
from discord import ui
from discord.ext import commands, tasks

try:
    from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont
    PIL_AVAILABLE = True
except ImportError:
    PIL_AVAILABLE = False

# ─────────────────────────────────────────────
# CONFIGURATION
# ─────────────────────────────────────────────

DB_PATH = "connectionsW_test.db"
RECOVERY_CHECKPOINT_MESSAGES = 100

# Clé = guild_id  |  Valeur = dict avec les deux salons (+ options)
SERVER_CONFIGS: Dict[int, Dict[str, object]] = {
    1242735491372023892: {
        "connect_channel_id":    1476314393330450452,
        "disconnect_channel_id": 1476319915060498464,
        "banner_url": None,        # URL d'image si tu veux une bannière fixe pour ce serveur
        "premium_role_id": None,   # ID d'un rôle "premium" si tu en as un
        "display_role_id": 1242736697213456396,   # ID du rôle à afficher sous les stats du jeu (ex: @Staff) — jamais ping (voir _format_role_display)
    },
    1412840540646408303: {
        "connect_channel_id":    1478100316003107066,
        "disconnect_channel_id": 1478100338463735858,
        "banner_url": "https://cdn.discordapp.com/attachments/1378572471539859526/1527120483378790430/Design_sans_titre.png?ex=6a598147&is=6a582fc7&hm=eff5f32fc6dc49fd42639b2c41b2567f3c119b8b3bf1b10783b80d775e9789ea&",
        "premium_role_id": None,
        "display_role_id": 1454903124811841784,   # ID du rôle à afficher sous les stats du jeu (ex: @Staff) — jamais ping (voir _format_role_display)
    },
    # ← Ajoute tes autres serveurs ici
}

# Informations sur le jeu Roblox affichées dans le message de connexion.
# "place_id" est l'identifiant utilisé dans l'URL du jeu ; le bot convertit
# automatiquement ce place_id en universe_id (nécessaire pour interroger
# l'API officielle games.roblox.com) puis met le résultat en cache.
ROBLOX_GAME_CONFIG: Dict[str, object] = {
    "place_id": 17754033731,
    "game_url": "https://www.roblox.com/fr/games/17754033731/BETA-Valmoria",
    "game_name": "Valmoria RolePlay FR",
}
ROBLOX_STATS_CACHE_SECONDS = 300  # on ne réinterroge l'API Roblox qu'au maximum toutes les 5 min

# Certains hébergeurs (VPS/datacenter, comme c'est souvent le cas pour un
# bot Discord) se voient bloqués (HTTP 403) par le WAF de Roblox si la
# requête ne ressemble pas à un vrai client. Un User-Agent explicite suffit
# généralement à éviter ce blocage pour ces endpoints publics en lecture
# seule (aucune authentification n'est nécessaire ni envoyée ici).
ROBLOX_HTTP_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                  "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    "Accept": "application/json",
}

# Cache très court (quelques secondes) sur le fetch_user complet, utilisé à
# la fois pour la bannière et pour la décoration d'avatar : évite de faire
# deux fois le même appel HTTP à l'API Discord pour une seule commande,
# sans jamais risquer d'afficher une information significativement périmée.
USER_FETCH_CACHE_SECONDS = 10

AUTO_DISCONNECT_HOURS       = 6
CHECK_INTERVAL_SECONDS      = 60
# Intervalle minimal entre deux recompositions COMPLÈTES du layout de
# connexion (avatar + bannière + stats) pour un même utilisateur.
# La boucle de fond vérifie TOUTES les CHECK_INTERVAL_SECONDS les
# auto-déconnexions et les pauses expirées, mais ne reconstruit le
# message public (opération coûteuse) que toutes les
# LAYOUT_REFRESH_INTERVAL_SECONDS — sauf si une auto-déconnexion ou
# une levée de pause force un refresh immédiat. Réduit fortement le lag
# quand beaucoup de sessions sont actives simultanément.
LAYOUT_REFRESH_INTERVAL_SECONDS = 300
MIN_SESSION_SECONDS         = 10 * 60   # 10 minutes minimum avant de pouvoir se déconnecter
MIN_OUTBOUND_INTERVAL_SECS  = 0.0       # aucun délai artificiel ; discord.py applique les rate limits Discord
ERROR_EMBED_DELETE_AFTER    = 130       # secondes avant suppression des embeds d'erreur

# ── Pause de connexion ──
# PAUSE_TOGGLE_COOLDOWN_SECONDS : anti-abus sur le bouton pause/reprendre —
# empêche un utilisateur de spammer le bouton (ce qui déclencherait une
# rafale de réécritures DB + d'éditions de message). Un utilisateur qui
# clique trop vite reçoit simplement un petit message éphémère lui demandant
# de patienter, sans jamais faire planter ni bloquer les autres utilisateurs.
PAUSE_TOGGLE_COOLDOWN_SECONDS = 5
# MAX_PAUSE_DURATION_SECONDS : durée maximale d'UNE pause. Si l'utilisateur
# oublie de reprendre, la pause est automatiquement levée par la
# background_loop pour éviter qu'une session reste "gelée" indéfiniment
# (ce qui abuserait du système en gardant une connexion affichée comme
# active sans jamais compter dans le temps de session ni jamais expirer).
MAX_PAUSE_DURATION_SECONDS = 30 * 60    # 30 minutes

# MAX_PAUSES_PER_SESSION : nombre maximum de fois qu'une session peut être
# mise en pause. Sans cette limite, le bouton pause pouvait être basculé
# indéfiniment (dans la limite du cooldown anti-spam de quelques
# secondes), ce qui n'a pas vraiment de sens pour une fonctionnalité pensée
# comme une pause ponctuelle (repas, coupure réseau...) et pas comme un
# bouton à activer/désactiver en boucle. Une fois la limite atteinte,
# l'utilisateur peut toujours REPRENDRE une pause en cours (jamais
# bloqué en pause), mais ne peut plus en déclencher de nouvelle sur
# cette session — jusqu'à sa prochaine connexion, qui réinitialise le
# compteur.
MAX_PAUSES_PER_SESSION = 2

# Owner du bot : reçoit les rapports de bug en DM, et n'est jamais bloqué
# par la durée minimale de connexion sur ?td.
BOT_OWNER_ID = 1109570292117938256

# REPORT_COOLDOWN_SECONDS : anti-abus sur le bouton "Signaler un problème"
# — sans ça, n'importe qui pouvait soumettre le formulaire en boucle et
# spammer le propriétaire du bot de DM sans la moindre limite. Le
# cooldown est PAR UTILISATEUR (pas par serveur) : un utilisateur ne doit
# pas pouvoir contourner la limite en signalant depuis plusieurs serveurs
# différents où le bot est présent.
REPORT_COOLDOWN_SECONDS = 60

# ── Salon de log d'erreurs (nouveau) ──
# ERROR_LOG_CHANNEL_ID : TOUTE exception attrapée par le code (chaque
# `log.exception(...)`, quel que soit l'endroit) est automatiquement
# renvoyée dans ce salon Discord, en plus du log console habituel — voir
# DiscordErrorLogHandler plus bas. Objectif : ne plus jamais avoir besoin
# d'aller consulter les logs serveur pour voir ce qui a cassé.
ERROR_LOG_CHANNEL_ID = 1469038054311460976

# ERROR_LOG_RATE_LIMIT_SECONDS : anti-inondation. Si une erreur se répète
# en boucle très rapidement (ex: un appel réseau qui échoue à chaque
# commande pendant une panne), ce throttle évite de spammer le salon de
# centaines de messages identiques d'affilée — les erreurs IDENTIQUES
# (même message + même type d'exception) envoyées à moins de
# ERROR_LOG_RATE_LIMIT_SECONDS d'intervalle sont regroupées silencieusement.
ERROR_LOG_RATE_LIMIT_SECONDS = 10

# Préfixes reconnus dans on_message
VALID_PREFIXES = ("?", "!", ".", ";", "/", "\\", "-")

# ── Taille CDN téléchargée (avatar / bannière / décoration) ──
# OPTIMISATION VITESSE (important) : le rendu final n'est JAMAIS affiché
# plus grand qu'une petite miniature Discord (quelques centaines de pixels
# au plus, souvent bien moins). Télécharger en 4096px pour ensuite tout
# réduire par PIL gaspillait énormément de bande passante ET de temps CPU
# de traitement — un effet particulièrement marqué depuis l'ajout du
# support GIF/APNG animé, où CE coût est multiplié par le nombre de
# frames. 1024px reste largement suffisant pour un rendu net à la taille
# où l'image est réellement affichée, tout en téléchargeant/traitant
# environ 16x moins de pixels qu'avant (4096² -> 1024²).
ASSET_BEST_SIZE = 1024
# Taille dédiée, plus petite encore, pour les GIF/APNG animés
# spécifiquement : chaque frame supplémentaire multiplie le coût de
# téléchargement ET de composition PIL, donc on descend encore la taille
# demandée au CDN pour les avatars/décorations animés, où la fluidité de
# réponse du bot compte plus que le dernier pixel de netteté.
ASSET_ANIMATED_SIZE = 512
# Taille maximale acceptée pour une image téléchargée (avatar / bannière /
# décoration) — garde-fou mémoire.
MAX_IMAGE_DOWNLOAD_BYTES = 15 * 1024 * 1024

# ── Bannière par défaut (nouveau) ──
# Quand l'utilisateur n'a pas de bannière Discord personnalisée, cette
# image (fournie par l'administrateur du bot) est utilisée à la place de
# n'avoir aucune bannière du tout. Chemin relatif au fichier du script
# lui-même (pas au répertoire de travail courant), pour fonctionner quel
# que soit l'endroit d'où le bot est lancé.
DEFAULT_BANNER_ASSET_PATH = os.path.join(
    os.path.dirname(os.path.abspath(__file__)), "assets", "default_banner.png"
)
# Taille du badge Roblox superposé sur la bannière par défaut, en
# proportion de la largeur de la bannière — "moyen" comme demandé : visible
# sans dominer l'image (voir _build_roblox_badge_image / _get_default_banner_attachment).
DEFAULT_BANNER_ROBLOX_BADGE_RATIO = 0.12
DEFAULT_BANNER_ROBLOX_BADGE_MARGIN_RATIO = 0.025

# ── Couleurs dynamiques ──
COLOR_FIRST_CONNECTION = 0x2ECC71  # 🟢 première connexion sur ce serveur
COLOR_NORMAL           = 0x3498DB  # 🔵 connexion normale
COLOR_PREMIUM          = 0x9B59B6  # 🟣 connexion "premium"
COLOR_ADMIN            = 0xF1C40F  # 🟡 administrateur
COLOR_ERROR            = 0xE74C3C  # 🔴 erreur / déconnexion
COLOR_REPORT           = 0xE67E22  # 🟠 signalement reçu en DM

# ── Menu d'options / personnalisation ──
# Anti-spam sur le bouton « Options » (ouvrir / replier le menu).
MENU_TOGGLE_COOLDOWN_SECONDS = 2
# Délai (debounce) avant de rafraîchir le message public après un réglage :
# plusieurs clics rapprochés dans le panneau ne déclenchent qu'UNE recomposition
# de l'avatar (opération la plus coûteuse).
PREFS_REFRESH_DEBOUNCE_SECONDS = 1.5
# Durée de vie du panneau de personnalisation (message éphémère).
CUSTOMIZE_PANEL_TIMEOUT_SECONDS = 300

# Rappels privés
REMINDER_CHECK_INTERVAL_SECONDS = 60
REMINDER_RETRY_SECONDS = 10 * 60
REMINDER_MINUTES = (15, 30, 60, 120, 180, 240)
ROBLOX_VERIFY_TTL_SECONDS = 15 * 60
ROBLOX_VERIFY_MAX_ATTEMPTS = 5
ROBLOX_VERIFY_COOLDOWN_SECONDS = 60
ROBLOX_PROFILE_CACHE_SECONDS = 15 * 60
ROBLOX_PRESENCE_CACHE_SECONDS = 45
ROBLOX_HEADSHOT_CACHE_SECONDS = 60 * 60

# custom_id fixes (persistants après redémarrage du bot)
CID_REPORT   = "connectionmanagerww_test:report_problem"
CID_PAUSE    = "connectionmanagerww_test:toggle_pause"
CID_MENU     = "connectionmanagerww_test:toggle_menu"
CID_CUSTOM   = "connectionmanagerww_test:customize"
CID_CONNECTED_LIST = "connectionmanagerww_test:connected_list"
CID_HISTORY  = "connectionmanagerww_test:session_history"
CID_ROBLOX_MANAGE = "connectionmanagerww_test:roblox_manage"
CID_REMINDERS = "connectionmanagerww_test:reminders"
CID_GUIDE    = "connectionmanagerww_test:guide"

# Durée de vie du guide illustré (message public de ?tguide / panneau privé).
GUIDE_TIMEOUT_SECONDS = 600

# Pagination (panneaux privés)
PAGE_SIZE_CONNECTED_LIST = 8   # 3 composants par membre (section + texte + avatar) : reste sous 40
PAGE_SIZE_HISTORY = 10

# Motifs de fin de session (session_history.end_reason)
END_REASON_MANUAL = "manual"
END_REASON_AUTO = "auto"
END_REASON_FORCED = "forced"
END_REASON_GUILD_LEFT = "guild_left"

# Couleurs proposées dans la liste déroulante : (emoji, nom, valeur)
COLOR_PRESETS: List[Tuple[str, str, int]] = [
    ("<:IMG_2192:1558955628444262530>", "Bleu",      0x3498DB),
    ("<:IMG_2185:1558955616540557362>", "Vert",      0x2ECC71),
    ("<:IMG_2186:1558955618138587217>", "Violet",    0x9B59B6),
    ("<:IMG_2187:1558955619665449070>", "Jaune",     0xF1C40F),
    ("<:IMG_2188:1558955620944707674>", "Orange",    0xE67E22),
    ("<:IMG_2189:1558955622916169878>", "Rouge",     0xE74C3C),
    ("<:IMG_2190:1558955624551948390>", "Rose",      0xFF69B4),
    ("<:IMG_2192:1558955628444262530>", "Turquoise", 0x1ABC9C),
    ("<:IMG_2191:1558955626355232948>", "Blanc",     0xECEFF1),
    ("<:IMG_2193:1558955630042288188>", "Anthracite", 0x2B2D31),
]

# Réglages d'affichage : (colonne SQL, titre, description)
PREF_TOGGLES: List[Tuple[str, str, str]] = [
    ("show_badges",     "<:MedalIcon2x:1539102849882128384> Badges Discord",   "Les badges Discord affichés sous ton pseudo."),
    ("show_role",       "<:ShieldUserIcon3x:1539102809444716594> Rôle",             "Ton rôle, affiché sous tes stats de jeu."),
    ("show_banner",     "<:ImagesIcon2x:1539102742113550336> Bannière",         "L’image tout en haut de ta fiche."),
    ("show_server_tag", "<:TagIcon3x:1539102729090105384> Tag de serveur",   "Ton tag de serveur, à côté de ton pseudo."),
    ("show_roblox",     "<:UserPlatformIcon2x:1539102736476405871> Infos Roblox",     "Ton pseudo et ton statut Roblox, si ton compte est lié."),
]
PREF_BOOL_COLUMNS = ("show_badges", "show_role", "show_banner", "show_server_tag", "show_roblox", "menu_open", "compact_mode")
PREF_STRING_COLUMNS = ("card_order", "card_style", "custom_banner_url")
PREF_ALL_COLUMNS = PREF_BOOL_COLUMNS + ("custom_color",) + PREF_STRING_COLUMNS

# ── Couleurs officielles des badges de statut Discord ──
STATUS_COLOR_ONLINE  = (35, 165, 90, 255)     # #23A55A
STATUS_COLOR_IDLE    = (240, 178, 50, 255)    # #F0B232
STATUS_COLOR_DND     = (242, 63, 67, 255)     # #F23F43
STATUS_COLOR_OFFLINE = (128, 132, 142, 255)   # #80848E
STATUS_CUTOUT_COLOR  = (49, 51, 56, 255)      # #313338 (fond sombre Discord, pour le contour découpé)

# ── Taille du badge de statut (réduite pour rester discrète sur l'avatar) ──
# Exprimée en fraction du diamètre de l'avatar.
STATUS_BADGE_RATIO   = 0.24   # diamètre du badge de statut / diamètre avatar

# ═══════════════════════════════════════════════════════════════════
#  BADGES DISCORD OFFICIELS (public_flags) — emojis custom du serveur
#  Remplace les IDs ci-dessous par ceux de TES propres emojis custom
#  uploadés sur un serveur où le bot est présent, sinon ils ne
#  s'afficheront pas (Discord ne rend un emoji custom que si le bot a
#  accès au serveur qui l'héberge).
# ═══════════════════════════════════════════════════════════════════

EMOJI_STAFF                = "<a:STAFF_DISCORD:1433367154564137040>"
EMOJI_PARTNER              = "<a:PARTNER:1433367153129816094>"
EMOJI_HYPESQUAD_BRAVERY    = "<a:IMG_5602:1433367166224171018>"
EMOJI_HYPESQUAD_BRILLIANCE = "<a:IMG_5599:1433367171999858769>"
EMOJI_HYPESQUAD_BALANCE    = "<a:IMG_5601:1433367167859953724>"
EMOJI_HYPESQUAD_EVENTS     = "<a:BADGE_HYPESQUAD_EVENTS:1392954849213026304>"
EMOJI_MODERATOR_ALUMNI     = "<a:ModeratorProgramsAlumni:1433367157227651112>"
EMOJI_BUGHUNTER_L2         = "<a:IMG_5604:1433367161409241158>"
EMOJI_BUGHUNTER_L1         = "<:IMG_4454:1392955167455973426>"
EMOJI_VERIFIED_DEVELOPER   = "<a:IMG_5607:1433367155843268728>"
EMOJI_ACTIVE_DEVELOPER     = "<a:IMG_5612:1433367149476315218>"
EMOJI_EARLY_SUPPORTER      = "<:IMG_4456:1392955292957937686>"
EMOJI_VERIFIED_BOT         = "<:IMG_6521:1437051251027083427>"
EMOJI_NITRO_FULL           = "<a:NITRO:1433367151531655249>"
EMOJI_NITRO_BOOST          = "<a:NITRO_BOOST:1394886462490673192>"

# Bits officiels de UserFlags (public_flags), confirmés par la
# documentation de discord.py — ce sont les VRAIS bits envoyés par
# l'API Discord, aucune supposition ici.
_FLAG_BIT_STAFF               = 1 << 0
_FLAG_BIT_PARTNER             = 1 << 1
_FLAG_BIT_HYPESQUAD_EVENTS    = 1 << 2
_FLAG_BIT_BUG_HUNTER_L1       = 1 << 3
_FLAG_BIT_HOUSE_BRAVERY       = 1 << 6
_FLAG_BIT_HOUSE_BRILLIANCE    = 1 << 7
_FLAG_BIT_HOUSE_BALANCE       = 1 << 8
_FLAG_BIT_EARLY_SUPPORTER     = 1 << 9
_FLAG_BIT_BUG_HUNTER_L2       = 1 << 14
_FLAG_BIT_VERIFIED_BOT        = 1 << 16
_FLAG_BIT_VERIFIED_DEVELOPER  = 1 << 17
_FLAG_BIT_CERTIFIED_MODERATOR = 1 << 18
_FLAG_BIT_ACTIVE_DEVELOPER    = 1 << 22

# (bit, emoji) : ordre d'affichage volontairement identique à celui du
# vrai profil Discord (badges "historiques" d'abord).
_OFFICIAL_BADGE_BITS: List[Tuple[int, str]] = [
    (_FLAG_BIT_STAFF,               EMOJI_STAFF),
    (_FLAG_BIT_PARTNER,             EMOJI_PARTNER),
    (_FLAG_BIT_HYPESQUAD_EVENTS,    EMOJI_HYPESQUAD_EVENTS),
    (_FLAG_BIT_BUG_HUNTER_L2,       EMOJI_BUGHUNTER_L2),
    (_FLAG_BIT_BUG_HUNTER_L1,       EMOJI_BUGHUNTER_L1),
    (_FLAG_BIT_EARLY_SUPPORTER,     EMOJI_EARLY_SUPPORTER),
    (_FLAG_BIT_VERIFIED_DEVELOPER,  EMOJI_VERIFIED_DEVELOPER),
    (_FLAG_BIT_CERTIFIED_MODERATOR, EMOJI_MODERATOR_ALUMNI),
    (_FLAG_BIT_ACTIVE_DEVELOPER,    EMOJI_ACTIVE_DEVELOPER),
    (_FLAG_BIT_HOUSE_BRAVERY,       EMOJI_HYPESQUAD_BRAVERY),
    (_FLAG_BIT_HOUSE_BRILLIANCE,    EMOJI_HYPESQUAD_BRILLIANCE),
    (_FLAG_BIT_HOUSE_BALANCE,       EMOJI_HYPESQUAD_BALANCE),
    (_FLAG_BIT_VERIFIED_BOT,        EMOJI_VERIFIED_BOT),
]

# ═══════════════════════════════════════════════════════════════════
#  SERVER TAGS (badge de clan/serveur affiché à côté du pseudo)
#  Table hash → emoji custom, à enrichir au fil des hashes identifiés
#  visuellement (voir _get_server_tag ci-dessous pour la méthode).
# ═══════════════════════════════════════════════════════════════════

SERVER_TAG_BADGE_EMOJIS: Dict[str, str] = {
    # "nom_lisible": "<:EMOJI:ID>"
}

# ─────────────────────────────────────────────
# EMOJIS DES BOUTONS : icônes de ta bibliothèque d'emojis d'application
# ─────────────────────────────────────────────
# Chaque icône est désignée par son NOM (IC("RefreshIcon")) : le bot cherche
# « RefreshIcon3x » puis « RefreshIcon2x » parmi tes emojis d'application.
# Pour changer une icône, remplace simplement le nom.

def IC(base: str) -> str:
    """Icône de ta bibliothèque, désignée par son nom (ex. IC("RefreshIcon")).
    Résolue au runtime vers « <nom>3x » puis « <nom>2x » parmi tes emojis d'application."""
    return f"<:{base}:000000000000000000>"


EMOJIS: Dict[str, str] = {
    "players": IC("RobloxNeutralIcon"), "admin": IC("ShieldUserIcon"), "sessions": IC("GroupIcon"),
    "config": IC("SettingsIcon"), "monitor": IC("SpeedometerIcon"), "close": IC("XLargeBoldIcon"),
    "back": IC("ArrowSmallLeftIcon"), "prev": IC("ChevronLargeLeftIcon"), "next": IC("ChevronLargeRightIcon"),
    "refresh": IC("RefreshIcon"), "pause": IC("PauseIcon"), "find": IC("MagnifyingGlassIcon"),
    "limits": IC("TimerIcon"), "banner": IC("ImagesIcon"), "clear": IC("TrashIcon"),
    "database": IC("ServerGridIcon"), "permissions": IC("ShieldLockIcon"), "orphans": IC("ImageBrokenIcon"),
    "roblox_api": IC("RobloxNeutralIcon"), "errors": IC("BugIcon"), "profile": IC("UserIcon"),
    "confirm": IC("CheckmarkLargeBoldIcon"), "cancel": IC("UndoIcon"), "reminder_on": IC("BellIcon"),
    "reminder_off": IC("BellSlashIcon"), "verify": IC("CircleCheckIcon"), "search": IC("MagnifyingGlassIcon"),
    "details": IC("ListBulletsIcon"), "guide": IC("BookCheckIcon"),
    "resume": IC("PlayIcon"), "write": IC("PencilIcon"), "order": IC("ListBulletsIcon"),
    "style": IC("FiltersHorizontalIcon"), "auto_color": IC("SubscriptionIcon"),
    "interval": IC("TimerIcon"), "member": IC("UserIcon"), "report": IC("AnnouncementsWarningIcon"),
    "connect": IC("DoorEnterIcon"), "disconnect": IC("DoorExitIcon"), "menu": IC("MoreVerticalIcon"),
    "customize": IC("PaintPaletteIcon"), "history": IC("BookCheckIcon"), "roblox": IC("RobloxNeutralIcon"),
    "connected_list": IC("GroupIcon"), "reminders": IC("BellIcon"), "time": IC("TimerIcon"),
    "status": IC("AnalyticsIcon"), "stats": IC("GameControllerIcon"), "card": IC("IdIcon"),
    "minimal": IC("ListBulletsIcon"), "accent": IC("SparklesIcon"), "upload": IC("ImagesIcon"),
    "link": IC("LinkIcon"), "bug": IC("BugIcon"), "idea": IC("LightbulbIcon"), "other": IC("CircleQuestionIcon"),
    "account": IC("UserIcon"), "show": IC("CheckmarkLargeBoldIcon"), "hide": IC("XLargeBoldIcon"),
}
# Emojis Unicode : gardés pour mémoire, mais DÉSACTIVÉS sur les boutons (rév. 17).
# Une icône absente de ta bibliothèque est dessinée et importée par le bot
# (voir ICON_GLYPHS) ; en attendant, le bouton garde simplement son libellé.
ALLOW_UNICODE_BUTTON_EMOJIS = False
BUTTON_FALLBACKS: Dict[str, str] = {
    "players": "🎮", "admin": "🛠️", "sessions": "👥", "config": "⚙️", "monitor": "🩺", "close": "✖️",
    "back": "⬅️", "prev": "◀️", "next": "▶️", "refresh": "🔄", "pause": "⏸️", "find": "🔎", "limits": "⏱️",
    "banner": "🖼️", "clear": "🧹", "database": "🗄️", "permissions": "🔐", "orphans": "👻", "roblox_api": "🎮",
    "errors": "🚨", "profile": "👤", "confirm": "✅", "cancel": "↩️", "reminder_on": "🔔", "reminder_off": "🔕",
    "verify": "✅", "search": "🔎", "details": "📋", "guide": "📖",
}


def E(key: str) -> Optional[object]:
    """Emoji d'un bouton : toujours une icône personnalisée (bibliothèque, puis
    icône dessinée par le bot). Jamais d'emoji Unicode, sauf si tu réactives
    ALLOW_UNICODE_BUTTON_EMOJIS."""
    raw = EMOJIS.get(key, "")
    found = component_icon(raw) if raw else None
    if found:
        return parse_emoji(found)
    if ALLOW_UNICODE_BUTTON_EMOJIS and BUTTON_FALLBACKS.get(key):
        try:
            return discord.PartialEmoji.from_str(BUTTON_FALLBACKS[key])
        except Exception:
            return None
    return None

# Table hash de badge (32 caractères hexadécimaux, tel que renvoyé par
# l'API dans primary_guild.badge) → nom lisible dans
# SERVER_TAG_BADGE_EMOJIS ci-dessus. Vide par défaut : tant qu'un hash
# n'est pas explicitement enregistré ici, on affiche le tag texte seul
# (fiable à 100%) plutôt qu'un emoji au hasard qui pourrait être faux.
_TAG_BADGE_HASH_TO_NAME: Dict[str, str] = {}

log = logging.getLogger("ConnectionManagerWW_TEST")
if not log.handlers:
    _h = logging.StreamHandler()
    _h.setFormatter(logging.Formatter("[%(levelname)s] %(name)s: %(message)s"))
    log.addHandler(_h)
log.setLevel(logging.INFO)


class DiscordErrorLogHandler(logging.Handler):
    """
    Handler de logging qui renvoie automatiquement TOUTE erreur (niveau
    ERROR ou plus, ce qui couvre exactement tous les `log.exception(...)`
    et `log.error(...)` du fichier) vers un salon Discord dédié
    (ERROR_LOG_CHANNEL_ID), en plus du log console habituel.

    Pourquoi un logging.Handler plutôt que d'aller modifier chacun des
    `except Exception: log.exception(...)` du fichier un par un : ce
    fichier en compte des dizaines, et en ajouter un nouveau à l'avenir
    ne demanderait sinon pas d'y penser à chaque fois. En branchant ça au
    niveau du logger, TOUTE erreur actuelle ET future est automatiquement
    couverte sans rien avoir à changer ailleurs dans le code.

    Le handler ne bloque JAMAIS le thread appelant : `emit()` est
    synchrone (contrat de `logging.Handler`), donc l'envoi Discord
    (asynchrone) est simplement planifié via `asyncio.create_task` sur la
    boucle d'événements du bot, capturée une fois au démarrage. Si l'envoi
    échoue (permissions manquantes, salon supprimé, Discord indisponible,
    etc.), l'échec est uniquement logué en console — il ne doit surtout
    pas lui-même faire planter quoi que ce soit ni créer une boucle
    d'erreurs sur erreurs.
    """

    def __init__(self, bot: commands.Bot) -> None:
        super().__init__(level=logging.ERROR)
        self.bot = bot
        self.setFormatter(
            logging.Formatter("%(asctime)s [%(levelname)s] %(name)s: %(message)s")
        )
        # Anti-spam : (message, type d'exception) -> timestamp du dernier
        # envoi, pour regrouper silencieusement les erreurs identiques
        # répétées trop rapidement (voir ERROR_LOG_RATE_LIMIT_SECONDS).
        self._last_sent: Dict[Tuple[str, str], float] = {}

    def emit(self, record: logging.LogRecord) -> None:
        try:
            exc_type = record.exc_info[0].__name__ if record.exc_info and record.exc_info[0] else "—"
            RECENT_ERRORS.append((int(time.time()), exc_type, record.getMessage()))
            dedup_key = (record.getMessage(), exc_type)
            now = time.monotonic()
            last = self._last_sent.get(dedup_key, 0.0)
            if now - last < ERROR_LOG_RATE_LIMIT_SECONDS:
                return  # doublon trop rapproché, on ignore silencieusement
            self._last_sent[dedup_key] = now
            if len(self._last_sent) > 500:
                cutoff = now - ERROR_LOG_RATE_LIMIT_SECONDS
                for k in [k for k, ts in self._last_sent.items() if ts < cutoff]:
                    self._last_sent.pop(k, None)

            formatted = self.format(record)
            # La boucle d'événements peut ne pas encore être prête (avant
            # que le bot ait fini de démarrer) — dans ce cas, on abandonne
            # silencieusement plutôt que de lever une exception DANS le
            # handler d'erreurs lui-même (ce qui serait ironique et
            # potentiellement dangereux : boucle d'erreurs sur erreurs).
            loop = getattr(self.bot, "loop", None)
            if loop is None or not loop.is_running():
                return
            asyncio.run_coroutine_threadsafe(self._send_to_channel(formatted), loop)
        except Exception:
            # Ne JAMAIS lever depuis un handler de logging — ça peut
            # créer des boucles infinies ou masquer l'erreur d'origine.
            pass

    async def _send_to_channel(self, formatted_traceback: str) -> None:
        try:
            channel = self.bot.get_channel(ERROR_LOG_CHANNEL_ID)
            if channel is None:
                try:
                    channel = await self.bot.fetch_channel(ERROR_LOG_CHANNEL_ID)
                except Exception:
                    return  # salon introuvable/inaccessible : abandon silencieux

            # Bloc de code Discord (```) demandé explicitement : copiable
            # directement depuis le message par un simple triple-clic,
            # sans avoir à télécharger de fichier. Discord tronque les
            # messages à 2000 caractères ; on coupe proprement AVANT cette
            # limite (en gardant la fin du traceback, la partie la plus
            # utile : c'est elle qui indique la ligne et l'erreur exacte)
            # plutôt que de laisser Discord rejeter l'envoi.
            max_content_len = 1900  # marge sous 2000 pour les ``` + retours à la ligne
            text = formatted_traceback
            if len(text) > max_content_len:
                text = "[...tronqué, voir les logs serveur pour le traceback complet...]\n" + text[-max_content_len:]

            # allowed_mentions=none : le traceback peut contenir du texte
            # utilisateur (ex. contenu du message logué par on_message) —
            # sans ça, un « @everyone » dans un message ferait pinger tout
            # le serveur depuis le salon de log.
            # (Les ``` du texte sont neutralisés pour ne pas casser le bloc ;
            # calcul hors f-string : compatible Python < 3.12.)
            safe_text = text.replace("```", "`\u200b``")
            await channel.send(
                f"```py\n{safe_text}\n```",
                allowed_mentions=discord.AllowedMentions.none(),
            )
        except Exception:
            # IMPORTANT : on utilise print() et pas log.error(...) ici —
            # log.error() repasserait par ce même handler (niveau ERROR),
            # ce qui créerait une boucle : échec d'envoi -> nouvelle
            # tentative d'envoi -> nouvel échec -> ... Ce cas précis (le
            # salon de log lui-même est injoignable) doit rester une
            # simple trace console, jamais renvoyé vers Discord.
            print("[ConnectionManagerWW_TEST] Impossible d'envoyer l'erreur dans le salon de log Discord.")



# Mots-clés acceptés en entrée (n'importe quelle casse) -> action.
# Français uniquement : "tc" = connexion, "td" = déconnexion.
COMMAND_KEYWORDS: Dict[str, str] = {
    "c": "connect",
    "d": "disconnect",
}


# ─────────────────────────────────────────────
# Messages d'erreur (français uniquement)
# ─────────────────────────────────────────────

ERROR_MESSAGES: Dict[str, str] = {
    "not_configured_guild": (
        "<:IMG_4044:1383130510880018502> Le système de connexion n'est pas activé sur ce serveur. "
        "Si c'est une erreur, préviens un admin."
    ),
    "wrong_connect_channel": (
        "<:IMG_4044:1383130510880018502> Cette commande se lance dans le salon de connexion."
    ),
    "wrong_disconnect_channel": (
        "<:IMG_4044:1383130510880018502> Cette commande se lance dans le salon de déconnexion."
    ),
    "already_connected": (
        "<a:IMG_4388:1391771466944610335> Tu as déjà une session en cours. Tape `?td` pour la terminer."
    ),
    "not_connected": (
        "<a:IMG_4388:1391771466944610335> Tu n'as pas de session en cours. Tape `?tc` pour te connecter."
    ),
}


def err(key: str, **kwargs) -> str:
    text = ERROR_MESSAGES.get(key, key)
    try:
        return text.format(**kwargs) if kwargs else text
    except Exception:
        return text


# ─────────────────────────────────────────────
# Types internes
# ─────────────────────────────────────────────

class ConnectedEntry(NamedTuple):
    guild_id:     int
    user_id:      int
    connected_at: Optional[int]
    msg_id:       Optional[int]


class UserPrefs(NamedTuple):
    """Préférences d'affichage d'un utilisateur (par serveur), stockées en base."""
    custom_color:    Optional[int] = None   # None = couleur automatique
    show_badges:     bool = True
    show_role:       bool = True
    show_banner:     bool = True
    show_server_tag: bool = True
    show_roblox:     bool = True
    menu_open:       bool = False           # menu d'options déplié sur le message
    card_order:      str = "session_first"
    card_style:      str = "classic"
    custom_banner_url: Optional[str] = None
    compact_mode:    bool = False


# Ce pool est créé depuis des threads (asyncio.to_thread) : verrou THREAD.
_THREAD_POOL_LOCK = threading.Lock()

_HEX6_RE = re.compile(r"[0-9a-fA-F]{6}")
# Pseudo Roblox plausible : 3 à 20 caractères, lettres / chiffres / « _ ». Sert à refuser localement les saisies
# absurdes sans appeler l'API.
_ROBLOX_USERNAME_RE = re.compile(r"[A-Za-z0-9_]{3,20}")


def is_plausible_roblox_username(text: Optional[str]) -> bool:
    # Volontairement permissif (charset + longueur uniquement) : certains
    # comptes anciens ne respectent pas les règles actuelles sur « _ ».
    return bool(_ROBLOX_USERNAME_RE.fullmatch((text or "").strip()))


def parse_hex_color(text: Optional[str]) -> Optional[int]:
    """Convertit '#FF5733' / 'ff5733' / '#f53' en entier, ou None si invalide."""
    s = (text or "").strip().replace(" ", "")
    if s.startswith("#"):
        s = s[1:]
    if s.lower().startswith("0x"):
        s = s[2:]
    if len(s) == 3:
        s = "".join(c * 2 for c in s)
    # CORRECTION : int(x, 16) accepte aussi « +12345 », « -12345 » ou
    # « 12_345 » -> couleur négative / incohérente rejetée par Discord.
    if len(s) != 6 or not _HEX6_RE.fullmatch(s):
        return None
    try:
        value = int(s, 16)
    except ValueError:
        return None
    # 0x000000 est ambigu côté Discord (« pas de couleur ») : on prend un noir très proche.
    return value if value != 0 else 0x010101



def parse_emoji(raw: Optional[str]) -> Optional[object]:
    """
    Convertit une chaîne d'emoji custom Discord ('<:name:id>' / '<a:name:id>')
    en PartialEmoji utilisable par Button / SelectOption.

    Pourquoi : passer une chaîne brute marche souvent, mais dans certains
    contextes (SelectOption, messages après redémarrage, emojis d'un autre
    serveur) Discord.py / l'API peut échouer à résoudre le format et
    afficher le fallback texte ':name:' (ex. :IMG_2191:). PartialEmoji
    force le format correct côté API.

    Rév. 17 : c'est aussi le point de passage unique des emojis de
    composants. Un emoji Unicode (« ▶️ », « 📝 »…) est remplacé par l'icône
    personnalisée correspondante (MESSAGE_EMOJIS) ; s'il n'en existe pas,
    le bouton n'a pas d'emoji plutôt qu'un emoji basique.
    """
    if not raw:
        return None
    s = str(raw).strip()
    if not s:
        return None
    if not s.startswith("<"):
        custom = MESSAGE_EMOJIS.get(s)
        found = component_icon(custom) if custom else None
        if found:
            s = found
        elif not ALLOW_UNICODE_BUTTON_EMOJIS:
            return None
    elif _EMOJI_TAG_RE.fullmatch(s) and set(_EMOJI_TAG_RE.fullmatch(s).group(3)) == {"0"}:
        found = component_icon(s)
        if not found:
            return None
        s = found
    try:
        return discord.PartialEmoji.from_str(s)
    except Exception:
        return s  # repli : laisse discord.py tenter avec la chaîne


# ─────────────────────────────────────────────
# EMOJIS PERSONNALISÉS DES BOUTONS (un seul endroit à modifier)
# ─────────────────────────────────────────────
# Les valeurs sont des icônes IC("RefreshIcon") résolues parmi tes emojis d'application
# (voir plus haut). Si une icône n'existe pas, BUTTON_FALLBACKS (Unicode) est utilisé.



# ─────────────────────────────────────────────
# EMOJIS PERSONNALISÉS DES MESSAGES (texte)
# ─────────────────────────────────────────────
# Tout emoji Unicode « basique » écrit dans un message est automatiquement
# remplacé à l'envoi par l'emoji personnalisé indiqué ici (clé = emoji Unicode,
# valeur = « <:nom:id> » ou « <a:nom:id> »). Modifie simplement les valeurs.
MESSAGE_EMOJIS: Dict[str, str] = {
    "✅": IC("CircleCheckIcon"), "☑️": IC("CheckmarkLargeBoldIcon"), "➕": IC("PlusLargeIcon"),
    "❌": IC("CircleXIcon"), "✖️": IC("XLargeBoldIcon"), "➖": IC("CircleMinusIcon-primary"), "❎": IC("CircleXIcon-secondary"),
    "⛔": IC("DenyIcon"), "⚠️": IC("WarningIcon"), "👻": IC("ImageBrokenIcon"), "🚨": IC("AnnouncementsWarningIcon"),
    "🔔": IC("BellIcon"), "🔕": IC("BellSlashIcon"), "🩺": IC("SpeedometerIcon"),
    "🔐": IC("ShieldLockIcon"), "🛠️": IC("WrenchIcon"), "🛡️": IC("ShieldIcon"), "🔒": IC("LockIcon"), "🔓": IC("LockUnlockedIcon"),
    "⏸️": IC("PauseIcon"), "▶️": IC("PlayIcon"), "🕐": IC("ClockIcon"), "⏱️": IC("TimerIcon"), "⏳": IC("HourglassIcon"),
    "🎮": IC("RobloxNeutralIcon"), "📋": IC("ClipboardListIcon"), "🔍": IC("MagnifyingGlassIcon"),
    "🔎": IC("MagnifyingGlassIcon"), "📜": IC("BookCheckIcon"),
    "👥": IC("GroupIcon"), "🟢": "<:actif:1500137188749344789>", "🔵": IC("CircleInformationIcon"),
    "🟣": IC("CrownIcon"), "🟡": IC("StarIcon"), "🔴": IC("CircleErrorIcon"), "⚪": IC("ConnectionUnknownIcon"),
    "➡️": IC("ArrowSmallRightIcon"), "⬅️": IC("ArrowSmallLeftIcon"), "↩️": IC("UndoIcon"), "◀️": IC("ChevronLargeLeftIcon"),
    "🔄": IC("RefreshIcon"), "♻️": IC("RetryIcon"), "🎨": IC("PaintPaletteIcon"), "⚙️": IC("SettingsIcon"),
    "🧹": IC("TrashIcon"), "🗄️": IC("ServerGridIcon"), "👤": IC("UserIcon"), "🖼️": IC("ImagesIcon"),
    "📱": IC("MobilePhoneIcon"), "⭐": IC("StarIcon"), "👑": IC("CrownIcon"), "🔗": IC("LinkIcon"), "📌": IC("PinIcon"),
    "📅": IC("CalendarIcon"), "📝": IC("PencilIcon"), "💬": IC("ChatIcon"), "📢": IC("AnnouncementsIcon"),
    "🏆": IC("TrophyIcon"), "🎁": IC("GiftIcon"), "🔧": IC("WrenchIcon"), "🐞": IC("BugIcon"), "📊": IC("AnalyticsIcon"),
    "🌐": IC("GlobeEarthIcon"), "🔥": IC("FireIcon"), "💡": IC("LightbulbIcon"), "ℹ️": IC("CircleInformationIcon"),
    "❓": IC("CircleQuestionIcon"), "⚡": IC("FlashIcon"), "🎟️": IC("TicketIcon"), "🖥️": IC("ScreenIcon"),
}
_MESSAGE_EMOJI_RE = re.compile("|".join(re.escape(k) for k in sorted(MESSAGE_EMOJIS, key=len, reverse=True)))


# Emojis d'APPLICATION (voir _sync_app_emojis) : nom -> « <:nom:id> » utilisable PARTOUT.
# Pourquoi : un emoji de serveur écrit dans le TEXTE d'un message (surtout éphémère
# ou posté dans un autre serveur) s'affiche « :nom: » si @everyone n'a pas la
# permission « Utiliser des émojis externes » — alors que dans un BOUTON il
# s'affiche toujours. Les emojis d'application n'ont pas cette limite.
class _EmojiMap(dict):
    """dict qui compte ses modifications (pour invalider l'index en minuscules)."""

    version = 0

    def _bump(self) -> None:
        self.version += 1

    def __setitem__(self, key, value) -> None:
        super().__setitem__(key, value)
        self._bump()

    def __delitem__(self, key) -> None:
        super().__delitem__(key)
        self._bump()

    def clear(self) -> None:
        super().clear()
        self._bump()

    def update(self, *args, **kwargs) -> None:
        super().update(*args, **kwargs)
        self._bump()

    def pop(self, *args):
        self._bump()
        return super().pop(*args)

    def popitem(self):
        self._bump()
        return super().popitem()

    def setdefault(self, key, default=None):
        self._bump()
        return super().setdefault(key, default)


APP_EMOJI_MAP: Dict[str, str] = _EmojiMap()
_EMOJI_TAG_RE = re.compile(r"<(a?):([\w-]{2,48}):(\d{15,22})>")


def _find_app_emoji(name: str, *, generated: bool = True, known: bool = False) -> Optional[str]:
    """Cherche un emoji d'application : nom exact, puis « nom3x » / « nom2x » (tirets -> _).

    known=True : accepte aussi les emojis écrits en dur dans ce fichier
    (utile pour les boutons avant la fin de la synchronisation).
    generated=True : à défaut, l'icône dessinée par le bot (« vlm_… »)."""
    base = name.replace("-", "_")
    cands = (name, base, base + "3x", base + "2x")
    for cand in cands:
        if cand in APP_EMOJI_MAP:
            return APP_EMOJI_MAP[cand]
    lower = _app_emoji_lower_index()
    for cand in cands:
        hit = lower.get(cand.lower())
        if hit:
            return hit
    if known:
        for cand in cands:
            if cand in KNOWN_ICON_TAGS:
                return KNOWN_ICON_TAGS[cand]
    if generated:
        glyph = glyph_for_icon(name)
        if glyph:
            return APP_EMOJI_MAP.get(generated_icon_name(glyph))
    return None


_APP_EMOJI_LOWER: Dict[str, str] = {}
_APP_EMOJI_LOWER_KEY: Tuple[int, int] = (-1, -1)


def _app_emoji_lower_index() -> Dict[str, str]:
    """Index nom-en-minuscules → emoji, reconstruit seulement quand APP_EMOJI_MAP change."""
    global _APP_EMOJI_LOWER, _APP_EMOJI_LOWER_KEY
    key = (id(APP_EMOJI_MAP), getattr(APP_EMOJI_MAP, "version", len(APP_EMOJI_MAP)))
    if key != _APP_EMOJI_LOWER_KEY:
        _APP_EMOJI_LOWER = {k.lower(): v for k, v in APP_EMOJI_MAP.items()}
        _APP_EMOJI_LOWER_KEY = key
    return _APP_EMOJI_LOWER


def _harvest_known_tags() -> Dict[str, str]:
    """Emojis personnalisés écrits en dur dans ce fichier (nom -> balise).
    Ils servent aux boutons dès le démarrage, avant la synchronisation."""
    try:
        with open(os.path.abspath(__file__), encoding="utf-8") as fh:
            text = fh.read()
    except OSError:
        return {}
    out: Dict[str, str] = {}
    for animated, name, eid in _EMOJI_TAG_RE.findall(text):
        if set(eid) != {"0"}:
            out.setdefault(name, f"<{animated}:{name}:{eid}>")
    return out


KNOWN_ICON_TAGS: Dict[str, str] = _harvest_known_tags()


def component_icon(raw: Optional[str]) -> Optional[str]:
    """Balise d'emoji personnalisé utilisable dans un bouton ou un menu, ou None.

    « <:Nom:000…> » (icône IC) → ta bibliothèque, puis un emoji connu du
    fichier, puis l'icône dessinée par le bot. Une vraie balise est gardée."""
    if not raw:
        return None
    mo = _EMOJI_TAG_RE.fullmatch(str(raw).strip())
    if mo is None:
        return None
    if set(mo.group(3)) != {"0"}:
        return mo.group(0)
    return _find_app_emoji(mo.group(2), known=True)


def _remap_tag(mo: "re.Match[str]") -> str:
    found = _find_app_emoji(mo.group(2))
    if found:
        return found
    # Icône désignée par IC() mais absente de tes emojis : on ne montre rien (jamais « :nom: »).
    return "" if set(mo.group(3)) == {"0"} else mo.group(0)


def emojify(text):
    """Emojis Unicode -> icônes personnalisées, puis résolution vers tes emojis d'application."""
    if not isinstance(text, str) or not text:
        return text
    text = _MESSAGE_EMOJI_RE.sub(
        lambda mo: _EMOJI_TAG_RE.sub(_remap_tag, MESSAGE_EMOJIS[mo.group(0)]) or mo.group(0), text)
    text = _EMOJI_TAG_RE.sub(_remap_tag, text)
    return re.sub(r"(^|\n)((?:#+ |-# |> |[-*•] )?)[ ]+", r"\1\2", text)   # espace orphelin si une icône manque


# Icône automatique selon le CONTEXTE de la phrase (messages sans emoji au départ).
_CONTEXT_RULES: List[Tuple[str, str]] = [
    (r"ne peux pas|refus|réservé|appartient|autre personne|seule la personne|n’appartient|ne correspond pas", "DenyIcon"),
    (r"expir", "ClockWarningIcon"),
    (r"patiente|attends|dans une minute|quelques secondes|temps (?:effectif|restant)|reessaie dans|réessaie dans", "HourglassIcon"),
    (r"en pause|pause", "PauseIcon"),
    (r"pas encore activ|pas activé|introuvable|n[’']arrive pas|ne répond pas|n[’']a pas abouti|invalide|incohérent|hors limites|indisponible|impossible|échec|erreur", "CircleErrorIcon"),
    (r"déconnex|terminée|session est déjà", "DoorExitIcon"),
    (r"déjà une session|session en cours|connecté|connexion", "ConnectionFineIcon"),
    (r"roblox|vérifi|code", "RobloxNeutralIcon"),
    (r"rappel", "BellIcon"),
    (r"historique|archive", "BookCheckIcon"),
    (r"bannière|image|lien", "ImagesIcon"),
    (r"couleur|personnalis", "PaintPaletteIcon"),
    (r"joueur|en jeu|valmoria|présence", "GameControllerIcon"),
    (r"administr|propriétaire|owner|accès", "ShieldLockIcon"),
    (r"serveur|guild", "ServerIcon"),
    (r"salon|channel", "HashmarkIcon"),
    (r"\brôles?\b|\broles?\b|staff|modérat", "StaffBadgeIcon"),
    (r"permission|autoris", "KeyIcon"),
    (r"base de données|database|sqlite", "ServerGridIcon"),
    (r"durée|\btemps\b|minute|\bheures?\b|seconde|délai|chrono", "TimerIcon"),
    (r"\bdate\b|calendrier|\bjours?\b", "CalendarIcon"),
    (r"statut|état|actif|status", "AnalyticsIcon"),
    (r"limite|maximum|max\b|quota", "SpeedometerIcon"),
    (r"paramètre|configur|réglage|option", "SettingsIcon"),
    (r"utilisateur|membre|pseudo|\bnom\b|profil|\bcompte", "UserIcon"),
    (r"identifiant|\bid\b", "IdIcon"),
    (r"message|texte|description|titre", "ChatIcon"),
    (r"signal|report|alerte|attention", "AnnouncementsWarningIcon"),
    (r"bot\b|version|développé", "RobotIcon"),
    (r"liste|page|total|résumé|aperçu", "ListBulletsIcon"),
    (r"actualis|rafraîch|recherche", "RefreshIcon"),
    (r"supprim|retir|efface", "TrashIcon"),
    (r"ajout|créé|création|nouveau", "CirclePlusIcon-primary"),
    (r"enregistr|pris en compte|envoyé|merci|bien vérifié|actualisée|fermé|mis à jour|succès|ok\b|prêt|vérifié", "CircleCheckIcon"),
]


def _starts_with_icon(text: str) -> bool:
    """True si le texte commence déjà par un emoji (personnalisé ou Unicode), même en gras."""
    t = str(text).lstrip().lstrip("*_~|").lstrip()
    if not t:
        return False
    if t.startswith(("<:", "<a:")) or _MESSAGE_EMOJI_RE.match(t):
        return True
    return unicodedata.category(t[0]) == "So"


def auto_icon(text: str, color: Optional[int] = None) -> str:
    """Ajoute en tête une icône adaptée au contexte si la phrase n'en a pas déjà une."""
    if not isinstance(text, str) or not text.strip():
        return text
    head = text.lstrip()
    if head[:1] in ("<", "#", "-", "*", "_", "`", ">") or _starts_with_icon(head) or not head[0].isalnum():
        return text
    low = text.lower()
    for pattern, icon in _CONTEXT_RULES:
        if re.search(pattern, low):
            return f"{IC(icon)} {text}"
    if color == COLOR_ERROR:
        return f"{IC('CircleErrorIcon')} {text}"
    return f"{IC('CircleInformationIcon')} {text}"


_LINE_PREFIX_RE = re.compile(r"^(\s*(?:(?:#{1,3} |-# |[-*•] |> |\d+[.)] )\s*)*)(.*)$", re.S)
TEXT_LIMIT = 4000


def _line_icon(body: str, heading: bool, small: bool) -> Optional[str]:
    """Icône du sujet de la phrase, ou None si rien de précis n'est reconnu."""
    low = body.lower()
    for pattern, icon in _CONTEXT_RULES:
        if re.search(pattern, low):
            return icon
    return None


def decorate(text):
    """Ajoute une icône adaptée au sujet : titres et paragraphes seulement.

    Règles (rév. 17) : pas d'icône sur les petites lignes « -# », les listes,
    les lignes qui en ont déjà une, le code et les liens ; et sous un titre
    déjà illustré, les paragraphes de la même section restent sobres."""
    if not isinstance(text, str) or not text.strip():
        return text
    out, in_code = [], False
    section_has_icon = False
    for line in text.split("\n"):
        if line.strip().startswith("```"):
            in_code = not in_code
            out.append(line)
            continue
        if in_code or not line.strip() or not any(ch.isalnum() for ch in line):
            out.append(line)
            continue
        prefix, body = _LINE_PREFIX_RE.match(line).groups()
        b = body.lstrip()
        small = "-#" in prefix
        heading = "#" in prefix.replace("-#", "")
        listed = bool(re.search(r"(?:^|\s)(?:[-*•]|\d+[.)])\s", prefix))
        if heading:
            section_has_icon = False
        if (not b or small or listed or _starts_with_icon(b) or b.startswith(("http", "`", "[", ">"))
                or _EMOJI_TAG_RE.match(b) or (section_has_icon and not heading)):
            if heading and _starts_with_icon(b):
                section_has_icon = True
            out.append(line)
            continue
        icon = _line_icon(b, heading, small)
        if icon and heading:
            section_has_icon = True
        out.append(f"{prefix}{IC(icon)} {body}" if icon else line)
    return "\n".join(out)


def full_emojify(text):
    """decorate() + emojify() ; si trop long pour Discord, on retombe sur emojify() seul."""
    if not isinstance(text, str) or not text:
        return text
    rich = emojify(decorate(text))
    if len(rich) <= TEXT_LIMIT:
        return rich
    plain = emojify(text)
    return plain if len(plain) <= TEXT_LIMIT else plain[: TEXT_LIMIT - 1] + "…"


class TD(ui.TextDisplay):
    """TextDisplay : icône personnalisée sur chaque ligne + résolution vers tes emojis d'application."""

    def __init__(self, content: str, **kwargs) -> None:
        super().__init__(full_emojify(content), **kwargs)


# ─────────────────────────────────────────────
# Layouts utilitaires Components V2 (remplacent les anciens embeds / textes bruts)
# ─────────────────────────────────────────────

class NoticeLayout(ui.LayoutView):
    """Petit message d'information / d'erreur en Components V2 (container coloré).

    preview : réponse visuelle (VisualAnswer) affichée en haut du cadre — ses
    fichiers doivent être joints au même envoi (files=preview_files(preview))."""

    def __init__(
        self,
        text: str,
        *,
        title: Optional[str] = None,
        color: int = COLOR_NORMAL,
        footer: bool = False,
        preview: Preview = None,
    ) -> None:
        super().__init__(timeout=None)
        container = ui.Container(accent_color=color)
        add_preview(container, preview)
        if title:
            container.add_item(TD(f"## {auto_icon(title, color)}"))
        container.add_item(TD(auto_icon(text, color) if not title else text))
        if footer:
            container.add_item(ui.Separator(spacing=discord.SeparatorSpacing.small))
            container.add_item(TD("-# Bot développé par KML"))
        self.add_item(container)


class ReportDMLayout(ui.LayoutView):
    """Signalement reçu en DM par le propriétaire du bot (ancien embed, maintenant en V2)."""

    def __init__(
        self,
        *,
        content: str,
        reporter: object,
        reporter_id: int,
        guild_name: str,
        channel_name: str,
        category: Optional[str] = None,
        images: Sequence[str] = (),
        other_files: Sequence[str] = (),
        missing_files: int = 0,
        reporter_avatar: Optional[str] = None,
    ) -> None:
        super().__init__(timeout=None)
        container = ui.Container(accent_color=COLOR_REPORT)
        head = "## <:AnnouncementsWarningIcon3x:1539102609783394474> Nouveau signalement"
        if category in REPORT_CATEGORY_LABELS:
            head += f"\n-# {IC(REPORT_CATEGORY_ICONS[category])} {REPORT_CATEGORY_LABELS[category]}"
        if reporter_avatar:
            container.add_item(ui.Section(TD(head), accessory=ui.Thumbnail(media=reporter_avatar)))
        else:
            container.add_item(TD(head))
        container.add_item(TD(content))
        if images:
            gallery = ui.MediaGallery()
            for name in list(images)[:10]:
                gallery.add_item(media=f"attachment://{name}", description="Capture jointe au signalement")
            container.add_item(gallery)
        for name in list(other_files)[:REPORT_MAX_FILES]:
            container.add_item(ui.File(media=f"attachment://{name}"))
        if missing_files:
            container.add_item(TD(f"-# {missing_files} pièce{'s' if missing_files > 1 else ''} jointe{'s' if missing_files > 1 else ''} n’a pas pu être récupérée."))
        container.add_item(ui.Separator())
        container.add_item(
            TD(
                f"**Utilisateur** : {discord.utils.escape_markdown(str(reporter))} (`{reporter_id}`)\n"
                f"**Serveur** : {discord.utils.escape_markdown(str(guild_name))}\n"
                f"**Salon** : {discord.utils.escape_markdown(str(channel_name))}\n"
                f"**Envoyé** : <t:{int(time.time())}:F>"
            )
        )
        container.add_item(ui.Separator(spacing=discord.SeparatorSpacing.small))
        container.add_item(TD("-# Bot développé par KML"))
        self.add_item(container)


def _response_edits_source_message(interaction: discord.Interaction) -> bool:
    """
    True si l'interaction a été acquittée par un defer() « mise à jour du
    message » (ou un edit_message) : dans ce cas, edit_original_response
    modifierait le message SOURCE (ex. le message de connexion PUBLIC) au
    lieu d'un message éphémère — il faut alors passer par followup.send.
    """
    rtype = getattr(interaction.response, "type", None)
    return rtype in (
        discord.InteractionResponseType.deferred_message_update,
        discord.InteractionResponseType.message_update,
    )


async def _send_private_notice(interaction: discord.Interaction, view: ui.LayoutView) -> None:
    """
    Envoie un message PRIVÉ (éphémère) quel que soit l'état de l'interaction :
      • pas encore acquittée      -> response.send_message(ephemeral=True)
      • acquittée par « thinking » -> edit_original_response (message éphémère)
      • acquittée par une mise à jour du message source -> followup éphémère
        (CORRECTION CRITIQUE : avant, edit_original_response remplaçait le
        message de connexion PUBLIC par l'avis d'erreur).
    """
    if not interaction.response.is_done():
        await interaction.response.send_message(view=view, ephemeral=True)
    elif _response_edits_source_message(interaction):
        await interaction.followup.send(view=view, ephemeral=True)
    else:
        await interaction.edit_original_response(view=view)


def _lock_is_idle(lock: asyncio.Lock) -> bool:
    """True si le verrou est libre ET qu'aucune coroutine n'attend de l'acquérir.

    NOTE : `_waiters` est un attribut interne d'asyncio.Lock (stable de
    Python 3.8 à 3.14) ; en son absence on reste prudent (False = on garde).
    """
    if lock.locked():
        return False
    waiters = getattr(lock, "_waiters", ())
    if waiters is None:
        return True
    try:
        return not any(not w.done() for w in waiters)
    except Exception:
        return False


def _detach_layout(layout: object) -> None:
    """Arrête un ConnectionLayout avant envoi/édition (voir ConnectionLayout.detach_from_store)."""
    detach = getattr(layout, "detach_from_store", None)
    if callable(detach):
        detach()


async def _notify_callback_error(interaction: discord.Interaction) -> None:
    """Message d'erreur éphémère générique (V2) quand un callback de bouton plante.

    Gère les trois états possibles de l'interaction (voir _send_private_notice) :
    ne modifie JAMAIS le message public sur lequel le bouton a été cliqué.
    """
    try:
        await _send_private_notice(
            interaction,
            NoticeLayout(
                "Ça n’a pas marché. Réessaie dans un instant.",
                color=COLOR_ERROR,
            ),
        )
    except Exception as exc:
        # Pas de log.exception ici (niveau ERROR -> salon Discord) : c'est
        # une erreur secondaire (interaction expirée, etc.).
        log.warning("Impossible de notifier l'erreur à l'utilisateur : %r", exc)


# ─────────────────────────────────────────────
# Bouton "Signaler un problème" + Modal
# ─────────────────────────────────────────────

# ── Formulaires (modals) Components V2 ──
# discord.py ≥ 2.6 : ui.Label (titre + aide sous chaque champ) ;
# discord.py ≥ 2.7 : choix uniques (RadioGroup) et envoi de fichiers (FileUpload).
# Sur une version plus ancienne, les formulaires retombent sur de simples champs texte.
HAS_MODAL_LABEL = hasattr(ui, "Label")
HAS_MODAL_RADIO = HAS_MODAL_LABEL and hasattr(ui, "RadioGroup") and hasattr(discord, "RadioGroupOption")
HAS_MODAL_UPLOAD = HAS_MODAL_LABEL and hasattr(ui, "FileUpload")

REPORT_MAX_FILES = 3
REPORT_MAX_FILE_BYTES = 8 * 1024 * 1024
# (valeur, libellé, aide) — l'ordre est celui du formulaire.
REPORT_CATEGORIES: Tuple[Tuple[str, str, Optional[str]], ...] = (
    ("bug", "Un bouton ou une commande", "Rien ne se passe, ou ça affiche une erreur."),
    ("time", "Mon temps de session", "Chrono, pause ou historique faux."),
    ("roblox", "Mon compte Roblox", "L’association ou la vérification bloque."),
    ("idea", "Une idée", "Quelque chose à ajouter ou à changer."),
    ("other", "Autre chose", None),
)
REPORT_CATEGORY_LABELS: Dict[str, str] = {v: label for v, label, _ in REPORT_CATEGORIES}
REPORT_CATEGORY_ICONS: Dict[str, str] = {
    "bug": "BugIcon", "time": "TimerIcon", "roblox": "RobloxNeutralIcon",
    "idea": "LightbulbIcon", "other": "CircleQuestionIcon",
}


def text_field(text: str, *, description: Optional[str] = None, **kwargs) -> Tuple[ui.Item, ui.TextInput]:
    """Champ texte de formulaire. Renvoie (élément à ajouter au modal, TextInput).

    Avec ui.Label : titre + petite aide sous le titre. Sinon : TextInput
    classique, l'aide passe dans le texte grisé du champ."""
    if HAS_MODAL_LABEL:
        field = ui.TextInput(**kwargs)
        return ui.Label(text=text[:45], description=(description[:100] if description else None), component=field), field
    if description and not kwargs.get("placeholder"):
        kwargs["placeholder"] = description[:100]
    field = ui.TextInput(label=text[:45], **kwargs)
    return field, field


class ReportProblemModal(ui.Modal):
    """Formulaire ouvert quand l'utilisateur clique sur le bouton de rapport."""

    def __init__(self, cog: "ConnectionManagerWWTest") -> None:
        super().__init__(title="Signaler un problème")
        self.cog = cog
        self.category_input = None
        self.files_input = None

        if HAS_MODAL_RADIO:
            self.category_input = ui.RadioGroup(
                required=True,
                options=[discord.RadioGroupOption(label=label, value=value, description=desc)
                         for value, label, desc in REPORT_CATEGORIES],
            )
            self.add_item(ui.Label(text="C’est à propos de…", component=self.category_input))

        item, self.description_input = text_field(
            "Que se passe-t-il ?",
            description="Ce que tu faisais, et ce qui s’est passé.",
            style=discord.TextStyle.paragraph,
            placeholder="Ex. : j’ai cliqué sur Pause et le chrono a continué.",
            required=True,
            max_length=1000,
        )
        self.add_item(item)

        if HAS_MODAL_UPLOAD:
            self.files_input = ui.FileUpload(required=False, min_values=0, max_values=REPORT_MAX_FILES)
            self.add_item(ui.Label(
                text="Capture d’écran",
                description=f"Facultatif, {REPORT_MAX_FILES} fichiers max.",
                component=self.files_input,
            ))

    @property
    def category(self) -> Optional[str]:
        value = getattr(self.category_input, "value", None) if self.category_input is not None else None
        return value if value in REPORT_CATEGORY_LABELS else None

    @property
    def attachments(self) -> List[object]:
        if self.files_input is None:
            return []
        return list(getattr(self.files_input, "values", None) or [])[:REPORT_MAX_FILES]

    async def on_submit(self, interaction: discord.Interaction) -> None:
        content = self.description_input.value

        # ── Correction (acquittement immédiat) ──
        # La version précédente attendait la fin de l'envoi du DM au
        # propriétaire AVANT de répondre — or ce DM est un appel réseau
        # qui peut prendre plus de 3 s (limite Discord), ce qui faisait
        # échouer l'interaction ("Cette interaction a échoué"). On acquitte
        # donc TOUT DE SUITE via defer, PUIS on envoie le DM, et on édite la
        # réponse pour confirmer.
        try:
            await interaction.response.defer(ephemeral=True, thinking=True)
        except discord.InteractionResponded:
            pass
        except Exception:
            log.exception("Impossible de defer le modal de signalement.")

        ok, cooldown_remaining = await self.cog.send_report_to_owner(
            interaction, content, category=self.category, attachments=self.attachments)
        if ok:
            n_files = len(self.attachments)
            msg = "<a:IMG_4363:1391536913252352071> Bien reçu, merci."
            if n_files:
                msg += f"\n-# {n_files} fichier{'s' if n_files > 1 else ''} joint{'s' if n_files > 1 else ''}."
        elif cooldown_remaining is not None:
            msg = (
                f"<:HourglassIcon2x:1539102862779482183> Tu pourras en envoyer un autre dans {cooldown_remaining:.0f} s."
            )
        else:
            msg = (
                "<:WarningIcon2x:1539102799152021524> Ton signalement n'est pas parti. Réessaie dans un instant ; "
                "si ça bloque encore, préviens un admin."
            )
        try:
            await interaction.edit_original_response(
                view=NoticeLayout(
                    msg,
                    color=COLOR_FIRST_CONNECTION if ok else COLOR_ERROR,
                )
            )
        except Exception:
            log.exception("Impossible de confirmer l'envoi du rapport à l'utilisateur.")

    async def on_error(self, interaction: discord.Interaction, error: Exception) -> None:
        # CORRECTION : log.exception() hors d'un bloc except n'a pas de
        # traceback ; on passe l'exception explicitement.
        log.error("Erreur dans ReportProblemModal : %s", error, exc_info=error)
        # CORRECTION : si le defer() avait déjà eu lieu, l'utilisateur
        # restait bloqué sur « réfléchit… » (aucune réponse envoyée).
        await _notify_callback_error(interaction)


class ReportButton(ui.Button):
    """Bouton persistant 'Signaler un problème' — fonctionne tout le temps,
    y compris après un redémarrage du bot, grâce à un custom_id fixe.

    compact=True : libellé raccourci ("Signaler") pour tenir à QUATRE boutons
    sur la même ligne quand le menu d'options est déplié."""

    def __init__(self, cog: "ConnectionManagerWWTest", *, compact: bool = False) -> None:
        super().__init__(
            label="Signaler" if compact else "Signaler un problème",
            style=discord.ButtonStyle.danger,
            emoji=parse_emoji("<:IMG_4706:1397763282017849354>"),
            custom_id=CID_REPORT,
        )
        self.cog = cog

    async def callback(self, interaction: discord.Interaction) -> None:
        # NOUVEAU : un aperçu illustré explique d'abord où part le signalement ;
        # le formulaire s'ouvre avec le bouton « Écrire mon signalement ».
        try:
            await self.cog.handle_report_preview(interaction)
        except Exception:
            log.exception("Impossible d'ouvrir l'aperçu de signalement.")
            await _notify_callback_error(interaction)


class PauseButton(ui.Button):
    """
    Bouton persistant "Mettre en pause" / "Reprendre" sur le message de
    connexion : permet de suspendre le décompte du temps de session (donc
    la durée minimale de 10 minutes ET l'auto-déconnexion) sans avoir à se
    déconnecter réellement — utile par exemple si l'utilisateur doit
    s'absenter momentanément.

    ── ANTI-ABUS ──
    - custom_id fixe => persistant après un redémarrage du bot.
    - Un cooldown court (PAUSE_TOGGLE_COOLDOWN_SECONDS) empêche de spammer
      le bouton (rafale de réécritures DB + d'éditions de message).
    - Une pause a une durée MAXIMALE (MAX_PAUSE_DURATION_SECONDS) : passé
      ce délai, la background_loop la lève automatiquement pour éviter
      qu'une session reste "gelée" indéfiniment.
    - Seul le propriétaire de la session (ou le propriétaire du bot,
      lorsqu'il agit au nom d'un autre utilisateur — voir ?tc/?td avec
      mention) peut basculer la pause de cette session.
    - Une limite MAX_PAUSES_PER_SESSION s'applique au nombre de MISES en
      pause sur une même session (la reprise n'est jamais limitée) — voir
      handle_pause_toggle pour le détail. Le bouton reflète visuellement
      cette limite (couleur et libellé adaptés) une fois atteinte, mais
      reste cliquable : la vérification qui compte est toujours faite
      côté serveur dans handle_pause_toggle, jamais uniquement côté
      affichage.
    """

    def __init__(
        self,
        cog: "ConnectionManagerWWTest",
        *,
        is_paused: bool = False,
        pause_count: int = 0,
        compact: bool = True,
    ) -> None:
        limit_reached = (not is_paused) and pause_count >= MAX_PAUSES_PER_SESSION
        if is_paused:
            label = "Reprendre"
            style = discord.ButtonStyle.success
            emoji = "<:IMG_6084:1434204465417945249>"
        elif limit_reached:
            # Libellé court : le bouton partage sa ligne avec 3 autres boutons.
            label = "Limite atteinte" if compact else "Limite de pauses atteinte"
            style = discord.ButtonStyle.danger
            emoji = "<:IMG_5159:1409710574656295053>"
        else:
            label = "Mettre en pause"
            style = discord.ButtonStyle.secondary
            emoji = "<:IMG_5159:1409710574656295053>"

        super().__init__(
            label=label,
            style=style,
            emoji=parse_emoji(emoji),
            custom_id=CID_PAUSE,
        )
        self.cog = cog

    async def callback(self, interaction: discord.Interaction) -> None:
        try:
            await self.cog.handle_pause_toggle(interaction)
        except Exception:
            log.exception("Erreur dans le callback du bouton pause.")
            await _notify_callback_error(interaction)


class MenuToggleButton(ui.Button):
    """
    Bouton « Options » (menu replié) / « ✖️ » (menu déplié) : déplie ou
    replie la ligne de SEPT boutons (2 lignes) sous le message de connexion.
    Même custom_id dans les deux états => un seul enregistrement persistant.

    NOTE (nouveau) : le bouton replié affiche UNIQUEMENT son emoji (pas de
    label), comme demandé, pour occuper le moins de place possible.
    """

    def __init__(self, cog: "ConnectionManagerWWTest", *, is_open: bool = False) -> None:
        super().__init__(
            label=None,
            emoji=parse_emoji(
                "<:XLargeBoldIcon3x:1539102888931102760>"
                if is_open else
                "<:MoreVerticalIcon2x:1539102876213977260>"
            ),
            style=discord.ButtonStyle.secondary,
            custom_id=CID_MENU,
        )
        self.cog = cog

    async def callback(self, interaction: discord.Interaction) -> None:
        try:
            await self.cog.handle_menu_toggle(interaction)
        except Exception:
            log.exception("Erreur dans le callback du bouton options.")
            await _notify_callback_error(interaction)


class CustomizeButton(ui.Button):
    """Bouton « 🎨 Personnaliser » : ouvre le panneau éphémère de personnalisation."""

    def __init__(self, cog: "ConnectionManagerWWTest") -> None:
        super().__init__(
            label="Personnaliser",
            emoji=parse_emoji("<:PaintPaletteIcon2x:1539102877358759997>"),
            style=discord.ButtonStyle.primary,
            custom_id=CID_CUSTOM,
        )
        self.cog = cog

    async def callback(self, interaction: discord.Interaction) -> None:
        try:
            await self.cog.handle_customize_open(interaction)
        except Exception:
            log.exception("Erreur dans le callback du bouton personnaliser.")
            await _notify_callback_error(interaction)


class ConnectedListButton(ui.Button):
    """
    Bouton « 👥 Connectés » (nouveau) : ouvre un panneau PRIVÉ paginé listant
    les personnes ayant une session active sur le serveur où le bouton est
    utilisé, avec le nom Discord, la durée de session et un indicateur de
    pause pour chacune — le DÉTAIL derrière le compteur global affiché sur
    le message de connexion.
    """

    def __init__(self, cog: "ConnectionManagerWWTest", *, compact: bool = True) -> None:
        super().__init__(
            label="Connectés" if compact else "Liste des connectés",
            emoji=parse_emoji("<:ConnectionFineIcon2x:1539102326529204286>"),
            style=discord.ButtonStyle.secondary,
            custom_id=CID_CONNECTED_LIST,
        )
        self.cog = cog

    async def callback(self, interaction: discord.Interaction) -> None:
        try:
            await self.cog.handle_open_connected_list(interaction)
        except Exception:
            log.exception("Erreur dans le callback du bouton connectés.")
            await _notify_callback_error(interaction)


class HistoryButton(ui.Button):
    """
    Bouton « 📜 Historique » (nouveau) : ouvre un panneau PRIVÉ paginé listant
    les 10 dernières sessions TERMINÉES de l'utilisateur qui clique, avec
    date de début, date de fin, durée effective, temps cumulé en pause,
    nombre de pauses et motif de fin (déconnexion manuelle / automatique /
    forcée). Peut naviguer vers les sessions précédentes via la pagination.
    """

    def __init__(self, cog: "ConnectionManagerWWTest", *, compact: bool = True) -> None:
        super().__init__(
            label="Historique" if compact else "Mon historique",
            emoji=parse_emoji("<:BookCheckIcon2x:1539102119087444009>"),
            style=discord.ButtonStyle.secondary,
            custom_id=CID_HISTORY,
        )
        self.cog = cog

    async def callback(self, interaction: discord.Interaction) -> None:
        try:
            await self.cog.handle_open_history(interaction)
        except Exception:
            log.exception("Erreur dans le callback du bouton historique.")
            await _notify_callback_error(interaction)


class RobloxManageButton(ui.Button):
    """
    Bouton « 🎮 Gérer mon compte Roblox » (nouveau) : ouvre un panneau PRIVÉ
    permettant d'associer / modifier / supprimer / consulter un pseudo
    Roblox SANS avoir à taper la commande ?tc <pseudo>. Utilise le même
    mécanisme de résolution de pseudo que ?tc (resolve_roblox_username).
    """

    def __init__(self, cog: "ConnectionManagerWWTest", *, compact: bool = True) -> None:
        super().__init__(
            label="Roblox" if compact else "Gérer mon compte Roblox",
            emoji=parse_emoji("<:RobloxNeutralIcon2x:1539101791067574282>"),
            style=discord.ButtonStyle.primary,
            custom_id=CID_ROBLOX_MANAGE,
        )
        self.cog = cog

    async def callback(self, interaction: discord.Interaction) -> None:
        try:
            await self.cog.handle_open_roblox_manage(interaction)
        except Exception:
            log.exception("Erreur dans le callback du bouton Roblox.")
            await _notify_callback_error(interaction)



class ReminderButton(ui.Button):
    """Ouvre les réglages de rappels privés de la session active."""

    def __init__(self, cog: "ConnectionManagerWWTest") -> None:
        super().__init__(
            label="Rappels privés",
            emoji=E("reminder_off"),
            style=discord.ButtonStyle.secondary,
            custom_id=CID_REMINDERS,
        )
        self.cog = cog

    async def callback(self, interaction: discord.Interaction) -> None:
        try:
            await self.cog.handle_open_reminders(interaction)
        except Exception:
            log.exception("Erreur dans le callback des rappels privés.")
            await _notify_callback_error(interaction)


class ReminderEnabledButton(ui.Button):
    def __init__(self, cog: "ConnectionManagerWWTest", guild_id: int, user_id: int, enabled: bool, interval: int) -> None:
        super().__init__(
            label="Désactiver les rappels" if enabled else "Activer les rappels",
            emoji=E("reminder_on") if enabled else E("reminder_off"),
            style=discord.ButtonStyle.danger if enabled else discord.ButtonStyle.success,
        )
        self.cog, self.guild_id, self.user_id = cog, int(guild_id), int(user_id)
        self.enabled, self.interval = bool(enabled), int(interval)

    async def callback(self, interaction: discord.Interaction) -> None:
        try:
            if interaction.user.id not in (self.user_id, BOT_OWNER_ID):
                return await self.cog._ack_ephemeral(interaction, "Tu ne peux pas modifier les rappels de quelqu’un d’autre.")
            await self.cog.set_reminder_preferences(
                self.guild_id, self.user_id, enabled=not self.enabled, interval_minutes=self.interval
            )
            panel, preview = await ReminderPanel.create(self.cog, self.guild_id, self.user_id, not self.enabled, self.interval)
            await interaction.response.edit_message(view=panel, attachments=preview_files(preview))
        except Exception:
            log.exception("Erreur lors du changement d'état des rappels.")
            await _notify_callback_error(interaction)


class ReminderIntervalSelect(ui.Select):
    def __init__(self, cog: "ConnectionManagerWWTest", guild_id: int, user_id: int, enabled: bool, interval: int) -> None:
        options = [
            discord.SelectOption(
                label=(f"Toutes les {minutes} min" if minutes < 60 else f"Toutes les {minutes // 60} h"),
                value=str(minutes),
                emoji=E("interval"),
                default=int(interval) == minutes,
            )
            for minutes in REMINDER_MINUTES
        ]
        super().__init__(placeholder="Fréquence des rappels…", min_values=1, max_values=1, options=options)
        self.cog, self.guild_id, self.user_id = cog, int(guild_id), int(user_id)
        self.enabled = bool(enabled)

    async def callback(self, interaction: discord.Interaction) -> None:
        try:
            if interaction.user.id not in (self.user_id, BOT_OWNER_ID):
                return await self.cog._ack_ephemeral(interaction, "Tu ne peux pas modifier les rappels de quelqu’un d’autre.")
            interval = int(self.values[0])
            if interval not in REMINDER_MINUTES:
                return await self.cog._ack_ephemeral(interaction, "Cette fréquence de rappel n’est pas disponible.")
            await self.cog.set_reminder_preferences(
                self.guild_id, self.user_id, enabled=self.enabled, interval_minutes=interval
            )
            panel, preview = await ReminderPanel.create(self.cog, self.guild_id, self.user_id, self.enabled, interval)
            await interaction.response.edit_message(view=panel, attachments=preview_files(preview))
        except Exception:
            log.exception("Erreur lors du choix de la fréquence des rappels.")
            await _notify_callback_error(interaction)


class ReminderCloseButton(ui.Button):
    def __init__(self) -> None:
        super().__init__(label="Fermer", emoji=E("close"), style=discord.ButtonStyle.secondary)

    async def callback(self, interaction: discord.Interaction) -> None:
        if self.view is not None:
            self.view.stop()
        try:
            await interaction.response.edit_message(
                view=NoticeLayout("Réglages des rappels fermés.", color=COLOR_NORMAL), attachments=[]
            )
        except Exception:
            log.exception("Impossible de fermer le panneau des rappels.")


class ReminderPanel(ui.LayoutView):
    def __init__(
        self, cog: "ConnectionManagerWWTest", guild_id: int, user_id: int, enabled: bool, interval: int,
        *, preview: Preview = None,
    ) -> None:
        super().__init__(timeout=CUSTOMIZE_PANEL_TIMEOUT_SECONDS)
        self.user_id = int(user_id)
        container = ui.Container(accent_color=COLOR_NORMAL)
        add_preview(container, preview)
        frequency = f"{interval} min" if interval < 60 else f"{interval // 60} h"
        state = f"**Activés** · toutes les **{frequency}**" if enabled else "**Désactivés**"
        container.add_item(TD(
            "# 🔔 Rappels privés\n"
            f"-# {state}\n\n"
            "Pendant ta session, le bot t’envoie un MP pour te rappeler qu’elle tourne. "
            "Ça s’arrête dès que tu te déconnectes."
        ))
        container.add_item(ui.Separator())
        container.add_item(ui.ActionRow(ReminderIntervalSelect(cog, guild_id, user_id, enabled, interval)))
        container.add_item(ui.ActionRow(
            ReminderEnabledButton(cog, guild_id, user_id, enabled, interval),
            ReminderCloseButton(),
        ))
        self.add_item(container)

    @staticmethod
    def chips_for(enabled: bool, interval: int) -> Tuple[str, str]:
        every = f"Toutes les {interval} min" if interval < 60 else f"Toutes les {interval // 60} h"
        return ("Activés" if enabled else "Désactivés"), every

    @classmethod
    async def create(
        cls, cog: "ConnectionManagerWWTest", guild_id: int, user_id: int, enabled: bool, interval: int,
    ) -> Tuple["ReminderPanel", Preview]:
        """Construit le panneau ET son image d'en-tête (à joindre au même envoi)."""
        preview = await build_preview_file("reminders", chips=cls.chips_for(enabled, interval))
        return cls(cog, guild_id, user_id, enabled, interval, preview=preview), preview

    async def interaction_check(self, interaction: discord.Interaction) -> bool:
        if interaction.user.id not in (self.user_id, BOT_OWNER_ID):
            await _deny_interaction(interaction, "Ces réglages ne sont pas à toi.")
            return False
        return True


# ── Vue persistante (custom_id fixes) — CRITIQUE pour les boutons après redémarrage ──

class PersistentControlsView(ui.View):
    """
    Vue classique (pas LayoutView) dont le SEUL rôle est d'enregistrer
    auprès de discord.py tous les custom_id persistants de ce cog.

    Pourquoi une View classique plutôt qu'un LayoutView :
      • bot.add_view() découvre de façon fiable les composants d'une
        ui.View à plat ;
      • avec un LayoutView imbriqué (Container > ActionRow > Button),
        certains custom_id peuvent ne pas être enregistrés correctement
        selon la version de discord.py, ce qui fait que les boutons
        d'un message envoyé AVANT un redémarrage ne répondent plus.

    Un seul bouton par custom_id (Discord route uniquement sur le
    custom_id, pas sur le label/emoji/style affiché sur le message).
    Les variantes visuelles (pause / reprendre, menu ouvert / fermé)
    sont purement cosmétiques côté message ; le callback reste le même.
    """

    def __init__(self, cog: "ConnectionManagerWWTest") -> None:
        super().__init__(timeout=None)
        self.add_item(ReportButton(cog, compact=True))
        self.add_item(PauseButton(cog, is_paused=False, pause_count=0, compact=True))
        self.add_item(MenuToggleButton(cog, is_open=False))
        self.add_item(CustomizeButton(cog))
        self.add_item(ConnectedListButton(cog, compact=True))
        self.add_item(HistoryButton(cog, compact=True))
        self.add_item(RobloxManageButton(cog, compact=True))
        self.add_item(ReminderButton(cog))
        self.add_item(PlayersButton(cog))
        self.add_item(AdminButton(cog))
        self.add_item(GuideButton(cog))


# ── Panneau privé paginé (base commune) ──

class PaginatedPanelBase(ui.LayoutView):
    """
    Panneau PRIVÉ paginé commun aux deux nouvelles fonctionnalités
    (« Connectés » et « Historique »). Construit une SEULE vue par page,
    avec boutons précédent / suivant / actualiser / fermer, et un
    interaction_check qui limite l'usage au demandeur et au serveur.
    """

    def __init__(
        self,
        cog: "ConnectionManagerWWTest",
        guild_id: int,
        requester_id: int,
        *,
        timeout_seconds: float = CUSTOMIZE_PANEL_TIMEOUT_SECONDS,
    ) -> None:
        super().__init__(timeout=timeout_seconds)
        self.cog = cog
        self.guild_id = int(guild_id)
        self.requester_id = int(requester_id)
        self.page = 0

    async def interaction_check(self, interaction: discord.Interaction) -> bool:
        if interaction.user.id not in (self.requester_id, BOT_OWNER_ID):
            await _deny_interaction(interaction, "Ce panneau n’est pas à toi.")
            return False
        if interaction.guild is None or interaction.guild.id != self.guild_id:
            await _deny_interaction(interaction, "Ce panneau ne correspond pas à ce serveur.")
            return False
        return True

    async def on_timeout(self) -> None:
        pass

    async def _ack(self, interaction: discord.Interaction) -> None:
        # CORRECTION : defer() SANS thinking => « mise à jour du message »,
        # puis edit_original_response modifie CE panneau. Avant,
        # defer(ephemeral=True, thinking=True) créait un NOUVEAU message
        # éphémère « réfléchit… » à chaque clic au lieu de changer de page.
        try:
            await interaction.response.defer()
        except discord.InteractionResponded:
            pass
        except Exception:
            log.exception("Impossible de defer l'interaction de pagination.")

    async def _render(self, interaction: discord.Interaction) -> ui.LayoutView:
        """À redéfinir : construit la vue pour self.page."""
        raise NotImplementedError

    def build_nav_row(self, *, page: int, max_pages: int) -> ui.ActionRow:
        """
        Dans un LayoutView (Components V2), les méthodes décorées par
        @ui.button HORS d'un ActionRow ne sont jamais ajoutées : les boutons
        de navigation sont donc construits ici explicitement.

        CORRECTION (rév. 15) : « Précédent » affichait une croix et
        « Suivant » trois points ; ce sont maintenant de vraies flèches.
        """
        def _make(label: str, emoji, style: discord.ButtonStyle, handler, disabled: bool = False) -> ui.Button:
            button = ui.Button(label=label, emoji=emoji, style=style, disabled=disabled)

            async def _cb(interaction: discord.Interaction, _b: ui.Button = button) -> None:
                await handler(interaction, _b)

            button.callback = _cb  # type: ignore[method-assign]
            return button

        return ui.ActionRow(
            _make("Précédent", E("prev"), discord.ButtonStyle.secondary, self.btn_prev, disabled=page <= 0),
            _make("Suivant", E("next"), discord.ButtonStyle.secondary, self.btn_next, disabled=page >= max_pages - 1),
            _make("Actualiser", E("refresh"), discord.ButtonStyle.secondary, self.btn_refresh),
            _make("Fermer", E("close"), discord.ButtonStyle.danger, self.btn_close),
        )

    async def btn_prev(self, interaction: discord.Interaction, _button: ui.Button) -> None:
        await self._ack(interaction)
        self.page = max(0, self.page - 1)
        await self._edit_page(interaction)

    async def btn_next(self, interaction: discord.Interaction, _button: ui.Button) -> None:
        await self._ack(interaction)
        self.page += 1
        await self._edit_page(interaction)

    async def btn_refresh(self, interaction: discord.Interaction, _button: ui.Button) -> None:
        await self._ack(interaction)
        await self._edit_page(interaction)

    async def btn_close(self, interaction: discord.Interaction, _button: ui.Button) -> None:
        try:
            await interaction.response.edit_message(
                view=NoticeLayout(
                    "<:CheckmarkLargeBoldIcon3x:1539102681895932006> Le panneau est fermé.",
                    color=COLOR_NORMAL,
                )
            )
            self.stop()
        except Exception:
            log.exception("Impossible de fermer le panneau paginé.")

    async def _edit_page(self, interaction: discord.Interaction) -> None:
        """Met à jour le message éphémère avec la page courante."""
        try:
            new_view = await self._render(interaction)
            if interaction.response.is_done():
                await interaction.edit_original_response(view=new_view)
            else:
                await interaction.response.edit_message(view=new_view)
            self.stop()  # l'ancienne vue est remplacée : libère le ViewStore
        except Exception:
            log.exception("Impossible de mettre à jour la page paginée.")
            try:
                await interaction.followup.send(
                    view=NoticeLayout(
                        "La page ne s’est pas mise à jour. Ferme le panneau et rouvre-le.",
                        color=COLOR_ERROR,
                    ),
                    ephemeral=True,
                )
            except Exception as exc:
                log.warning("Followup de pagination impossible : %r", exc)


class ConnectedListPanel(PaginatedPanelBase):
    """Panneau paginé « Connectés » : sessions ACTIVES sur CE serveur."""

    async def _render(self, interaction: discord.Interaction) -> ui.LayoutView:
        return await self.cog.build_connected_list_view(
            self.guild_id, self.requester_id, page=self.page
        )


class HistoryPanel(PaginatedPanelBase):
    """Panneau paginé « Historique » : sessions TERMINÉES du DEMANDEUR."""

    async def _render(self, interaction: discord.Interaction) -> ui.LayoutView:
        return await self.cog.build_history_view(
            self.guild_id, self.requester_id, page=self.page
        )


# ── Panneau « Gérer mon compte Roblox » ──

class RobloxManageModal(ui.Modal):
    """
    Modal de saisie d'un pseudo Roblox. Résout le compte, génère un code
    temporaire et ne crée l'association qu'après vérification de la
    description publique du profil Roblox.
    """

    def __init__(self, cog: "ConnectionManagerWWTest", guild_id: int, requester_id: int) -> None:
        super().__init__(title="Gérer mon compte Roblox")
        self.cog, self.guild_id, self.requester_id = cog, guild_id, requester_id
        item, self.roblox_username_input = text_field(
            "Nom d’utilisateur Roblox",
            description="Le @pseudo, pas le nom d’affichage. On te donne ensuite un code.",
            style=discord.TextStyle.short,
            placeholder="Ex. : Builderman",
            required=True,
            min_length=3,
            max_length=20,   # un pseudo Roblox fait au plus 20 caractères
        )
        self.add_item(item)

    async def on_submit(self, interaction: discord.Interaction) -> None:
        if interaction.guild is None or interaction.guild.id != self.guild_id:
            return await _notify_callback_error(interaction)
        if interaction.user.id not in (self.requester_id, BOT_OWNER_ID):
            return await _notify_callback_error(interaction)

        # Acquitté immédiat pour respecter la limite Discord de 3 s.
        try:
            await interaction.response.defer(ephemeral=True, thinking=True)
        except discord.InteractionResponded:
            pass
        except Exception:
            log.exception("Impossible de defer le modal Roblox.")

        username = self.roblox_username_input.value.strip()
        resolved, code, expires, status = await self.cog.create_roblox_verification(
            self.guild_id, self.requester_id, username
        )
        if status == "cooldown":
            return await self._fail(interaction, "Tu pourras demander un nouveau code dans une minute.")
        if status == "invalid_username":
            return await self._fail(interaction, "Ce pseudo Roblox n’est pas valide.")
        if not resolved or not code or not expires:
            return await self._fail(
                interaction,
                "Je ne trouve pas ce compte Roblox. Vérifie le pseudo ou réessaie plus tard. Rien n’a changé."
            )
        await interaction.edit_original_response(
            view=RobloxVerificationPrompt(
                self.cog, self.guild_id, self.requester_id, code, expires
            )
        )

    async def _fail(self, interaction: discord.Interaction, text: str) -> None:
        try:
            if interaction.response.is_done():
                await interaction.edit_original_response(view=NoticeLayout(text, color=COLOR_ERROR))
            else:
                await interaction.response.send_message(
                    view=NoticeLayout(text, color=COLOR_ERROR), ephemeral=True
                )
        except Exception:
            log.exception("Impossible d'envoyer l'erreur du modal Roblox.")

    async def on_error(self, interaction: discord.Interaction, error: Exception) -> None:
        log.error("Erreur dans RobloxManageModal : %s", error, exc_info=error)
        await _notify_callback_error(interaction)








class RobloxVerificationCheckButton(ui.Button):
    def __init__(self, cog: "ConnectionManagerWWTest", guild_id: int, requester_id: int) -> None:
        super().__init__(label="Vérifier maintenant", emoji=E("search"), style=discord.ButtonStyle.primary)
        self.cog, self.guild_id, self.requester_id = cog, int(guild_id), int(requester_id)

    async def callback(self, interaction: discord.Interaction) -> None:
        if (
            interaction.user.id not in (self.requester_id, BOT_OWNER_ID)
            or (interaction.guild is not None and interaction.guild.id != self.guild_id)
        ):
            return await self.cog._ack_ephemeral(interaction, "Cette vérification n’est pas la tienne.")
        try:
            await interaction.response.defer(ephemeral=True, thinking=True)
        except discord.InteractionResponded:
            pass
        rows = await self.cog._read(
            "SELECT * FROM roblox_verifications WHERE guild_id=? AND user_id=?",
            (self.guild_id, self.requester_id),
        )
        if not rows:
            return await self.cog._ack_ephemeral(interaction, "Aucune vérification en cours. Relance la liaison pour avoir un code.")
        row = rows[0]
        now = int(time.time())
        if now >= int(row['expires_at']) or int(row['attempts']) >= ROBLOX_VERIFY_MAX_ATTEMPTS:
            return await self.cog._ack_ephemeral(interaction, 'Ce code a expiré ou n’a plus d’essais. Demandes-en un nouveau.')
        try:
            session = await self.cog._get_http_session()
            async with session.get(
                f"https://users.roblox.com/v1/users/{int(row['roblox_user_id'])}",
                timeout=aiohttp.ClientTimeout(total=8), headers=ROBLOX_HTTP_HEADERS,
            ) as resp:
                if resp.status != 200:
                    return await self.cog._ack_ephemeral(interaction, "Roblox ne répond pas. Réessaie dans un instant.")
                profile = await resp.json()
            description = str(profile.get("description") or "")
            if str(row["verification_code"]) not in description:
                changed = await self.cog._write(
                    'UPDATE roblox_verifications SET attempts=attempts+1 WHERE guild_id=? AND user_id=? '
                    'AND verification_code=? AND expires_at>? AND attempts<?',
                    (self.guild_id,self.requester_id,row['verification_code'],int(time.time()),ROBLOX_VERIFY_MAX_ATTEMPTS),
                    require_change=True,
                )
                notice = ('Le code n’est pas dans ta description Roblox.' if changed else
                          'Cette demande a expiré ou a été remplacée.')
                return await self.cog._ack_ephemeral(interaction,notice)
            username = str(profile.get('name') or row['roblox_username'])
            display = str(profile.get('displayName') or username)
            if profile.get('id') != row['roblox_user_id'] or not await self.cog._confirm_roblox(row,username,display):
                return await self.cog._ack_ephemeral(interaction,'La demande a expiré. Aucun compte n’a été lié.')
            self.cog._schedule_connection_refresh(self.guild_id, self.requester_id)
            await interaction.edit_original_response(
                view=NoticeLayout(f"✅ Le compte **{discord.utils.escape_markdown(display)}** (`@{username}`) est lié à ta fiche.", color=COLOR_FIRST_CONNECTION)
            )
        except Exception:
            log.exception("Erreur pendant la vérification Roblox.")
            await self.cog._ack_ephemeral(interaction, "La vérification a échoué. Réessaie plus tard.")


class RobloxVerificationPrompt(ui.LayoutView):
    def __init__(self, cog: "ConnectionManagerWWTest", guild_id: int, requester_id: int, code: str, expires_at: int) -> None:
        super().__init__(timeout=ROBLOX_VERIFY_TTL_SECONDS)
        container = ui.Container(accent_color=COLOR_NORMAL)
        container.add_item(TD(
            "# Vérifie ton compte Roblox\n"
            "1. Colle ce code dans ta description Roblox :\n"
            f"## `{code}`\n"
            "2. Reviens ici et appuie sur **Vérifier maintenant**.\n"
            f"-# Le code expire <t:{expires_at}:R>. Tu pourras l’effacer de ta description ensuite."
        ))
        container.add_item(ui.ActionRow(RobloxVerificationCheckButton(cog, guild_id, requester_id)))
        self.add_item(container)


class RobloxManagePanel(ui.LayoutView):
    """
    Panneau PRIVÉ « Gérer mon compte Roblox » : consulte, lance une
    vérification pour associer/modifier, ou supprime l'association.
    """

    def __init__(
        self,
        cog: "ConnectionManagerWWTest",
        guild_id: int,
        requester_id: int,
        roblox_profile: Tuple[Optional[int], Optional[str], Optional[str]],
        *,
        timeout_seconds: float = CUSTOMIZE_PANEL_TIMEOUT_SECONDS,
        preview: Preview = None,
    ) -> None:
        super().__init__(timeout=timeout_seconds)
        self.cog = cog
        self.guild_id = int(guild_id)
        self.requester_id = int(requester_id)
        self.roblox_profile = roblox_profile

        roblox_id, roblox_username, roblox_display_name = roblox_profile
        container = ui.Container(accent_color=COLOR_NORMAL)
        add_preview(container, preview)

        if roblox_id is None:
            container.add_item(
                TD(
                    "# <:IMG_6518:1436855759186034822> Ton compte Roblox\n"
                    "-# Aucun compte lié. On vérifie qu’il est bien à toi avant de l’afficher."
                )
            )
        else:
            container.add_item(
                TD(
                    "# <:IMG_6518:1436855759186034822> Ton compte Roblox\n"
                    f"-# Lié : **{discord.utils.escape_markdown(str(roblox_display_name or roblox_username))}** (`@{roblox_username}`) · "
                    f"[voir le profil](https://www.roblox.com/users/{roblox_id}/profile)"
                )
            )
        container.add_item(ui.Separator())

        if roblox_id is not None:
            container.add_item(
                ui.Section(
                    TD(
                        "**<:IMG_2186:1558955618138587217> Profil public**\n"
                        "-# Statut en jeu et avatar Roblox."
                    ),
                    accessory=RobloxViewPublicButton(cog, guild_id, requester_id),
                )
            )

        # CORRECTION (rév. 15) : « Associer / Modifier » et « Vérifier mon
        # compte » ouvraient deux formulaires qui faisaient exactement la même
        # chose : un seul bouton est conservé. « Supprimer » n'apparaît que
        # s'il y a réellement une association à retirer.
        buttons: List[ui.Item] = [RobloxSetButton(cog, guild_id, requester_id)]
        if roblox_id is not None:
            buttons.append(RobloxDelButton(cog, guild_id, requester_id))
        buttons.append(RobloxCloseButton())
        container.add_item(ui.ActionRow(*buttons))
        self.add_item(container)

    async def interaction_check(self, interaction: discord.Interaction) -> bool:
        if interaction.user.id not in (self.requester_id, BOT_OWNER_ID):
            await _deny_interaction(interaction, "Ce panneau n’est pas à toi.")
            return False
        if interaction.guild is None or interaction.guild.id != self.guild_id:
            await _deny_interaction(interaction, "Ce panneau ne correspond pas à ce serveur.")
            return False
        return True


class RobloxSetButton(ui.Button):
    """Bouton « Associer / Modifier » : ouvre directement le modal de saisie."""

    def __init__(self, cog: "ConnectionManagerWWTest", guild_id: int, requester_id: int) -> None:
        super().__init__(
            label="Associer / Modifier",
            emoji=parse_emoji("<:IMG_2186:1558955618138587217>"),
            style=discord.ButtonStyle.primary,
        )
        self.cog, self.guild_id, self.requester_id = cog, guild_id, requester_id

    async def callback(self, interaction: discord.Interaction) -> None:
        try:
            await interaction.response.send_modal(
                RobloxManageModal(self.cog, self.guild_id, self.requester_id)
            )
        except Exception:
            log.exception("Impossible d'ouvrir le modal Roblox.")
            await _notify_callback_error(interaction)


class RobloxDelButton(ui.Button):
    """Bouton « Retirer l'association » : aperçu illustré puis confirmation."""

    def __init__(self, cog: "ConnectionManagerWWTest", guild_id: int, requester_id: int) -> None:
        super().__init__(
            label="Retirer l'association",
            emoji=parse_emoji("<:IMG_5159:1409710574656295053>"),
            style=discord.ButtonStyle.danger,
        )
        self.cog, self.guild_id, self.requester_id = cog, guild_id, requester_id

    async def callback(self, interaction: discord.Interaction) -> None:
        try:
            rid, username, display_name = await self.cog.get_roblox_profile_for_user(self.guild_id, self.requester_id)
            if rid is None:
                return await interaction.response.edit_message(
                    view=NoticeLayout("Aucun compte Roblox n’est lié.", color=COLOR_NORMAL),
                    attachments=[],
                )
            shown = discord.utils.escape_markdown(str(display_name or username or f"ID {rid}"))
            preview = await build_visual(
                "roblox_unlink", steps=True, chips=((f"@{username}" if username else f"ID {rid}")[:32], "Réversible"),
            )
            cog, guild_id, requester_id = self.cog, self.guild_id, self.requester_id

            async def _confirm(i: discord.Interaction) -> None:
                # Seules les 3 colonnes Roblox sont remises à NULL : la session,
                # les pauses et les préférences ne sont PAS touchées.
                await cog.set_roblox_id_for_user(guild_id, requester_id, None)
                cog._schedule_connection_refresh(guild_id, requester_id)
                await i.response.edit_message(
                    view=NoticeLayout(
                        "<:IMG_5159:1409710574656295053> Compte Roblox délié. "
                        "Ta fiche se met à jour.",
                        color=COLOR_ERROR,
                    ),
                    attachments=[],
                )

            view = ActionConfirmLayout(
                owner_id=interaction.user.id,
                preview=preview,
                title="Délier ton compte Roblox ?",
                text=(f"**{shown}** n’apparaîtra plus sur ta fiche.\n"
                      "-# Ta session et tes réglages ne bougent pas. Tu pourras le relier plus tard."),
                color=COLOR_ERROR,
                confirm_label="Retirer l’association",
                confirm_emoji=E("clear"),
                confirm_style=discord.ButtonStyle.danger,
                on_confirm=_confirm,
            )
            await interaction.response.edit_message(view=view, attachments=preview_files(preview))
            view.origin_interaction = interaction
        except Exception:
            log.exception("Erreur dans RobloxDelButton.")
            await _notify_callback_error(interaction)


class RobloxViewPublicButton(ui.Button):
    """Bouton « Consulter les infos publiques » : présence + photo."""

    def __init__(self, cog: "ConnectionManagerWWTest", guild_id: int, requester_id: int) -> None:
        super().__init__(
            label="Voir les infos",
            emoji="<:IMG_6084:1434204465417945249>",
            style=discord.ButtonStyle.secondary,
        )
        self.cog, self.guild_id, self.requester_id = cog, guild_id, requester_id

    async def callback(self, interaction: discord.Interaction) -> None:
        try:
            await self.cog.handle_view_roblox_public_info(interaction)
        except Exception:
            log.exception("Erreur dans RobloxViewPublicButton.")
            await _notify_callback_error(interaction)


class RobloxCloseButton(ui.Button):
    """Bouton « Terminé » : ferme le panneau."""

    def __init__(self) -> None:
        super().__init__(
            label="Terminé",
            emoji="<:ChatCheckIcon2x:1539102851266125914>",
            style=discord.ButtonStyle.success,
        )

    async def callback(self, interaction: discord.Interaction) -> None:
        if self.view is not None:
            self.view.stop()
        try:
            await interaction.response.edit_message(
                view=NoticeLayout(
                    "<:CheckmarkLargeBoldIcon3x:1539102681895932006> Le panneau Roblox est fermé.",
                    color=COLOR_NORMAL,
                ),
                attachments=[],
            )
        except Exception:
            log.exception("Erreur dans RobloxCloseButton.")


# ── Panneau de personnalisation (éphémère, 100 % Components V2) ──

class PrefToggleButton(ui.Button):
    """Bascule un réglage d'affichage (Affiché ✅ / Masqué 🚫)."""

    def __init__(
        self,
        cog: "ConnectionManagerWWTest",
        guild_id: int,
        owner_id: int,
        column: str,
        enabled: bool,
    ) -> None:
        super().__init__(
            label="Affiché" if enabled else "Masqué",
            emoji="<:CheckmarkLargeBoldIcon3x:1539102681895932006>" if enabled else "<:XLargeBoldIcon3x:1539102888931102760>",
            style=discord.ButtonStyle.success if enabled else discord.ButtonStyle.secondary,
        )
        self.cog, self.guild_id, self.owner_id = cog, guild_id, owner_id
        self.column, self.enabled = column, enabled

    async def callback(self, interaction: discord.Interaction) -> None:
        try:
            await self.cog.handle_customize_change(
                interaction, self.guild_id, self.owner_id, {self.column: not self.enabled}
            )
        except Exception:
            log.exception("Erreur dans PrefToggleButton (%s).", self.column)
            await _notify_callback_error(interaction)


class ColorPresetSelect(ui.Select):
    """Liste déroulante de couleurs prédéfinies (+ « Automatique »)."""

    def __init__(
        self,
        cog: "ConnectionManagerWWTest",
        guild_id: int,
        owner_id: int,
        current: Optional[int],
    ) -> None:
        options = [
            discord.SelectOption(
                label="Automatique",
                value="auto",
                emoji=parse_emoji("<:SubscriptionIcon2x:1539102666615955616>"),
                description="Change selon ton statut.",
                default=current is None,
            )
        ]
        for emoji, name, value in COLOR_PRESETS:
            options.append(
                discord.SelectOption(
                    label=name,
                    value=f"{value:06X}",
                    emoji=parse_emoji(emoji),
                    default=(current == value),
                )
            )
        super().__init__(
            placeholder="Sélectionne une couleur…",
            min_values=1,
            max_values=1,
            options=options,
        )
        self.cog, self.guild_id, self.owner_id = cog, guild_id, owner_id

    async def callback(self, interaction: discord.Interaction) -> None:
        try:
            raw = self.values[0]
            color = None if raw == "auto" else int(raw, 16)
            await self.cog.handle_customize_change(
                interaction, self.guild_id, self.owner_id, {"custom_color": color}
            )
        except Exception:
            log.exception("Erreur dans ColorPresetSelect.")
            await _notify_callback_error(interaction)


class HexColorModal(ui.Modal):
    """Saisie d'un code couleur hexadécimal personnalisé."""

    def __init__(self, cog: "ConnectionManagerWWTest", guild_id: int, owner_id: int) -> None:
        super().__init__(title="Choisir une couleur")
        self.cog, self.guild_id, self.owner_id = cog, guild_id, owner_id
        item, self.hex_input = text_field(
            "Code couleur",
            description="Six caractères, avec ou sans #. Ex. : #5865F2 pour le bleu Discord.",
            placeholder="#5865F2",
            required=True,
            min_length=3,
            max_length=8,
        )
        self.add_item(item)

    async def on_submit(self, interaction: discord.Interaction) -> None:
        color = parse_hex_color(self.hex_input.value)
        if color is None:
            await interaction.response.send_message(
                view=NoticeLayout(
                    "❌ Code couleur invalide. Exemple : `#5865F2`.",
                    color=COLOR_ERROR,
                ),
                ephemeral=True,
            )
            return
        await self.cog.handle_customize_change(
            interaction, self.guild_id, self.owner_id, {"custom_color": color}
        )

    async def on_error(self, interaction: discord.Interaction, error: Exception) -> None:
        log.error("Erreur dans HexColorModal : %s", error, exc_info=error)
        await _notify_callback_error(interaction)


class HexColorButton(ui.Button):
    def __init__(self, cog: "ConnectionManagerWWTest", guild_id: int, owner_id: int) -> None:
        super().__init__(label="Code hex", emoji="<:FiltersHorizontalIcon3x:1539102633808109568>", style=discord.ButtonStyle.primary)
        self.cog, self.guild_id, self.owner_id = cog, guild_id, owner_id

    async def callback(self, interaction: discord.Interaction) -> None:
        try:
            await interaction.response.send_modal(
                HexColorModal(self.cog, self.guild_id, self.owner_id)
            )
        except Exception:
            log.exception("Impossible d'ouvrir le modal de couleur.")
            await _notify_callback_error(interaction)


class ResetPrefsButton(ui.Button):
    def __init__(self, cog: "ConnectionManagerWWTest", guild_id: int, owner_id: int) -> None:
        super().__init__(label="Réinitialiser", emoji="<:RefreshIcon3x:1539102195142762572>", style=discord.ButtonStyle.secondary)
        self.cog, self.guild_id, self.owner_id = cog, guild_id, owner_id

    async def callback(self, interaction: discord.Interaction) -> None:
        try:
            defaults: Dict[str, object] = {
                "custom_color": None, "card_order": "session_first", "card_style": "classic",
                "custom_banner_url": None, "compact_mode": False,
            }
            defaults.update({col: True for col, _t, _d in PREF_TOGGLES})
            await self.cog.handle_customize_change(
                interaction, self.guild_id, self.owner_id, defaults
            )
        except Exception:
            log.exception("Erreur dans ResetPrefsButton.")
            await _notify_callback_error(interaction)


class CloseCustomizeButton(ui.Button):
    def __init__(self, cog: "ConnectionManagerWWTest", guild_id: int, owner_id: int) -> None:
        super().__init__(label="Confirmer", emoji=E("confirm"), style=discord.ButtonStyle.success)
        self.cog, self.guild_id, self.owner_id = cog, int(guild_id), int(owner_id)

    async def callback(self, interaction: discord.Interaction) -> None:
        try:
            await self.cog.handle_customize_finish(interaction, self.guild_id, self.owner_id, confirm=True)
        except Exception:
            log.exception("Erreur lors de la confirmation de personnalisation.")
            await _notify_callback_error(interaction)


class CancelCustomizeButton(ui.Button):
    def __init__(self, cog: "ConnectionManagerWWTest", guild_id: int, owner_id: int) -> None:
        super().__init__(label="Annuler", emoji=E("cancel"), style=discord.ButtonStyle.secondary)
        self.cog, self.guild_id, self.owner_id = cog, int(guild_id), int(owner_id)

    async def callback(self, interaction: discord.Interaction) -> None:
        try:
            await self.cog.handle_customize_finish(interaction, self.guild_id, self.owner_id, confirm=False)
        except Exception:
            log.exception("Erreur lors de l'annulation de personnalisation.")
            await _notify_callback_error(interaction)


class CardOrderSelect(ui.Select):
    def __init__(self, cog: "ConnectionManagerWWTest", guild_id: int, owner_id: int, current: str) -> None:
        options = [
            discord.SelectOption(label="Session en premier", value="session_first", emoji=E("time"),
                                 default=current == "session_first"),
            discord.SelectOption(label="Statut en premier", value="status_first", emoji=E("status"),
                                 default=current == "status_first"),
            discord.SelectOption(label="Statistiques en premier", value="stats_first", emoji=E("stats"),
                                 default=current == "stats_first"),
        ]
        super().__init__(placeholder="Ordre des informations…", options=options)
        self.cog, self.guild_id, self.owner_id = cog, guild_id, owner_id

    async def callback(self, interaction: discord.Interaction) -> None:
        try:
            await self.cog.handle_customize_change(interaction, self.guild_id, self.owner_id, {"card_order": self.values[0]})
        except Exception:
            log.exception("Erreur dans CardOrderSelect.")
            await _notify_callback_error(interaction)


class CardStyleSelect(ui.Select):
    def __init__(self, cog: "ConnectionManagerWWTest", guild_id: int, owner_id: int, current: str) -> None:
        options = [
            discord.SelectOption(label="Classique", value="classic", emoji=E("card"), default=current == "classic"),
            discord.SelectOption(label="Minimal", value="minimal", emoji=E("minimal"), default=current == "minimal"),
            discord.SelectOption(label="Accentué", value="accent", emoji=E("accent"), default=current == "accent"),
        ]
        super().__init__(placeholder="Style de la fiche…", options=options)
        self.cog, self.guild_id, self.owner_id = cog, guild_id, owner_id

    async def callback(self, interaction: discord.Interaction) -> None:
        try:
            await self.cog.handle_customize_change(interaction, self.guild_id, self.owner_id, {"card_style": self.values[0]})
        except Exception:
            log.exception("Erreur dans CardStyleSelect.")
            await _notify_callback_error(interaction)


class CompactModeButton(ui.Button):
    def __init__(self, cog: "ConnectionManagerWWTest", guild_id: int, owner_id: int, compact: bool) -> None:
        super().__init__(label="Afficher plus de détails" if compact else "Réduire les détails", emoji=E("details"), style=discord.ButtonStyle.secondary)
        self.cog, self.guild_id, self.owner_id, self.compact = cog, guild_id, owner_id, compact

    async def callback(self, interaction: discord.Interaction) -> None:
        try:
            await self.cog.handle_customize_change(interaction, self.guild_id, self.owner_id, {"compact_mode": not self.compact})
        except Exception:
            log.exception("Erreur dans CompactModeButton.")
            await _notify_callback_error(interaction)


class CustomBannerModal(ui.Modal):
    def __init__(self, cog: "ConnectionManagerWWTest", guild_id: int, owner_id: int) -> None:
        super().__init__(title="Choisir une bannière")
        self.cog, self.guild_id, self.owner_id = cog, guild_id, owner_id
        item, self.url_input = text_field(
            "Lien de l’image",
            description="Un lien https:// vers une image. Laisse vide pour retirer la bannière.",
            placeholder="https://…",
            required=False,
            max_length=500,
        )
        self.add_item(item)

    async def on_submit(self, interaction: discord.Interaction) -> None:
        raw = self.url_input.value.strip()
        # CORRECTION : refuse aussi les liens contenant des espaces / retours à la ligne.
        if raw and (not raw.startswith("https://") or any(ch.isspace() for ch in raw)):
            return await self.cog._ack_ephemeral(interaction, "Le lien doit commencer par `https://` et ne pas contenir d’espace.")
        await self.cog.handle_customize_change(
            interaction, self.guild_id, self.owner_id, {"custom_banner_url": raw or None}
        )

    async def on_error(self, interaction: discord.Interaction, error: Exception) -> None:
        log.error("Erreur dans CustomBannerModal : %s", error, exc_info=error)
        await _notify_callback_error(interaction)


class CustomBannerButton(ui.Button):
    def __init__(self, cog: "ConnectionManagerWWTest", guild_id: int, owner_id: int) -> None:
        super().__init__(label="Bannière", emoji=E("banner"), style=discord.ButtonStyle.secondary)
        self.cog, self.guild_id, self.owner_id = cog, guild_id, owner_id

    async def callback(self, interaction: discord.Interaction) -> None:
        try:
            await interaction.response.send_modal(CustomBannerModal(self.cog, self.guild_id, self.owner_id))
        except Exception:
            log.exception("Impossible d'ouvrir le modal de bannière.")
            await _notify_callback_error(interaction)


class CustomizeLayout(ui.LayoutView):
    """
    Panneau éphémère de personnalisation. Le container prend la couleur
    choisie : c'est un aperçu en direct de la couleur du message.
    """

    def __init__(
        self,
        cog: "ConnectionManagerWWTest",
        guild_id: int,
        owner_id: int,
        prefs: UserPrefs,
        *,
        preview: Preview = None,
    ) -> None:
        super().__init__(timeout=CUSTOMIZE_PANEL_TIMEOUT_SECONDS)
        self.cog = cog
        self.guild_id = int(guild_id)
        self.owner_id = int(owner_id)

        accent = prefs.custom_color if prefs.custom_color is not None else COLOR_NORMAL
        container = ui.Container(accent_color=accent)
        # Image d'aperçu en tête. Discord limite un message à 40 composants :
        # l'appelant ne la fournit que si la bannière perso n'occupe pas déjà
        # une galerie (voir ConnectionManagerWWTest._customize_preview).
        add_preview(container, preview)

        container.add_item(
            TD(
                "# 🎨 Personnalisation\n"
                "-# Rien n’est enregistré tant que tu n’as pas appuyé sur **Confirmer**."
            )
        )
        if prefs.custom_banner_url and prefs.show_banner:
            try:
                container.add_item(ui.MediaGallery(discord.MediaGalleryItem(media=prefs.custom_banner_url)))
            except Exception:
                container.add_item(TD("-# Ce lien ne donne pas d’image."))
        compact_label = "compact" if prefs.compact_mode else "détaillé"
        order_label = {"session_first": "session en premier", "status_first": "statut en premier",
                       "stats_first": "stats en premier"}.get(prefs.card_order, prefs.card_order)
        style_label = {"classic": "classique", "minimal": "minimal", "accent": "accentué"}.get(prefs.card_style, prefs.card_style)
        container.add_item(TD(f"-# Actuellement : {order_label} · style {style_label} · affichage {compact_label}"))
        container.add_item(ui.Separator())

        for column, title, desc in PREF_TOGGLES:
            enabled = bool(getattr(prefs, column))
            container.add_item(
                ui.Section(
                    TD(f"**{title}**\n-# {desc}"),
                    accessory=PrefToggleButton(cog, guild_id, owner_id, column, enabled),
                )
            )

        container.add_item(ui.Separator())

        if prefs.custom_color is None:
            color_info = "Automatique (selon ton statut)"
        else:
            color_info = f"`#{prefs.custom_color:06X}`"
        container.add_item(
            TD(f"**🎨 Couleur**\n-# Actuelle : {color_info}")
        )
        container.add_item(
            ui.ActionRow(ColorPresetSelect(cog, guild_id, owner_id, prefs.custom_color))
        )
        container.add_item(ui.Separator())
        container.add_item(TD("**📋 Mise en page**"))
        container.add_item(ui.ActionRow(CardOrderSelect(cog, guild_id, owner_id, prefs.card_order)))
        container.add_item(ui.ActionRow(CardStyleSelect(cog, guild_id, owner_id, prefs.card_style)))
        container.add_item(ui.ActionRow(
            CompactModeButton(cog, guild_id, owner_id, prefs.compact_mode),
            CustomBannerButton(cog, guild_id, owner_id),
        ))
        container.add_item(
            ui.ActionRow(
                HexColorButton(cog, guild_id, owner_id),
                ResetPrefsButton(cog, guild_id, owner_id),
                CloseCustomizeButton(cog, guild_id, owner_id),
                CancelCustomizeButton(cog, guild_id, owner_id),
            )
        )
        self.add_item(container)

    async def on_timeout(self) -> None:
        self.cog._customize_drafts.pop((self.guild_id, self.owner_id), None)


# ─────────────────────────────────────────────
# Layout Components V2 : bannière + avatar(+déco+statut) + séparateur + texte + bouton
# ─────────────────────────────────────────────

FOOTER_TEXT = "-# Bot développé par KML • Valmoria RolePlay V.2"


def menu_hint_text(*, is_paused: bool, pause_count: int, menu_open: bool) -> str:
    """Petite ligne d'aide affichée juste au-dessus des boutons d'une session active."""
    if menu_open:
        if is_paused:
            return "-# ⏸️ En pause, le chrono est arrêté"
        if pause_count >= MAX_PAUSES_PER_SESSION:
            return f"-# Plus de pause possible pour cette session ({MAX_PAUSES_PER_SESSION} max)."
        remaining = MAX_PAUSES_PER_SESSION - pause_count
        plural = "s" if remaining > 1 else ""
        return (
            "-# Tu dois t'absenter ? Mets ta session en pause. "
            f"({remaining} pause{plural} restante{plural})"
        )
    if is_paused:
        return "-# ⏸️ Session en pause. Ouvre le menu pour reprendre."
    return "-# Pause, historique, Roblox, signalement : tout est dans le menu."


def build_menu_rows(
    cog: "ConnectionManagerWWTest", *, active: bool, menu_open: bool, is_paused: bool, pause_count: int,
) -> List[ui.ActionRow]:
    """
    Lignes de boutons de la fiche (source UNIQUE utilisée à la création de la
    fiche ET à l'ouverture/fermeture du menu) :
      • replié : [⋮]
      • déplié : [Signaler] [Pause]* [Personnaliser]* [✖️]
                 [Connectés] [Historique] [Roblox] [Rappels]*
                 [Joueurs en jeu] [Guide] [Administration]
        (* uniquement pour une session active)
    """
    if not menu_open:
        return [ui.ActionRow(MenuToggleButton(cog, is_open=False))]
    row1: List[ui.Item] = [ReportButton(cog, compact=True)]
    if active:
        row1 += [PauseButton(cog, is_paused=is_paused, pause_count=pause_count, compact=True), CustomizeButton(cog)]
    row1.append(MenuToggleButton(cog, is_open=True))
    row2: List[ui.Item] = [
        ConnectedListButton(cog, compact=True),
        HistoryButton(cog, compact=True),
        RobloxManageButton(cog, compact=True),
    ]
    if active:
        row2.append(ReminderButton(cog))
    row3: List[ui.Item] = [PlayersButton(cog), GuideButton(cog), AdminButton(cog)]
    return [ui.ActionRow(*row1), ui.ActionRow(*row2), ui.ActionRow(*row3)]


def apply_menu_rows(
    layout: ui.LayoutView, rows: List[ui.ActionRow], hint: Optional[str]
) -> None:
    """
    Remplace les lignes de boutons d'un layout RECONSTRUIT depuis un message
    (ui.LayoutView.from_message), sans toucher au reste (avatar, bannière…).

    CORRECTION (rév. 15) : l'ancienne version ajoutait les nouvelles lignes
    HORS du cadre, sous le pied de page. Elles sont maintenant remises à leur
    place : dans le cadre, juste avant le pied de page. Les lignes qu'une
    ancienne version aurait laissées hors du cadre sont nettoyées.
    hint : nouvelle ligne d'aide (remplace celle juste au-dessus des boutons).
    """
    for top_item in list(layout.children):
        if isinstance(top_item, ui.ActionRow):
            layout.remove_item(top_item)
    container = next((c for c in layout.children if isinstance(c, ui.Container)), None)
    if container is None:
        for row in rows:
            layout.add_item(row)
        return
    children = list(container.children)
    first_row = next((i for i, c in enumerate(children) if isinstance(c, ui.ActionRow)), None)
    kept = [c for c in children if not isinstance(c, ui.ActionRow)]
    if first_row is not None:
        insert_at = sum(1 for c in children[:first_row] if not isinstance(c, ui.ActionRow))
    else:
        separators = [i for i, c in enumerate(kept) if isinstance(c, ui.Separator)]
        insert_at = separators[-1] if separators else len(kept)
    if hint is not None and insert_at > 0:
        previous = kept[insert_at - 1]
        if isinstance(previous, ui.TextDisplay) and str(previous.content).lstrip().startswith("-#"):
            kept[insert_at - 1] = TD(hint)
    container.clear_items()
    for item in kept[:insert_at] + list(rows) + kept[insert_at:]:
        container.add_item(item)


class ConnectionLayout(ui.LayoutView):
    """
    Message construit en Components V2 :
      1. Bannière de profil de l'utilisateur tout en haut (si disponible)
      2. Section avec le titre + avatar (décoration + badge de statut
         composés dessus si disponibles) en thumbnail
      3. Séparateur
      4. Corps du message (texte / emojis / phrases identiques à
         l'original, allégé, + bloc infos Roblox du jeu)
      5. Séparateur
      6. Ligne de boutons (ActionRow V2) — sur le message de connexion :
           • replié : [Signaler un problème] [⚙️ Options]
           • déplié : [Signaler] [Mettre en pause] [🎨 Personnaliser] [✖️]
         Sur le message de déconnexion : uniquement « Signaler un problème ».
      8. "Footer" (les Components V2 n'ont pas de vrai champ footer comme
         les Embeds classiques — on simule le même rendu visuel avec une
         ligne de petit texte "-#" tout en bas du container, affichant la
         version V.2 du jeu)

    timeout=None + custom_id fixe sur le bouton => le layout reste
    fonctionnel indéfiniment, même après un redémarrage du bot, à condition
    d'appeler bot.add_view() dans cog_load (ce que fait ce cog).
    """

    def __init__(
        self,
        cog: "ConnectionManagerWWTest",
        *,
        banner_url: Optional[str],
        avatar_attachment_url: Optional[str],
        title_line: str,
        body_markdown: str,
        accent_color: int,
        show_pause_button: bool = False,
        is_paused: bool = False,
        pause_count: int = 0,
        roblox_card: Optional[Dict[str, object]] = None,
        response_time_ms: Optional[int] = None,
        gateway_ping_ms: Optional[int] = None,
        menu_open: bool = False,
    ) -> None:
        # NOTE (nouveau) : conteneur de BYTES réutilisables pour les pièces
        # jointes (avatar composé / bannière par défaut) — un objet
        # discord.File est consommé (fermé) après son premier envoi, donc on
        # ne stocke PAS directement les objets File : la propriété
        # `_pending_files` ci-dessous recrée un NOUVEAU discord.File à
        # chaque accès, à partir de ces octets. Ça permet d'envoyer PUIS
        # d'éditer le même message avec les mêmes pièces jointes sans jamais
        # réutiliser un fichier fermé (correction du bug "discord.File
        # consommé" de la version précédente).
        super().__init__(timeout=None)
        self._pending_files_bytes: List[Tuple[bytes, str]] = []

        container = ui.Container(accent_color=accent_color)

        # 1. Bannière de profil de l'utilisateur, tout en haut.
        #    N'apparaît QUE si une bannière a réellement été détectée.
        if banner_url:
            container.add_item(
                ui.MediaGallery(discord.MediaGalleryItem(media=banner_url))
            )

        # 2. Titre + avatar (thumbnail) juste en dessous de la bannière.
        #    ui.Section exige toujours un "accessory" (paramètre
        #    obligatoire) — on ne peut donc utiliser Section QUE si on a
        #    une image d'avatar à mettre en accessoire.
        if avatar_attachment_url:
            container.add_item(
                ui.Section(
                    TD(title_line),
                    accessory=ui.Thumbnail(avatar_attachment_url),
                )
            )
        else:
            container.add_item(TD(title_line))

        # 3. Séparateur avant le texte principal
        container.add_item(ui.Separator())

        # 4. Corps du message — identique à l'original (allégé)
        container.add_item(TD(body_markdown))

        # 4bis. Encart Roblox dédié (nouveau) — n'apparaît que si un
        # pseudo Roblox a été associé à cette session (`?tc <pseudo>`).
        # Une "petite cage" séparée (Section avec sa propre bordure
        # implicite via le Separator qui l'entoure) affichant le pseudo,
        # le statut en jeu/hors ligne, et la photo de profil Roblox en
        # thumbnail — distincte du reste des informations utilisateur.
        if roblox_card:
            container.add_item(ui.Separator(spacing=discord.SeparatorSpacing.small))
            presence = roblox_card.get("presence") or {}
            display_name = roblox_card.get("display_name")
            username = roblox_card.get("username")
            profile_url = roblox_card.get("profile_url")
            headshot_url = roblox_card.get("headshot_url")

            display_name = discord.utils.escape_markdown(str(display_name)) if display_name else display_name
            name_part = f"[{display_name}]({profile_url})" if profile_url else str(display_name)
            handle_part = f" (`@{username}`)" if username and username != display_name else ""

            if presence.get("in_game"):
                place_id = presence.get("place_id")
                if presence.get("visible") and place_id:
                    game_name = discord.utils.escape_markdown(str(presence.get("game_name") or "un jeu"))
                    game_value = f"[{game_name}](https://www.roblox.com/games/{place_id}/)"
                    where = f" sur {game_value}"
                else:
                    # CORRECTION (rév. 15) : en jeu mais jeu masqué par ses
                    # paramètres de confidentialité => « en jeu », et non plus
                    # « statut indisponible ».
                    where = " (jeu non visible)"
                roblox_text = (
                    "**<:IMG_6518:1436855759186034822> Compte Roblox**\n"
                    f"{name_part}{handle_part} — actuellement **en jeu**{where}."
                )
            elif presence.get("is_online"):
                # ── Correction : afficher le statut "en ligne" correctement ──
                # presence_type 1 = en ligne (sur le site Roblox mais pas en jeu).
                roblox_text = (
                    "**<:IMG_6518:1436855759186034822> Compte Roblox**\n"
                    f"{name_part}{handle_part} — actuellement **en ligne** sur Roblox."
                )
            elif presence.get("reason") == "no_presence" or (
                presence.get("visible") is False and not presence.get("in_game")
            ):
                roblox_text = (
                    "**<:IMG_5159:1409710574656295053> Compte Roblox**\n"
                    f"{name_part}{handle_part} · hors ligne ou statut privé."
                )
            else:
                roblox_text = (
                    "**<:IMG_5159:1409710574656295053> Compte Roblox**\n"
                    f"{name_part}{handle_part} · statut indisponible pour l’instant."
                )

            if headshot_url:
                container.add_item(
                    ui.Section(
                        TD(roblox_text),
                        accessory=ui.Thumbnail(headshot_url),
                    )
                )
            else:
                container.add_item(TD(roblox_text))

        # 5. Séparateur avant les boutons
        container.add_item(ui.Separator())

        # 6. Boutons — en état replié, SEUL le bouton Options (emoji seul) est
        #    visible ; déplié, il révèle toutes les actions (voir build_menu_rows).
        #    Sur une fiche de DÉCONNEXION (session terminée), pas de Pause, de
        #    Personnaliser ni de Rappels.
        if show_pause_button:
            container.add_item(TD(menu_hint_text(is_paused=is_paused, pause_count=pause_count, menu_open=menu_open)))
        for row in build_menu_rows(
            cog, active=show_pause_button, menu_open=menu_open, is_paused=is_paused, pause_count=pause_count
        ):
            container.add_item(row)

        # 8. "Footer" simulé (petit texte tout en bas, équivalent visuel du
        #    footer d'un Embed classique) — indique la version V.2 du jeu,
        #    et désormais aussi le temps de réponse du bot (nouveau).
        container.add_item(ui.Separator(spacing=discord.SeparatorSpacing.small))
        footer_text = FOOTER_TEXT
        if gateway_ping_ms is not None or response_time_ms is not None:
            metrics = []
            if gateway_ping_ms is not None:
                metrics.append(f"Ping passerelle : {gateway_ping_ms} ms")
            if response_time_ms is not None:
                metrics.append(f"Génération fiche : {response_time_ms} ms")
            footer_text = f"{FOOTER_TEXT}  •  " + "  •  ".join(metrics)
        container.add_item(TD(footer_text))

        self.add_item(container)

    def detach_from_store(self) -> "ConnectionLayout":
        """
        Empêche discord.py de mémoriser ce layout dans son ViewStore.

        CORRECTION (fuite mémoire) : chaque envoi / édition d'un layout
        dispatchable avec timeout=None faisait `store_view(view, message_id)`
        — discord.py gardait ALORS À VIE une référence vers le layout (et
        donc vers les octets de l'avatar composé, parfois un GIF de
        plusieurs Mo), pour chaque message de connexion/déconnexion jamais
        envoyé. Les clics sont de toute façon routés par custom_id vers
        PersistentControlsView (enregistrée dans cog_load) : arrêter la vue
        avant l'envoi ne change donc rien au fonctionnement des boutons.
        """
        self.stop()
        return self

    @property
    def _pending_files(self) -> List[discord.File]:
        """
        Reconstruit (à CHAQUE accès) une liste NEUVE d'objets discord.File à
        partir des bytes stockés dans _pending_files_bytes. Comme un objet
        discord.File est consommé (fermé) après son premier envoi, on ne
        peut PAS stocker directement les objets File — il faut pouvoir en
        recréer un NOUVEAU pour chaque envoi/édition du même message.
        """
        result: List[discord.File] = []
        for data, filename in self._pending_files_bytes:
            result.append(discord.File(io.BytesIO(data), filename=filename))
        return result


# ─────────────────────────────────────────────
# COG
# ─────────────────────────────────────────────

# ═════════════════════════════════════════════════════════════════════════
# ADMINISTRATION + « VOIR LES JOUEURS EN JEU »
# ═════════════════════════════════════════════════════════════════════════

# Seules ces personnes peuvent ouvrir le panneau « Administration ».
ADMIN_USER_IDS = frozenset({
    654354810266583070,
    1134764930126594119,
    1109570292117938256,
    931849758065184798,
})

CID_ADMIN   = "connectionmanagerww_test:admin_panel"
CID_PLAYERS = "connectionmanagerww_test:players_in_game"

PLAYERS_MAX_SHOWN = 20
PLAYERS_PER_PAGE = 4            # limite Discord : 40 composants par message V2
PLAYERS_CACHE_SECONDS = 15      # anti-inondation de l'API Roblox
PLAYERS_REFRESH_COOLDOWN = 3.0  # par utilisateur
PLAYERS_GAME_LABEL = "Valmoria RolePlay"
ADMIN_PANEL_TIMEOUT_SECONDS = 900
ADMIN_TEXT_LIMIT = 3400         # Discord : 4000 caractères de texte max par message V2

# Dernières erreurs importantes (alimenté par DiscordErrorLogHandler.emit).
RECENT_ERRORS: "collections.deque[Tuple[int, str, str]]" = collections.deque(maxlen=30)
# Derniers échecs de l'API Roblox : (timestamp, endpoint, détail).
ROBLOX_API_ISSUES: "collections.deque[Tuple[int, str, str]]" = collections.deque(maxlen=30)


def _game_markdown_link() -> str:
    """Lien Markdown vers le jeu, lu depuis ROBLOX_GAME_CONFIG (plus d'URL en dur)."""
    name = discord.utils.escape_markdown(str(ROBLOX_GAME_CONFIG.get("game_name") or "le jeu"))
    url = str(ROBLOX_GAME_CONFIG.get("game_url") or "").strip()
    return f"[{name}]({url})" if url.startswith("https://") else f"**{name}**"


def is_bot_admin(user_id: int) -> bool:
    return int(user_id) in ADMIN_USER_IDS


def _clip(text: str, limit: int = ADMIN_TEXT_LIMIT) -> str:
    """Remplace les emojis puis coupe sur une fin de ligne (jamais au milieu d'un emoji)."""
    text = full_emojify(text)
    if len(text) <= limit:
        return text
    cut = text[: limit - 3]
    nl = cut.rfind("\n")
    return (cut[:nl] if nl > limit // 2 else cut[: cut.rfind("<") if cut.rfind("<") > cut.rfind(">") else len(cut)]) + "\n…"


def _roblox_profile_url(roblox_user_id: int) -> str:
    return f"https://www.roblox.com/users/{int(roblox_user_id)}/profile"


def _avatar_thumb_url(user: object) -> Optional[str]:
    """URL d'avatar en 64 px (PNG si statique) pour une vignette de Section, ou None."""
    asset = getattr(user, "display_avatar", None)
    if asset is None:
        return None
    try:
        return str(asset.replace(size=64, static_format="png").url)
    except Exception:
        url = getattr(asset, "url", None)
        return str(url) if url else None


class ActionButton(ui.Button):
    """Bouton générique : exécute un handler async(interaction)."""

    def __init__(self, label: str, handler, *, emoji: Optional[str] = None,
                 style: discord.ButtonStyle = discord.ButtonStyle.secondary,
                 disabled: bool = False, fallback_label: str = "…") -> None:
        if not label and emoji is None:
            label = fallback_label   # icône pas encore disponible : texte court
        super().__init__(label=label or None, emoji=emoji, style=style, disabled=disabled)
        self._handler = handler

    async def callback(self, interaction: discord.Interaction) -> None:
        try:
            await self._handler(interaction)
        except Exception:
            log.exception("Erreur dans un bouton du panneau (%s).", self.label)
            await _notify_callback_error(interaction)


class ActionRoleSelect(ui.RoleSelect):
    def __init__(self, placeholder: str, handler) -> None:
        super().__init__(placeholder=placeholder, min_values=1, max_values=1)
        self._handler = handler

    async def callback(self, interaction: discord.Interaction) -> None:
        try:
            await self._handler(interaction, self.values[0])
        except Exception:
            log.exception("Erreur dans le sélecteur de rôle.")
            await _notify_callback_error(interaction)


class ActionChannelSelect(ui.ChannelSelect):
    def __init__(self, placeholder: str, handler) -> None:
        super().__init__(placeholder=placeholder, min_values=1, max_values=1,
                         channel_types=[discord.ChannelType.text])
        self._handler = handler

    async def callback(self, interaction: discord.Interaction) -> None:
        try:
            await self._handler(interaction, self.values[0])
        except Exception:
            log.exception("Erreur dans le sélecteur de salon.")
            await _notify_callback_error(interaction)


class ActionSelect(ui.Select):
    def __init__(self, placeholder: str, options: List[discord.SelectOption], handler) -> None:
        super().__init__(placeholder=placeholder, min_values=1, max_values=1, options=options)
        self._handler = handler

    async def callback(self, interaction: discord.Interaction) -> None:
        try:
            await self._handler(interaction, self.values[0])
        except Exception:
            log.exception("Erreur dans le sélecteur.")
            await _notify_callback_error(interaction)


class AdminInputModal(ui.Modal):
    """Modal générique à champs texte ; handler(interaction, [valeurs])."""

    def __init__(self, title: str, fields: List[Tuple], handler) -> None:
        """fields : (titre, texte grisé, valeur actuelle, obligatoire[, aide])."""
        super().__init__(title=title[:45], timeout=300)
        self._handler = handler
        self._inputs: List[ui.TextInput] = []
        for label, placeholder, default, required, *rest in fields:
            item, ti = text_field(label, description=(rest[0] if rest else None),
                                  placeholder=placeholder[:100], default=default or None,
                                  required=required, max_length=400)
            self._inputs.append(ti)
            self.add_item(item)

    async def on_submit(self, interaction: discord.Interaction) -> None:
        try:
            await self._handler(interaction, [i.value.strip() for i in self._inputs])
        except Exception:
            log.exception("Erreur dans un formulaire d'administration.")
            await _notify_callback_error(interaction)


def _parse_id(raw: str) -> Optional[int]:
    m = re.search(r"\d{15,20}", raw or "")
    return int(m.group()) if m else None


class AdminPanel(ui.LayoutView):
    """Panneau d'administration éphémère : Sessions / Configuration / Surveillance."""

    def __init__(self, cog: "ConnectionManagerWWTest", guild_id: int, admin_id: int) -> None:
        super().__init__(timeout=ADMIN_PANEL_TIMEOUT_SECONDS)
        self.cog = cog
        self.guild_id = int(guild_id)
        self.admin_id = int(admin_id)
        self.section = "home"
        self.output = ""
        self.paused_only = False
        self._interaction: Optional[discord.Interaction] = None
        self._preview: Preview = None   # image d'accueil jointe au message
        self.rebuild()

    async def interaction_check(self, interaction: discord.Interaction) -> bool:
        if not is_bot_admin(interaction.user.id):
            await self.cog._ack_ephemeral(interaction, "⛔ Accès réservé à l'administration.")
            return False
        return True

    async def on_timeout(self) -> None:
        if self._interaction is not None:
            try:
                await self._interaction.edit_original_response(
                    view=NoticeLayout("Le panneau d'administration a expiré. Rouvre-le depuis le menu.", color=COLOR_NORMAL))
            except Exception:
                pass

    # ── construction ──
    def rebuild(self, *, sessions: Optional[List[Dict[str, object]]] = None) -> None:
        self.clear_items()
        c = ui.Container(accent_color=COLOR_ADMIN)
        if self.section == "home":
            add_preview(c, self._preview, "hero")
        titles = {"home": "Administration", "sessions": "Administration · Sessions",
                  "config": "Administration · Configuration", "monitor": "Administration · Surveillance"}
        c.add_item(TD(f"## 🛠️ {titles.get(self.section, 'Administration')}"))
        sep = lambda: c.add_item(ui.Separator(spacing=discord.SeparatorSpacing.small))
        if self.section == "home":
            c.add_item(TD(
                "• **Sessions** : qui est connecté, déconnexion forcée, fiches.\n"
                "• **Configuration** : salons, limites, rôles, bannière.\n"
                "• **Surveillance** : base, permissions, fiches orphelines, Roblox, erreurs."))
            c.add_item(ui.ActionRow(
                ActionButton("Sessions", self.go_sessions, emoji=E("sessions")),
                ActionButton("Configuration", self.go_config, emoji=E("config")),
                ActionButton("Surveillance", self.go_monitor, emoji=E("monitor")),
                ActionButton("Fermer", self.close, emoji=E("close"), style=discord.ButtonStyle.danger),
            ))
        elif self.section == "sessions":
            c.add_item(TD(_clip(self.output or "Chargement…")))
            sep()
            if sessions:
                opts = [discord.SelectOption(label=str(s["name"])[:100], value=str(s["user_id"]),
                                             emoji=E("pause") if s["paused"] else E("member"),
                                             description=("En pause" if s["paused"] else "Active")[:100])
                        for s in sessions[:25]]
                c.add_item(ui.ActionRow(ActionSelect("Forcer la déconnexion d'un membre…", opts, self.force_disconnect)))
            c.add_item(ui.ActionRow(
                ActionButton("Toutes" if self.paused_only else "Voir les pauses", self.toggle_paused, emoji=E("pause")),
                ActionButton("Retrouver une fiche", self.ask_find, emoji=E("find")),
                ActionButton("Actualiser une fiche", self.ask_refresh, emoji=E("refresh")),
            ))
            c.add_item(ui.ActionRow(
                ActionButton("Actualiser la liste", self.go_sessions, emoji=E("refresh")),
                ActionButton("Retour", self.go_home, emoji=E("back")),
            ))
        elif self.section == "config":
            c.add_item(TD(_clip(self.output or self.cog._config_summary(self.guild_id))))
            sep()
            c.add_item(ui.ActionRow(ActionChannelSelect("Salon de connexion…", self.set_connect_channel)))
            c.add_item(ui.ActionRow(ActionChannelSelect("Salon de déconnexion…", self.set_disconnect_channel)))
            c.add_item(ui.ActionRow(ActionRoleSelect("Rôle affiché sous les stats…", self.set_display_role)))
            c.add_item(ui.ActionRow(ActionRoleSelect("Rôle premium…", self.set_premium_role)))
            c.add_item(ui.ActionRow(
                ActionButton("Limites", self.ask_limits, emoji=E("limits")),
                ActionButton("Bannière", self.ask_banner, emoji=E("banner")),
                ActionButton("Retirer rôle affiché", self.clear_display_role, emoji=E("clear")),
                ActionButton("Retirer rôle premium", self.clear_premium_role, emoji=E("clear")),
                ActionButton("Retour", self.go_home, emoji=E("back")),
            ))
        elif self.section == "monitor":
            c.add_item(TD(_clip(self.output or "Choisis une vérification.")))
            sep()
            c.add_item(ui.ActionRow(
                ActionButton("Base de données", lambda i: self.run_check(i, self.cog._check_database), emoji=E("database")),
                ActionButton("Permissions", lambda i: self.run_check(i, self.cog._check_permissions), emoji=E("permissions")),
                ActionButton("Fiches orphelines", lambda i: self.run_check(i, self.cog._check_orphans), emoji=E("orphans")),
            ))
            c.add_item(ui.ActionRow(
                ActionButton("API Roblox", lambda i: self.run_check(i, self.cog._check_roblox_api), emoji=E("roblox_api")),
                ActionButton("Dernières erreurs", lambda i: self.run_check(i, self.cog._check_recent_errors), emoji=E("errors")),
                ActionButton("Retour", self.go_home, emoji=E("back")),
            ))
        self.add_item(c)

    async def _show(self, interaction: discord.Interaction, **kw) -> None:
        self._interaction = interaction
        preview = await build_preview_file("admin") if self.section == "home" else None
        self._preview = preview
        self.rebuild(**kw)
        attachments = preview_files(preview)
        if interaction.response.is_done():
            await interaction.edit_original_response(view=self, attachments=attachments)
        else:
            await interaction.response.edit_message(view=self, attachments=attachments)

    async def _defer(self, interaction: discord.Interaction) -> None:
        if not interaction.response.is_done():
            await interaction.response.defer()

    # ── navigation ──
    async def go_home(self, interaction):
        self.section, self.output = "home", ""
        await self._show(interaction)

    async def close(self, interaction):
        await interaction.response.edit_message(
            view=NoticeLayout("Panneau d'administration fermé.", color=COLOR_NORMAL), attachments=[])
        self.stop()

    async def go_sessions(self, interaction):
        await self._defer(interaction)
        self.section = "sessions"
        sessions = await self.cog._admin_list_sessions(self.guild_id)
        shown = [s for s in sessions if s["paused"]] if self.paused_only else sessions
        self.output = self.cog._format_sessions(shown, self.paused_only, len(sessions))
        await self._show(interaction, sessions=shown)

    async def toggle_paused(self, interaction):
        self.paused_only = not self.paused_only
        await self.go_sessions(interaction)

    async def go_config(self, interaction):
        self.section, self.output = "config", ""
        await self._show(interaction)

    async def go_monitor(self, interaction):
        self.section, self.output = "monitor", ""
        await self._show(interaction)

    async def run_check(self, interaction, fn):
        await self._defer(interaction)
        try:
            self.output = _clip(await fn(self.guild_id))
        except Exception as exc:
            log.exception("Échec d'une vérification d'administration.")
            self.output = f"❌ La vérification a échoué : `{type(exc).__name__}`"
        await self._show(interaction)

    # ── sessions ──
    async def force_disconnect(self, interaction, value: str):
        """Sélection d'un membre : APERÇU illustré + confirmation avant la déconnexion forcée."""
        uid = int(value)
        guild = self.cog.bot.get_guild(self.guild_id)
        member = guild.get_member(uid) if guild else None
        name = member.display_name if member else f"ID {uid}"
        preview = await build_visual("force_disconnect", steps=True, chips=(name[:28], "Irréversible"))
        panel = self

        async def _confirm(i: discord.Interaction) -> None:
            if not is_bot_admin(i.user.id):
                return await _deny_interaction(i, "⛔ Accès réservé à l'administration.")
            await i.response.defer()
            ok = await panel.cog._admin_force_disconnect(panel.guild_id, uid)
            text = ("✅ Session fermée. Actualise la liste pour la voir à jour."
                    if ok else "⚠️ Ce membre n’a pas de session active.")
            await i.edit_original_response(
                view=NoticeLayout(text, color=COLOR_FIRST_CONNECTION if ok else COLOR_ERROR), attachments=[])

        view = ActionConfirmLayout(
            owner_id=interaction.user.id,
            preview=preview,
            title="Forcer la déconnexion ?",
            text=(f"La session de <@{uid}> se ferme **tout de suite** et part dans l’historique comme « forcée ».\n"
                  "-# Ses fiches publiques sont mises à jour."),
            color=COLOR_ERROR,
            confirm_label="Déconnecter",
            confirm_emoji=E("confirm"),
            confirm_style=discord.ButtonStyle.danger,
            on_confirm=_confirm,
        )
        await send_ephemeral_with_preview(interaction, view, preview)

    async def ask_find(self, interaction):
        async def done(i: discord.Interaction, vals):
            uid = _parse_id(vals[0])
            if uid is None:
                return await self.cog._ack_ephemeral(i, "ID ou mention invalide.")
            await i.response.send_message(view=NoticeLayout(await self.cog._admin_find_sheet(self.guild_id, uid), color=COLOR_NORMAL), ephemeral=True)
        await interaction.response.send_modal(AdminInputModal("Retrouver une fiche", [
            ("Membre", "123456789012345678", "", True, "Son ID Discord ou sa mention.")], done))

    async def ask_refresh(self, interaction):
        async def done(i: discord.Interaction, vals):
            uid = _parse_id(vals[0])
            if uid is None:
                return await self.cog._ack_ephemeral(i, "ID ou mention invalide.")
            await i.response.defer(ephemeral=True)
            msg = await self.cog._admin_refresh_sheet(self.guild_id, uid)
            await i.followup.send(view=NoticeLayout(msg, color=COLOR_NORMAL), ephemeral=True)
        await interaction.response.send_modal(AdminInputModal("Actualiser une fiche", [
            ("Membre", "123456789012345678", "", True, "Son ID Discord ou sa mention.")], done))

    # ── configuration ──
    async def _save(self, interaction, key: str, value, label: str):
        await self._defer(interaction)
        await self.cog._admin_set(self.guild_id, key, value)
        self.output = f"✅ {label}\n\n" + self.cog._config_summary(self.guild_id)
        await self._show(interaction)

    async def set_connect_channel(self, interaction, ch):
        await self._save(interaction, "connect_channel_id", ch.id, f"Salon de connexion : <#{ch.id}>")

    async def set_disconnect_channel(self, interaction, ch):
        await self._save(interaction, "disconnect_channel_id", ch.id, f"Salon de déconnexion : <#{ch.id}>")

    async def set_display_role(self, interaction, role):
        await self._save(interaction, "display_role_id", role.id, f"Rôle affiché : **{discord.utils.escape_markdown(role.name)}**")

    async def set_premium_role(self, interaction, role):
        await self._save(interaction, "premium_role_id", role.id, f"Rôle premium : **{discord.utils.escape_markdown(role.name)}**")

    async def clear_display_role(self, interaction):
        await self._save(interaction, "display_role_id", None, "Rôle affiché retiré.")

    async def clear_premium_role(self, interaction):
        await self._save(interaction, "premium_role_id", None, "Rôle premium retiré.")

    async def ask_limits(self, interaction):
        async def done(i: discord.Interaction, vals):
            try:
                hours, pause_min, pauses = float(vals[0].replace(",", ".")), float(vals[1].replace(",", ".")), int(vals[2])
            except ValueError:
                return await self.cog._ack_ephemeral(i, "Il faut des nombres.")
            if not (0.5 <= hours <= 72 and 1 <= pause_min <= 720 and 0 <= pauses <= 20):
                return await self.cog._ack_ephemeral(i, "Hors limites : session 0,5–72 h, pause 1–720 min, pauses 0–20.")
            await self.cog._admin_set(0, "auto_disconnect_hours", hours)
            await self.cog._admin_set(0, "max_pause_seconds", int(pause_min * 60))
            await self.cog._admin_set(0, "max_pauses", pauses)
            self.output = "✅ Limites enregistrées (pour tous les serveurs).\n\n" + self.cog._config_summary(self.guild_id)
            await self._show(i)
        await interaction.response.send_modal(AdminInputModal("Limites de session et de pause", [
            ("Durée max d'une session (heures)", "6", f"{AUTO_DISCONNECT_HOURS:g}", True,
             "Entre 0,5 et 72. Au-delà, la session se ferme toute seule."),
            ("Durée max d'une pause (minutes)", "30", f"{MAX_PAUSE_DURATION_SECONDS // 60}", True,
             "Entre 1 et 720. Ensuite, la session reprend toute seule."),
            ("Nombre max de pauses par session", "2", f"{MAX_PAUSES_PER_SESSION}", True,
             "Entre 0 et 20. 0 désactive le bouton Pause."),
        ], done))

    async def ask_banner(self, interaction):
        cur = (SERVER_CONFIGS.get(self.guild_id) or {}).get("banner_url") or ""
        async def done(i: discord.Interaction, vals):
            url = vals[0]
            if url and not url.startswith("https://"):
                return await self.cog._ack_ephemeral(i, "L'URL doit commencer par https://")
            await self.cog._admin_set(self.guild_id, "banner_url", url or None)
            self.output = ("✅ Bannière mise à jour.\n\n" if url else "✅ Bannière retirée.\n\n") + self.cog._config_summary(self.guild_id)
            await self._show(i)
        await interaction.response.send_modal(AdminInputModal("Bannière du serveur", [
            ("Lien de l'image", "https://…", cur if len(cur) <= 400 else "", False,
             "Un lien https:// vers une image. Laisse vide pour ne rien afficher.")], done))


class AdminButton(ui.Button):
    def __init__(self, cog: "ConnectionManagerWWTest") -> None:
        super().__init__(label="Administration", emoji=E("admin"), style=discord.ButtonStyle.secondary, custom_id=CID_ADMIN)
        self.cog = cog

    async def callback(self, interaction: discord.Interaction) -> None:
        try:
            await self.cog.handle_open_admin(interaction)
        except Exception:
            log.exception("Erreur dans le bouton Administration.")
            await _notify_callback_error(interaction)


class PlayersButton(ui.Button):
    def __init__(self, cog: "ConnectionManagerWWTest") -> None:
        super().__init__(label="Voir les joueurs en jeu", emoji=E("players"), style=discord.ButtonStyle.secondary, custom_id=CID_PLAYERS)
        self.cog = cog

    async def callback(self, interaction: discord.Interaction) -> None:
        try:
            await self.cog.handle_open_players(interaction)
        except Exception:
            log.exception("Erreur dans le bouton joueurs en jeu.")
            await _notify_callback_error(interaction)


class PlayersPanel(ui.LayoutView):
    """Panneau privé « 🎮 JOUEURS EN JEU » : 20 joueurs max, paginé, avec actualisation."""

    def __init__(self, cog: "ConnectionManagerWWTest", requester_id: int, players: List[Dict[str, object]],
                 total_playing: Optional[int], arrived: List[str], left: List[str]) -> None:
        super().__init__(timeout=CUSTOMIZE_PANEL_TIMEOUT_SECONDS)
        self.cog = cog
        self.requester_id = int(requester_id)
        self.players = players
        self.total_playing = total_playing
        self.arrived = arrived
        self.left = left
        self.page = 0
        self._last_refresh = 0.0
        self.rebuild()

    async def interaction_check(self, interaction: discord.Interaction) -> bool:
        if interaction.user.id != self.requester_id and not is_bot_admin(interaction.user.id):
            await self.cog._ack_ephemeral(interaction, "Ce panneau n’est pas à toi.")
            return False
        return True

    @property
    def max_pages(self) -> int:
        return max(1, -(-len(self.players) // PLAYERS_PER_PAGE))

    def rebuild(self) -> None:
        self.clear_items()
        self.page = min(self.page, self.max_pages - 1)
        c = ui.Container(accent_color=COLOR_NORMAL)
        n = len(self.players)
        head = f"## 🎮 Joueurs en jeu\n**{n} joueur{'s' if n > 1 else ''} détecté{'s' if n > 1 else ''}**"
        if self.total_playing is not None:
            head += f" · {self.total_playing} en ligne sur Roblox (comptes liés seulement)"
        c.add_item(TD(head))
        if self.arrived or self.left:
            parts = []
            if self.arrived:
                parts.append("➕ Arrivées : " + ", ".join(f"**{discord.utils.escape_markdown(x)}**" for x in self.arrived[:8]))
            if self.left:
                parts.append("➖ Départs : " + ", ".join(f"**{discord.utils.escape_markdown(x)}**" for x in self.left[:8]))
            c.add_item(TD("\n".join(parts)))
        if not self.players:
            c.add_item(TD("🔍 Personne en jeu pour l’instant.\n-# Seuls les comptes Roblox liés sont visibles."))
        start = self.page * PLAYERS_PER_PAGE
        for p in self.players[start:start + PLAYERS_PER_PAGE]:
            c.add_item(ui.Separator(spacing=discord.SeparatorSpacing.small))
            name = discord.utils.escape_markdown(str(p["name"]))
            disp = f" (@{discord.utils.escape_markdown(str(p['username']))})" if p.get("username") and p["username"] != p["name"] else ""
            since = int(p["since_min"])
            since_txt = "à l'instant" if since < 1 else f"{since} min"
            text = f"🟢 **{name}**{disp}\n🎮 {PLAYERS_GAME_LABEL}\n🕐 En jeu depuis {since_txt}"
            if p.get("avatar"):
                c.add_item(ui.Section(TD(text), accessory=ui.Thumbnail(media=str(p["avatar"]))))
            else:
                c.add_item(TD(text))
            c.add_item(ui.ActionRow(ui.Button(label="Voir le profil", emoji=E("profile"), style=discord.ButtonStyle.link,
                                              url=_roblox_profile_url(int(p["roblox_id"])))))
        c.add_item(ui.Separator(spacing=discord.SeparatorSpacing.small))
        row = [ActionButton("Actualiser", self.refresh, emoji=E("refresh")),
               ActionButton("Retour", self.back, emoji=E("back"))]
        if self.max_pages > 1:
            row = [ActionButton("", self.prev, emoji=E("prev"), disabled=self.page <= 0, fallback_label="‹"),
                   ActionButton("", self.next, emoji=E("next"), disabled=self.page >= self.max_pages - 1,
                                fallback_label="›")] + row
        c.add_item(ui.ActionRow(*row))
        c.add_item(TD(f"-# Page {self.page + 1}/{self.max_pages} · Mis à jour <t:{int(time.time())}:T>"))
        self.add_item(c)

    async def prev(self, interaction):
        self.page = max(0, self.page - 1)
        self.rebuild()
        await interaction.response.edit_message(view=self)

    async def next(self, interaction):
        self.page = min(self.max_pages - 1, self.page + 1)
        self.rebuild()
        await interaction.response.edit_message(view=self)

    async def back(self, interaction):
        await interaction.response.edit_message(view=NoticeLayout("Panneau fermé.", color=COLOR_NORMAL), attachments=[])
        self.stop()

    async def refresh(self, interaction):
        now = time.monotonic()
        if now - self._last_refresh < PLAYERS_REFRESH_COOLDOWN:
            return await self.cog._ack_ephemeral(interaction, "Attends quelques secondes avant d’actualiser.")
        self._last_refresh = now
        await interaction.response.defer()
        before = {int(p["roblox_id"]): str(p["name"]) for p in self.players}
        players, total = await self.cog._fetch_players_in_game(force=True)
        after = {int(p["roblox_id"]): str(p["name"]) for p in players}
        self.arrived = [n for i, n in after.items() if i not in before]
        self.left = [n for i, n in before.items() if i not in after]
        self.players, self.total_playing = players, total
        self.rebuild()
        await interaction.edit_original_response(view=self)


# ═════════════════════════════════════════════════════════════════════════
#  RÉPONSES VISUELLES (rév. 16) — images d'aperçu des actions
# ═════════════════════════════════════════════════════════════════════════
# Comme les réponses illustrées de ChatGPT : les images arrivent EN HAUT de
# la réponse, chacune s'ouvre en grand (avec sa légende) d'un simple clic.
#   • Image principale : titre + explication à gauche, et à droite une
#     MAQUETTE du résultat (la fiche telle qu'elle sera après l'action :
#     chrono gelé, badge « En pause », compte Roblox lié…).
#   • Galerie d'étapes : 3 cartes « Étape 1 / 2 / 3 » avec légendes.
#
# Principes de design appliqués (règles classiques de design d'interface) :
#   • jamais de noir pur ni de blanc pur : quasi-noir TEINTÉ de la couleur de
#     l'action, quasi-blanc pour le texte ;
#   • espacements sur une grille de 8 px, rayons d'angle cohérents ;
#   • hiérarchie par la graisse et la couleur (pas seulement la taille) ;
#   • contrastes vérifiés (WCAG ≥ 4,5:1 pour tout texte, tests à l'appui) ;
#   • une seule lumière d'ambiance discrète, pas d'effets néon partout ;
#   • zone de sécurité centrale sur les cartes d'étapes : Discord recadre
#     les images d'une galerie en mosaïque, rien d'important n'est coupé.
# Rendu PIL dans un thread (jamais dans la boucle asyncio), suréchantillonné
# x2 puis réduit (bords nets), et mis en cache (LRU).

PREVIEW_WIDTH = 1200
PREVIEW_HEIGHT = 600
STEP_CARD_SIZE = 720
PREVIEW_SUPERSAMPLE = 2
PREVIEW_CACHE_SIZE = 192
PREVIEW_BRAND = "Valmoria RolePlay  ·  Système de connexion"
# Zone de sécurité des cartes d'étapes (fractions de la taille) : tout le
# contenu essentiel y tient, même si Discord recadre la vignette.
STEP_SAFE_ZONE = (0.18, 0.24, 0.82, 0.76)

# Polices recherchées dans cet ordre : dossier « assets/fonts » à côté du
# cog (dépose-y Inter-*.ttf pour le meilleur rendu), puis les polices système
# les plus courantes (Linux, Windows, macOS).
_PREVIEW_FONT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "assets", "fonts")


def _font_paths(inter: str, fallbacks: Tuple[str, ...]) -> Tuple[str, ...]:
    return (
        os.path.join(_PREVIEW_FONT_DIR, f"Inter-{inter}.ttf"),
        os.path.join(_PREVIEW_FONT_DIR, f"Inter-{inter}.otf"),
        f"/usr/share/fonts/opentype/inter/Inter-{inter}.otf",
        f"/usr/share/fonts/truetype/inter/Inter-{inter}.ttf",
    ) + fallbacks


_BOLD_FALLBACKS = (
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
    "/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf",
    "/usr/share/fonts/truetype/freefont/FreeSansBold.ttf",
    "C:/Windows/Fonts/segoeuib.ttf",
    "C:/Windows/Fonts/arialbd.ttf",
    "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
    "/Library/Fonts/Arial Bold.ttf",
    "DejaVuSans-Bold.ttf",
)
_REGULAR_FALLBACKS = (
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
    "/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf",
    "/usr/share/fonts/truetype/freefont/FreeSans.ttf",
    "C:/Windows/Fonts/segoeui.ttf",
    "C:/Windows/Fonts/arial.ttf",
    "/System/Library/Fonts/Supplemental/Arial.ttf",
    "DejaVuSans.ttf",
)
_PREVIEW_FONT_CANDIDATES: Dict[str, Tuple[str, ...]] = {
    "bold": _font_paths("Bold", _BOLD_FALLBACKS),
    "semibold": _font_paths("SemiBold", ("C:/Windows/Fonts/seguisb.ttf",) + _BOLD_FALLBACKS),
    "medium": _font_paths("Medium", _REGULAR_FALLBACKS),
    "regular": _font_paths("Regular", _REGULAR_FALLBACKS),
}


class ActionPreviewSpec(NamedTuple):
    """Contenu d'un aperçu d'action (texte uniquement : aucun emoji dans l'image)."""
    key: str
    title: str
    subtitle: str
    glyph: str
    color: int
    steps: Tuple[str, ...] = ()
    chips: Tuple[str, ...] = ()
    kicker: str = "APERÇU DE L'ACTION"
    progress: Optional[float] = None          # 0.0 → 1.0 : jauge circulaire à la place de la maquette
    progress_label: str = ""
    progress_right: str = ""
    step_glyphs: Tuple[str, ...] = ()         # pictogramme de chaque carte d'étape
    scene: str = ""                           # maquette à dessiner (par défaut : la clé)


def _preview_defaults() -> Dict[str, ActionPreviewSpec]:
    """Catalogue des aperçus. Fonction (et non constante) : les limites
    peuvent être modifiées à chaud depuis le panneau d'administration."""
    pause_min = max(1, MAX_PAUSE_DURATION_SECONDS // 60)
    min_session = max(1, MIN_SESSION_SECONDS // 60)
    S = ActionPreviewSpec
    return {
        "connect": S(
            "connect", "Connexion",
            "Ta fiche apparaît dans le salon et le chrono démarre.",
            "login", COLOR_FIRST_CONNECTION,
            ("Tape ?tc dans le salon", "Ta fiche est publiée", "Le chrono démarre"),
            (f"Session max {AUTO_DISCONNECT_HOURS:g} h", f"{MAX_PAUSES_PER_SESSION} pauses possibles"),
            step_glyphs=("chat", "card", "clock"),
        ),
        "disconnect": S(
            "disconnect", "Déconnexion",
            "Le chrono s’arrête et ton temps, sans les pauses, part dans ton historique.",
            "logout", COLOR_ERROR,
            ("Tape ?td dans le salon", "Ta fiche est clôturée", "Le temps est archivé"),
            (f"Minimum {min_session} min", "Historique mis à jour"),
            step_glyphs=("chat", "lock", "archive"),
        ),
        "pause": S(
            "pause", "Mettre en pause",
            "Le chrono s’arrête. Le temps de pause ne compte pas.",
            "pause", 0xF0B232,
            ("Tu confirmes", "Le chrono est gelé", "Tu reprends quand tu veux"),
            (f"Pause max {pause_min} min", "Reprise automatique"),
            step_glyphs=("cursor", "pause", "play"),
        ),
        "resume": S(
            "resume", "Reprendre la session",
            "Le chrono repart là où il s’était arrêté.",
            "play", COLOR_FIRST_CONNECTION,
            ("Tu confirmes", "La pause se termine", "Le chrono repart"),
            ("Aucune pause consommée",),
            step_glyphs=("cursor", "hourglass", "play"),
        ),
        "menu": S(
            "menu", "Menu des options",
            "Toutes les actions de ta fiche, derrière un seul bouton.",
            "dots", 0x5865F2,
            ("Ouvre le menu", "Choisis une action", "Referme-le d'un clic"),
            ("Pause", "Personnalisation", "Historique"),
            step_glyphs=("dots", "cursor", "x"),
        ),
        "customize": S(
            "customize", "Personnaliser ma fiche",
            "Choisis ta couleur, ton style et ta bannière.",
            "palette", COLOR_PREMIUM,
            ("Choisis tes réglages", "Vérifie l'aperçu", "Confirme ou annule"),
            ("Aperçu avant d'enregistrer",),
            step_glyphs=("sliders", "eye", "check"),
        ),
        "connected_list": S(
            "connected_list", "Sessions en cours",
            "Qui est connecté sur le serveur, et depuis combien de temps.",
            "users", COLOR_NORMAL,
            ("Ouvre la liste", "Parcours les pages", "Actualise à tout moment"),
            ("Visible par toi seul", f"{PAGE_SIZE_CONNECTED_LIST} par page"),
            step_glyphs=("users", "list", "refresh"),
        ),
        "history": S(
            "history", "Mon historique",
            "Tes sessions passées : durée, pauses et fin.",
            "history", 0x1ABC9C,
            ("Ouvre ton historique", "Parcours tes sessions", "Compare tes durées"),
            ("Visible par toi seul", f"{PAGE_SIZE_HISTORY} par page"),
            step_glyphs=("history", "list", "chart"),
        ),
        "roblox": S(
            "roblox", "Associer mon compte Roblox",
            "Ton compte Roblox s’affiche sur ta fiche, après une vérification rapide.",
            "link", 0xE03E3E,
            ("Donne ton pseudo", "Ajoute le code au profil", "Clique sur Vérifier"),
            (f"Code valable {ROBLOX_VERIFY_TTL_SECONDS // 60} min", f"{ROBLOX_VERIFY_MAX_ATTEMPTS} essais"),
            step_glyphs=("user", "key", "shield_check"),
        ),
        "roblox_unlink": S(
            "roblox_unlink", "Retirer mon compte Roblox",
            "Ton compte Roblox disparaît de ta fiche. Tu pourras le relier plus tard.",
            "unlink", COLOR_ERROR,
            ("Tu confirmes", "Le compte est délié", "Ta fiche est actualisée"),
            ("Session non modifiée", "Réversible"),
            step_glyphs=("cursor", "unlink", "card"),
        ),
        "reminders": S(
            "reminders", "Rappels privés",
            "Un MP de temps en temps, tant que ta session est ouverte.",
            "bell", 0xF1C40F,
            ("Choisis une fréquence", "Active les rappels", "Ils s'arrêtent à la déconnexion"),
            ("Désactivés par défaut", "De 15 min à 4 h"),
            step_glyphs=("clock", "bell", "logout"),
        ),
        "report": S(
            "report", "Signaler un problème",
            "Ton message part en privé à l’équipe du bot.",
            "flag", COLOR_REPORT,
            ("Décris le problème", "Envoie le formulaire", "L'équipe est prévenue"),
            (f"1 signalement / {REPORT_COOLDOWN_SECONDS} s", "Message privé"),
            step_glyphs=("pencil", "send", "shield_check"),
        ),
        "players": S(
            "players", "Joueurs en jeu",
            "Les membres en jeu sur Valmoria, avec un compte Roblox lié.",
            "gamepad", 0x00B0F4,
            ("Ouvre la liste", "Vois qui est en jeu", "Actualise en direct"),
            (f"{PLAYERS_MAX_SHOWN} joueurs max", "Comptes vérifiés"),
            step_glyphs=("list", "gamepad", "refresh"),
        ),
        "admin": S(
            "admin", "Administration",
            "Sessions, réglages du serveur et état du bot.",
            "shield", COLOR_ADMIN,
            ("Sessions", "Configuration", "Surveillance"),
            ("Réservé à l'équipe",),
            step_glyphs=("users", "sliders", "chart"),
        ),
        "force_disconnect": S(
            "force_disconnect", "Déconnexion forcée",
            "La session du membre se ferme tout de suite, notée « forcée ».",
            "logout", COLOR_ERROR,
            ("Tu confirmes", "La session est close", "Les fiches sont actualisées"),
            ("Action d'administration", "Irréversible"),
            step_glyphs=("cursor", "lock", "card"),
        ),
        "guide": S(
            "guide", "Guide illustré",
            "Choisis une action pour voir ce qu’elle fait.",
            "book", 0x5865F2,
            ("Choisis une action", "Regarde l'aperçu", "Lance-la en confiance"),
            ("Visible par toi seul",),
            step_glyphs=("list", "eye", "check"),
        ),
    }


# Ordre d'affichage dans le guide illustré : (clé, libellé du menu, description courte)
GUIDE_ENTRIES: Tuple[Tuple[str, str, str], ...] = (
    ("connect", "Se connecter (?tc)", "Démarrer une session et publier ta fiche."),
    ("disconnect", "Se déconnecter (?td)", "Terminer ta session et archiver ton temps."),
    ("pause", "Mettre en pause", "Geler le chrono pendant une absence."),
    ("resume", "Reprendre", "Relancer le chrono après une pause."),
    ("menu", "Menu des options", "Afficher toutes les actions de la fiche."),
    ("customize", "Personnaliser", "Couleur, style, ordre, bannière."),
    ("connected_list", "Connectés", "Voir qui a une session ouverte."),
    ("history", "Historique", "Revoir tes sessions terminées."),
    ("roblox", "Compte Roblox", "Associer ton compte après vérification."),
    ("reminders", "Rappels privés", "Recevoir un rappel régulier en MP."),
    ("report", "Signaler", "Prévenir l'équipe d'un problème."),
    ("players", "Joueurs en jeu", "Voir les membres en jeu sur Valmoria."),
)


# ── Couleurs : contraste WCAG et palette teintée ──
RGB = Tuple[int, int, int]
_NEAR_WHITE: RGB = (242, 243, 245)
_NEAR_BLACK: RGB = (16, 17, 21)


def _rgb(color: int) -> RGB:
    return (color >> 16) & 0xFF, (color >> 8) & 0xFF, color & 0xFF


def _mix(a: Tuple[int, ...], b: Tuple[int, ...], t: float) -> RGB:
    t = max(0.0, min(1.0, t))
    return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))  # type: ignore[return-value]


def relative_luminance(c: Tuple[int, ...]) -> float:
    def lin(v: int) -> float:
        x = v / 255
        return x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4
    return 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2])


def contrast_ratio(a: Tuple[int, ...], b: Tuple[int, ...]) -> float:
    la, lb = relative_luminance(a), relative_luminance(b)
    hi, lo = max(la, lb), min(la, lb)
    return (hi + 0.05) / (lo + 0.05)


def ensure_contrast(fg: RGB, bg: RGB, target: float = 4.5) -> RGB:
    """Éclaircit (fond sombre) ou assombrit (fond clair) fg jusqu'au contraste visé."""
    toward = _NEAR_WHITE if relative_luminance(bg) < 0.4 else _NEAR_BLACK
    out = fg
    for i in range(1, 21):
        if contrast_ratio(out, bg) >= target:
            return out
        out = _mix(fg, toward, i / 20)
    return toward


class PreviewPalette(NamedTuple):
    accent: RGB
    bg: RGB          # fond général (quasi-noir teinté)
    stage: RGB       # panneau de la maquette
    surface: RGB     # cartes
    surface2: RGB    # éléments dans les cartes
    surface3: RGB    # squelettes / boutons
    text: RGB        # texte principal (quasi-blanc)
    text2: RGB       # texte secondaire
    text3: RGB       # légendes
    accent_text: RGB  # accent lisible sur fond / cartes
    accent_soft: RGB  # fond teinté d'accent (pastilles)
    on_accent: RGB   # texte / pictogramme posé sur l'accent


def palette_for(color: int) -> PreviewPalette:
    acc = _rgb(color)
    bg = _mix((13, 14, 18), acc, 0.05)
    stage = _mix((21, 22, 28), acc, 0.07)
    surface = _mix((30, 31, 38), acc, 0.06)
    surface2 = _mix((39, 41, 49), acc, 0.07)
    surface3 = _mix((56, 58, 68), acc, 0.08)
    text = _NEAR_WHITE
    text2 = ensure_contrast(_mix((176, 181, 190), acc, 0.04), surface2, 4.5)
    text3 = ensure_contrast(_mix((136, 141, 152), acc, 0.05), stage, 4.5)
    accent_text = ensure_contrast(acc, surface2, 4.5)
    accent_soft = _mix(surface, acc, 0.22)
    on_accent = _NEAR_WHITE if contrast_ratio(_NEAR_WHITE, acc) >= contrast_ratio(_NEAR_BLACK, acc) else _NEAR_BLACK
    return PreviewPalette(acc, bg, stage, surface, surface2, surface3, text, text2, text3,
                          accent_text, accent_soft, on_accent)


GREEN, YELLOW, RED, BLURPLE = _rgb(0x23A55A), _rgb(0xF0B232), _rgb(0xF23F43), _rgb(0x5865F2)


class _Canvas:
    """Toile suréchantillonnée : toutes les coordonnées sont en pixels FINAUX."""

    def __init__(self, w: int, h: int, bg: RGB, ss: int = PREVIEW_SUPERSAMPLE) -> None:
        self.w, self.h, self.ss = w, h, ss
        self.img = Image.new("RGB", (w * ss, h * ss), bg)
        self.d = ImageDraw.Draw(self.img, "RGBA")   # RGBA : les couleurs translucides se mélangent

    def s(self, v: float) -> int:
        return int(round(v * self.ss))

    def font(self, weight: str, size: float):
        return ActionPreviewRenderer.font(weight, self.s(size))

    def tw(self, text: str, weight: str, size: float) -> float:
        return self.d.textlength(text, font=self.font(weight, size)) / self.ss

    def rrect(self, x0, y0, x1, y1, r, fill=None, outline=None, width=1.0) -> None:
        r = max(0.0, min(r, (x1 - x0) / 2, (y1 - y0) / 2))
        self.d.rounded_rectangle(
            (self.s(x0), self.s(y0), self.s(x1), self.s(y1)), radius=self.s(r),
            fill=fill, outline=outline, width=max(1, self.s(width)) if outline else 0,
        )

    def ellipse(self, cx, cy, r, fill=None, outline=None, width=1.0) -> None:
        self.d.ellipse((self.s(cx - r), self.s(cy - r), self.s(cx + r), self.s(cy + r)),
                       fill=fill, outline=outline, width=max(1, self.s(width)) if outline else 0)

    def line(self, pts, fill, width=1.0) -> None:
        self.d.line([(self.s(x), self.s(y)) for x, y in pts], fill=fill, width=max(1, self.s(width)), joint="curve")

    def text(self, x, y, text, weight, size, fill, anchor="la") -> None:
        self.d.text((self.s(x), self.s(y)), text, font=self.font(weight, size), fill=fill, anchor=anchor)

    def tracked(self, x, y, text, weight, size, fill, tracking=1.2, anchor_mid=True) -> float:
        """Texte en capitales espacées (légendes) ; renvoie la largeur."""
        cx = x
        for ch in text:
            self.text(cx, y, ch, weight, size, fill, anchor="lm" if anchor_mid else "la")
            cx += self.tw(ch, weight, size) + tracking
        return cx - x - tracking

    def tracked_width(self, text, weight, size, tracking=1.2) -> float:
        return sum(self.tw(ch, weight, size) for ch in text) + tracking * max(0, len(text) - 1)

    def wrap(self, text: str, weight: str, size: float, max_width: float, max_lines: int) -> List[str]:
        font = self.font(weight, size)
        return ActionPreviewRenderer.wrap(self.d, text, font, self.s(max_width), max_lines)

    def glyph(self, name: str, cx: float, cy: float, size: float, color: Tuple[int, ...]) -> None:
        sz = max(4, self.s(size))
        mask = ActionPreviewRenderer.glyph_mask(name, sz)
        if len(color) == 4 and color[3] < 255:
            alpha = color[3]
            mask = mask.point(lambda v: v * alpha // 255)
        self.img.paste(Image.new("RGB", (sz, sz), tuple(color[:3])),
                       (self.s(cx) - sz // 2, self.s(cy) - sz // 2), mask)

    def _soft(self, x0, y0, x1, y1, r, blur, color, alpha, ellipse=False) -> None:
        """Forme floue (ombre / lumière) calculée en basse résolution sur sa seule zone."""
        q = 4  # facteur de réduction pour la vitesse
        pad = blur * 2.2
        bx0, by0 = x0 - pad, y0 - pad
        w_px = max(1, int((x1 - x0 + 2 * pad) * self.ss / q))
        h_px = max(1, int((y1 - y0 + 2 * pad) * self.ss / q))
        mask = Image.new("L", (w_px, h_px), 0)
        md = ImageDraw.Draw(mask)
        k = self.ss / q
        box = (pad * k, pad * k, (x1 - x0 + pad) * k, (y1 - y0 + pad) * k)
        if ellipse:
            md.ellipse(box, fill=alpha)
        else:
            md.rounded_rectangle(box, radius=max(0.0, r * k), fill=alpha)
        mask = mask.filter(ImageFilter.GaussianBlur(max(0.5, blur * k / 2)))
        full = (self.s(x1 - x0 + 2 * pad), self.s(y1 - y0 + 2 * pad))
        mask = mask.resize(full, Image.BILINEAR)
        self.img.paste(Image.new("RGB", full, tuple(color[:3])), (self.s(bx0), self.s(by0)), mask)

    def shadow(self, x0, y0, x1, y1, r, blur=24, alpha=120, dy=12) -> None:
        self._soft(x0, y0 + dy, x1, y1 + dy, r, blur, (0, 0, 0), alpha)

    def glow(self, cx, cy, rx, ry, color, alpha) -> None:
        self._soft(cx - rx, cy - ry, cx + rx, cy + ry, 0, max(rx, ry) * 0.45, color, alpha, ellipse=True)

    def gradient_rrect(self, x0, y0, x1, y1, r, top: RGB, bottom: RGB) -> None:
        w_px, h_px = max(1, self.s(x1 - x0)), max(1, self.s(y1 - y0))
        lut = [_mix(top, bottom, i / 255) for i in range(256)]
        col = Image.new("RGB", (1, 256))
        col.putdata(lut)
        tile = col.resize((w_px, h_px), Image.BILINEAR)
        mask = Image.new("L", (w_px, h_px), 0)
        ImageDraw.Draw(mask).rounded_rectangle((0, 0, w_px - 1, h_px - 1),
                                               radius=self.s(min(r, (x1 - x0) / 2, (y1 - y0) / 2)), fill=255)
        self.img.paste(tile, (self.s(x0), self.s(y0)), mask)

    def encode(self) -> bytes:
        out = self.img.resize((self.w, self.h), Image.LANCZOS)
        buf = io.BytesIO()
        out.save(buf, format="PNG", compress_level=6)
        return buf.getvalue()


class ActionPreviewRenderer:
    """Rendu PIL des réponses visuelles. Toutes les méthodes sont synchrones
    et sans effet de bord (à appeler dans un thread)."""

    _font_cache: Dict[Tuple[str, int], object] = {}
    _font_lock = threading.Lock()
    _font_warning_done = False

    # ── Polices ──
    @classmethod
    def font(cls, weight: str, size: int):
        key = (weight, int(size))
        with cls._font_lock:
            cached = cls._font_cache.get(key)
            if cached is not None:
                return cached
            font = None
            for path in _PREVIEW_FONT_CANDIDATES.get(weight, _PREVIEW_FONT_CANDIDATES["regular"]):
                try:
                    font = ImageFont.truetype(path, int(size))
                    break
                except Exception:
                    continue
            if font is None:
                if not cls._font_warning_done:
                    cls._font_warning_done = True
                    log.warning(
                        "Aucune police TrueType trouvée pour les aperçus : police par défaut utilisée. "
                        "Dépose les fichiers Inter-*.ttf dans %s pour un meilleur rendu.",
                        _PREVIEW_FONT_DIR,
                    )
                try:
                    font = ImageFont.load_default(size=int(size))
                except TypeError:  # Pillow < 10.1
                    font = ImageFont.load_default()
            cls._font_cache[key] = font
            return font

    # ── Couleurs (compatibilité) ──
    @staticmethod
    def rgb(color: int) -> RGB:
        return _rgb(color)

    @staticmethod
    def mix(a: Tuple[int, ...], b: Tuple[int, ...], t: float) -> RGB:
        return _mix(a, b, t)

    @classmethod
    def readable_accent(cls, color: int) -> RGB:
        """Accent lisible (contraste ≥ 4,5:1) sur les cartes sombres."""
        return palette_for(color).accent_text

    # ── Texte ──
    @staticmethod
    def text_width(draw, text: str, font) -> float:
        return draw.textlength(text, font=font)

    @classmethod
    def wrap(cls, draw, text: str, font, max_width: float, max_lines: int) -> List[str]:
        words = text.split()
        lines: List[str] = []
        current = ""
        for word in words:
            candidate = f"{current} {word}".strip()
            if cls.text_width(draw, candidate, font) <= max_width or not current:
                current = candidate
            else:
                lines.append(current)
                current = word
        if current:
            lines.append(current)
        # mot isolé trop long pour la ligne : coupé avec une ellipse
        for i, ln in enumerate(lines):
            while ln and cls.text_width(draw, ln, font) > max_width and len(ln) > 1:
                ln = ln[:-2] + "…"
            lines[i] = ln
        if len(lines) > max_lines:
            lines = lines[:max_lines]
            last = lines[-1]
            while last and cls.text_width(draw, last + "…", font) > max_width:
                last = last[:-1].rstrip()
            lines[-1] = last + "…"
        return lines

    @classmethod
    def fit_font(cls, draw, text: str, weight: str, size: int, max_width: float, min_size: int):
        """Plus grande taille (≤ size) qui tient sur une ligne."""
        s = size
        while s > min_size:
            f = cls.font(weight, s)
            if cls.text_width(draw, text, f) <= max_width:
                return f
            s -= 2
        return cls.font(weight, min_size)

    # ── Glyphes vectoriels (dessinés en blanc sur un masque L) ──
    @classmethod
    def glyph_mask(cls, name: str, size: int) -> "Image.Image":
        """Masque L (255 = trait) d'un pictogramme, dessiné à 4x puis réduit."""
        ss = 4
        S = size * ss
        m = Image.new("L", (S, S), 0)
        d = ImageDraw.Draw(m)
        w = max(2, round(S * 0.085))  # épaisseur de trait standard
        u = S / 100.0                 # unité : 1 % du carré

        def P(x: float, y: float) -> Tuple[float, float]:
            return x * u, y * u

        def line(points, width=w):
            pts = [P(*p) for p in points]
            d.line(pts, fill=255, width=width, joint="curve")
            r = width / 2
            for x, y in (pts[0], pts[-1]):
                d.ellipse((x - r, y - r, x + r, y + r), fill=255)

        def rrect(x0, y0, x1, y1, r, fill=None, outline=True, width=w):
            if fill:
                d.rounded_rectangle((*P(x0, y0), *P(x1, y1)), radius=r * u, fill=255)
            elif outline:
                d.rounded_rectangle((*P(x0, y0), *P(x1, y1)), radius=r * u, outline=255, width=width)

        def circle(cx, cy, r, fill=False, width=w):
            box = (*P(cx - r, cy - r), *P(cx + r, cy + r))
            if fill:
                d.ellipse(box, fill=255)
            else:
                d.ellipse(box, outline=255, width=width)

        def arc(cx, cy, r, start, end, width=w):
            d.arc((*P(cx - r, cy - r), *P(cx + r, cy + r)), start, end, fill=255, width=width)

        def arrow_head(tip, direction, length=16, spread=14):
            tx, ty = tip
            ang = math.atan2(direction[1], direction[0])
            for sgn in (-1, 1):
                a = ang + math.pi + sgn * math.radians(40)
                line([(tx, ty), (tx + math.cos(a) * length, ty + math.sin(a) * length)])

        if name == "login":
            # porte (cadre à droite) + flèche qui entre
            line([(56, 18), (78, 18), (78, 82), (56, 82)])
            line([(16, 50), (60, 50)])
            arrow_head((60, 50), (1, 0), 18)
        elif name == "logout":
            line([(44, 18), (22, 18), (22, 82), (44, 82)])
            line([(40, 50), (86, 50)])
            arrow_head((86, 50), (1, 0), 18)
        elif name == "pause":
            rrect(24, 18, 42, 82, 6, fill=True)
            rrect(58, 18, 76, 82, 6, fill=True)
        elif name == "play":
            d.polygon([P(30, 16), P(30, 84), P(84, 50)], fill=255)
            # coins adoucis
            for cx, cy in ((30, 16), (30, 84), (84, 50)):
                circle(cx + (4 if cx == 30 else -6), cy + (5 if cy == 16 else (-5 if cy == 84 else 0)), 4, fill=True)
        elif name == "dots":
            for cy in (22, 50, 78):
                circle(50, cy, 10, fill=True)
        elif name == "palette":
            d.ellipse((*P(10, 14), *P(90, 86)), fill=255)
            # encoche du pouce + trous de couleur (découpés)
            d.ellipse((*P(56, 54), *P(78, 76)), fill=0)
            for cx, cy in ((32, 36), (50, 27), (68, 36), (30, 58)):
                d.ellipse((*P(cx - 7, cy - 7), *P(cx + 7, cy + 7)), fill=0)
        elif name == "users":
            circle(38, 34, 14, fill=True)
            d.pieslice((*P(12, 54), *P(64, 106)), 180, 360, fill=255)
            circle(70, 30, 11, fill=True)
            d.pieslice((*P(52, 46), *P(92, 86)), 180, 360, fill=255)
            d.rectangle((*P(0, 80), *P(100, 100)), fill=0)
            # séparation nette entre les deux silhouettes
            d.ellipse((*P(48, 16), *P(60, 46)), fill=0)
            circle(70, 30, 11, fill=True)
        elif name == "history":
            arc(52, 52, 34, 150, 420)
            arrow_head((22, 34), (-0.2, -1), 16)
            line([(52, 32), (52, 54), (66, 62)])
        elif name == "link":
            layer = Image.new("L", (S, S), 0)
            ld = ImageDraw.Draw(layer)
            ld.rounded_rectangle((*P(8, 36), *P(56, 64)), radius=14 * u, outline=255, width=w)
            ld.rounded_rectangle((*P(44, 36), *P(92, 64)), radius=14 * u, outline=255, width=w)
            layer = layer.rotate(-35, resample=Image.BICUBIC, center=(S / 2, S / 2))
            m.paste(255, (0, 0), layer)
        elif name == "unlink":
            layer = Image.new("L", (S, S), 0)
            ld = ImageDraw.Draw(layer)
            ld.rounded_rectangle((*P(4, 36), *P(46, 64)), radius=14 * u, outline=255, width=w)
            ld.rounded_rectangle((*P(54, 36), *P(96, 64)), radius=14 * u, outline=255, width=w)
            layer = layer.rotate(-35, resample=Image.BICUBIC, center=(S / 2, S / 2))
            m.paste(255, (0, 0), layer)
            for a, b in (((40, 14), (44, 26)), ((58, 74), (62, 86)), ((22, 70), (32, 64))):
                line([a, b], width=max(2, round(w * 0.8)))
        elif name == "bell":
            d.pieslice((*P(22, 14), *P(78, 70)), 180, 360, fill=255)
            d.rectangle((*P(22, 42), *P(78, 70)), fill=255)
            d.polygon([P(22, 66), P(78, 66), P(88, 76), P(12, 76)], fill=255)
            circle(50, 84, 9, fill=True)
            circle(50, 12, 5, fill=True)
        elif name == "flag":
            line([(24, 12), (24, 90)])
            d.polygon([P(24, 14), P(80, 14), P(68, 32), P(80, 50), P(24, 50)], fill=255)
        elif name == "gamepad":
            d.rounded_rectangle((*P(8, 28), *P(92, 76)), radius=24 * u, fill=255)
            # croix directionnelle + boutons (découpés)
            d.rectangle((*P(22, 48), *P(42, 56)), fill=0)
            d.rectangle((*P(28, 42), *P(36, 62)), fill=0)
            for cx, cy in ((66, 46), (76, 56)):
                d.ellipse((*P(cx - 5, cy - 5), *P(cx + 5, cy + 5)), fill=0)
        elif name in ("shield", "shield_check"):
            d.polygon([P(50, 8), P(86, 20), P(84, 52), P(50, 92), P(16, 52), P(14, 20)], fill=255)
            if name == "shield_check":
                d.line([P(32, 50), P(46, 64), P(70, 36)], fill=0, width=w, joint="curve")
            else:
                d.polygon([P(50, 22), P(72, 30), P(70, 52), P(50, 76)], fill=0)
        elif name == "book":
            d.rounded_rectangle((*P(10, 18), *P(48, 82)), radius=6 * u, fill=255)
            d.rounded_rectangle((*P(52, 18), *P(90, 82)), radius=6 * u, fill=255)
            for y in (34, 46, 58):
                d.line([P(18, y), P(40, y)], fill=0, width=max(2, round(w * 0.55)))
                d.line([P(60, y), P(82, y)], fill=0, width=max(2, round(w * 0.55)))
        elif name == "hourglass":
            line([(24, 12), (76, 12)])
            line([(24, 88), (76, 88)])
            d.polygon([P(30, 16), P(70, 16), P(54, 50), P(70, 84), P(30, 84), P(46, 50)], fill=255)
            d.polygon([P(38, 22), P(62, 22), P(50, 42)], fill=0)
        elif name == "chat":
            rrect(10, 14, 90, 70, 18)
            line([(28, 68), (24, 88), (46, 70)])
            for cx in (32, 50, 68):
                circle(cx, 42, 6, fill=True)
        elif name == "card":
            rrect(8, 20, 92, 80, 12)
            circle(28, 42, 9, fill=True)
            line([(44, 37), (76, 37)])
            line([(44, 50), (64, 50)])
            line([(22, 64), (78, 64)], width=max(2, round(w * 0.7)))
        elif name == "clock":
            circle(50, 50, 38)
            line([(50, 28), (50, 52), (66, 62)])
        elif name == "archive":
            rrect(10, 18, 90, 38, 6)
            rrect(17, 38, 83, 84, 6)
            line([(40, 56), (60, 56)])
        elif name == "cursor":
            d.polygon([P(26, 10), P(26, 80), P(43, 64), P(56, 90), P(68, 84), P(55, 59), P(78, 58)], fill=255)
        elif name == "lock":
            arc(50, 38, 20, 180, 360)
            line([(30, 38), (30, 46)])
            line([(70, 38), (70, 46)])
            d.rounded_rectangle((*P(18, 44), *P(82, 90)), radius=10 * u, fill=255)
            d.ellipse((*P(44, 56), *P(56, 68)), fill=0)
            d.rectangle((*P(47, 64), *P(53, 78)), fill=0)
        elif name == "refresh":
            # Arc dans le sens horaire + pointe pleine (lisible même à 20 px).
            arc(50, 52, 32, 70, 330)
            t = math.radians(330)
            ex, ey = 50 + 32 * math.cos(t), 52 + 32 * math.sin(t)
            tx, ty = -math.sin(t), math.cos(t)          # sens de rotation
            nx, ny = math.cos(t), math.sin(t)           # normale (vers l'extérieur)
            tip = (ex + tx * 16, ey + ty * 16)
            d.polygon([P(*tip), P(ex + nx * 14, ey + ny * 14), P(ex - nx * 14, ey - ny * 14)], fill=255)
        elif name == "list":
            for y in (24, 50, 76):
                circle(18, y, 7, fill=True)
                line([(34, y), (86, y)])
        elif name == "sliders":
            line([(14, 30), (86, 30)])
            line([(14, 70), (86, 70)])
            circle(36, 30, 12, fill=True)
            circle(64, 70, 12, fill=True)
        elif name == "eye":
            d.ellipse((*P(8, 26), *P(92, 74)), outline=255, width=w)
            circle(50, 50, 14, fill=True)
        elif name == "chart":
            for x0, y0 in ((12, 56), (42, 34), (72, 14)):
                d.rounded_rectangle((*P(x0, y0), *P(x0 + 18, 88)), radius=4 * u, fill=255)
        elif name == "user":
            circle(50, 32, 18, fill=True)
            d.pieslice((*P(16, 56), *P(84, 124)), 180, 360, fill=255)
        elif name == "key":
            circle(30, 50, 18)
            line([(48, 50), (90, 50)])
            line([(78, 50), (78, 66)])
            line([(64, 50), (64, 62)])
        elif name == "pencil":
            d.polygon([P(18, 82), P(24, 62), P(66, 20), P(80, 34), P(38, 76)], fill=255)
            d.line([P(58, 28), P(72, 42)], fill=0, width=max(2, round(w * 0.5)))
        elif name == "send":
            d.polygon([P(10, 46), P(90, 12), P(62, 90), P(48, 56)], fill=255)
            d.line([P(48, 56), P(90, 12)], fill=0, width=max(2, round(w * 0.45)))
        elif name == "x":
            line([(26, 26), (74, 74)])
            line([(74, 26), (26, 74)])
        elif name == "plus":
            line([(50, 22), (50, 78)])
            line([(22, 50), (78, 50)])
        elif name == "chevron_down":
            line([(26, 38), (50, 62), (74, 38)])
        elif name == "chevron_left":
            line([(62, 20), (34, 50), (62, 80)])
        elif name == "chevron_right":
            line([(38, 20), (66, 50), (38, 80)])
        elif name == "arrow_left":
            line([(82, 50), (22, 50)])
            arrow_head((20, 50), (-1, 0), 24)
        elif name == "arrow_right":
            line([(18, 50), (78, 50)])
            arrow_head((80, 50), (1, 0), 24)
        elif name == "undo":
            arc(58, 54, 24, -90, 90)
            line([(58, 30), (24, 30)])
            arrow_head((22, 30), (-1, 0), 18)
            line([(58, 78), (34, 78)])
        elif name == "bell_slash":
            d.pieslice((*P(22, 14), *P(78, 70)), 180, 360, fill=255)
            d.rectangle((*P(22, 42), *P(78, 70)), fill=255)
            d.polygon([P(22, 66), P(78, 66), P(88, 76), P(12, 76)], fill=255)
            circle(50, 84, 9, fill=True)
            circle(50, 12, 5, fill=True)
            d.line([P(10, 10), P(90, 90)], fill=0, width=round(w * 2.4))
            line([(12, 12), (88, 88)])
        elif name in ("check_circle", "x_circle", "minus_circle", "plus_circle",
                      "alert_circle", "info", "question", "deny"):
            circle(50, 50, 40)
            if name == "check_circle":
                line([(32, 52), (45, 65), (69, 38)])
            elif name == "x_circle":
                line([(36, 36), (64, 64)])
                line([(64, 36), (36, 64)])
            elif name == "minus_circle":
                line([(32, 50), (68, 50)])
            elif name == "plus_circle":
                line([(50, 32), (50, 68)])
                line([(32, 50), (68, 50)])
            elif name == "alert_circle":
                line([(50, 28), (50, 54)])
                circle(50, 70, 5.5, fill=True)
            elif name == "info":
                circle(50, 30, 5.5, fill=True)
                line([(50, 45), (50, 71)])
            elif name == "question":
                arc(50, 38, 13, 180, 380)
                x1 = 50 + 13 * math.cos(math.radians(20))
                y1 = 38 + 13 * math.sin(math.radians(20))
                line([(x1, y1), (50, 52), (50, 57)])
                circle(50, 71, 5.5, fill=True)
            else:  # deny
                line([(22, 22), (78, 78)])
        elif name == "clipboard":
            rrect(18, 16, 82, 92, 10)
            rrect(34, 8, 66, 26, 6, fill=True)
            for y in (46, 62, 78):
                line([(34, y), (66, y)], width=max(2, round(w * 0.8)))
        elif name == "crown":
            d.polygon([P(12, 74), P(10, 28), P(32, 50), P(50, 18), P(68, 50), P(90, 28), P(88, 74)], fill=255)
            rrect(12, 80, 88, 90, 4, fill=True)
        elif name == "fire":
            d.ellipse((*P(20, 40), *P(80, 94)), fill=255)
            d.polygon([P(21, 64), P(44, 6), P(58, 34), P(66, 22), P(79, 64)], fill=255)
            d.ellipse((*P(38, 62), *P(62, 88)), fill=0)
        elif name == "bolt":
            d.polygon([P(60, 6), P(18, 56), P(46, 56), P(38, 94), P(82, 40), P(54, 40)], fill=255)
        elif name == "gift":
            rrect(10, 38, 90, 56, 5, fill=True)
            rrect(17, 58, 83, 92, 6, fill=True)
            d.rectangle((*P(45, 36), *P(55, 94)), fill=0)
            d.rectangle((*P(10, 55), *P(90, 59)), fill=0)
            circle(38, 26, 10)
            circle(62, 26, 10)
        elif name == "globe":
            circle(50, 50, 40)
            d.ellipse((*P(32, 10), *P(68, 90)), outline=255, width=w)
            line([(12, 50), (88, 50)])
        elif name == "hashtag":
            line([(40, 12), (32, 88)])
            line([(68, 12), (60, 88)])
            line([(16, 35), (86, 35)])
            line([(14, 65), (84, 65)])
        elif name in ("image", "image_broken"):
            rrect(8, 14, 92, 86, 14)
            circle(34, 38, 8, fill=True)
            d.polygon([P(16, 80), P(40, 52), P(56, 68), P(68, 56), P(86, 80)], fill=255)
            if name == "image_broken":
                d.line([P(60, 4), P(46, 36), P(62, 58), P(46, 96)], fill=0, width=round(w * 1.4), joint="curve")
        elif name == "bulb":
            circle(50, 38, 28, fill=True)
            d.polygon([P(32, 56), P(68, 56), P(62, 72), P(38, 72)], fill=255)
            rrect(38, 76, 62, 84, 3, fill=True)
            rrect(42, 87, 58, 94, 3, fill=True)
        elif name == "unlock":
            arc(36, 30, 18, 180, 360)
            line([(18, 30), (18, 46)])
            d.rounded_rectangle((*P(28, 44), *P(88, 90)), radius=10 * u, fill=255)
            d.ellipse((*P(52, 56), *P(64, 68)), fill=0)
            d.rectangle((*P(55, 64), *P(61, 78)), fill=0)
        elif name == "search":
            circle(42, 42, 26)
            line([(62, 62), (84, 84)], width=round(w * 1.25))
        elif name == "phone":
            rrect(26, 8, 74, 92, 14)
            line([(42, 78), (58, 78)])
        elif name == "pin":
            circle(50, 38, 28, fill=True)
            d.polygon([P(26, 52), P(74, 52), P(50, 94)], fill=255)
            d.ellipse((*P(40, 28), *P(60, 48)), fill=0)
        elif name == "roblox":
            ang = math.radians(16)
            pts = []
            for sx, sy in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
                x, y = sx * 37, sy * 37
                pts.append(P(50 + x * math.cos(ang) - y * math.sin(ang), 50 + x * math.sin(ang) + y * math.cos(ang)))
            d.polygon(pts, fill=255)
            hole = []
            for sx, sy in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
                x, y = sx * 10, sy * 10
                hole.append(P(50 + x * math.cos(ang) - y * math.sin(ang), 50 + x * math.sin(ang) + y * math.cos(ang)))
            d.polygon(hole, fill=0)
        elif name == "robot":
            rrect(16, 30, 84, 84, 16, fill=True)
            d.ellipse((*P(30, 46), *P(44, 60)), fill=0)
            d.ellipse((*P(56, 46), *P(70, 60)), fill=0)
            d.rectangle((*P(38, 70), *P(62, 74)), fill=0)
            line([(50, 30), (50, 16)])
            circle(50, 12, 6, fill=True)
        elif name == "screen":
            rrect(8, 14, 92, 70, 9)
            line([(50, 72), (50, 86)])
            line([(32, 86), (68, 86)])
        elif name == "database":
            d.ellipse((*P(16, 8), *P(84, 32)), outline=255, width=w)
            line([(16, 20), (16, 80)])
            line([(84, 20), (84, 80)])
            d.arc((*P(16, 38), *P(84, 62)), 0, 180, fill=255, width=w)
            d.arc((*P(16, 68), *P(84, 92)), 0, 180, fill=255, width=w)
        elif name == "gear":
            for k in range(8):
                a = math.radians(k * 45 + 22.5)
                line([(50 + 26 * math.cos(a), 50 + 26 * math.sin(a)),
                      (50 + 38 * math.cos(a), 50 + 38 * math.sin(a))], width=round(w * 1.55))
            circle(50, 50, 30, fill=True)
            d.ellipse((*P(38, 38), *P(62, 62)), fill=0)
        elif name == "sparkles":
            def star4(cx, cy, r, k=0.26):
                d.polygon([P(cx, cy - r), P(cx + r * k, cy - r * k), P(cx + r, cy), P(cx + r * k, cy + r * k),
                           P(cx, cy + r), P(cx - r * k, cy + r * k), P(cx - r, cy), P(cx - r * k, cy - r * k)], fill=255)
            star4(42, 56, 38)
            star4(78, 20, 16)
        elif name == "gauge":
            arc(50, 62, 38, 180, 360)
            line([(50, 62), (70, 38)])
            circle(50, 62, 8, fill=True)
            for a in (200, 240, 300, 340):
                r0, r1 = 26, 32
                line([(50 + r0 * math.cos(math.radians(a)), 62 + r0 * math.sin(math.radians(a))),
                      (50 + r1 * math.cos(math.radians(a)), 62 + r1 * math.sin(math.radians(a)))],
                     width=max(2, round(w * 0.6)))
        elif name == "star":
            pts = []
            for k in range(10):
                r = 44 if k % 2 == 0 else 19
                a = math.radians(-90 + k * 36)
                pts.append(P(50 + r * math.cos(a), 53 + r * math.sin(a)))
            d.polygon(pts, fill=255)
        elif name == "ticket":
            rrect(6, 24, 94, 76, 9, fill=True)
            d.ellipse((*P(-4, 40), *P(16, 60)), fill=0)
            d.ellipse((*P(84, 40), *P(104, 60)), fill=0)
            for y in (30, 44, 58):
                d.rectangle((*P(62, y), *P(66, y + 8)), fill=0)
        elif name == "timer":
            circle(50, 56, 34)
            line([(50, 56), (50, 38)])
            line([(38, 8), (62, 8)])
            line([(50, 10), (50, 22)])
            line([(80, 24), (86, 18)])
        elif name == "trash":
            line([(14, 24), (86, 24)])
            line([(38, 22), (40, 12), (60, 12), (62, 22)])
            d.polygon([P(22, 30), P(78, 30), P(72, 90), P(28, 90)], outline=255, width=w)
            line([(42, 44), (42, 76)], width=max(2, round(w * 0.8)))
            line([(58, 44), (58, 76)], width=max(2, round(w * 0.8)))
        elif name == "trophy":
            d.pieslice((*P(26, 4), *P(74, 64)), 0, 180, fill=255)
            d.rectangle((*P(26, 10), *P(74, 36)), fill=255)
            arc(24, 30, 13, 90, 270)
            arc(76, 30, 13, -90, 90)
            d.rectangle((*P(45, 60), *P(55, 78)), fill=255)
            rrect(28, 78, 72, 90, 4, fill=True)
        elif name == "warning":
            d.polygon([P(50, 8), P(94, 86), P(6, 86)], fill=255)
            d.line([P(50, 36), P(50, 60)], fill=0, width=w)
            d.ellipse((*P(45, 67), *P(55, 77)), fill=0)
        elif name == "wrench":
            line([(24, 80), (58, 46)], width=round(w * 1.7))
            circle(66, 36, 22, fill=True)
            d.polygon([P(66, 34), P(80, 10), P(96, 26), P(72, 42)], fill=0)
            circle(24, 80, 6)
        elif name == "megaphone":
            d.polygon([P(12, 38), P(34, 38), P(78, 14), P(78, 86), P(34, 62), P(12, 62)], fill=255)
            line([(36, 62), (44, 86)])
            arc(78, 50, 14, -60, 60)
        elif name == "bug":
            d.ellipse((*P(30, 32), *P(70, 92)), fill=255)
            circle(50, 26, 12, fill=True)
            d.line([P(50, 40), P(50, 90)], fill=0, width=max(2, round(w * 0.5)))
            for y, dx in ((50, 22), (66, 24), (82, 20)):
                line([(32, y), (32 - dx, y - 6)], width=max(2, round(w * 0.75)))
                line([(68, y), (68 + dx, y - 6)], width=max(2, round(w * 0.75)))
        elif name == "calendar":
            rrect(10, 18, 90, 90, 12)
            line([(10, 40), (90, 40)])
            line([(32, 8), (32, 26)])
            line([(68, 8), (68, 26)])
            for cx in (32, 50, 68):
                for cy in (56, 74):
                    circle(cx, cy, 4.5, fill=True)
        elif name == "medal":
            d.polygon([P(28, 6), P(46, 6), P(56, 40), P(40, 40)], fill=255)
            d.polygon([P(72, 6), P(54, 6), P(44, 40), P(60, 40)], fill=255)
            circle(50, 64, 28, fill=True)
            d.ellipse((*P(38, 52), *P(62, 76)), fill=0)
            circle(50, 64, 7, fill=True)
        elif name == "tag":
            d.polygon([P(10, 14), P(52, 14), P(90, 52), P(52, 90), P(10, 52)], fill=255)
            d.ellipse((*P(24, 28), *P(38, 42)), fill=0)
        elif name == "server":
            for y0 in (12, 40, 68):
                rrect(12, y0, 88, y0 + 22, 6)
                circle(28, y0 + 11, 4, fill=True)
        else:  # "check" et repli
            line([(20, 52), (42, 74), (82, 28)])

        return m.resize((size, size), Image.LANCZOS)

    # ── Image principale : texte à gauche, maquette du résultat à droite ──
    @classmethod
    def render(cls, spec: ActionPreviewSpec) -> bytes:
        W, H = PREVIEW_WIDTH, PREVIEW_HEIGHT
        P = palette_for(spec.color)
        c = _Canvas(W, H, P.bg)

        # Une seule lumière d'ambiance, derrière la maquette.
        c.glow(890, 300, 330, 260, P.accent, 64)
        c.glow(120, 0, 360, 200, (255, 255, 255), 9)

        # Scène (maquette) dans un panneau légèrement plus clair.
        sx0, sy0, sx1, sy1 = 608, 40, 1160, 560
        c.rrect(sx0, sy0, sx1, sy1, 32, fill=(*P.stage, 232))
        c.rrect(sx0, sy0, sx1, sy1, 32, outline=(255, 255, 255, 16), width=1)
        box = (sx0 + 40, sy0 + 40, sx1 - 40, sy1 - 40)
        if spec.progress is not None:
            _scene_gauge(c, P, spec, *box)
        else:
            _SCENES.get(spec.scene or spec.key, _scene_generic)(c, P, spec, *box)

        # Colonne de texte (grille de 8 px), centrée verticalement.
        # Discord affiche l'image à ~450 px de large : les tailles sont
        # choisies pour rester lisibles une fois réduites (~÷2,5).
        x, col_w = 64, 496
        tile = 72
        title_size = 56
        lines = c.wrap(spec.title, "bold", title_size, col_w, 2)
        while title_size > 40 and len(lines) > 1 and c.tw(spec.title, "bold", title_size) > col_w * 1.5:
            title_size -= 4
            lines = c.wrap(spec.title, "bold", title_size, col_w, 2)
        sub_lines = c.wrap(spec.subtitle, "regular", 27, col_w, 3)
        chips = [ch if len(ch) <= 30 else ch[:29] + "…" for ch in spec.chips[:3]]
        block_h = tile + 40 + len(lines) * title_size * 1.12 + 16 + len(sub_lines) * 38 + (40 + 44 if chips else 0)
        y = max(40.0, 40 + (480 - block_h) / 2)

        c.shadow(x, y, x + tile, y + tile, 20, blur=18, alpha=110, dy=8)
        c.gradient_rrect(x, y, x + tile, y + tile, 20, _mix(P.accent, (255, 255, 255), 0.18), _mix(P.accent, (0, 0, 0), 0.18))
        c.rrect(x, y, x + tile, y + tile, 20, outline=(255, 255, 255, 40), width=1)
        c.glyph(spec.glyph, x + tile / 2, y + tile / 2, 38, P.on_accent)
        c.tracked(x + tile + 20, y + tile / 2, spec.kicker.upper(), "semibold", 17, P.accent_text, tracking=1.8)
        y += tile + 40
        for ln in lines:
            c.text(x, y, ln, "bold", title_size, P.text, anchor="lt")
            y += title_size * 1.12
        y += 16
        for ln in sub_lines:
            c.text(x, y, ln, "regular", 27, P.text2, anchor="lt")
            y += 38

        # Pastilles d'information.
        if chips:
            cx, cy = x, y + 40
            for label in chips:
                cw = c.tw(label, "semibold", 19) + 50
                if cx + cw > x + col_w + 8:
                    break
                c.rrect(cx, cy, cx + cw, cy + 44, 22, fill=P.surface)
                c.rrect(cx, cy, cx + cw, cy + 44, 22, outline=(255, 255, 255, 14), width=1)
                c.ellipse(cx + 21, cy + 22, 5, fill=P.accent_text)
                c.text(cx + 34, cy + 22, label, "semibold", 19, P.text2, anchor="lm")
                cx += cw + 10
        c.text(x, 552, PREVIEW_BRAND, "regular", 15, P.text3, anchor="ls")
        return c.encode()

    # ── Carte d'étape (galerie façon « images dans la réponse ») ──
    @classmethod
    def render_step(cls, spec: ActionPreviewSpec, index: int) -> bytes:
        N = STEP_CARD_SIZE
        P = palette_for(spec.color)
        c = _Canvas(N, N, P.bg)
        total = max(1, len(spec.steps))
        label = spec.steps[index] if index < len(spec.steps) else ""
        glyph = spec.step_glyphs[index] if index < len(spec.step_glyphs) else spec.glyph

        c.glow(N / 2, N * 0.42, 250, 210, P.accent, 70)
        # anneaux concentriques très discrets autour de la tuile
        for i, r in enumerate((150, 205, 260)):
            c.ellipse(N / 2, N * 0.40, r, outline=(*P.accent, 26 - i * 7), width=1.5)

        # en-tête (décor, hors zone de sécurité : peut être recadré)
        head = f"ÉTAPE {index + 1} SUR {total}"
        c.tracked(N / 2 - c.tracked_width(head, "semibold", 18, 2.0) / 2, 76, head, "semibold", 18, P.accent_text, tracking=2.0)

        # tuile + numéro (dans la zone de sécurité)
        t = 176
        tx0, ty0 = N / 2 - t / 2, N * 0.40 - t / 2
        c.shadow(tx0, ty0, tx0 + t, ty0 + t, 48, blur=30, alpha=130, dy=16)
        c.gradient_rrect(tx0, ty0, tx0 + t, ty0 + t, 48, _mix(P.accent, (255, 255, 255), 0.18), _mix(P.accent, (0, 0, 0), 0.20))
        c.rrect(tx0, ty0, tx0 + t, ty0 + t, 48, outline=(255, 255, 255, 46), width=1.5)
        c.glyph(glyph, N / 2, N * 0.40, 92, P.on_accent)
        bx, by = tx0 + t - 6, ty0 + 6
        c.ellipse(bx, by, 32, fill=P.bg)
        c.ellipse(bx, by, 26, fill=P.text)
        c.text(bx, by + 1, str(index + 1), "bold", 28, P.bg, anchor="mm")

        # légende (2 lignes max, centrée, dans la zone de sécurité)
        lines = c.wrap(label, "bold", 44, N * (STEP_SAFE_ZONE[2] - STEP_SAFE_ZONE[0]), 2)
        y = N * 0.40 + t / 2 + 36
        for ln in lines:
            c.text(N / 2, y, ln, "bold", 44, P.text, anchor="mt")
            y += 54

        # indicateur de progression (décor)
        dots_w = (total - 1) * 22 + 34
        dx = N / 2 - dots_w / 2
        for i in range(total):
            if i == index:
                c.rrect(dx, 648, dx + 34, 660, 6, fill=P.accent_text)
                dx += 34 + 12
            else:
                c.ellipse(dx + 6, 654, 6, fill=P.surface3)
                dx += 22
        return c.encode()


# ═════════════════════════════════════════════════════════════════════════
#  Maquettes (« à quoi ressemblera le résultat »)
# ═════════════════════════════════════════════════════════════════════════

def _pill(c: _Canvas, P: PreviewPalette, x, y, text, color: RGB, *, glyph: Optional[str] = None,
          size: float = 18, h: float = 38, right: bool = False, solid: bool = False) -> float:
    """Pastille d'état. x = bord gauche (ou droit si right=True). Renvoie la largeur."""
    fg = ensure_contrast(color, P.surface2, 4.5) if not solid else P.on_accent
    lead = h * 0.5 + size * 0.95 if glyph else h * 0.42 + 10
    w = c.tw(text, "semibold", size) + lead + 16
    if right:
        x -= w
    fill = color if solid else _mix(P.surface2, color, 0.20)
    c.rrect(x, y, x + w, y + h, h / 2, fill=fill)
    if glyph:
        c.glyph(glyph, x + h * 0.5 + 1, y + h / 2, size * 0.95, fg)
    else:
        c.ellipse(x + h * 0.42, y + h / 2, 4, fill=fg)
    c.text(x + lead, y + h / 2, text, "semibold", size, fg, anchor="lm")
    return w


def _avatar(c: _Canvas, P: PreviewPalette, cx, cy, r, color: RGB, *, square: bool = False) -> None:
    light, dark = _mix(color, (255, 255, 255), 0.22), _mix(color, (0, 0, 0), 0.22)
    rad = r * (0.42 if square else 1.0)
    c.gradient_rrect(cx - r, cy - r, cx + r, cy + r, rad, light, dark)
    on = _NEAR_WHITE if contrast_ratio(_NEAR_WHITE, color) >= 2.5 else _NEAR_BLACK
    c.glyph("user", cx, cy + r * 0.08, r * 1.15, on)


def _skeleton(c: _Canvas, P: PreviewPalette, x, y, w, h=10) -> None:
    c.rrect(x, y, x + w, y + h, h / 2, fill=P.surface3)


def _card(c: _Canvas, P: PreviewPalette, x0, y0, x1, y1, r=20, shadow=True) -> None:
    if shadow:
        c.shadow(x0, y0, x1, y1, r, blur=26, alpha=120, dy=12)
    c.rrect(x0, y0, x1, y1, r, fill=P.surface)
    c.rrect(x0, y0, x1, y1, r, outline=(255, 255, 255, 14), width=1)


FICHE_H = 196


def _fiche(c: _Canvas, P: PreviewPalette, x0, y0, x1, *, accent: RGB, status: str, status_color: RGB,
           timer: str, timer_color: RGB, timer_glyph: str = "clock", note: Optional[Tuple[str, RGB, Optional[str]]] = None,
           title: str = "Ta fiche", strike: bool = False) -> float:
    """Mini fiche de connexion (comme dans le salon) : avatar, état, chrono."""
    y1 = y0 + FICHE_H
    _card(c, P, x0, y0, x1, y1)
    c.rrect(x0 + 14, y0 + 18, x0 + 18, y1 - 18, 2, fill=accent)            # barre d'accent du cadre
    _avatar(c, P, x0 + 62, y0 + 54, 26, accent)
    c.text(x0 + 102, y0 + 32, title, "bold", 22, P.text, anchor="lt")
    _skeleton(c, P, x0 + 102, y0 + 64, 112)
    _pill(c, P, x1 - 20, y0 + 36, status, status_color, right=True)
    c.line([(x0 + 34, y0 + 102), (x1 - 22, y0 + 102)], fill=(255, 255, 255, 16), width=1)
    c.tracked(x0 + 34, y0 + 124, "TEMPS DE SESSION", "semibold", 12, P.text3, tracking=1.4)
    c.glyph(timer_glyph, x0 + 48, y0 + 162, 26, timer_color)
    c.text(x0 + 72, y0 + 162, timer, "bold", 36, timer_color, anchor="lm")
    if strike:
        tw = c.tw(timer, "bold", 36)
        c.line([(x0 + 70, y0 + 163), (x0 + 74 + tw, y0 + 163)], fill=(*timer_color, 220), width=3)
    if note:
        _pill(c, P, x1 - 20, y0 + 146, note[0], note[1], glyph=note[2], right=True, size=14, h=30)
    return y1


def _chat_input(c: _Canvas, P: PreviewPalette, x0, y0, x1, command: str) -> float:
    h = 56
    c.rrect(x0, y0, x1, y0 + h, 16, fill=P.surface2)
    c.ellipse(x0 + 30, y0 + h / 2, 13, fill=P.surface3)
    c.glyph("plus", x0 + 30, y0 + h / 2, 14, P.text2)
    c.text(x0 + 56, y0 + h / 2, command, "semibold", 22, P.text, anchor="lm")
    cw = c.tw(command, "semibold", 22)
    c.rrect(x0 + 60 + cw, y0 + 16, x0 + 63 + cw, y0 + h - 16, 1.5, fill=P.accent_text)   # curseur
    c.ellipse(x1 - 30, y0 + h / 2, 16, fill=P.accent)
    c.glyph("send", x1 - 30, y0 + h / 2, 16, P.on_accent)
    return y0 + h


def _connector(c: _Canvas, P: PreviewPalette, cx, y0) -> float:
    c.glyph("chevron_down", cx, y0 + 14, 22, P.text3)
    return y0 + 28


def _pills_row(c: _Canvas, P: PreviewPalette, x0, y0, x1, items) -> float:
    widths = [c.tw(t, "semibold", 17) + ((19 + 17 * 0.95) if g else (38 * 0.42 + 10)) + 16 for t, _col, g in items]
    total = sum(widths) + 8 * (len(items) - 1)
    x = x0 + max(0.0, (x1 - x0 - total) / 2)
    for (t, col, g), w in zip(items, widths):
        if x + w > x1:
            break
        _pill(c, P, x, y0, t, col, glyph=g, size=17, h=38)
        x += w + 8
    return y0 + 38


def _progress(c: _Canvas, P: PreviewPalette, x0, y0, x1, label: str, right: str, frac: float, color: RGB) -> float:
    c.text(x0, y0, label, "semibold", 15, P.text2, anchor="lt")
    c.text(x1, y0, right, "semibold", 15, ensure_contrast(color, P.stage), anchor="rt")
    c.rrect(x0, y0 + 30, x1, y0 + 40, 5, fill=P.surface2)
    frac = max(0.0, min(1.0, frac))
    if frac > 0:
        c.rrect(x0, y0 + 30, x0 + max(10, (x1 - x0) * frac), y0 + 40, 5, fill=color)
    return y0 + 40


def _stack(c, P, x0, y0, x1, y1, parts, gap=16) -> None:
    """Empile des éléments (hauteur, fonction(y)) centrés verticalement."""
    total = sum(h for h, _f in parts) + gap * (len(parts) - 1)
    y = y0 + max(0.0, (y1 - y0 - total) / 2)
    for h, fn in parts:
        fn(y)
        y += h + gap


def _scene_connect(c, P, spec, x0, y0, x1, y1):
    _stack(c, P, x0, y0, x1, y1, [
        (56, lambda y: _chat_input(c, P, x0, y, x1, "?tc")),
        (28, lambda y: _connector(c, P, (x0 + x1) / 2, y)),
        (FICHE_H, lambda y: _fiche(c, P, x0, y, x1, accent=P.accent, status="En ligne", status_color=GREEN,
                                   timer="00:00:12", timer_color=P.text, timer_glyph="play")),
        (38, lambda y: _pills_row(c, P, x0, y, x1, [("Chrono lancé", GREEN, "clock")])),
    ], gap=12)


def _scene_disconnect(c, P, spec, x0, y0, x1, y1):
    _stack(c, P, x0, y0, x1, y1, [
        (56, lambda y: _chat_input(c, P, x0, y, x1, "?td")),
        (28, lambda y: _connector(c, P, (x0 + x1) / 2, y)),
        (FICHE_H, lambda y: _fiche(c, P, x0, y, x1, accent=P.accent, status="Terminée", status_color=RED,
                                   timer="1 h 42 min", timer_color=P.text2, timer_glyph="lock")),
        (38, lambda y: _pills_row(c, P, x0, y, x1, [("Archivée dans l'historique", P.accent, "archive")])),
    ], gap=12)


def _scene_pause(c, P, spec, x0, y0, x1, y1):
    _stack(c, P, x0, y0, x1, y1, [
        (FICHE_H, lambda y: _fiche(c, P, x0, y, x1, accent=P.accent, status="En pause", status_color=YELLOW,
                                   timer="00:47:12", timer_color=P.text3, timer_glyph="pause",
                                   note=("Gelé", YELLOW, None))),
        (40, lambda y: _progress(c, P, x0 + 8, y, x1 - 8, "Pause en cours", f"12 / {max(1, MAX_PAUSE_DURATION_SECONDS // 60)} min", 0.4, YELLOW)),
        (38, lambda y: _pills_row(c, P, x0, y, x1, [("Chrono gelé", YELLOW, "pause"), ("Reprise auto", P.text2, "clock")])),
    ], gap=24)


def _scene_resume(c, P, spec, x0, y0, x1, y1):
    _stack(c, P, x0, y0, x1, y1, [
        (FICHE_H, lambda y: _fiche(c, P, x0, y, x1, accent=P.accent, status="En ligne", status_color=GREEN,
                                   timer="00:47:13", timer_color=P.text, timer_glyph="play",
                                   note=("Repris", GREEN, None))),
        (40, lambda y: _progress(c, P, x0 + 8, y, x1 - 8, "Temps de pause retiré", "12 min", 1.0, GREEN)),
        (38, lambda y: _pills_row(c, P, x0, y, x1, [("Pause terminée", GREEN, "check")])),
    ], gap=24)


def _button_rows(c, P, x0, y0, x1, rows, highlight: str = "") -> float:
    h, gap = 44, 10
    for r, glyphs in enumerate(rows):
        n = len(glyphs)
        bw = (x1 - x0 - gap * 3) / 4
        x = x0 + (x1 - x0 - (bw * n + gap * (n - 1))) / 2
        y = y0 + r * (h + gap)
        for g in glyphs:
            on = g == highlight
            c.rrect(x, y, x + bw, y + h, 12, fill=P.accent if on else P.surface3)
            c.glyph(g, x + bw / 2, y + h / 2, 20, P.on_accent if on else P.text2)
            x += bw + gap
    return y0 + len(rows) * (h + gap) - gap


def _scene_menu(c, P, spec, x0, y0, x1, y1):
    rows = (("flag", "pause", "palette", "x"), ("users", "history", "link", "bell"), ("gamepad", "book", "shield"))
    _stack(c, P, x0, y0, x1, y1, [
        (FICHE_H, lambda y: _fiche(c, P, x0, y, x1, accent=P.accent, status="En ligne", status_color=GREEN,
                                   timer="01:05:40", timer_color=P.text, timer_glyph="play")),
        (152, lambda y: _button_rows(c, P, x0 + 8, y, x1 - 8, rows, highlight="pause")),
    ], gap=20)


def _toggle(c, P, x1, cy, on: bool) -> None:
    w, h = 44, 24
    c.rrect(x1 - w, cy - h / 2, x1, cy + h / 2, h / 2, fill=GREEN if on else P.surface3)
    kx = x1 - h / 2 if on else x1 - w + h / 2
    c.ellipse(kx, cy, h / 2 - 3, fill=_NEAR_WHITE)


def _scene_customize(c, P, spec, x0, y0, x1, y1):
    swatches = [_rgb(v) for v in (0x9B59B6, 0x5865F2, 0x3498DB, 0x1ABC9C, 0x2ECC71, 0xF1C40F, 0xE67E22, 0xE74C3C)]

    def sw(y):
        n = len(swatches)
        step = (x1 - x0 - 16) / n
        for i, col in enumerate(swatches):
            cx = x0 + 8 + step * (i + 0.5)
            if i == 0:
                c.ellipse(cx, y + 22, 21, outline=_NEAR_WHITE, width=2.5)
            c.ellipse(cx, y + 22, 15, fill=col)

    def toggles(y):
        for i, (label, on) in enumerate((("Afficher les badges", True), ("Mode compact", False))):
            yy = y + i * 44
            c.rrect(x0, yy, x1, yy + 36, 12, fill=P.surface)
            c.text(x0 + 16, yy + 18, label, "medium", 16, P.text2, anchor="lm")
            _toggle(c, P, x1 - 14, yy + 18, on)

    _stack(c, P, x0, y0, x1, y1, [
        (FICHE_H, lambda y: _fiche(c, P, x0, y, x1, accent=swatches[0], status="En ligne", status_color=GREEN,
                                   timer="00:32:08", timer_color=P.text, timer_glyph="play")),
        (44, sw),
        (80, toggles),
    ], gap=18)


def _list_header(c, P, x0, y, x1, title: str, count: str, dot: Optional[RGB] = None) -> None:
    c.text(x0 + 4, y + 16, title, "bold", 20, P.text, anchor="lm")
    if dot:
        c.ellipse(x0 + 12 + c.tw(title, "bold", 20), y + 17, 5, fill=dot)
    if count:
        _pill(c, P, x1 - 4, y, count, P.accent, right=True, size=14, h=30)


def _list_rows(c, P, x0, y0, x1, rows, *, square=False) -> None:
    for i, (color, name_w, right, right_col, badge) in enumerate(rows):
        y = y0 + i * 66
        c.rrect(x0, y, x1, y + 56, 16, fill=P.surface)
        _avatar(c, P, x0 + 32, y + 28, 18, color, square=square)
        _skeleton(c, P, x0 + 62, y + 18, name_w, 10)
        _skeleton(c, P, x0 + 62, y + 34, name_w * 0.55, 8)
        if badge:
            _pill(c, P, x1 - 12, y + 12, badge[0], badge[1], glyph=badge[2], right=True, size=14, h=32)
        else:
            c.text(x1 - 16, y + 28, right, "bold", 18, right_col, anchor="rm")


def _scene_connected_list(c, P, spec, x0, y0, x1, y1):
    rows = [
        (_rgb(0x5865F2), 120, "2 h 14", P.text, None),
        (_rgb(0x2ECC71), 96, "1 h 05", P.text, None),
        (_rgb(0xE67E22), 134, "", P.text, ("En pause", YELLOW, "pause")),
        (_rgb(0xE91E63), 88, "18 min", P.text, None),
    ]
    _stack(c, P, x0, y0, x1, y1, [
        (32, lambda y: _list_header(c, P, x0, y, x1, "Sessions en cours", "4 actives")),
        (4 * 66 - 10, lambda y: _list_rows(c, P, x0, y, x1, rows)),
    ], gap=16)


def _scene_history(c, P, spec, x0, y0, x1, y1):
    data = (("Hier", 0.82, "2 h 30"), ("Lun.", 0.55, "1 h 40"), ("Dim.", 1.0, "3 h 02"), ("Sam.", 0.30, "55 min"))

    def rows(y0_):
        for i, (day, frac, dur) in enumerate(data):
            y = y0_ + i * 66
            c.rrect(x0, y, x1, y + 56, 16, fill=P.surface)
            c.text(x0 + 18, y + 28, day, "semibold", 16, P.text2, anchor="lm")
            bx0, bx1 = x0 + 84, x1 - 96
            c.rrect(bx0, y + 23, bx1, y + 33, 5, fill=P.surface3)
            c.rrect(bx0, y + 23, bx0 + (bx1 - bx0) * frac, y + 33, 5, fill=P.accent)
            c.text(x1 - 16, y + 28, dur, "bold", 17, P.text, anchor="rm")

    _stack(c, P, x0, y0, x1, y1, [
        (32, lambda y: _list_header(c, P, x0, y, x1, "Mes sessions", "Total 8 h 07")),
        (4 * 66 - 10, rows),
    ], gap=16)


def _link_cards(c, P, x0, y0, x1, linked: bool) -> float:
    h = 168
    gap = 76
    cw = (x1 - x0 - gap) / 2
    for i, (label, color, square) in enumerate((("Discord", BLURPLE, False), ("Roblox", _rgb(0xE03E3E), True))):
        cx0 = x0 + i * (cw + gap)
        _card(c, P, cx0, y0, cx0 + cw, y0 + h)
        _avatar(c, P, cx0 + cw / 2, y0 + 58, 30, color if (linked or i == 0) else P.surface3, square=square)
        c.text(cx0 + cw / 2, y0 + 108, label, "bold", 18, P.text if (linked or i == 0) else P.text3, anchor="mt")
        _skeleton(c, P, cx0 + cw / 2 - 40, y0 + 138, 80, 8)
    mx, my = (x0 + x1) / 2, y0 + h / 2
    if linked:
        c.line([(x0 + cw, my), (x1 - cw, my)], fill=(*P.accent_text, 200), width=3)
        c.ellipse(mx, my, 24, fill=P.accent)
        c.glyph("link", mx, my, 26, P.on_accent)
    else:
        c.line([(x0 + cw, my), (mx - 16, my)], fill=(*P.text3, 160), width=3)
        c.line([(mx + 16, my), (x1 - cw, my)], fill=(*P.text3, 160), width=3)
        c.ellipse(mx, my, 24, fill=P.surface2)
        c.glyph("unlink", mx, my, 28, P.accent_text)
    return y0 + h


def _scene_roblox(c, P, spec, x0, y0, x1, y1):
    def code(y):
        c.rrect(x0 + 40, y, x1 - 40, y + 52, 14, fill=P.surface2)
        c.text(x0 + 60, y + 26, "Code", "medium", 16, P.text3, anchor="lm")
        c.text(x1 - 60, y + 26, "VLM-7K2Q", "bold", 22, P.text, anchor="rm")
        c.glyph("key", x0 + 118, y + 26, 20, P.accent_text)

    _stack(c, P, x0, y0, x1, y1, [
        (168, lambda y: _link_cards(c, P, x0, y, x1, True)),
        (52, code),
        (38, lambda y: _pills_row(c, P, x0, y, x1, [("Compte vérifié", GREEN, "shield_check")])),
    ], gap=20)


def _scene_roblox_unlink(c, P, spec, x0, y0, x1, y1):
    _stack(c, P, x0, y0, x1, y1, [
        (168, lambda y: _link_cards(c, P, x0, y, x1, False)),
        (38, lambda y: _pills_row(c, P, x0, y, x1, [("Retiré de la fiche", P.accent, "unlink"),
                                                       ("Réversible", P.text2, "refresh")])),
    ], gap=28)


def _scene_reminders(c, P, spec, x0, y0, x1, y1):
    opts = ("15 min", "30 min", "1 h", "2 h")

    def seg(y):
        c.rrect(x0, y, x1, y + 48, 16, fill=P.surface)
        w = (x1 - x0 - 8) / len(opts)
        for i, o in enumerate(opts):
            sx = x0 + 4 + i * w
            if i == 2:
                c.rrect(sx, y + 4, sx + w, y + 44, 12, fill=P.accent)
            c.text(sx + w / 2, y + 24, o, "semibold", 16, P.on_accent if i == 2 else P.text2, anchor="mm")

    def dm(y):
        _card(c, P, x0, y, x1, y + 132)
        _avatar(c, P, x0 + 44, y + 44, 22, BLURPLE)
        c.text(x0 + 78, y + 30, "Valmoria", "bold", 18, P.text, anchor="lm")
        _pill(c, P, x0 + 86 + c.tw("Valmoria", "bold", 18), y + 16, "Message privé", P.accent, size=12, h=26)
        for i, ln in enumerate(c.wrap("Ta session tourne depuis 2 h. Tape ?td quand tu as fini.",
                                      "regular", 16, x1 - x0 - 100, 3)):
            c.text(x0 + 78, y + 58 + i * 24, ln, "regular", 16, P.text2, anchor="lt")
        c.ellipse(x1 - 26, y + 26, 13, fill=P.accent)
        c.glyph("bell", x1 - 26, y + 26, 14, P.on_accent)

    _stack(c, P, x0, y0, x1, y1, [(48, seg), (132, dm),
                                  (38, lambda y: _pills_row(c, P, x0, y, x1, [("Toutes les heures", P.accent, "clock")]))], gap=22)


def _scene_report(c, P, spec, x0, y0, x1, y1):
    def form(y):
        h = 276
        _card(c, P, x0, y, x1, y + h)
        c.text(x0 + 24, y + 34, "Signaler un problème", "bold", 20, P.text, anchor="lm")
        c.glyph("x", x1 - 30, y + 34, 16, P.text3)
        c.tracked(x0 + 24, y + 74, "DÉCRIS LE PROBLÈME", "semibold", 12, P.text3, tracking=1.4)
        c.rrect(x0 + 24, y + 90, x1 - 24, y + 190, 12, fill=P.bg)
        c.rrect(x0 + 24, y + 90, x1 - 24, y + 190, 12, outline=(*P.accent_text, 170), width=1.5)
        for i, w in enumerate((0.86, 0.72, 0.40)):
            _skeleton(c, P, x0 + 40, y + 108 + i * 22, (x1 - x0 - 80) * w, 9)
        c.rrect(x0 + 40 + (x1 - x0 - 80) * 0.40 + 6, y + 150, x0 + 43 + (x1 - x0 - 80) * 0.40 + 6, y + 168, 1.5, fill=P.accent_text)
        c.glyph("lock", x0 + 34, y + 234, 16, P.text3)
        c.text(x0 + 48, y + 234, "Envoyé en privé", "medium", 15, P.text3, anchor="lm")
        bw = c.tw("Envoyer", "semibold", 17) + 64
        c.rrect(x1 - 24 - bw, y + 212, x1 - 24, y + 256, 12, fill=P.accent)
        c.glyph("send", x1 - 24 - bw + 26, y + 234, 16, P.on_accent)
        c.text(x1 - 24 - bw + 44, y + 234, "Envoyer", "semibold", 17, P.on_accent, anchor="lm")

    _stack(c, P, x0, y0, x1, y1, [(276, form)])


def _scene_players(c, P, spec, x0, y0, x1, y1):
    playing = ("En jeu", GREEN, "gamepad")
    rows = [
        (_rgb(0xE03E3E), 110, "", P.text, playing),
        (_rgb(0x00B0F4), 90, "", P.text, playing),
        (_rgb(0x9B59B6), 128, "", P.text, playing),
        (_rgb(0xF1C40F), 100, "", P.text, playing),
    ]
    _stack(c, P, x0, y0, x1, y1, [
        (32, lambda y: _list_header(c, P, x0, y, x1, "En jeu sur Valmoria", "5 joueurs", dot=GREEN)),
        (4 * 66 - 10, lambda y: _list_rows(c, P, x0, y, x1, rows, square=True)),
    ], gap=16)


def _scene_admin(c, P, spec, x0, y0, x1, y1):
    tiles = (("Sessions", "12", GREEN), ("En pause", "3", YELLOW), ("Latence", "42 ms", BLURPLE))

    def stats(y):
        gap = 12
        w = (x1 - x0 - 2 * gap) / 3
        for i, (label, value, col) in enumerate(tiles):
            tx = x0 + i * (w + gap)
            _card(c, P, tx, y, tx + w, y + 100, r=16, shadow=False)
            c.ellipse(tx + 22, y + 26, 5, fill=col)
            c.text(tx + 34, y + 26, label, "semibold", 14, P.text3, anchor="lm")
            c.text(tx + 18, y + 70, value, "bold", 30, P.text, anchor="lm")

    def chart(y):
        _card(c, P, x0, y, x1, y + 150, r=16, shadow=False)
        c.text(x0 + 20, y + 26, "Connexions (7 jours)", "semibold", 15, P.text2, anchor="lm")
        pts = (0.35, 0.5, 0.42, 0.7, 0.62, 0.85, 0.78)
        cx0, cx1, cy0, cy1 = x0 + 24, x1 - 24, y + 52, y + 130
        coords = [(cx0 + (cx1 - cx0) * i / (len(pts) - 1), cy1 - (cy1 - cy0) * v) for i, v in enumerate(pts)]
        for i in range(len(coords) - 1):
            (ax, ay), (bx, by) = coords[i], coords[i + 1]
            c.d.polygon([(c.s(ax), c.s(ay)), (c.s(bx), c.s(by)), (c.s(bx), c.s(cy1)), (c.s(ax), c.s(cy1))],
                        fill=(*P.accent, 40))
        c.line(coords, fill=P.accent_text, width=3)
        lx, ly = coords[-1]
        c.ellipse(lx, ly, 6, fill=P.accent_text)

    _stack(c, P, x0, y0, x1, y1, [(100, stats), (150, chart),
                                  (38, lambda y: _pills_row(c, P, x0, y, x1, [("Réservé à l'équipe", P.accent, "shield")]))], gap=16)


def _scene_force_disconnect(c, P, spec, x0, y0, x1, y1):
    _stack(c, P, x0, y0, x1, y1, [
        (FICHE_H, lambda y: _fiche(c, P, x0, y, x1, accent=P.accent, title="Fiche du membre", status="Fermée",
                                   status_color=RED, timer="2 h 05 min", timer_color=P.text2, timer_glyph="lock")),
        (38, lambda y: _pills_row(c, P, x0, y, x1, [("Par un administrateur", _rgb(COLOR_ADMIN), "shield"),
                                                       ("Archivée", P.text2, "archive")])),
    ], gap=24)


_GUIDE_SHORT = {
    "connect": "Connexion", "pause": "Pause", "customize": "Style", "connected_list": "Connectés",
    "history": "Historique", "roblox": "Roblox", "reminders": "Rappels", "report": "Signaler", "players": "En jeu",
}


def _scene_guide(c, P, spec, x0, y0, x1, y1):
    defaults = _preview_defaults()
    keys = ("connect", "pause", "customize", "connected_list", "history", "roblox", "reminders", "report", "players")
    gap, cols = 14, 3
    size = min((x1 - x0 - gap * (cols - 1)) / cols, (y1 - y0 - gap * 2) / 3)
    gx0 = x0 + (x1 - x0 - (size * cols + gap * (cols - 1))) / 2
    gy0 = y0 + (y1 - y0 - (size * 3 + gap * 2)) / 2
    for i, key in enumerate(keys):
        sp = defaults[key]
        col = _rgb(sp.color)
        r_, k = divmod(i, cols)
        tx, ty = gx0 + k * (size + gap), gy0 + r_ * (size + gap)
        selected = key == "pause"
        c.rrect(tx, ty, tx + size, ty + size, 22, fill=_mix(P.surface, col, 0.16 if selected else 0.07))
        if selected:
            c.rrect(tx, ty, tx + size, ty + size, 22, outline=(*_NEAR_WHITE, 220), width=2.5)
        c.ellipse(tx + size / 2, ty + size / 2 - 12, 26, fill=col)
        on = _NEAR_WHITE if contrast_ratio(_NEAR_WHITE, col) >= contrast_ratio(_NEAR_BLACK, col) else _NEAR_BLACK
        c.glyph(sp.glyph, tx + size / 2, ty + size / 2 - 12, 26, on)
        label = _GUIDE_SHORT.get(key, sp.title)
        c.text(tx + size / 2, ty + size - 22, label, "semibold", 17, P.text2, anchor="mm")


def _scene_gauge(c, P, spec, x0, y0, x1, y1):
    """Jauge circulaire (ex. temps minimum avant ?td)."""
    frac = max(0.0, min(1.0, float(spec.progress or 0.0)))
    cx, cy, r = (x0 + x1) / 2, y0 + 168, 132
    c.glow(cx, cy, 170, 170, P.accent, 40)
    c.ellipse(cx, cy, r, outline=P.surface2, width=22)
    if frac > 0:
        c.d.arc((c.s(cx - r), c.s(cy - r), c.s(cx + r), c.s(cy + r)), -90, -90 + 360 * frac,
                fill=P.accent, width=c.s(22))
        ang = math.radians(-90 + 360 * frac)
        c.ellipse(cx + r * math.cos(ang), cy + r * math.sin(ang), 15, fill=_NEAR_WHITE)
    c.text(cx, cy - 10, f"{round(frac * 100)} %", "bold", 56, P.text, anchor="mm")
    c.text(cx, cy + 40, "du temps minimum", "medium", 17, P.text3, anchor="mm")
    y = cy + r + 44
    if spec.progress_label:
        for ln in c.wrap(spec.progress_label, "semibold", 18, x1 - x0, 1):
            c.text(cx, y, ln, "semibold", 18, P.text2, anchor="mt")
        y += 34
    if spec.progress_right:
        _pills_row(c, P, x0, y, x1, [(spec.progress_right, P.accent, "hourglass")])


def _scene_generic(c, P, spec, x0, y0, x1, y1):
    _stack(c, P, x0, y0, x1, y1, [
        (FICHE_H, lambda y: _fiche(c, P, x0, y, x1, accent=P.accent, status="En ligne", status_color=GREEN,
                                   timer="00:10:00", timer_color=P.text, timer_glyph="clock")),
    ])


_SCENES = {
    "connect": _scene_connect, "disconnect": _scene_disconnect, "pause": _scene_pause, "resume": _scene_resume,
    "menu": _scene_menu, "customize": _scene_customize, "connected_list": _scene_connected_list,
    "history": _scene_history, "roblox": _scene_roblox, "roblox_unlink": _scene_roblox_unlink,
    "reminders": _scene_reminders, "report": _scene_report, "players": _scene_players, "admin": _scene_admin,
    "force_disconnect": _scene_force_disconnect, "guide": _scene_guide,
}


class _PreviewCache:
    """Cache LRU des images rendues (clé = (type, spec complet, index))."""

    def __init__(self, max_size: int = PREVIEW_CACHE_SIZE) -> None:
        self._data: "collections.OrderedDict[object, bytes]" = collections.OrderedDict()
        self._max = max_size
        self._lock = threading.Lock()

    def get(self, key) -> Optional[bytes]:
        with self._lock:
            data = self._data.get(key)
            if data is not None:
                self._data.move_to_end(key)
            return data

    def put(self, key, data: bytes) -> None:
        with self._lock:
            self._data[key] = data
            self._data.move_to_end(key)
            while len(self._data) > self._max:
                self._data.popitem(last=False)

    def clear(self) -> None:
        with self._lock:
            self._data.clear()

    def __len__(self) -> int:
        with self._lock:
            return len(self._data)


PREVIEW_CACHE = _PreviewCache()


def preview_spec(key: str, **overrides) -> Optional[ActionPreviewSpec]:
    base = _preview_defaults().get(key)
    if base is None:
        return None
    clean = {k: v for k, v in overrides.items() if k in ActionPreviewSpec._fields}
    if "chips" in clean:
        clean["chips"] = tuple(str(x) for x in clean["chips"] if x)
    if "steps" in clean:
        clean["steps"] = tuple(str(x) for x in clean["steps"])
    return base._replace(**clean) if clean else base


def render_preview_sync(spec: ActionPreviewSpec) -> Optional[bytes]:
    """Image principale (avec cache) — synchrone, à appeler via asyncio.to_thread."""
    if not PIL_AVAILABLE:
        return None
    key = ("hero", spec)
    cached = PREVIEW_CACHE.get(key)
    if cached is not None:
        return cached
    data = ActionPreviewRenderer.render(spec)
    PREVIEW_CACHE.put(key, data)
    return data


def render_step_sync(spec: ActionPreviewSpec, index: int) -> Optional[bytes]:
    """Carte d'étape n° index (avec cache)."""
    if not PIL_AVAILABLE:
        return None
    key = ("step", spec, int(index))
    cached = PREVIEW_CACHE.get(key)
    if cached is not None:
        return cached
    data = ActionPreviewRenderer.render_step(spec, int(index))
    PREVIEW_CACHE.put(key, data)
    return data


def preview_filename(key: str, suffix: str = "") -> str:
    base = re.sub(r"[^a-z0-9_]", "", key.lower()) or "action"
    return f"apercu_{base}{suffix}.png"


class VisualAnswer:
    """
    Réponse visuelle prête à joindre à un message Components V2 :
      • une image principale (pleine largeur, légendée) ;
      • éventuellement une galerie de cartes d'étapes, chacune légendée
        (la légende s'affiche quand on ouvre l'image en grand).
    Les octets sont gardés : files() recrée des discord.File NEUFS à chaque
    appel (un discord.File est consommé après un envoi).
    """

    def __init__(self, key: str, spec: ActionPreviewSpec, hero: bytes, steps: Optional[List[bytes]] = None) -> None:
        self.key = key
        self.spec = spec
        self.hero = hero
        self.steps = list(steps or [])
        self.hero_name = preview_filename(key)
        self.step_names = [preview_filename(key, f"_etape{i + 1}") for i in range(len(self.steps))]

    # Compatibilité : nom du fichier principal (anciennes signatures « discord.File »).
    @property
    def filename(self) -> str:
        return self.hero_name

    @property
    def hero_caption(self) -> str:
        return f"{self.spec.title} · {self.spec.subtitle}"[:1000]

    def step_caption(self, index: int) -> str:
        label = self.spec.steps[index] if index < len(self.spec.steps) else ""
        return f"Étape {index + 1} sur {len(self.steps)} · {label}"[:1000]

    def files(self) -> List[discord.File]:
        out = [discord.File(io.BytesIO(self.hero), filename=self.hero_name, description=self.hero_caption[:1000])]
        for i, (data, name) in enumerate(zip(self.steps, self.step_names)):
            out.append(discord.File(io.BytesIO(data), filename=name, description=self.step_caption(i)))
        return out

    def hero_gallery(self) -> ui.MediaGallery:
        return ui.MediaGallery(discord.MediaGalleryItem(media=f"attachment://{self.hero_name}",
                                                        description=self.hero_caption))

    def steps_gallery(self) -> Optional[ui.MediaGallery]:
        if not self.steps:
            return None
        return ui.MediaGallery(*[
            discord.MediaGalleryItem(media=f"attachment://{name}", description=self.step_caption(i))
            for i, name in enumerate(self.step_names)
        ])

    def steps_line(self) -> str:
        """Résumé texte des étapes (accessibilité : lisible sans les images)."""
        return "  →  ".join(f"**{i + 1}** {s}" for i, s in enumerate(self.spec.steps))


Preview = Optional[VisualAnswer]


def _render_visual_sync(key: str, spec: ActionPreviewSpec, with_steps: bool) -> Optional[VisualAnswer]:
    hero = render_preview_sync(spec)
    if not hero:
        return None
    steps: List[bytes] = []
    if with_steps and spec.progress is None:
        for i in range(min(3, len(spec.steps))):
            data = render_step_sync(spec, i)
            if data:
                steps.append(data)
    return VisualAnswer(key, spec, hero, steps)


async def build_visual(key: str, *, steps: bool = False, **overrides) -> Preview:
    """Réponse visuelle (None si PIL absent ou rendu impossible : le texte suffit alors)."""
    spec = preview_spec(key, **overrides)
    if spec is None:
        return None
    try:
        return await asyncio.to_thread(_render_visual_sync, key, spec, steps)
    except Exception:
        log.exception("Rendu de l'aperçu « %s » impossible.", key)
        return None


async def build_preview_file(key: str, **overrides) -> Preview:
    """Image principale seule (en-têtes de panneaux)."""
    return await build_visual(key, steps=False, **overrides)


def preview_files(preview: Preview) -> List[discord.File]:
    return preview.files() if preview is not None else []


def add_preview(container: ui.Container, preview: Preview, part: str = "all") -> None:
    """Ajoute l'image principale ("hero"), la galerie d'étapes ("steps") ou les deux ("all")."""
    if preview is None:
        return
    if part in ("all", "hero"):
        container.add_item(preview.hero_gallery())
    if part in ("all", "steps"):
        gallery = preview.steps_gallery()
        if gallery is not None:
            container.add_item(gallery)


# ═════════════════════════════════════════════════════════════════════════
#  ICÔNES DE BOUTONS DESSINÉES PAR LE BOT (rév. 17)
# ═════════════════════════════════════════════════════════════════════════
# Si une icône IC("…") manque dans ta bibliothèque d'emojis d'application,
# le bot dessine un pictogramme dans le même esprit (trait épais arrondi,
# blanc cassé, léger contour sombre pour rester lisible en thème clair) et
# l'importe une seule fois sous le nom « vlm_<pictogramme> ».
# Résultat : plus aucun bouton n'affiche d'emoji Unicode.
GENERATED_ICON_PREFIX = "vlm_"
GENERATED_ICON_SIZE = 128
GENERATED_ICON_COLOR = (242, 243, 245)

# Nom d'icône (sans « 3x » / « 2x ») → pictogramme dessiné par glyph_mask().
ICON_GLYPHS: Dict[str, str] = {
    "AnalyticsIcon": "chart", "AnnouncementsIcon": "megaphone", "AnnouncementsWarningIcon": "megaphone",
    "ArrowSmallLeftIcon": "arrow_left", "ArrowSmallRightIcon": "arrow_right",
    "BellIcon": "bell", "BellSlashIcon": "bell_slash", "BookCheckIcon": "book", "BugIcon": "bug",
    "CalendarIcon": "calendar", "ChatIcon": "chat", "ChatCheckIcon": "chat",
    "CheckmarkLargeBoldIcon": "check", "ChevronLargeLeftIcon": "chevron_left",
    "ChevronLargeRightIcon": "chevron_right", "CircleCheckIcon": "check_circle",
    "CircleErrorIcon": "alert_circle", "CircleInformationIcon": "info", "CircleMinusIcon": "minus_circle",
    "CirclePlusIcon": "plus_circle", "CircleQuestionIcon": "question", "CircleXIcon": "x_circle",
    "ClipboardListIcon": "clipboard", "ClockIcon": "clock", "ClockWarningIcon": "clock",
    "ConnectionFineIcon": "chart", "ConnectionUnknownIcon": "question", "CrownIcon": "crown",
    "DenyIcon": "deny", "DoorExitIcon": "logout", "DoorEnterIcon": "login", "FireIcon": "fire",
    "FiltersHorizontalIcon": "sliders", "FlashIcon": "bolt", "GameControllerIcon": "gamepad",
    "GiftIcon": "gift", "GlobeEarthIcon": "globe", "GroupIcon": "users", "HashmarkIcon": "hashtag",
    "HourglassIcon": "hourglass", "IdIcon": "card", "ImageBrokenIcon": "image_broken",
    "ImagesIcon": "image", "KeyIcon": "key", "LightbulbIcon": "bulb", "LinkIcon": "link",
    "LinkBrokenIcon": "unlink", "ListBulletsIcon": "list", "LockIcon": "lock",
    "LockUnlockedIcon": "unlock", "MagnifyingGlassIcon": "search", "MedalIcon": "medal",
    "MobilePhoneIcon": "phone", "MoreVerticalIcon": "dots", "PaintPaletteIcon": "palette",
    "PauseIcon": "pause", "PencilIcon": "pencil", "PinIcon": "pin", "PlayIcon": "play",
    "PlusLargeIcon": "plus", "RefreshIcon": "refresh", "RetryIcon": "refresh",
    "RobloxNeutralIcon": "roblox", "RobotIcon": "robot", "ScreenIcon": "screen",
    "SendMessageIcon": "send", "ServerGridIcon": "database", "ServerIcon": "server",
    "SettingsIcon": "gear", "ShieldIcon": "shield", "ShieldLockIcon": "shield",
    "ShieldUserIcon": "shield_check", "SparklesIcon": "sparkles", "SpeedometerIcon": "gauge",
    "StaffBadgeIcon": "shield_check", "StarIcon": "star", "SubscriptionIcon": "sparkles",
    "TagIcon": "tag", "TicketIcon": "ticket", "TimerIcon": "timer", "TrashIcon": "trash",
    "TrophyIcon": "trophy", "UndoIcon": "undo", "UserIcon": "user", "UserPlatformIcon": "user",
    "WarningIcon": "warning", "WrenchIcon": "wrench", "XLargeBoldIcon": "x", "EyeIcon": "eye",
    "FlagIcon": "flag", "ArchiveIcon": "archive",
}


def _icon_base(name: str) -> str:
    """« RefreshIcon3x » / « CircleXIcon-secondary » → « RefreshIcon » / « CircleXIcon »."""
    base = str(name).split("-")[0]
    return re.sub(r"[23]x$", "", base)


def glyph_for_icon(name: str) -> Optional[str]:
    """Pictogramme de secours d'une icône, ou None si aucun n'est prévu."""
    return ICON_GLYPHS.get(name) or ICON_GLYPHS.get(_icon_base(name))


def generated_icon_name(glyph: str) -> str:
    return f"{GENERATED_ICON_PREFIX}{glyph}"


def render_emoji_icon_sync(glyph: str) -> Optional[bytes]:
    """PNG 128×128 transparent d'un pictogramme, prêt à importer comme emoji."""
    if not PIL_AVAILABLE:
        return None
    size, pad = GENERATED_ICON_SIZE, 10
    full = Image.new("L", (size, size), 0)
    full.paste(ActionPreviewRenderer.glyph_mask(glyph, size - 2 * pad), (pad, pad))
    edge = full.filter(ImageFilter.MaxFilter(5)).filter(ImageFilter.GaussianBlur(0.8))
    shade = Image.new("RGBA", (size, size), (14, 15, 18, 0))
    shade.putalpha(edge.point(lambda v: int(v * 0.6)))
    face = Image.new("RGBA", (size, size), (*GENERATED_ICON_COLOR, 0))
    face.putalpha(full)
    out = Image.alpha_composite(Image.new("RGBA", (size, size), (0, 0, 0, 0)), shade)
    out = Image.alpha_composite(out, face)
    buf = io.BytesIO()
    out.save(buf, "PNG", optimize=True)
    return buf.getvalue()



# ─────────────────────────────────────────────
# Composants d'aperçu : confirmation illustrée + guide illustré (nouveau)
# ─────────────────────────────────────────────

class _ConfirmActionButton(ui.Button):
    def __init__(self, parent: "ActionConfirmLayout", label: str, emoji, style: discord.ButtonStyle) -> None:
        super().__init__(label=label, emoji=emoji, style=style)
        self.parent_layout = parent

    async def callback(self, interaction: discord.Interaction) -> None:
        await self.parent_layout._on_confirm_click(interaction)


class _CancelActionButton(ui.Button):
    def __init__(self, parent: "ActionConfirmLayout", label: str) -> None:
        super().__init__(label=label, emoji=E("cancel"), style=discord.ButtonStyle.secondary)
        self.parent_layout = parent

    async def callback(self, interaction: discord.Interaction) -> None:
        await self.parent_layout._on_cancel_click(interaction)


class ActionConfirmLayout(ui.LayoutView):
    """
    Panneau PRIVÉ « aperçu + confirmation » affiché AVANT une action :
      ┌──────────────────────────────┐
      │ [image d'aperçu de l'action] │
      │ ## Titre                      │
      │ Explication de ce qui va se   │
      │ passer (valeurs dynamiques)   │
      │ [Confirmer]  [Annuler]        │
      └──────────────────────────────┘
    • Seule la personne qui a ouvert le panneau (ou le propriétaire du bot)
      peut cliquer.
    • single_use=True : le bouton Confirmer ne peut s'exécuter qu'une fois
      (double clic / latence réseau => jamais deux exécutions).
    • on_confirm(interaction) est une coroutine fournie par l'appelant ; elle
      est responsable de répondre à l'interaction.
    """

    def __init__(
        self,
        *,
        owner_id: int,
        preview: Preview,
        title: str,
        text: str,
        color: int,
        confirm_label: str,
        on_confirm,
        confirm_emoji=None,
        confirm_style: discord.ButtonStyle = discord.ButtonStyle.success,
        cancel_label: str = "Annuler",
        cancel_text: str = "↩️ Annulé. Rien n’a changé.",
        single_use: bool = True,
        timeout_seconds: float = 180,
    ) -> None:
        super().__init__(timeout=timeout_seconds)
        self.owner_id = int(owner_id)
        self._on_confirm = on_confirm
        self._cancel_text = cancel_text
        self._single_use = single_use
        self._used = False
        self.origin_interaction: Optional[discord.Interaction] = None

        # Réponse visuelle façon ChatGPT : l'image en premier, puis le texte,
        # puis les étapes en images (chacune s'agrandit avec sa légende).
        container = ui.Container(accent_color=color)
        add_preview(container, preview, "hero")
        container.add_item(TD(f"## {title}\n{text}"))
        if preview is not None and preview.steps:
            container.add_item(TD("-# **Ce qui va se passer** · touche une image pour l’agrandir"))
            add_preview(container, preview, "steps")
        container.add_item(ui.Separator(spacing=discord.SeparatorSpacing.small))
        container.add_item(ui.ActionRow(
            _ConfirmActionButton(self, confirm_label, confirm_emoji or E("confirm"), confirm_style),
            _CancelActionButton(self, cancel_label),
        ))
        container.add_item(TD("-# Visible par toi seul · expire dans quelques minutes"))
        self.add_item(container)

    async def interaction_check(self, interaction: discord.Interaction) -> bool:
        if interaction.user.id not in (self.owner_id, BOT_OWNER_ID):
            await _deny_interaction(interaction, "Ce message n’est pas pour toi.")
            return False
        return True

    async def _on_confirm_click(self, interaction: discord.Interaction) -> None:
        if self._single_use:
            if self._used:
                return await _deny_interaction(interaction, "C’est déjà confirmé.")
            self._used = True
        try:
            await self._on_confirm(interaction)
        except Exception:
            log.exception("Erreur pendant la confirmation d'une action.")
            await _notify_callback_error(interaction)
        finally:
            if self._single_use:
                self.stop()

    async def _on_cancel_click(self, interaction: discord.Interaction) -> None:
        self.stop()
        try:
            await interaction.response.edit_message(
                view=NoticeLayout(self._cancel_text, color=COLOR_NORMAL), attachments=[]
            )
        except Exception:
            log.exception("Impossible d'annuler l'aperçu d'action.")

    async def on_timeout(self) -> None:
        if self.origin_interaction is None or self._used:
            return
        try:
            await self.origin_interaction.edit_original_response(
                view=NoticeLayout("⏳ Ce message a expiré. Rien n’a changé.", color=COLOR_NORMAL),
                attachments=[],
            )
        except Exception:
            pass  # message éphémère déjà fermé / jeton expiré : rien à faire


async def _deny_interaction(interaction: discord.Interaction, text: str) -> None:
    """Refus clair et PRIVÉ (au lieu du message d'erreur générique)."""
    try:
        await _send_private_notice(interaction, NoticeLayout(text, color=COLOR_ERROR))
    except Exception as exc:
        log.warning("Refus d'interaction non transmis : %r", exc)


async def send_ephemeral_with_preview(
    interaction: discord.Interaction, view: ui.LayoutView, preview: Preview
) -> None:
    """Envoie un panneau privé avec ses images, quel que soit l'état de l'interaction."""
    files = preview_files(preview)
    if not interaction.response.is_done():
        await interaction.response.send_message(view=view, files=files, ephemeral=True)
        if isinstance(view, ActionConfirmLayout):
            view.origin_interaction = interaction
    elif _response_edits_source_message(interaction):
        await interaction.followup.send(view=view, files=files, ephemeral=True)
    else:
        await interaction.edit_original_response(view=view, attachments=files)
        if isinstance(view, ActionConfirmLayout):
            view.origin_interaction = interaction


class GuideSelect(ui.Select):
    """Liste des actions du guide illustré."""

    def __init__(self, panel: "GuidePanel", current: str) -> None:
        options = [
            discord.SelectOption(label=label[:100], value=key, description=desc[:100], emoji=E(key),
                                 default=(key == current))
            for key, label, desc in GUIDE_ENTRIES
        ]
        super().__init__(placeholder="Choisis une action…", options=options,
                         min_values=1, max_values=1)
        self.panel = panel

    async def callback(self, interaction: discord.Interaction) -> None:
        try:
            await self.panel.show(interaction, self.values[0])
        except Exception:
            log.exception("Erreur dans le guide illustré.")
            await _notify_callback_error(interaction)


class GuideCloseButton(ui.Button):
    def __init__(self, panel: "GuidePanel") -> None:
        super().__init__(label="Fermer", emoji=E("close"), style=discord.ButtonStyle.secondary)
        self.panel = panel

    async def callback(self, interaction: discord.Interaction) -> None:
        self.panel.stop()
        try:
            await interaction.response.edit_message(
                view=NoticeLayout("Le guide est fermé.", color=COLOR_NORMAL), attachments=[]
            )
        except Exception:
            log.exception("Impossible de fermer le guide.")


_GUIDE_ORDER: Tuple[str, ...] = tuple(k for k, _l, _d in GUIDE_ENTRIES)


class GuideNavButton(ui.Button):
    """« Précédent » / « Suivant » : parcourt les actions comme un carrousel."""

    def __init__(self, panel: "GuidePanel", delta: int) -> None:
        super().__init__(label="Précédent" if delta < 0 else "Suivant",
                         emoji=E("prev") if delta < 0 else E("next"), style=discord.ButtonStyle.secondary)
        self.panel = panel
        self.delta = delta

    def target(self) -> str:
        cur = self.panel.current
        if cur not in _GUIDE_ORDER:
            return _GUIDE_ORDER[0] if self.delta > 0 else _GUIDE_ORDER[-1]
        return _GUIDE_ORDER[(_GUIDE_ORDER.index(cur) + self.delta) % len(_GUIDE_ORDER)]

    async def callback(self, interaction: discord.Interaction) -> None:
        try:
            await self.panel.show(interaction, self.target())
        except Exception:
            log.exception("Erreur dans la navigation du guide.")
            await _notify_callback_error(interaction)


class GuidePanel(ui.LayoutView):
    """
    Guide illustré : un menu déroulant liste toutes les actions ; chaque choix
    affiche l'image d'aperçu de l'action + une explication.
      • public=False (bouton « Guide » du menu) : le panneau éphémère est
        modifié sur place.
      • public=True (commande ?tguide) : le message public ne change jamais ;
        chaque personne reçoit l'aperçu choisi dans une réponse PRIVÉE.
    """

    def __init__(self, cog: "ConnectionManagerWWTest", *, current: str = "guide",
                 preview: Preview = None, public: bool = False) -> None:
        super().__init__(timeout=GUIDE_TIMEOUT_SECONDS)
        self.cog = cog
        self.public = public
        self.current = current
        spec = preview_spec(current)
        container = ui.Container(accent_color=spec.color if spec else 0x5865F2)
        add_preview(container, preview, "hero")
        container.add_item(TD(self._text_for(current)))
        add_preview(container, preview, "steps")
        container.add_item(ui.Separator(spacing=discord.SeparatorSpacing.small))
        container.add_item(ui.ActionRow(GuideSelect(self, current)))
        if not public:
            container.add_item(ui.ActionRow(GuideNavButton(self, -1), GuideNavButton(self, +1), GuideCloseButton(self)))
        if current in _GUIDE_ORDER:
            pos = f"Action {_GUIDE_ORDER.index(current) + 1} sur {len(_GUIDE_ORDER)} · "
        else:
            pos = ""
        container.add_item(TD("-# Guide illustré · " + pos + ("chaque aperçu s’ouvre en privé" if public else "visible par toi seul")))
        self.add_item(container)

    @staticmethod
    def _text_for(key: str) -> str:
        spec = preview_spec(key)
        if spec is None:
            return "## 📋 Guide illustré"
        text = f"## {spec.title}\n{spec.subtitle}"
        if spec.steps:   # résumé texte : lisible même si les images ne chargent pas
            text += "\n-# " + "  →  ".join(f"{i} · {step}" for i, step in enumerate(spec.steps, start=1))
        return text

    async def show(self, interaction: discord.Interaction, key: str) -> None:
        preview = await build_visual(key, steps=True)
        view = GuidePanel(self.cog, current=key, preview=preview, public=False)
        if self.public:
            return await send_ephemeral_with_preview(interaction, view, preview)
        self.stop()
        await interaction.response.edit_message(view=view, attachments=preview_files(preview))


class GuideButton(ui.Button):
    """Bouton persistant « Guide » du menu Options : ouvre le guide illustré."""

    def __init__(self, cog: "ConnectionManagerWWTest") -> None:
        super().__init__(label="Guide", emoji=E("guide"), style=discord.ButtonStyle.secondary, custom_id=CID_GUIDE)
        self.cog = cog

    async def callback(self, interaction: discord.Interaction) -> None:
        try:
            await self.cog.handle_open_guide(interaction)
        except Exception:
            log.exception("Erreur dans le bouton Guide.")
            await _notify_callback_error(interaction)


class AdminFeaturesMixin:
    """Méthodes d'administration, de surveillance et de suivi des joueurs en jeu."""


    # ── emojis d'application ──
    async def _sync_app_emojis(self) -> None:
        """
        Importe automatiquement, une seule fois, tous les emojis personnalisés du
        fichier comme emojis d'APPLICATION du bot (affichés partout dans le texte).
        Les emojis déjà importés (même nom) sont réutilisés.
        """
        await self.bot.wait_until_ready()
        try:
            existing = {e.name: e for e in await self.bot.fetch_application_emojis()}
        except Exception as exc:
            log.warning("Emojis d'application indisponibles (%r) : les emojis de texte resteront ceux des serveurs.", exc)
            return
        def _read_own_source() -> str:
            try:
                with open(os.path.abspath(__file__), encoding="utf-8") as fh:
                    return fh.read()
            except OSError:
                return ""

        # CORRECTION : lecture disque hors de la boucle asyncio (ne gèle plus le bot).
        source = await asyncio.to_thread(_read_own_source)
        for name, emoji in existing.items():
            APP_EMOJI_MAP[name] = str(emoji)
        wanted: Dict[str, Tuple[bool, str]] = {}
        for animated, name, eid in _EMOJI_TAG_RE.findall(source):
            if set(eid) != {"0"}:
                wanted.setdefault(name, (bool(animated), eid))
        session = await self._get_http_session()
        created = 0
        for name, (animated, eid) in wanted.items():
            if self._closing:
                return
            emoji = existing.get(name)
            if emoji is None:
                url = f"https://cdn.discordapp.com/emojis/{eid}.{'gif' if animated else 'png'}?size=128"
                try:
                    async with session.get(url, timeout=aiohttp.ClientTimeout(total=10)) as resp:
                        if resp.status != 200:
                            log.info("Emoji %s introuvable sur le CDN (HTTP %s) : ignoré.", name, resp.status)
                            continue
                        data = await resp.read()
                    emoji = await self.bot.create_application_emoji(name=name, image=data)
                    created += 1
                except Exception as exc:
                    log.warning("Import de l'emoji %s impossible : %r", name, exc)
                    continue
            APP_EMOJI_MAP[name] = str(emoji)
        log.info("Emojis d'application prêts : %d (dont %d importés).", len(APP_EMOJI_MAP), created)
        await self._sync_generated_icons(source)

    async def _sync_generated_icons(self, source: str) -> None:
        """Dessine et importe (une seule fois) les icônes absentes de ta bibliothèque.

        Chaque icône IC("…") du fichier qui n'existe pas parmi tes emojis
        d'application est remplacée par un pictogramme « vlm_… » au même
        style. Les icônes déjà importées sont réutilisées au redémarrage."""
        names = set(re.findall(r'"([A-Z][A-Za-z]+Icon(?:-[a-z]+)?)"', source))
        names |= {_EMOJI_TAG_RE.fullmatch(v).group(2) for v in EMOJIS.values() if _EMOJI_TAG_RE.fullmatch(v)}
        names |= {icon for _, icon in _CONTEXT_RULES}
        glyphs: Dict[str, str] = {}
        unmapped: List[str] = []
        for name in sorted(names):
            if _find_app_emoji(name, generated=False) is not None:
                continue
            glyph = glyph_for_icon(name)
            if glyph is None:
                unmapped.append(name)
            else:
                glyphs.setdefault(glyph, name)
        made = 0
        for glyph in sorted(glyphs):
            ename = generated_icon_name(glyph)
            if ename in APP_EMOJI_MAP or self._closing:
                continue
            data = await asyncio.to_thread(render_emoji_icon_sync, glyph)
            if not data:
                log.info("Pillow absent : icônes de secours non générées.")
                break
            try:
                emoji = await self.bot.create_application_emoji(name=ename, image=data)
            except Exception as exc:
                log.warning("Import de l'icône %s impossible : %r", ename, exc)
                continue
            APP_EMOJI_MAP[ename] = str(emoji)
            made += 1
            await asyncio.sleep(0.25)   # import en douceur (limites de l'API)
        if made:
            log.info("Icônes dessinées et importées : %d.", made)
        if unmapped:
            log.warning("Icônes sans équivalent dessiné (ignorées) : %s", ", ".join(unmapped))

    # ── initialisation / persistance des réglages ──
    async def _admin_init(self) -> None:
        await self._write(
            "CREATE TABLE IF NOT EXISTS admin_settings (guild_id INTEGER NOT NULL, key TEXT NOT NULL, "
            "value TEXT, PRIMARY KEY(guild_id, key))")
        self._player_first_seen: Dict[int, int] = {}
        self._players_cache: Optional[Tuple[float, List[Dict[str, object]], Optional[int]]] = None
        self._players_lock = asyncio.Lock()
        self._headshot_batch_cache: Dict[int, Tuple[float, Optional[str]]] = {}
        rows = await self._read("SELECT guild_id, key, value FROM admin_settings")
        for r in rows:
            try:
                self._apply_setting(int(r["guild_id"]), str(r["key"]), r["value"])
            except Exception:
                log.exception("Réglage d'administration invalide ignoré : %s", r["key"])

    def _apply_setting(self, guild_id: int, key: str, raw) -> None:
        global AUTO_DISCONNECT_HOURS, MAX_PAUSE_DURATION_SECONDS, MAX_PAUSES_PER_SESSION
        if guild_id == 0:
            if key == "auto_disconnect_hours":
                AUTO_DISCONNECT_HOURS = float(raw)
            elif key == "max_pause_seconds":
                MAX_PAUSE_DURATION_SECONDS = int(float(raw))
            elif key == "max_pauses":
                MAX_PAUSES_PER_SESSION = int(float(raw))
            return
        cfg = SERVER_CONFIGS.get(guild_id)
        if cfg is None:
            return
        if key in ("connect_channel_id", "disconnect_channel_id", "display_role_id", "premium_role_id"):
            cfg[key] = int(raw) if raw not in (None, "") else None
        elif key == "banner_url":
            cfg[key] = str(raw) if raw else None

    async def _admin_set(self, guild_id: int, key: str, value) -> None:
        await self._write(
            "INSERT INTO admin_settings(guild_id, key, value) VALUES(?,?,?) "
            "ON CONFLICT(guild_id, key) DO UPDATE SET value=excluded.value",
            (int(guild_id), key, None if value is None else str(value)))
        self._apply_setting(int(guild_id), key, value)
        log.info("Administration : réglage %s=%r (guild=%s)", key, value, guild_id)

    def _config_summary(self, guild_id: int) -> str:
        cfg = SERVER_CONFIGS.get(int(guild_id)) or {}
        def ch(v): return f"<#{v}>" if v else "—"
        def ro(v): return f"<@&{v}>" if v else "—"
        banner = cfg.get("banner_url")
        return _clip(
            f"**Salon de connexion :** {ch(cfg.get('connect_channel_id'))}\n"
            f"**Salon de déconnexion :** {ch(cfg.get('disconnect_channel_id'))}\n"
            f"**Rôle affiché :** {ro(cfg.get('display_role_id'))}\n"
            f"**Rôle premium :** {ro(cfg.get('premium_role_id'))}\n"
            f"**Bannière :** {'définie' if banner else 'aucune'}\n"
            f"**Session max :** {AUTO_DISCONNECT_HOURS:g} h · **Pause max :** {MAX_PAUSE_DURATION_SECONDS // 60} min · "
            f"**Pauses/session :** {MAX_PAUSES_PER_SESSION}")

    # ── ouverture des panneaux ──
    async def handle_open_admin(self, interaction: discord.Interaction) -> None:
        if not is_bot_admin(interaction.user.id):
            return await self._ack_ephemeral(interaction, "⛔ Accès réservé à l'administration.")
        if interaction.guild is None or not self._is_allowed_guild(interaction.guild.id):
            return await self._ack_ephemeral(interaction, "Le système n'est pas activé sur ce serveur.")
        preview = await build_preview_file("admin")
        panel = AdminPanel(self, interaction.guild.id, interaction.user.id)
        panel._preview = preview
        panel.rebuild()
        panel._interaction = interaction
        await interaction.response.send_message(view=panel, files=preview_files(preview), ephemeral=True)

    async def handle_open_players(self, interaction: discord.Interaction) -> None:
        if interaction.guild is None or not self._is_allowed_guild(interaction.guild.id):
            return await self._ack_ephemeral(interaction, "Le système n'est pas activé sur ce serveur.")
        await interaction.response.defer(ephemeral=True, thinking=True)
        players, total = await self._fetch_players_in_game()
        await interaction.followup.send(
            view=PlayersPanel(self, interaction.user.id, players, total, [], []), ephemeral=True)

    # ── sessions ──
    async def _admin_list_sessions(self, guild_id: int) -> List[Dict[str, object]]:
        rows = await self._read(
            "SELECT user_id, connected_at, paused, paused_at, paused_seconds, pause_count "
            "FROM connections WHERE guild_id=? AND connected=1 ORDER BY connected_at", (int(guild_id),))
        guild = self.bot.get_guild(int(guild_id))
        now = int(time.time())
        out: List[Dict[str, object]] = []
        for r in rows:
            uid = int(r["user_id"])
            member = guild.get_member(uid) if guild else None
            name = member.display_name if member else f"Inconnu ({uid})"
            try:
                elapsed = await self.get_effective_elapsed_seconds(guild_id, uid, int(r["connected_at"] or now), now)
            except Exception:
                elapsed = max(0, now - int(r["connected_at"] or now))
            out.append({"user_id": uid, "name": name, "paused": bool(r["paused"]), "elapsed": elapsed,
                        "pauses": int(r["pause_count"] or 0)})
        return out

    def _format_sessions(self, sessions: List[Dict[str, object]], paused_only: bool, total: int) -> str:
        title = "⏸️ **Membres en pause**" if paused_only else "👥 **Sessions actives**"
        if not sessions:
            return f"{title}\nAucun résultat. ({total} session(s) active(s) au total)"
        lines = [f"{title} · {len(sessions)}/{total}"]
        for s in sessions[:30]:
            flag = "⏸️" if s["paused"] else "🟢"
            lines.append(f"{flag} <@{s['user_id']}> · {self._format_duration(int(s['elapsed']))} · {s['pauses']} pause(s)")
        if len(sessions) > 30:
            lines.append(f"… et {len(sessions) - 30} autre(s)")
        return "\n".join(lines)

    async def _admin_force_disconnect(self, guild_id: int, user_id: int) -> bool:
        lock = await self._get_user_lock(guild_id, user_id)
        async with lock:
            now_ts = int(time.time())
            snap = await self.finish_session(guild_id, user_id, reason=END_REASON_FORCED)
            if snap is None:
                return False
            layout = await self._build_disconnect_layout(
                user_id, snap["started_at"], now_ts, guild_id=guild_id,
                reference_now_ts=now_ts, session_snapshot=snap)
            dc = self._get_disconnect_channel_id(guild_id)
            if dc:
                ch = await self._get_channel_safe(dc)
                if ch:
                    await self._send_layout_safe(ch, layout, files=layout._pending_files)
            cc, mid = self._get_connect_channel_id(guild_id), snap.get("connection_msg_id")
            if cc and mid:
                ch = await self._get_channel_safe(cc)
                msg = await self._fetch_message_quiet(ch, int(mid)) if ch else None
                if msg is not None:
                    await self._edit_layout_safe(msg, layout, files=layout._pending_files)
        log.info("Administration : déconnexion forcée guild=%s user=%s", guild_id, user_id)
        return True

    async def _admin_find_sheet(self, guild_id: int, user_id: int) -> str:
        rows = await self._read(
            "SELECT connected, connected_at, connection_msg_id, paused FROM connections WHERE guild_id=? AND user_id=?",
            (int(guild_id), int(user_id)))
        if not rows:
            return f"Aucune fiche enregistrée pour <@{user_id}>."
        r = rows[0]
        cc = self._get_connect_channel_id(guild_id)
        lines = [f"**Fiche de <@{user_id}>**", "État : " + ("🟢 connecté" + (" (en pause)" if r["paused"] else "") if r["connected"] else "⚪ déconnecté")]
        if r["connected_at"]:
            lines.append(f"Connecté le <t:{int(r['connected_at'])}:F>")
        if r["connection_msg_id"] and cc:
            lines.append(f"Message : https://discord.com/channels/{guild_id}/{cc}/{int(r['connection_msg_id'])}")
        else:
            lines.append("Aucun message de fiche enregistré.")
        return "\n".join(lines)

    async def _admin_refresh_sheet(self, guild_id: int, user_id: int) -> str:
        if not await self.is_connected(guild_id, user_id):
            return f"<@{user_id}> n'a pas de session active : rien à actualiser."
        await self._refresh_connection_message(guild_id, user_id)
        return f"✅ Fiche de <@{user_id}> actualisée (recréée si le message n'existait plus)."

    # ── surveillance ──
    async def _check_database(self, guild_id: int) -> str:
        t0 = time.perf_counter()
        quick = await self._read("PRAGMA quick_check")
        ms = (time.perf_counter() - t0) * 1000
        verdict = str(quick[0][0]) if quick else "?"
        n_conn = (await self._read("SELECT COUNT(*) FROM connections WHERE connected=1"))[0][0]
        n_hist = (await self._read("SELECT COUNT(*) FROM session_history"))[0][0]
        try:
            size = (await asyncio.to_thread(os.path.getsize, self.db_path)) / 1024
        except OSError:
            size = 0
        audit = await self._audit_sessions(int(time.time()))
        return (f"🗄️ **Base de données** : {'✅ OK' if verdict == 'ok' else '❌ ' + verdict}\n"
                f"Temps de réponse : {ms:.0f} ms · Taille : {size:.0f} Ko\n"
                f"Sessions actives : {n_conn} · Archives : {n_hist}\n"
                f"Incohérences détectées : {len(audit)}"
                + ("\n" + "\n".join(f"• {a['code']} (user {a['user_id']})" for a in audit[:10]) if audit else ""))

    async def _check_permissions(self, guild_id: int) -> str:
        guild = self.bot.get_guild(int(guild_id))
        if guild is None:
            return "Serveur introuvable."
        need = ["view_channel", "send_messages", "embed_links", "attach_files", "read_message_history"]
        lines = ["🔐 **Permissions des salons**"]
        for label, cid in (("Connexion", self._get_connect_channel_id(guild_id)),
                           ("Déconnexion", self._get_disconnect_channel_id(guild_id)),
                           ("Logs d'erreurs", ERROR_LOG_CHANNEL_ID)):
            ch = self.bot.get_channel(int(cid)) if cid else None
            if ch is None or getattr(ch, "guild", None) is None:
                lines.append(f"❌ {label} : salon introuvable ou hors de ce serveur ({cid})" if label != "Logs d'erreurs" else f"ℹ️ {label} : salon sur un autre serveur / non vu")
                continue
            if ch.guild.id != guild.id:
                lines.append(f"ℹ️ {label} : autre serveur")
                continue
            perms = ch.permissions_for(guild.me)
            missing = [p for p in need if not getattr(perms, p, False)]
            lines.append(f"✅ {label} : <#{ch.id}> OK" if not missing else f"❌ {label} : <#{ch.id}> manque `{', '.join(missing)}`")
        return "\n".join(lines)

    async def _check_orphans(self, guild_id: int) -> str:
        guild = self.bot.get_guild(int(guild_id))
        rows = await self._read(
            "SELECT user_id, connection_msg_id FROM connections WHERE guild_id=? AND connected=1", (int(guild_id),))
        cc = self._get_connect_channel_id(guild_id)
        channel = await self._get_channel_safe(cc) if cc else None
        gone_members, gone_msgs, unchecked = [], [], 0
        for i, r in enumerate(rows):
            uid = int(r["user_id"])
            if guild is not None and guild.get_member(uid) is None:
                try:
                    await guild.fetch_member(uid)
                except discord.NotFound:
                    gone_members.append(uid)
                except discord.HTTPException:
                    pass
            if channel is None:
                continue
            if i >= 40:
                unchecked += 1
                continue
            mid = r["connection_msg_id"]
            if not mid:
                gone_msgs.append(uid)
                continue
            try:
                if await self._fetch_message_safe(channel, int(mid)) is None:
                    gone_msgs.append(uid)
            except discord.HTTPException:
                pass
        lines = [f"👻 **Fiches orphelines** ({len(rows)} session(s) active(s) analysées)"]
        lines.append("Membres partis : " + (", ".join(f"<@{u}>" for u in gone_members[:15]) if gone_members else "aucun"))
        lines.append("Messages de fiche disparus : " + (", ".join(f"<@{u}>" for u in gone_msgs[:15]) if gone_msgs else "aucun"))
        if gone_msgs:
            lines.append("➡️ Utilise « Actualiser une fiche » pour les recréer.")
        if unchecked:
            lines.append(f"-# {unchecked} fiche(s) non vérifiée(s) (limite de 40 messages par analyse)")
        return "\n".join(lines)

    async def _check_roblox_api(self, guild_id: int) -> str:
        session = await self._get_http_session()
        tests = [
            ("Utilisateurs", "GET", "https://users.roblox.com/v1/users/1", None),
            ("Présence", "POST", "https://presence.roblox.com/v1/presence/users", {"userIds": [1]}),
            ("Miniatures", "GET", "https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=1&size=48x48&format=Png", None),
            ("Jeux", "GET", f"https://apis.roblox.com/universes/v1/places/{ROBLOX_GAME_CONFIG['place_id']}/universe", None),
        ]
        lines = ["🎮 **API Roblox**"]
        for name, method, url, body in tests:
            t0 = time.perf_counter()
            try:
                async with session.request(method, url, json=body, headers=ROBLOX_HTTP_HEADERS,
                                           timeout=aiohttp.ClientTimeout(total=8)) as resp:
                    ms = (time.perf_counter() - t0) * 1000
                    ok = resp.status == 200
                    lines.append(f"{'✅' if ok else '❌'} {name} : HTTP {resp.status} ({ms:.0f} ms)")
                    if not ok:
                        ROBLOX_API_ISSUES.append((int(time.time()), name, f"HTTP {resp.status}"))
            except Exception as exc:
                lines.append(f"❌ {name} : {type(exc).__name__}")
                ROBLOX_API_ISSUES.append((int(time.time()), name, type(exc).__name__))
        if ROBLOX_API_ISSUES:
            lines.append("\n**Derniers incidents**")
            for ts, ep, det in list(ROBLOX_API_ISSUES)[-5:]:
                lines.append(f"• <t:{ts}:R> {ep} · {det}")
        return "\n".join(lines)

    async def _check_recent_errors(self, guild_id: int) -> str:
        if not RECENT_ERRORS:
            return "🚨 **Dernières erreurs** : aucune erreur enregistrée depuis le démarrage."
        lines = ["🚨 **Dernières erreurs importantes**"]
        for ts, kind, msg in list(RECENT_ERRORS)[-8:][::-1]:
            lines.append(f"• <t:{ts}:R> `{kind}` {discord.utils.escape_markdown(msg[:140])}")
        return "\n".join(lines)

    # ── joueurs en jeu ──
    async def _fetch_players_in_game(self, force: bool = False) -> Tuple[List[Dict[str, object]], Optional[int]]:
        """
        Joueurs liés (ID Roblox enregistré) actuellement en jeu dans Valmoria.
        L'API Roblox ne publie pas la liste nominative d'un jeu : on interroge donc
        la présence de tous les comptes liés via leur Roblox User ID.
        """
        async with self._players_lock:
            now = time.monotonic()
            if not force and self._players_cache and now - self._players_cache[0] < PLAYERS_CACHE_SECONDS:
                return list(self._players_cache[1]), self._players_cache[2]
            rows = await self._read(
                "SELECT roblox_user_id, MAX(roblox_username) AS u, MAX(roblox_display_name) AS d "
                "FROM connections WHERE roblox_user_id IS NOT NULL GROUP BY roblox_user_id")
            ids = [int(r["roblox_user_id"]) for r in rows]
            names = {int(r["roblox_user_id"]): (r["u"], r["d"]) for r in rows}
            place_id = int(ROBLOX_GAME_CONFIG["place_id"])
            stats = None
            try:
                stats = await self.get_roblox_game_stats()
            except Exception:
                log.exception("Stats Roblox indisponibles pour le panneau joueurs.")
            total = stats.get("playing") if isinstance(stats, dict) else None
            in_game: List[int] = []
            session = await self._get_http_session()
            for i in range(0, len(ids), 50):
                chunk = ids[i:i + 50]
                try:
                    async with session.post("https://presence.roblox.com/v1/presence/users", json={"userIds": chunk},
                                            headers=ROBLOX_HTTP_HEADERS, timeout=aiohttp.ClientTimeout(total=10)) as resp:
                        if resp.status != 200:
                            ROBLOX_API_ISSUES.append((int(time.time()), "Présence", f"HTTP {resp.status}"))
                            continue
                        data = await resp.json()
                except Exception as exc:
                    ROBLOX_API_ISSUES.append((int(time.time()), "Présence", type(exc).__name__))
                    log.warning("Présence Roblox indisponible : %r", exc)
                    continue
                for p in data.get("userPresences", []):
                    if p.get("userPresenceType") != 2:
                        continue
                    pid, rid = p.get("placeId"), p.get("rootPlaceId")
                    loc = str(p.get("lastLocation") or "").lower()
                    gname = str(ROBLOX_GAME_CONFIG.get("game_name") or "").lower()
                    if place_id in (pid, rid) or (pid is None and rid is None and "valmoria" in loc) or (gname and loc == gname):
                        if int(p["userId"]) not in in_game:
                            in_game.append(int(p["userId"]))
            in_game = in_game[:PLAYERS_MAX_SHOWN]
            now_ts = int(time.time())
            for uid in list(self._player_first_seen):
                if uid not in in_game:
                    self._player_first_seen.pop(uid, None)
            for uid in in_game:
                self._player_first_seen.setdefault(uid, now_ts)
            avatars = await self._batch_headshots(in_game)
            players = []
            for uid in in_game:
                u, d = names.get(uid, (None, None))
                players.append({"roblox_id": uid, "name": d or u or str(uid), "username": u,
                                "avatar": avatars.get(uid), "since_min": (now_ts - self._player_first_seen[uid]) // 60})
            self._players_cache = (time.monotonic(), players, total if isinstance(total, int) else None)
            return list(players), self._players_cache[2]

    async def _batch_headshots(self, ids: List[int]) -> Dict[int, Optional[str]]:
        out: Dict[int, Optional[str]] = {}
        now = time.monotonic()
        missing = []
        for uid in ids:
            c = self._headshot_batch_cache.get(uid)
            if c and now - c[0] < ROBLOX_HEADSHOT_CACHE_SECONDS and c[1]:
                out[uid] = c[1]
            else:
                missing.append(uid)
        if missing:
            try:
                session = await self._get_http_session()
                url = ("https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds="
                       + ",".join(map(str, missing)) + "&size=150x150&format=Png&isCircular=false")
                async with session.get(url, headers=ROBLOX_HTTP_HEADERS, timeout=aiohttp.ClientTimeout(total=10)) as resp:
                    if resp.status == 200:
                        for d in (await resp.json()).get("data", []):
                            if d.get("state") == "Completed" and d.get("imageUrl"):
                                out[int(d["targetId"])] = d["imageUrl"]
                                self._headshot_batch_cache[int(d["targetId"])] = (now, d["imageUrl"])
                    else:
                        ROBLOX_API_ISSUES.append((int(time.time()), "Miniatures", f"HTTP {resp.status}"))
            except Exception as exc:
                ROBLOX_API_ISSUES.append((int(time.time()), "Miniatures", type(exc).__name__))
        return out


class ConnectionManagerWWTest(AdminFeaturesMixin, commands.Cog):
    def __init__(self, bot: commands.Bot) -> None:
        self.bot      = bot
        self._load_cut = discord.utils.time_snowflake(datetime.now(timezone.utc)) - 1
        self._startup = {gid: asyncio.Event() for gid in SERVER_CONFIGS}
        self._ready_guilds = set()
        self.db_path  = DB_PATH

        # ── Renvoi automatique de TOUTE erreur vers un salon Discord ──
        # Voir DiscordErrorLogHandler : capte tout log.exception(...) /
        # log.error(...) du fichier (présent ET futur, sans avoir à
        # modifier chaque site un par un) et le renvoie vers
        # ERROR_LOG_CHANNEL_ID, en plus du log console habituel. Ajouté
        # une seule fois même si le cog est rechargé plusieurs fois
        # (?reload) pour ne pas dupliquer les envois.
        if not any(isinstance(h, DiscordErrorLogHandler) for h in log.handlers):
            log.addHandler(DiscordErrorLogHandler(bot))

        # ── Connexions SQLite persistantes (optimisation concurrence) ──
        # Un rédacteur et un lecteur query-only sont gardés ouverts pendant
        # la vie du cog. WAL permet aux SELECT de ne pas bloquer les writes ;
        # chaque connexion possède son verrou dédié.
        self._db: Optional[aiosqlite.Connection] = None
        self._db_reader: Optional[aiosqlite.Connection] = None
        self._db_open_lock = asyncio.Lock()
        self._db_write_lock = asyncio.Lock()
        self._db_read_lock = asyncio.Lock()
        # Passe à True dans cog_unload : empêche _read/_write de ROUVRIR
        # silencieusement une connexion SQLite après la fermeture (fuite de
        # connexion lors d'un ?reload si un callback tardif touchait la base).
        self._closing = False

        # Rate-limiter d'envoi PAR CANAL (voir _pace_outbound) : une
        # commande dans le canal A n'attend plus artificiellement à cause
        # d'un envoi tout juste fait dans le canal B. Les dicts sont créés
        # à la demande et purgés périodiquement par background_loop (voir
        # _prune_stale_caches) pour ne jamais grossir indéfiniment.
        self._send_locks: Dict[int, asyncio.Lock] = {}
        self._send_locks_guard = asyncio.Lock()
        self._last_outbound_ts_by_channel: Dict[int, float] = {}

        # Garde-fou pour empêcher la background_loop de se chevaucher
        self._loop_running = False

        # Verrous par (guild_id, user_id) : permet à plusieurs utilisateurs
        # / plusieurs serveurs d'utiliser les commandes EN MEME TEMPS sans
        # se marcher dessus. Deux utilisateurs différents (ou le même
        # utilisateur sur deux serveurs différents) ne s'attendent jamais
        # l'un l'autre.
        self._user_locks: Dict[Tuple[int, int], asyncio.Lock] = {}
        self._user_locks_guard = asyncio.Lock()

        # Session HTTP réutilisable pour les appels à l'API Roblox et pour
        # le téléchargement des images (avatar / décoration) à composer.
        self._http_session: Optional[aiohttp.ClientSession] = None

        # Cache des statistiques du jeu Roblox (évite de spammer l'API à
        # chaque connexion — voir ROBLOX_STATS_CACHE_SECONDS).
        self._roblox_game_stats_cache: Optional[Dict[str, object]] = None
        self._roblox_game_stats_cached_at: float = 0.0
        self._roblox_universe_id_cache: Optional[int] = None
        self._roblox_stats_lock = asyncio.Lock()
        self._roblox_profile_cache: Dict[int, Tuple[Dict[str, object], float]] = {}
        self._roblox_presence_cache: Dict[int, Tuple[dict, float]] = {}
        self._roblox_headshot_cache: Dict[int, Tuple[Optional[str], float]] = {}
        self._roblox_api_locks: Dict[Tuple[str, int], asyncio.Lock] = {}
        # Fetch_user en cours par user_id : les 3-4 appels concurrents d'un
        # même layout (avatar, badges, bannière, décoration) partagent UN
        # SEUL appel HTTP au lieu d'en faire chacun un (cache vide au départ).
        self._user_fetch_inflight: Dict[int, "asyncio.Future[Optional[discord.User]]"] = {}

        # Cache court-terme (voir USER_FETCH_CACHE_SECONDS) sur les fetch_user
        # complets, pour éviter les doubles appels HTTP redondants (banner +
        # décoration d'avatar utilisent tous les deux ce même fetch).
        self._user_fetch_cache: Dict[int, Tuple[Optional[discord.User], float]] = {}

        # Anti-abus sur le bouton pause/reprendre : dernier clic (temps
        # monotone) par (guild_id, user_id) — voir PAUSE_TOGGLE_COOLDOWN_SECONDS.
        self._pause_toggle_last_click: Dict[Tuple[int, int], float] = {}

        # Anti-abus sur le bouton « Options » (voir MENU_TOGGLE_COOLDOWN_SECONDS).
        self._menu_toggle_last_click: Dict[Tuple[int, int], float] = {}

        # Rafraîchissements « debounced » du message de connexion après un
        # réglage de personnalisation : une seule tâche en attente par
        # (guild_id, user_id) — voir _schedule_connection_refresh.
        self._pending_refresh_tasks: Dict[Tuple[int, int], asyncio.Task] = {}
        self._customize_drafts: Dict[Tuple[int, int], Dict[str, object]] = {}
        self._last_maintenance_mono: float = 0.0
        # Dernier refresh layout complet par (guild_id, user_id) — évite de
        # recomposer l'avatar toutes les 60 s (voir LAYOUT_REFRESH_INTERVAL_SECONDS).
        self._last_layout_refresh: Dict[Tuple[int, int], float] = {}

        # Anti-abus sur le bouton "Signaler un problème" : dernier envoi
        # (temps monotone) par user_id — voir REPORT_COOLDOWN_SECONDS.
        self._report_last_sent: Dict[int, float] = {}

        # Cache de la bannière par défaut déjà composée (avec/sans badge
        # Roblox) — voir _get_default_banner_attachment. Clé : bool
        # with_roblox_badge, valeur : bytes PNG déjà composés. Ne change
        # jamais tant que le process tourne (l'asset source ne change pas
        # en cours de route), donc composé une seule fois par variante.
        self._default_banner_bytes_cache: Dict[bool, bytes] = {}

        if not PIL_AVAILABLE:
            log.warning(
                "Pillow (PIL) n'est pas installé : la composition avatar + "
                "décoration + badge de statut sera désactivée. "
                "Installe-le avec : pip install Pillow"
            )

        log.info("ConnectionManagerWWTest initialisé")

    # ─────────────────────────────────────────
    # Concurrence : verrou par utilisateur/serveur
    # ─────────────────────────────────────────

    async def _get_user_lock(self, guild_id: int, user_id: int) -> asyncio.Lock:
        """
        Retourne (en le créant si besoin) le verrou associé à un couple
        (guild_id, user_id). Chaque utilisateur, sur chaque serveur, a son
        propre verrou : deux utilisateurs différents (ou le même utilisateur
        sur deux serveurs différents) ne s'attendent jamais l'un l'autre,
        ce qui permet au bot d'être utilisé par beaucoup de monde à la fois
        sans jamais mélanger les données entre deux exécutions simultanées.
        """
        key = (int(guild_id), int(user_id))
        async with self._user_locks_guard:
            lock = self._user_locks.get(key)
            if lock is None:
                lock = asyncio.Lock()
                self._user_locks[key] = lock
            return lock

    # ─────────────────────────────────────────
    # Helpers config serveur
    # ─────────────────────────────────────────

    def _get_server_config(self, guild_id: int) -> Optional[Dict[str, object]]:
        return SERVER_CONFIGS.get(int(guild_id))

    def _is_allowed_guild(self, guild_id: int) -> bool:
        return int(guild_id) in SERVER_CONFIGS

    def _get_connect_channel_id(self, guild_id: int) -> Optional[int]:
        cfg = self._get_server_config(guild_id)
        return cfg.get("connect_channel_id") if cfg else None

    def _get_disconnect_channel_id(self, guild_id: int) -> Optional[int]:
        cfg = self._get_server_config(guild_id)
        return cfg.get("disconnect_channel_id") if cfg else None

    def _get_server_banner_url(self, guild_id: int) -> Optional[str]:
        """
        Retourne l'URL de la bannière du SERVEUR (pas de l'utilisateur), en
        meilleure qualité possible, si elle est réellement disponible :
        celle configurée manuellement pour le serveur, sinon la bannière du
        serveur Discord lui-même. Utilisée uniquement en repli, si
        l'utilisateur lui-même n'a pas de bannière de profil.
        """
        cfg = self._get_server_config(guild_id)
        banner = cfg.get("banner_url") if cfg else None
        if banner:
            return str(banner)
        guild = self.bot.get_guild(int(guild_id))
        if guild and guild.banner:
            return self._best_quality_asset_url(guild.banner)
        return None

    def _get_premium_role_id(self, guild_id: int) -> Optional[int]:
        cfg = self._get_server_config(guild_id)
        role_id = cfg.get("premium_role_id") if cfg else None
        return int(role_id) if role_id else None

    def _get_display_role_id(self, guild_id: int) -> Optional[int]:
        cfg = self._get_server_config(guild_id)
        role_id = cfg.get("display_role_id") if cfg else None
        return int(role_id) if role_id else None

    def _format_role_display_line(self, guild_id: int) -> str:
        """
        Construit la ligne affichant le rôle Discord configuré pour ce
        serveur (SERVER_CONFIGS["display_role_id"]), affichée sous la
        ligne de statistiques du jeu (joueurs en jeu / visites / dernière
        mise à jour).

        IMPORTANT — AUCUN PING : une mention de rôle classique (<@&id>)
        déclenche normalement une notification à TOUS les membres du rôle
        dès l'envoi du message, y compris avec les Components V2. Pour
        afficher uniquement le NOM du rôle (avec sa couleur et son icône
        comme un vrai tag Discord) sans jamais notifier personne, deux
        conditions sont nécessaires ET suffisantes :
          1. Le message est envoyé/édité avec
             allowed_mentions=discord.AllowedMentions.none() (déjà fait
             partout dans ce cog, voir _send_layout_safe / _edit_layout_safe) ;
          2. Le texte contient bien la syntaxe de mention <@&role_id> —
             Discord affiche alors le tag visuel du rôle mais, comme il est
             explicitement exclu par allowed_mentions, aucune notification
             n'est envoyée aux membres de ce rôle.
        Si le rôle configuré est introuvable (supprimé, mauvais ID, ou
        aucun display_role_id défini pour ce serveur), on affiche
        simplement son nom en texte brut (sans mention cliquable) plutôt
        que de ne rien afficher ou de risquer un ping.
        """
        role_id = self._get_display_role_id(guild_id)
        if not role_id:
            return ""

        guild = self.bot.get_guild(int(guild_id))
        role = guild.get_role(role_id) if guild else None

        if role is not None:
            # <@&id> avec allowed_mentions=none() => tag visuel affiché,
            # mais AUCUNE notification envoyée aux membres du rôle.
            return f"\n-# <:IMG_9105:1504246687743344690> {role.mention}"

        # Rôle introuvable : on ne peut pas connaître son nom sans mention,
        # donc on n'affiche rien plutôt que d'afficher un ID brut illisible.
        return ""

    # ─────────────────────────────────────────
    # Base de données (connexion partagée, optimisée pour la concurrence)
    # ─────────────────────────────────────────

    async def _open_db(self) -> None:
        """Ouvre une connexion d'écriture et une connexion de lecture WAL."""
        if self._closing:
            raise RuntimeError("Ouverture SQLite refusée : le cog est en cours de déchargement.")
        async with self._db_open_lock:
            if self._db is not None and self._db_reader is not None:
                return
            writer: Optional[aiosqlite.Connection] = None
            reader: Optional[aiosqlite.Connection] = None
            try:
                writer = await aiosqlite.connect(self.db_path, timeout=30.0)
                writer.row_factory = aiosqlite.Row
                await writer.execute("PRAGMA journal_mode=WAL;")
                await writer.execute("PRAGMA synchronous=NORMAL;")
                await writer.execute("PRAGMA busy_timeout=15000;")
                await writer.execute("PRAGMA foreign_keys=ON;")
                await writer.execute("PRAGMA temp_store=MEMORY;")
                await writer.execute("PRAGMA wal_autocheckpoint=1000;")
                await writer.commit()

                # Connexion de lecture distincte : en mode WAL, les SELECT
                # peuvent avancer pendant qu'une écriture est en cours.
                reader = await aiosqlite.connect(self.db_path, timeout=30.0)
                reader.row_factory = aiosqlite.Row
                await reader.execute("PRAGMA busy_timeout=15000;")
                await reader.execute("PRAGMA query_only=ON;")
                await reader.commit()
                self._db, self._db_reader = writer, reader
                log.info("SQLite ouverte (WAL, lecteur séparé) : %s", self.db_path)
            except BaseException:
                for conn in (reader, writer):
                    if conn is not None:
                        try:
                            await conn.close()
                        except Exception:
                            pass
                raise

    async def _close_db(self) -> None:
        """Attend les lectures/écritures en cours puis ferme les deux connexions."""
        async with self._db_write_lock:
            async with self._db_read_lock:
                for attr in ("_db_reader", "_db"):
                    conn = getattr(self, attr, None)
                    if conn is not None:
                        try:
                            await conn.close()
                        except Exception:
                            log.exception("Erreur lors de la fermeture de %s.", attr)
                        setattr(self, attr, None)
                log.info("Connexions SQLite fermées.")

    async def _ensure_schema(self) -> None:
        """Applique des migrations SQLite versionnées et atomiques, sans ignorer d'erreur."""
        await self._open_db()
        assert self._db is not None

        async with self._db_write_lock:
            db = self._db
            if db is None:
                raise RuntimeError("SQLite indisponible pendant les migrations.")
            await db.execute(
                "CREATE TABLE IF NOT EXISTS schema_migrations ("
                "version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL)"
            )
            await db.commit()

            async def columns(table: str) -> set[str]:
                cur = await db.execute(f"PRAGMA table_info({table})")
                try:
                    return {str(row[1]) for row in await cur.fetchall()}
                finally:
                    await cur.close()

            async def add_missing_columns(table: str, definitions: Dict[str, str]) -> None:
                present = await columns(table)
                for name, definition in definitions.items():
                    if name not in present:
                        # Noms issus de dictionnaires constants internes, jamais de l'utilisateur.
                        await db.execute(f"ALTER TABLE {table} ADD COLUMN {name} {definition}")

            migrations = [
                (1, "core_connections_and_history"),
                (3, "private_reminder_preferences"),
                (4, "roblox_ownership_verification"),
                (5, "durable_session_replay"),
            ]
            for version, name in migrations:
                cur = await db.execute("SELECT 1 FROM schema_migrations WHERE version=?", (version,))
                already_applied = await cur.fetchone()
                await cur.close()
                if already_applied:
                    continue
                try:
                    await db.execute("BEGIN IMMEDIATE")
                    if version == 1:
                        await db.execute(
                            """
                            CREATE TABLE IF NOT EXISTS connections (
                                guild_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
                                count INTEGER NOT NULL DEFAULT 0, connected INTEGER NOT NULL DEFAULT 0,
                                connected_at INTEGER, last_change INTEGER, connection_msg_id INTEGER,
                                daily_time INTEGER NOT NULL DEFAULT 0, last_day TEXT NOT NULL DEFAULT '',
                                roblox_user_id INTEGER, roblox_username TEXT, roblox_display_name TEXT,
                                session_uid TEXT, paused INTEGER NOT NULL DEFAULT 0, paused_at INTEGER,
                                paused_seconds INTEGER NOT NULL DEFAULT 0, pause_count INTEGER NOT NULL DEFAULT 0,
                                custom_color INTEGER, show_badges INTEGER NOT NULL DEFAULT 1,
                                show_role INTEGER NOT NULL DEFAULT 1, show_banner INTEGER NOT NULL DEFAULT 1,
                                show_server_tag INTEGER NOT NULL DEFAULT 1, show_roblox INTEGER NOT NULL DEFAULT 1,
                                menu_open INTEGER NOT NULL DEFAULT 0,
                                card_order TEXT NOT NULL DEFAULT 'session_first',
                                card_style TEXT NOT NULL DEFAULT 'classic',
                                custom_banner_url TEXT, compact_mode INTEGER NOT NULL DEFAULT 0,
                                PRIMARY KEY (guild_id, user_id)
                            )
                            """
                        )
                        await add_missing_columns("connections", {
                            "connection_msg_id": "INTEGER",
                            "daily_time": "INTEGER NOT NULL DEFAULT 0",
                            "last_day": "TEXT NOT NULL DEFAULT ''",
                            "last_change": "INTEGER",
                            "connected_at": "INTEGER",
                            "count": "INTEGER NOT NULL DEFAULT 0",
                            "roblox_user_id": "INTEGER",
                            "roblox_username": "TEXT",
                            "roblox_display_name": "TEXT",
                            "session_uid": "TEXT",
                            "paused": "INTEGER NOT NULL DEFAULT 0",
                            "paused_at": "INTEGER",
                            "paused_seconds": "INTEGER NOT NULL DEFAULT 0",
                            "pause_count": "INTEGER NOT NULL DEFAULT 0",
                            "custom_color": "INTEGER",
                            "show_badges": "INTEGER NOT NULL DEFAULT 1",
                            "show_role": "INTEGER NOT NULL DEFAULT 1",
                            "show_banner": "INTEGER NOT NULL DEFAULT 1",
                            "show_server_tag": "INTEGER NOT NULL DEFAULT 1",
                            "show_roblox": "INTEGER NOT NULL DEFAULT 1",
                            "menu_open": "INTEGER NOT NULL DEFAULT 0",
                            "card_order": "TEXT NOT NULL DEFAULT 'session_first'",
                            "card_style": "TEXT NOT NULL DEFAULT 'classic'",
                            "custom_banner_url": "TEXT",
                            "compact_mode": "INTEGER NOT NULL DEFAULT 0",
                        })
                        await db.execute(
                            "CREATE INDEX IF NOT EXISTS idx_connections_guild_connected "
                            "ON connections (guild_id, connected)"
                        )
                        await db.execute(
                            "CREATE TABLE IF NOT EXISTS session_history ("
                            "id INTEGER PRIMARY KEY AUTOINCREMENT, session_uid TEXT NOT NULL UNIQUE, "
                            "guild_id INTEGER NOT NULL, user_id INTEGER NOT NULL, started_at INTEGER, "
                            "ended_at INTEGER NOT NULL, duration_effective_seconds INTEGER, "
                            "total_pause_seconds INTEGER NOT NULL DEFAULT 0, "
                            "pause_count INTEGER NOT NULL DEFAULT 0, end_reason TEXT NOT NULL)"
                        )
                        await db.execute(
                            "CREATE INDEX IF NOT EXISTS idx_session_history_user "
                            "ON session_history (guild_id, user_id, ended_at DESC, id DESC)"
                        )
                        await db.execute(
                            "CREATE INDEX IF NOT EXISTS idx_session_history_guild "
                            "ON session_history (guild_id, ended_at DESC, id DESC)"
                        )
                        await db.execute(
                            "UPDATE connections SET session_uid=lower(hex(randomblob(16))) "
                            "WHERE connected=1 AND session_uid IS NULL"
                        )
                    elif version == 3:
                        await db.execute(
                            "CREATE TABLE IF NOT EXISTS reminder_preferences ("
                            "guild_id INTEGER NOT NULL, user_id INTEGER NOT NULL, "
                            "enabled INTEGER NOT NULL DEFAULT 0, interval_minutes INTEGER NOT NULL DEFAULT 60, "
                            "last_sent_at INTEGER, last_attempt_at INTEGER, "
                            "PRIMARY KEY(guild_id, user_id))"
                        )
                        await db.execute(
                            "CREATE INDEX IF NOT EXISTS idx_reminder_enabled "
                            "ON reminder_preferences(enabled, guild_id, user_id)"
                        )
                    elif version == 4:
                        await db.execute(
                            "CREATE TABLE IF NOT EXISTS roblox_verifications ("
                            "guild_id INTEGER NOT NULL, user_id INTEGER NOT NULL, "
                            "roblox_user_id INTEGER NOT NULL, roblox_username TEXT NOT NULL, "
                            "verification_code TEXT NOT NULL, created_at INTEGER NOT NULL, "
                            "expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, "
                            "PRIMARY KEY(guild_id, user_id))"
                        )
                        await db.execute(
                            "CREATE INDEX IF NOT EXISTS idx_roblox_verification_expiry "
                            "ON roblox_verifications(expires_at)"
                        )
                    elif version == 5:
                        await db.execute("CREATE TABLE ww_checkpoint(guild_id INTEGER PRIMARY KEY, through_id INTEGER NOT NULL)")
                        await db.execute("CREATE TABLE ww_events(message_id INTEGER PRIMARY KEY, guild_id INTEGER NOT NULL, user_id INTEGER NOT NULL, result TEXT NOT NULL)")
                        await db.execute("CREATE INDEX ww_events_user ON ww_events(guild_id,user_id,message_id)")
                    await db.execute(
                        "INSERT INTO schema_migrations(version, name, applied_at) VALUES (?, ?, ?)",
                        (version, name, int(time.time())),
                    )
                    await db.commit()
                    log.info("Migration SQLite v%s appliquée : %s", version, name)
                except BaseException as exc:
                    try:
                        await db.rollback()
                    except Exception:
                        log.exception("Rollback impossible pour la migration SQLite v%s", version)
                    raise RuntimeError(
                        f"Migration SQLite v{version} ({name}) échouée ; démarrage interrompu."
                    ) from exc

            # Vérification finale : ne jamais démarrer avec un schéma partiel.
            required = {
                "connections": {
                    "guild_id", "user_id", "connected", "connected_at", "connection_msg_id",
                    "session_uid", "paused", "paused_at", "paused_seconds", "pause_count",
                    "custom_color", "show_badges", "show_role", "show_banner", "show_server_tag",
                    "show_roblox", "menu_open", "card_order", "card_style", "custom_banner_url", "compact_mode",
                },
                "session_history": {"session_uid", "guild_id", "user_id", "started_at", "ended_at", "end_reason"},
                "reminder_preferences": {"guild_id", "user_id", "enabled", "interval_minutes", "last_sent_at", "last_attempt_at"},
                "roblox_verifications": {"guild_id", "user_id", "roblox_user_id", "verification_code", "expires_at", "attempts"},
            }
            for table, expected in required.items():
                actual = await columns(table)
                missing = expected - actual
                if missing:
                    raise RuntimeError(f"Schéma SQLite incomplet : {table} manque {sorted(missing)}")
            log.info("Schéma SQLite prêt (migrations versionnées : %d).", len(migrations))

    async def _read(self, query: str, params: tuple = ()) -> List[aiosqlite.Row]:
        """
        Exécute une requête de LECTURE sur la connexion query-only dédiée.

        NOTE (blocage corrigé) : la version précédente appelait
        `_ensure_schema()` depuis ce wrapper en cas d'erreur SQL, MAIS
        `_ensure_schema` reprend à son tour `_db_write_lock` — ce qui
        levait une exception RuntimeError "deadlock detected" dès qu'une
        requête tombait en "no such column" pendant que ce verrou était
        déjà détenu. Toute réparation de schéma doit désormais être faite
        UNIQUEMENT dans cog_load, avant que ce wrapper ne soit utilisé.

        Le verrou de lecture protège le curseur de cette connexion dédiée ;
        les écritures sont isolées sur la connexion rédactrice et WAL assure
        la visibilité cohérente des commits. Les décisions métier sensibles
        restent protégées par les verrous utilisateur ou des UPDATE atomiques.
        """
        if (self._db is None or self._db_reader is None) and not self._closing:
            await self._open_db()
        if self._db_reader is None:
            raise RuntimeError("La connexion SQLite de lecture n'est pas ouverte.")
        async with self._db_read_lock:
            if self._db_reader is None:
                raise RuntimeError("La connexion SQLite de lecture a été fermée pendant l'attente.")
            cur = await self._db_reader.execute(query, params)
            try:
                return list(await cur.fetchall())
            finally:
                await cur.close()

    async def _write(self, query: str, params: tuple = (), *, require_change: bool = False) -> bool:
        """
        Exécute une requête d'ÉCRITURE sous le verrou d'écriture.

        NOTE (blocage corrigé) : la version précédente appelait
        `_ensure_schema()` depuis ce wrapper en cas d'erreur SQL, ce qui
        reprenait `_db_write_lock` déjà détenu — RuntimeError "deadlock
        detected". La réparation de schéma est désormais faite
        UNIQUEMENT dans cog_load ; si le schéma est absent/incomplet, cette
        méthode échoue explicitement (Rollback) pour ne jamais faire croire
        qu'une écriture a réussi alors qu'elle n'a pas été appliquée.
        """
        if self._db is None and not self._closing:
            await self._open_db()
        if self._db is None:
            raise RuntimeError("La base SQLite n'est pas ouverte (cog non chargé ou en cours de déchargement).")
        async with self._db_write_lock:
            if self._db is None:
                raise RuntimeError("La base SQLite a été fermée pendant l'attente du verrou.")
            try:
                async with self._db.execute(query, params) as cur:
                    changed = cur.rowcount > 0
                await self._db.commit()
                return changed if require_change else True
            except BaseException:
                try:
                    await self._db.rollback()
                except Exception as rb_exc:
                    log.warning("Rollback SQLite impossible après échec d'écriture : %r", rb_exc)
                raise

    # ─────────────────────────────────────────
    # Requêtes métier
    # ─────────────────────────────────────────

    async def is_connected(self, guild_id: int, user_id: int) -> bool:
        rows = await self._read(
            "SELECT connected FROM connections WHERE guild_id=? AND user_id=?",
            (guild_id, user_id),
        )
        if not rows:
            return False
        try:
            return int(rows[0]["connected"]) == 1
        except Exception:
            return False

    async def get_connection_time(self, guild_id: int, user_id: int) -> Optional[int]:
        rows = await self._read(
            "SELECT connected_at FROM connections WHERE guild_id=? AND user_id=?",
            (guild_id, user_id),
        )
        if not rows:
            return None
        val = rows[0]["connected_at"]
        return int(val) if val is not None else None

    async def get_pause_state(
        self, guild_id: int, user_id: int
    ) -> Tuple[bool, Optional[int], int, int]:
        """
        Renvoie (is_paused, paused_at, paused_seconds, pause_count) pour la
        session en cours de cet utilisateur sur ce serveur :
          - is_paused      : True si la session est actuellement en pause
          - paused_at      : timestamp du début de la pause en cours (None si pas en pause)
          - paused_seconds : cumul (en secondes) déjà passé en pause sur CETTE session,
                              pauses précédentes de la même session incluses
          - pause_count    : nombre de fois où CETTE session a déjà été mise
                              en pause (voir MAX_PAUSES_PER_SESSION)
        """
        rows = await self._read(
            "SELECT paused, paused_at, paused_seconds, pause_count "
            "FROM connections WHERE guild_id=? AND user_id=?",
            (guild_id, user_id),
        )
        if not rows:
            return False, None, 0, 0
        row = rows[0]
        is_paused = bool(int(row["paused"] or 0))
        paused_at = int(row["paused_at"]) if row["paused_at"] is not None else None
        paused_seconds = int(row["paused_seconds"] or 0)
        pause_count = int(row["pause_count"] or 0)
        return is_paused, paused_at, paused_seconds, pause_count

    async def set_pause_state(
        self,
        guild_id: int,
        user_id: int,
        *,
        paused: bool,
        paused_at: Optional[int],
        paused_seconds: int,
        pause_count: Optional[int] = None,
    ) -> None:
        """
        Écrit l'état de pause d'une session en cours.

        pause_count : si fourni, remplace la valeur stockée (utilisé
        uniquement au moment de la MISE en pause, pour l'incrémenter — voir
        handle_pause_toggle). Si None (valeur par défaut), la colonne n'est
        pas touchée, ce qui permet d'appeler cette fonction pour une simple
        reprise sans avoir à reformuler la requête SQL.
        """
        if pause_count is None:
            await self._write(
                """
                UPDATE connections
                SET paused = ?, paused_at = ?, paused_seconds = ?
                WHERE guild_id=? AND user_id=? AND connected=1
                """,
                (1 if paused else 0, paused_at, paused_seconds, guild_id, user_id),
            )
        else:
            await self._write(
                """
                UPDATE connections
                SET paused = ?, paused_at = ?, paused_seconds = ?, pause_count = ?
                WHERE guild_id=? AND user_id=? AND connected=1
                """,
                (1 if paused else 0, paused_at, paused_seconds, pause_count, guild_id, user_id),
            )

    async def get_effective_elapsed_seconds(
        self, guild_id: int, user_id: int, connected_at: Optional[int], now_ts: int
    ) -> int:
        """
        Temps de session "effectif" (réellement compté pour la durée
        minimale de 10 minutes et pour l'auto-déconnexion) : le temps
        écoulé depuis la connexion, MOINS tout le temps passé en pause sur
        cette session — y compris la pause en cours si elle n'est pas
        encore terminée.
        """
        if connected_at is None:
            return 0
        raw_elapsed = max(0, now_ts - int(connected_at))
        is_paused, paused_at, paused_seconds, _pause_count = await self.get_pause_state(guild_id, user_id)
        total_paused = paused_seconds
        if is_paused and paused_at is not None:
            total_paused += min(MAX_PAUSE_DURATION_SECONDS, max(0, now_ts - paused_at))
        return max(0, raw_elapsed - total_paused)

    async def get_user_prefs(self, guild_id: int, user_id: int) -> UserPrefs:
        """
        Préférences d'affichage (couleur, badges, rôle, bannière, tag de
        serveur, infos Roblox) + état du menu d'options. Valeurs par défaut
        si l'utilisateur n'a pas encore de ligne en base.
        """
        rows = await self._read(
            "SELECT custom_color, show_badges, show_role, show_banner, "
            "show_server_tag, show_roblox, menu_open, card_order, card_style, "
            "custom_banner_url, compact_mode "
            "FROM connections WHERE guild_id=? AND user_id=?",
            (guild_id, user_id),
        )
        if not rows:
            return UserPrefs()
        r = rows[0]

        def _flag(key: str, default: bool) -> bool:
            try:
                v = r[key]
                return default if v is None else bool(int(v))
            except Exception:
                return default

        try:
            color = int(r["custom_color"]) if r["custom_color"] is not None else None
        except Exception:
            color = None
        prefs = UserPrefs(
            custom_color=color,
            show_badges=_flag("show_badges", True),
            show_role=_flag("show_role", True),
            show_banner=_flag("show_banner", True),
            show_server_tag=_flag("show_server_tag", True),
            show_roblox=_flag("show_roblox", True),
            menu_open=_flag("menu_open", False),
            card_order=str(r["card_order"] or "session_first"),
            card_style=str(r["card_style"] or "classic"),
            custom_banner_url=str(r["custom_banner_url"]) if r["custom_banner_url"] else None,
            compact_mode=_flag("compact_mode", False),
        )
        draft = self._customize_drafts.get((int(guild_id), int(user_id)))
        if draft:
            safe = {key: value for key, value in draft.items() if key in PREF_ALL_COLUMNS}
            if safe:
                prefs = prefs._replace(**safe)
        return prefs

    async def set_user_prefs(
        self, guild_id: int, user_id: int, changes: Dict[str, object]
    ) -> bool:
        """
        Enregistre un ou plusieurs réglages. Les noms de colonnes sont
        vérifiés contre une liste blanche (PREF_ALL_COLUMNS) avant d'être
        placés dans la requête — les VALEURS restent, elles, toujours des
        paramètres liés.
        """
        sets: List[str] = []
        params: List[object] = []
        for column, value in changes.items():
            if column not in PREF_ALL_COLUMNS:
                log.warning("set_user_prefs : colonne refusée %r", column)
                continue
            if column == "custom_color":
                params.append(None if value is None else int(value))  # type: ignore[arg-type]
            elif column == "card_order":
                allowed = {"session_first", "status_first", "stats_first"}
                if str(value) not in allowed:
                    continue
                params.append(str(value))
            elif column == "card_style":
                allowed = {"classic", "minimal", "accent"}
                if str(value) not in allowed:
                    continue
                params.append(str(value))
            elif column == "custom_banner_url":
                banner = None if value is None else str(value).strip()
                if banner and (not banner.startswith("https://") or len(banner) > 500):
                    continue
                params.append(banner)
            else:
                params.append(1 if value else 0)
            sets.append(f"{column} = ?")
        if not sets:
            return False
        params.extend([guild_id, user_id])
        # CORRECTION (rév. 15) : require_change -> False si la ligne de session
        # n'existe pas (réglages non enregistrés), au lieu d'un faux succès.
        return await self._write(
            f"UPDATE connections SET {', '.join(sets)} WHERE guild_id=? AND user_id=?",
            tuple(params),
            require_change=True,
        )

    async def get_connection_msg_id(self, guild_id: int, user_id: int) -> Optional[int]:
        rows = await self._read(
            "SELECT connection_msg_id FROM connections WHERE guild_id=? AND user_id=?",
            (guild_id, user_id),
        )
        if not rows:
            return None
        val = rows[0]["connection_msg_id"]
        return int(val) if val is not None else None

    async def get_roblox_id_for_user(self, guild_id: int, user_id: int) -> Optional[int]:
        rows = await self._read(
            "SELECT roblox_user_id FROM connections WHERE guild_id=? AND user_id=?",
            (guild_id, user_id),
        )
        if not rows or rows[0]["roblox_user_id"] is None:
            return None
        try:
            return int(rows[0]["roblox_user_id"])
        except Exception:
            return None

    async def get_roblox_profile_for_user(
        self, guild_id: int, user_id: int
    ) -> Tuple[Optional[int], Optional[str], Optional[str]]:
        """
        Renvoie (roblox_user_id, roblox_username, roblox_display_name)
        déjà mémorisés pour cet utilisateur, sans appel réseau — voir
        set_roblox_id_for_user pour quand ces valeurs sont écrites.
        """
        rows = await self._read(
            "SELECT roblox_user_id, roblox_username, roblox_display_name "
            "FROM connections WHERE guild_id=? AND user_id=?",
            (guild_id, user_id),
        )
        if not rows:
            return None, None, None
        row = rows[0]
        rid = int(row["roblox_user_id"]) if row["roblox_user_id"] is not None else None
        return rid, row["roblox_username"], row["roblox_display_name"]

    async def set_roblox_id_for_user(
        self,
        guild_id: int,
        user_id: int,
        roblox_id: Optional[int],
        *,
        roblox_username: Optional[str] = None,
        roblox_display_name: Optional[str] = None,
        create_if_missing: bool = False,
    ) -> None:
        """
        Associe (ou dissocie si roblox_id est None) un identifiant Roblox à
        la session d'un utilisateur sur ce serveur. Utilisé quand
        l'utilisateur précise son pseudo Roblox en argument optionnel de
        `?tc <pseudo>` (voir _do_connect) — l'association est mémorisée en
        base et réutilisée automatiquement sur ses connexions suivantes
        tant qu'il ne la change pas.

        roblox_username / roblox_display_name : mémorisés en même temps
        que l'ID pour éviter un appel API resolve_roblox_username
        supplémentaire à chaque affichage de l'encart Roblox (voir
        _build_roblox_profile_card) — seules la présence en jeu et la
        photo de profil, qui changent en temps réel, sont re-récupérées à
        chaque fois.

        Ne modifie RIEN si l'utilisateur n'a pas encore de ligne en base
        (la commande ?tc écrit toujours la ligne de connexion avant
        d'appeler ceci, donc ce cas ne devrait normalement pas se
        produire ; ce garde-fou évite simplement une écriture silencieuse
        dans le vide si l'ordre des opérations changeait un jour).
        """
        if create_if_missing and roblox_id is not None:
            # Panneau « Roblox » : l'utilisateur peut n'avoir JAMAIS utilisé
            # ?tc sur ce serveur. CORRECTION : l'UPDATE seul ne touchait
            # alors aucune ligne mais le panneau affichait « associé ». On
            # crée une ligne neutre (connected=0, count=0 => la prochaine
            # connexion reste bien comptée comme « première connexion »).
            await self._write(
                "INSERT INTO connections (guild_id, user_id, roblox_user_id, roblox_username, roblox_display_name) "
                "VALUES (?, ?, ?, ?, ?) "
                "ON CONFLICT(guild_id, user_id) DO UPDATE SET "
                "roblox_user_id=excluded.roblox_user_id, "
                "roblox_username=excluded.roblox_username, "
                "roblox_display_name=excluded.roblox_display_name",
                (guild_id, user_id, roblox_id, roblox_username, roblox_display_name),
            )
            return
        await self._write(
            "UPDATE connections SET roblox_user_id=?, roblox_username=?, roblox_display_name=? "
            "WHERE guild_id=? AND user_id=?",
            (roblox_id, roblox_username, roblox_display_name, guild_id, user_id),
        )

    async def get_current_connected_count(self, guild_id: int) -> int:
        """Nombre d'utilisateurs actuellement connectés sur ce serveur."""
        rows = await self._read(
            "SELECT COUNT(*) AS cnt FROM connections WHERE guild_id=? AND connected=1",
            (guild_id,),
        )
        if not rows:
            return 0
        try:
            return int(rows[0]["cnt"])
        except Exception:
            return 0

    async def is_first_connection(self, guild_id: int, user_id: int) -> bool:
        """
        Renvoie True s'il s'agit de la toute première connexion de cet
        utilisateur sur CE serveur (count vaut 0 ou la ligne n'existe pas
        encore avant l'incrémentation faite dans set_connection).
        """
        rows = await self._read(
            "SELECT count FROM connections WHERE guild_id=? AND user_id=?",
            (guild_id, user_id),
        )
        if not rows:
            return True
        try:
            return int(rows[0]["count"]) == 0
        except Exception:
            return True

    async def _list_connected(self) -> List[ConnectedEntry]:
        """Retourne tous les utilisateurs actuellement connectés."""
        rows = await self._read(
            """
            SELECT guild_id, user_id, connected_at, connection_msg_id
            FROM connections
            WHERE connected = 1
            """
        )
        if not rows:
            return []

        results: List[ConnectedEntry] = []
        for r in rows:
            try:
                results.append(
                    ConnectedEntry(
                        guild_id=int(r["guild_id"]),
                        user_id=int(r["user_id"]),
                        connected_at=int(r["connected_at"]) if r["connected_at"] is not None else None,
                        msg_id=int(r["connection_msg_id"]) if r["connection_msg_id"] is not None else None,
                    )
                )
            except Exception as exc:
                log.warning("Ligne connections ignorée (valeurs invalides) : %r", exc)
                continue
        return results

    @commands.Cog.listener()
    async def on_disconnect(self):
        self._ready_guilds.clear()
        for gate in self._startup.values():
            gate.clear()

    async def _recover_guild(self, guild, cut):
        """Fusion de deux flux paginés : mémoire bornée, ordre des snowflakes Discord."""
        gid = guild.id
        rows = await self._read('SELECT through_id FROM ww_checkpoint WHERE guild_id=?',(gid,))
        if not rows:
            # Aucune frontière fiable avec les anciennes versions : ne pas recréditer le passé.
            await self._write('INSERT OR IGNORE INTO ww_checkpoint VALUES(?,?)',(gid,cut))
            return
        after = rows[0][0]
        if cut <= after:
            return
        streams = []
        for cid in dict.fromkeys((self._get_connect_channel_id(gid), self._get_disconnect_channel_id(gid))):
            channel = guild.get_channel(cid) or await self.bot.fetch_channel(cid)
            perm = channel.permissions_for(guild.me)
            if channel.guild.id != gid or not perm.view_channel or not perm.read_message_history:
                raise PermissionError(f'Historique non accessible : serveur {gid}, salon {cid}')
            streams.append(channel.history(limit=None,oldest_first=True,after=discord.Object(id=after),
                                           before=discord.Object(id=cut+1)).__aiter__())
        async def advance(mid):
            await self._write('UPDATE ww_checkpoint SET through_id=? WHERE guild_id=? AND through_id<?',(mid,gid,mid))

        scanned = 0
        heads = [await anext(it,None) for it in streams]
        while any(x is not None for x in heads):
            idx = min((i for i,x in enumerate(heads) if x is not None),key=lambda i:heads[i].id)
            msg = heads[idx]
            await self._recover_message(msg)
            scanned += 1
            if scanned % RECOVERY_CHECKPOINT_MESSAGES == 0:
                await advance(msg.id)
            heads[idx] = await anext(streams[idx],None)
        await advance(cut)
        # Les messages derrière la frontière validée ne seront plus relus ; conserver les diagnostics 30 jours.
        expiry = discord.utils.time_snowflake(datetime.fromtimestamp(time.time()-30*86400, timezone.utc))
        await self._write('DELETE FROM ww_events WHERE guild_id=? AND message_id<?',(gid,min(expiry,cut)))

    async def _sync_guild(self, guild):
        gid = guild.id
        first = not self._startup[gid].is_set()
        lag = 0 if first or gid not in self._ready_guilds else 60
        cut = discord.utils.time_snowflake(datetime.fromtimestamp(time.time()-lag,timezone.utc)) - 1
        try:
            if not self.bot.intents.message_content:
                raise PermissionError('Intent message_content désactivé')
            await self._recover_guild(guild,cut)
            if self.bot.is_ready():
                self._ready_guilds.add(gid)
        except Exception as exc:
            self._ready_guilds.discard(gid)
            log.warning('Reprise différée : serveur=%s (%s). Point de reprise conservé.',gid,exc)
        finally:
            self._startup[gid].set()

    async def _recover_message(self, msg):
        parsed = self._parse_connection_command(msg)
        if not parsed or msg.webhook_id:
            return
        action, arg = parsed
        uid = msg.author.id
        # Ne jamais rejouer une délégation, une vérification, ni déduire la version initiale d’un message édité.
        skip = 'commande_modifiee' if msg.edited_at else ('argument_a_verifier' if arg else None)
        # Une livraison directe déjà validée n’exige aucune vérification réseau.
        if await self._read('SELECT 1 FROM ww_events WHERE message_id=?',(msg.id,)):
            return
        member = msg.guild.get_member(uid)
        if not skip and member is None:
            try:
                member = await msg.guild.fetch_member(uid)
            except discord.NotFound:
                skip = 'membre_absent'
        if getattr(member, 'joined_at', None) and member.joined_at > msg.created_at:
            skip = 'ancienne_adhesion'
        lock = await self._get_user_lock(msg.guild.id, uid)
        async with lock:
            await self._apply_event(msg, uid, action, skip=skip)

    async def _apply_event(self, msg, uid, action, *, forced=False, skip=None):
        """Un message = une décision durable, atomique avec la session et son archive."""
        gid, mid = msg.guild.id, msg.id
        ts = int(msg.created_at.timestamp())
        async with self._db_write_lock:
            db = self._db
            if db is None:
                raise RuntimeError('SQLite fermée')
            async def one(query, args):
                async with db.execute(query, args) as cur:
                    return await cur.fetchone()
            try:
                await db.execute('BEGIN IMMEDIATE')
                if await one('SELECT 1 FROM ww_events WHERE message_id=?',(mid,)):
                    await db.rollback()
                    return 'relecture', None
                row = await one('SELECT * FROM connections WHERE guild_id=? AND user_id=?',(gid,uid))
                active = bool(row and row['connected'])
                start = row['connected_at'] if active else None
                snap = None
                status = skip
                # SQLite accepte du texte dans une colonne INTEGER. Isoler la ligne
                # fautive avant tout calcul, sans bloquer le rattrapage du serveur.
                if not status and row is not None and (
                    row['connected'] not in (0, 1) or
                    any(not isinstance(row[k], int) or row[k] < 0 for k in
                        ('count','daily_time','paused_seconds','pause_count')) or
                    any(row[k] is not None and not isinstance(row[k], int) for k in
                        ('connected_at','last_change','paused_at')) or row['paused'] not in (0,1)
                ):
                    status = 'session_incoherente'
                if not status and active and await one(
                    'SELECT 1 FROM session_history WHERE session_uid=?',(row['session_uid'],)):
                    status = 'session_deja_archivee'
                if not status and ((row and (row['last_change'] or 0)>ts) or await one(
                    'SELECT 1 FROM ww_events WHERE guild_id=? AND user_id=? AND message_id>? AND result IN (?,?,?) LIMIT 1',
                    (gid,uid,mid,'connexion','deconnexion','trop_court'))):
                    status = 'evenement_tardif'
                if not status and active and (not isinstance(start,int) or not 0 < start <= ts or
                    not row['session_uid'] or row['paused_seconds'] < 0 or row['paused_seconds'] > ts-start or
                    bool(row['paused']) != (row['paused_at'] is not None) or
                    (row['paused'] and not start <= row['paused_at'] <= ts)):
                    status = 'session_incoherente'
                if not status and active:
                    pause = row['paused_seconds']
                    if row['paused']:
                        running = min(ts-row['paused_at'],MAX_PAUSE_DURATION_SECONDS)
                        pause += running
                        if ts-row['paused_at'] >= MAX_PAUSE_DURATION_SECONDS:
                            await db.execute('UPDATE connections SET paused=0,paused_at=NULL,paused_seconds=? WHERE guild_id=? AND user_id=?',(pause,gid,uid))
                    deadline = start + pause + int(AUTO_DISCONNECT_HOURS*3600)
                    if ts >= deadline:
                        await self._archive_locked(gid,uid,END_REASON_AUTO,deadline)
                        active = False
                if not status and action == 'connect':
                    if active:
                        status = 'deja_connecte'
                    else:
                        await db.execute("""INSERT INTO connections(guild_id,user_id,count,connected,connected_at,last_change,session_uid)
                            VALUES(?,?,1,1,?,?,?) ON CONFLICT(guild_id,user_id) DO UPDATE SET count=count+1,
                            connected=1, connected_at=excluded.connected_at,last_change=excluded.last_change,
                            session_uid=excluded.session_uid,connection_msg_id=NULL,paused=0,paused_at=NULL,
                            paused_seconds=0,pause_count=0,menu_open=0""",(gid,uid,ts,ts,str(mid)))
                        await db.execute('UPDATE reminder_preferences SET last_sent_at=NULL,last_attempt_at=NULL WHERE guild_id=? AND user_id=?',(gid,uid))
                        status = 'connexion'
                elif not status and action == 'disconnect':
                    if not active:
                        status = 'deconnexion_sans_session'
                    else:
                        elapsed = ts-start-pause
                        if elapsed < MIN_SESSION_SECONDS and msg.author.id != BOT_OWNER_ID:
                            status = 'trop_court'
                            snap = {'remaining': MIN_SESSION_SECONDS-elapsed}
                        else:
                            snap = await self._archive_locked(gid,uid,END_REASON_FORCED if forced else END_REASON_MANUAL,ts)
                            status = 'deconnexion'
                await db.execute('INSERT INTO ww_events VALUES(?,?,?,?)',(mid,gid,uid,status))
                await db.commit()
            except BaseException:
                await db.rollback()
                raise
        if status not in ('connexion','deconnexion'):
            log.info('Diagnostic session : %s (serveur=%s message=%s)',status,gid,mid)
        return status, snap

    async def set_connection(
        self,
        guild_id: int,
        user_id: int,
        connect: bool,
        connection_msg_id: Optional[int] = None,
        connected_at_ts: Optional[int] = None,
    ) -> None:
        """Met à jour (ou crée) l'entrée de connexion d'un utilisateur."""
        if not connect:
            await self.finish_session(guild_id, user_id, reason=END_REASON_MANUAL)
            return
        ts = int(time.time()) if connected_at_ts is None else int(connected_at_ts)
        if not 0 < ts <= int(time.time()):
            raise ValueError('Date de connexion invalide')
        async with self._db_write_lock:
            db = self._db
            if db is None:
                raise RuntimeError('SQLite fermée')
            try:
                await db.execute('BEGIN IMMEDIATE')
                async with db.execute("""INSERT INTO connections(guild_id,user_id,count,connected,connected_at,
                    last_change,connection_msg_id,session_uid) VALUES(?,?,1,1,?,?,?,?)
                    ON CONFLICT(guild_id,user_id) DO UPDATE SET connected=1,count=count+1,
                    connected_at=excluded.connected_at,last_change=excluded.last_change,
                    connection_msg_id=excluded.connection_msg_id,session_uid=excluded.session_uid,
                    paused=0,paused_at=NULL,paused_seconds=0,pause_count=0,menu_open=0
                    WHERE connections.connected=0 AND COALESCE(connections.last_change,0)<=excluded.connected_at""",
                    (guild_id,user_id,ts,ts,connection_msg_id,uuid.uuid4().hex)) as cur:
                    changed = cur.rowcount
                if changed:
                    await db.execute('UPDATE reminder_preferences SET last_sent_at=NULL,last_attempt_at=NULL WHERE guild_id=? AND user_id=?',(guild_id,user_id))
                await db.commit()
            except BaseException:
                await db.rollback()
                raise

    async def finish_session(
        self,
        guild_id: int,
        user_id: int,
        *,
        reason: str,
        ended_at: Optional[int] = None,
    ) -> Optional[Dict[str, object]]:
        """
        Clôture ATOMIQUEMENT une session active et l'archive dans la table
        session_history (nouveau). Remplace progressivement les appels à
        set_connection(False) pour toute fin de session : l'archive de
        l'historique et la mise à zéro de l'état actuel sont faites dans la
        MÊME transaction, ce qui garantit :
          • aucune archive orpheline (si la ligne de connexion a déjà
            été remise à zéro, la requête UPDATE ... connected=1 ne
            touche rien, et l'INSERT est rollback) ;
          • aucune double archive (le session_uid est UNIQUE en base, un
            doublon déclencherait un rollback) ;
          • aucune perte de pause (l'instantané de pause est lu AVANT la
            remise à zéro, contrairement à la version précédente où
            set_connection(False) remettait paused à 0 avant que
            _build_disconnect_layout ne relise des pauses déjà à zéro).

        Renvoie un dict snapshot avec started_at, ended_at,
        duration_effective_seconds, total_pause_seconds, pause_count et
        end_reason, à utiliser pour construire la fiche de déconnexion
        SANS relire les pauses depuis la base (elles ont été remises à
        zéro ici). Renvoie None si la session n'était plus active (déjà
        clôturée par un autre chemin — aucune action, aucune archive).

        IMPORTANT (ne pas utiliser _read/_write ici) : ce sont des
        wrappers qui prennent _db_write_lock ; les appeler depuis cette
        méthode qui détient déjà ce verrou provoquerait un interblocage.
        Toutes les requêtes SQL internes sont donc faites directement sur
        self._db, dans UNE transaction explicite, sans appel réseau.
        """
        if reason not in {END_REASON_MANUAL, END_REASON_AUTO, END_REASON_FORCED, END_REASON_GUILD_LEFT}:
            raise ValueError(f"Motif de fin de session invalide : {reason!r}")
        if self._db is None and not self._closing:
            await self._open_db()
        if self._db is None:
            raise RuntimeError("La base SQLite n'est pas ouverte (cog non chargé ou en cours de déchargement).")

        async with self._db_write_lock:
            if self._db is None:
                raise RuntimeError("La base SQLite a été fermée pendant l'attente du verrou.")
            try:
                await self._db.execute("BEGIN IMMEDIATE")

                result = await self._archive_locked(guild_id, user_id, reason, ended_at)
                await self._db.commit()
                return result

            except BaseException:
                try:
                    await self._db.rollback()
                except Exception as rb_exc:
                    log.warning("Rollback SQLite impossible dans finish_session : %r", rb_exc)
                raise

    async def _archive_locked(self, guild_id, user_id, reason, ended_at):
        """Archive dans la transaction de l’appelant, sans commit interne."""
        cursor = await self._db.execute(
            "SELECT * FROM connections WHERE guild_id=? AND user_id=? AND connected=1",
            (guild_id, user_id),
        )
        try:
            row = await cursor.fetchone()
        finally:
            await cursor.close()

        if row is None:
            return None

        snapshot: Dict[str, object] = dict(row)
        end = int(time.time()) if ended_at is None else int(ended_at)
        start = int(row["connected_at"]) if row["connected_at"] is not None else None

        if start is None or not 0 < start <= end:
            raise ValueError("Clôture refusée : début manquant ou postérieur à la fin.")

        # Instantané de pause, lu AVANT la remise à zéro (correction
        # du bug "perte de pause" signalé) : on calcule le total
        # cumulé en incluant la pause EN COURS si elle est active.
        paused_seconds = max(0, int(row["paused_seconds"] or 0))
        if row["paused"] and row["paused_at"] is not None:
            paused_seconds += min(MAX_PAUSE_DURATION_SECONDS, max(0, end - int(row["paused_at"])))

        effective: Optional[int] = None
        if start is not None:
            raw_seconds = max(0, end - start)
            paused_seconds = min(paused_seconds, raw_seconds)
            effective = raw_seconds - paused_seconds

        session_uid = row["session_uid"] or uuid.uuid4().hex
        pause_count = max(0, int(row["pause_count"] or 0))
        day = datetime.fromtimestamp(end, tz=timezone.utc).strftime("%Y-%m-%d")

        # Conserve le calcul quotidien existant (daily_time / last_day).
        daily_time = int(row["daily_time"] or 0) if row["last_day"] == day else 0
        daily_time += effective or 0

        await self._db.execute(
            """
            INSERT INTO session_history (
                session_uid, guild_id, user_id,
                started_at, ended_at,
                duration_effective_seconds,
                total_pause_seconds, pause_count, end_reason
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                session_uid, guild_id, user_id,
                start, end, effective,
                paused_seconds, pause_count, reason,
            ),
        )

        await self._db.execute(
            """
            UPDATE connections
            SET connected         = 0,
                last_change       = ?,
                connection_msg_id = NULL,
                daily_time        = ?,
                last_day          = ?,
                paused            = 0,
                paused_at         = NULL,
                paused_seconds    = 0,
                pause_count       = 0,
                menu_open         = 0,
                session_uid       = NULL
            WHERE guild_id=? AND user_id=? AND connected=1
            """,
            (end, daily_time, day, guild_id, user_id),
        )

        snapshot.update({
            "session_uid": session_uid,
            "started_at": start,
            "ended_at": end,
            "duration_effective_seconds": effective,
            "total_pause_seconds": paused_seconds,
            "pause_count": pause_count,
            "end_reason": reason,
        })
        return snapshot

    async def wipe_user_for_guild(self, guild_id: int, user_id: int) -> None:
        """Supprime atomiquement les données locales d'un utilisateur sur un seul serveur."""
        if self._db is None and not self._closing:
            await self._open_db()
        if self._db is None:
            raise RuntimeError("SQLite indisponible pendant le nettoyage du membre.")
        async with self._db_write_lock:
            try:
                await self._db.execute("BEGIN IMMEDIATE")
                await self._db.execute("DELETE FROM ww_events WHERE guild_id=? AND user_id=?", (guild_id,user_id))
                await self._db.execute("DELETE FROM connections WHERE guild_id=? AND user_id=?", (guild_id, user_id))
                await self._db.execute("DELETE FROM session_history WHERE guild_id=? AND user_id=?", (guild_id, user_id))
                await self._db.execute("DELETE FROM reminder_preferences WHERE guild_id=? AND user_id=?", (guild_id, user_id))
                await self._db.execute("DELETE FROM roblox_verifications WHERE guild_id=? AND user_id=?", (guild_id, user_id))
                await self._db.commit()
            except BaseException:
                try:
                    await self._db.rollback()
                except Exception:
                    log.exception("Rollback impossible pendant wipe_user_for_guild.")
                raise
        self._customize_drafts.pop((int(guild_id), int(user_id)), None)
        log.info("Données supprimées atomiquement pour user=%s sur guild=%s uniquement.", user_id, guild_id)

    # ─────────────────────────────────────────
    # Utilitaires généraux
    # ─────────────────────────────────────────

    @staticmethod
    def _truncate(text: Optional[str], limit: int = 3800) -> str:
        if text is None:
            return "N/A"
        s = str(text)
        return s if len(s) <= limit else s[: limit - 1] + "…"

    @staticmethod
    def _format_duration(seconds: Optional[float]) -> str:
        """Formate une durée en secondes en chaîne lisible."""
        if seconds is None:
            return "inconnu"
        seconds = max(0, int(seconds))
        days, rem = divmod(seconds, 86400)
        hours, rem = divmod(rem, 3600)
        minutes, secs = divmod(rem, 60)
        parts = []
        if days:
            parts.append(f"{days}j")
        if hours:
            parts.append(f"{hours}h")
        if minutes:
            parts.append(f"{minutes}min")
        if secs or not parts:
            parts.append(f"{secs}s")
        return " ".join(parts)

    @staticmethod
    def _format_ts(ts: int) -> str:
        try:
            return datetime.fromtimestamp(int(ts), tz=timezone.utc).strftime("%d/%m/%Y %H:%M:%S UTC")
        except Exception:
            return str(ts)

    @staticmethod
    def _format_number_fr(n: Optional[float]) -> str:
        """Formate un nombre avec des espaces comme séparateurs de milliers (style FR)."""
        if n is None:
            return "inconnu"
        try:
            return f"{int(n):,}".replace(",", " ")
        except Exception:
            return str(n)

    async def _get_send_lock(self, channel_id: int) -> asyncio.Lock:
        """Retourne (en le créant si besoin) le verrou d'envoi propre à un canal."""
        async with self._send_locks_guard:
            lock = self._send_locks.get(channel_id)
            if lock is None:
                lock = asyncio.Lock()
                self._send_locks[channel_id] = lock
            return lock

    async def _pace_outbound(self, channel_id: int) -> None:
        """
        Impose un délai minimum entre deux envois Discord dans UN MÊME
        CANAL (anti rate-limit doux).

        OPTIMISATION VITESSE (important) : ce throttle était auparavant
        GLOBAL à toute l'instance du cog (un seul verrou, un seul
        timestamp partagé par tous les canaux et tous les serveurs). Deux
        utilisateurs différents, sur deux serveurs ou deux canaux
        différents, pouvaient donc s'attendre artificiellement l'un
        l'autre (jusqu'à MIN_OUTBOUND_INTERVAL_SECS de délai ajouté),
        alors que le rate-limit Discord réel s'applique par route/canal,
        pas globalement au bot pour ce type d'envoi. Le throttle est donc
        maintenant scopé PAR CANAL : deux commandes qui n'écrivent pas au
        même endroit ne se bloquent plus jamais entre elles.
        """
        lock = await self._get_send_lock(channel_id)
        async with lock:
            now     = time.monotonic()
            last_ts = self._last_outbound_ts_by_channel.get(channel_id, 0.0)
            elapsed = now - last_ts
            wait    = MIN_OUTBOUND_INTERVAL_SECS - elapsed
            if wait > 0:
                await asyncio.sleep(wait)
            self._last_outbound_ts_by_channel[channel_id] = time.monotonic()

    async def _get_channel_safe(
        self, channel_id: int
    ) -> Optional[discord.abc.GuildChannel]:
        channel = self.bot.get_channel(channel_id)
        if channel is not None:
            return channel
        try:
            return await self.bot.fetch_channel(channel_id)
        except (discord.NotFound, discord.Forbidden):
            return None
        except Exception:
            log.exception("Erreur fetch_channel(%s)", channel_id)
            return None

    async def _fetch_message_safe(
        self,
        channel: discord.abc.Messageable,
        message_id: int,
    ) -> Optional[discord.Message]:
        try:
            return await channel.fetch_message(message_id)
        except discord.NotFound:
            return None  # Seul un 404 confirme que la fiche doit être recréée.

    async def _fetch_message_quiet(
        self,
        channel: discord.abc.Messageable,
        message_id: int,
    ) -> Optional[discord.Message]:
        """Comme _fetch_message_safe, mais une erreur réseau / de permission
        renvoie None (avec un avertissement) au lieu de lever. À utiliser
        quand la session est DÉJÀ archivée : un simple souci d'édition de la
        fiche ne doit pas faire croire à un échec de la déconnexion."""
        try:
            return await channel.fetch_message(message_id)
        except discord.NotFound:
            return None
        except discord.HTTPException as exc:
            log.warning("Lecture du message %s impossible : %r", message_id, exc)
            return None

    async def _send_layout_safe(
        self,
        channel: discord.abc.Messageable,
        layout: ui.LayoutView,
        file: Optional[discord.File] = None,
        files: Optional[List[discord.File]] = None,
    ) -> Optional[discord.Message]:
        """
        Envoie un layout, avec un ou plusieurs fichiers joints (avatar
        composé ET/OU bannière par défaut — voir _get_default_banner_attachment).
        `file` (singulier) reste accepté pour compatibilité ; `files`
        (liste) permet d'en joindre plusieurs à la fois. Les deux peuvent
        être combinés : tout fichier non None est envoyé.
        """
        try:
            channel_id = getattr(channel, "id", 0)
            await self._pace_outbound(channel_id)
            all_files = [f for f in (files or []) if f is not None]
            if file is not None:
                all_files.append(file)
            _detach_layout(layout)
            kwargs = {"view": layout, "allowed_mentions": discord.AllowedMentions.none()}
            if all_files:
                kwargs["files"] = all_files
            return await channel.send(**kwargs)
        except (discord.Forbidden, discord.HTTPException):
            log.exception("Impossible d'envoyer le layout dans %s", channel)
            return None
        except Exception:
            log.exception("Erreur inattendue envoi layout")
            return None

    async def _edit_layout_safe(
        self,
        message: discord.Message,
        layout: ui.LayoutView,
        files: Optional[List[discord.File]] = None,
    ) -> bool:
        """
        Édite un message existant pour lui appliquer un nouveau layout Components V2.

        ── Correction : support de la mise à jour des pièces jointes ──
        Avant, cette méthode ne passait que `view=layout` à `message.edit`,
        sans jamais mettre à jour les pièces jointes (avatar composé,
        bannière par défaut). L'avatar du message restait donc figé à celui
        du moment de l'envoi initial, même si l'utilisateur avait changé
        d'avatar entre-temps. Si des fichiers sont fournis, ils sont
        maintenant passés à `attachments` pour remplacer les anciens.
        """
        try:
            _detach_layout(layout)
            kwargs: dict = {"view": layout, "allowed_mentions": discord.AllowedMentions.none()}
            if files:
                kwargs["attachments"] = files
            await message.edit(**kwargs)
            return True
        except (discord.NotFound, discord.Forbidden):
            return False
        except Exception:
            log.exception("Erreur edit message %s", message.id)
            return False

    async def _send_view_safe(
        self,
        channel: discord.abc.Messageable,
        layout: ui.LayoutView,
        delete_after: Optional[float] = None,
        files: Optional[List[discord.File]] = None,
    ) -> Optional[discord.Message]:
        """Envoie un layout Components V2 (fichiers optionnels), avec suppression différée optionnelle."""
        try:
            channel_id = getattr(channel, "id", 0)
            await self._pace_outbound(channel_id)
            kwargs: dict = {
                "view": layout,
                "delete_after": delete_after,
                "allowed_mentions": discord.AllowedMentions.none(),
            }
            clean_files = [f for f in (files or []) if f is not None]
            if clean_files:
                kwargs["files"] = clean_files
            return await channel.send(**kwargs)
        except (discord.Forbidden, discord.HTTPException):
            log.exception("Impossible d'envoyer le layout dans %s", channel)
            return None
        except Exception:
            log.exception("Erreur inattendue envoi layout simple")
            return None

    async def _send_error_layout(
        self,
        destination: discord.abc.Messageable,
        text: str,
        *,
        preview: Preview = None,
    ) -> None:
        """Message d'erreur en Components V2 (image d'aperçu optionnelle en tête)."""
        layout = NoticeLayout(
            text,
            title="<a:IMG_5810:1424851553852063774> Erreur",
            color=COLOR_ERROR,
            footer=True,
            preview=preview,
        )
        await self._send_view_safe(
            destination, layout, delete_after=ERROR_EMBED_DELETE_AFTER, files=(preview_files(preview) or None)
        )

    async def _send_notice_layout(
        self,
        destination: discord.abc.Messageable,
        text: str,
        *,
        title: str,
        color: int = COLOR_NORMAL,
    ) -> None:
        """Message d'INFORMATION (titre neutre) — CORRECTION : les confirmations
        (ex. code Roblox envoyé en MP) n'apparaissent plus comme une « Erreur »."""
        layout = NoticeLayout(text, title=title, color=color, footer=True)
        await self._send_view_safe(destination, layout, delete_after=ERROR_EMBED_DELETE_AFTER)

    # ─────────────────────────────────────────
    # Avatar / bannière en meilleure qualité + statut Discord + décoration (PIL)
    # ─────────────────────────────────────────

    async def _get_http_session(self) -> aiohttp.ClientSession:
        if self._http_session is None or self._http_session.closed:
            self._http_session = aiohttp.ClientSession()
        return self._http_session

    @staticmethod
    def _best_quality_asset_url(asset: "discord.Asset") -> str:
        """
        Renvoie l'URL d'un asset Discord (avatar ou bannière) à une bonne
        qualité, SANS demander plus de pixels que nécessaire :
          • si l'asset est ANIMÉ (GIF, cas des avatars "Nitro"), on force
            le format .gif (seul format qui conserve l'animation) ET on
            demande une taille CDN réduite (ASSET_ANIMATED_SIZE) — chaque
            frame supplémentaire d'un GIF coûte cher à télécharger ET à
            recomposer avec PIL, donc limiter la résolution ici accélère
            nettement la réponse du bot sans perte visible (l'avatar
            n'est de toute façon jamais affiché à pleine résolution dans
            Discord) ;
          • sinon (asset statique), on force le format .png (sans perte,
            meilleur que le .webp par défaut) à une taille (ASSET_BEST_SIZE)
            confortablement plus grande que ce qui sera réellement affiché,
            mais sans excès inutile.
        En cas d'échec sur un asset trop ancien / non re-formattable, on
        retombe simplement sur l'URL par défaut de l'asset (jamais d'erreur
        remontée à l'utilisateur pour un simple problème de qualité).
        """
        try:
            is_animated = bool(getattr(asset, "is_animated", lambda: False)())
        except Exception:
            is_animated = False

        target_size = ASSET_ANIMATED_SIZE if is_animated else ASSET_BEST_SIZE
        sized = asset.with_size(target_size)
        if is_animated:
            # with_format("gif") n'est valide QUE si l'asset est réellement
            # animé (sinon discord.py lève ValueError) : on ne l'appelle
            # donc que dans cette branche, jamais en aveugle.
            try:
                return sized.with_format("gif").url
            except Exception:
                return sized.url
        # with_static_format est sans risque même si un appelant se
        # trompait sur is_animated : elle ne change rien sur un asset animé.
        try:
            return sized.with_static_format("png").url
        except Exception:
            return sized.url

    async def _quick_avatar_url(self, user_id: int) -> Optional[str]:
        """
        Récupère UNIQUEMENT l'URL d'avatar (meilleure qualité), sans le nom
        d'affichage ni le Server Tag.

        OPTIMISATION VITESSE : cette étape est la seule information dont
        `_build_final_avatar` a réellement besoin pour démarrer (le
        téléchargement + la composition PIL). En l'isolant du reste de
        `_safe_user_info` (qui calcule en plus le nom et le Server Tag),
        `_build_connect_layout` peut lancer la composition de l'avatar
        immédiatement, EN PARALLÈLE de toutes les autres informations,
        plutôt que d'attendre que _safe_user_info ait tout terminé.

        ── Correction : utiliser _fetch_user_full au lieu de bot.fetch_user ──
        Avant, cette méthode appelait bot.fetch_user directement, ce qui
        contournait le cache court-terme (_user_fetch_cache) et faisait un
        appel HTTP redondant — _safe_user_info et _fetch_user_full (pour la
        bannière/décoration) faisaient chacun leur propre fetch_user séparé.
        En utilisant _fetch_user_full, on bénéficie du cache de 10 secondes :
        un seul appel HTTP est fait pour l'avatar, le nom, la bannière ET la
        décoration, au lieu de deux ou trois.
        `self.bot.get_user` lit le cache local de discord.py (gratuit) ;
        seul le premier appel (cache froid) déclenche un fetch réseau, que
        `_safe_user_info` récupère ensuite gratuitement via ce même cache.
        """
        try:
            user = self.bot.get_user(user_id) or await self._fetch_user_full(user_id)
            avatar_asset = user.display_avatar if hasattr(user, "display_avatar") else None
            return self._best_quality_asset_url(avatar_asset) if avatar_asset is not None else None
        except Exception as exc:
            log.warning("_quick_avatar_url a échoué pour user_id=%s : %r", user_id, exc)
            return None

    async def _safe_user_info(
        self, guild_id: int, user_id: int, *, show_server_tag: bool = True
    ) -> Tuple[str, Optional[str]]:
        """
        Retourne (display_name, avatar_url) en gérant les erreurs. L'URL de
        l'avatar est demandée à la meilleure qualité possible : taille CDN
        maximale + meilleur format possible (GIF si animé pour conserver
        l'animation, PNG sans perte sinon) — voir _best_quality_asset_url.

        Le NOM D'AFFICHAGE inclut aussi le "Server Tag" de l'utilisateur
        (le badge de clan à 4 caractères introduit par Discord en 2024,
        ex: "VALMO"), affiché juste à côté du pseudo — exactement comme
        sur le vrai client Discord — si l'utilisateur en a un configuré et
        visible. Voir _get_server_tag pour le détail de la résolution.
        """
        try:
            # ── Correction : utiliser _fetch_user_full au lieu de bot.fetch_user ──
            # Même raison que _quick_avatar_url : bénéficie du cache court-terme
            # et évite un appel HTTP redondant.
            user = self.bot.get_user(user_id) or await self._fetch_user_full(user_id)
            name = getattr(user, "display_name", None) or getattr(user, "name", None) or f"Utilisateur {user_id}"
            # CORRECTION : pseudo échappé (un pseudo comme « **x** » ou « ~~a~~ »
            # cassait la mise en forme du titre). Les mentions restent
            # neutralisées par allowed_mentions=none.
            name = discord.utils.escape_markdown(str(name))
            avatar_asset = user.display_avatar if hasattr(user, "display_avatar") else None
            avatar_url = self._best_quality_asset_url(avatar_asset) if avatar_asset is not None else None

            member = await self._get_member_for_presence(guild_id, user_id)
            tag, tag_emoji, tag_badge_url = self._get_server_tag(member, user)
            if tag and show_server_tag:
                if tag_emoji:
                    name = f"{name} {tag_emoji} `{tag}`"
                elif tag_badge_url:
                    name = f"{name} [`{tag}`]({tag_badge_url})"
                else:
                    name = f"{name} `{tag}`"

            return str(name), avatar_url
        except Exception as exc:
            log.warning("_safe_user_info a échoué pour user_id=%s : %r", user_id, exc)
            return f"Utilisateur {user_id}", None

    @staticmethod
    async def _empty_str() -> str:
        """Coroutine triviale (valeur vide) pour asyncio.gather quand un élément est masqué."""
        return ""

    @staticmethod
    async def _none_value() -> None:
        """Coroutine triviale (None) pour asyncio.gather quand un élément est masqué."""
        return None

    async def _get_badges_line(self, guild_id: int, user_id: int) -> str:
        """
        Construit la ligne de badges Discord officiels à afficher sous le
        nom d'affichage (voir get_user_badges pour le détail des critères
        — uniquement des badges vérifiés, jamais devinés). Renvoie une
        chaîne vide si l'utilisateur n'a aucun badge officiel, plutôt que
        d'afficher une ligne vide inutile dans le message.
        """
        try:
            user = await self._fetch_user_full(user_id)
            if user is None:
                return ""
            member = await self._get_member_for_presence(guild_id, user_id)
            badges = self.get_user_badges(member, user)
            return "  ".join(badges)
        except Exception:
            log.exception("Erreur construction ligne de badges pour user_id=%s", user_id)
            return ""

    async def _safe_user_banner(self, user_id: int) -> Optional[str]:
        """
        Récupère l'URL de la bannière de profil Discord d'un utilisateur, à
        la meilleure qualité possible : taille CDN maximale + meilleur
        format possible (GIF conservé et non figé si la bannière est
        animée, PNG sans perte sinon) — voir _best_quality_asset_url.

        IMPORTANT (confirmé par la documentation officielle de discord.py) :
        le champ "banner" n'est JAMAIS envoyé par Discord sur un objet
        utilisateur en cache — il n'est présent que dans la réponse d'un
        vrai appel HTTP GET /users/{id}. Il faut donc TOUJOURS appeler
        bot.fetch_user(user_id) (jamais bot.get_user) pour avoir une chance
        de détecter une bannière. Si l'utilisateur n'a simplement pas de
        bannière configurée sur son profil, .banner vaut None et on renvoie
        None (aucune image affichée dans ce cas — c'est normal, pas un bug).
        """
        user = await self._fetch_user_full(user_id)
        if user is None:
            return None

        banner = getattr(user, "banner", None)
        if banner is None:
            return None
        return self._best_quality_asset_url(banner)

    async def _fetch_user_full(self, user_id: int) -> Optional[discord.User]:
        """
        Fetch réel (jamais le cache) — nécessaire pour banner / avatar_decoration.

        OPTIMISATION VITESSE : la bannière ET la décoration d'avatar ont
        toutes les deux besoin de ce même fetch_user complet. Un très court
        cache (quelques secondes) évite donc de faire deux fois le même
        appel HTTP à l'API Discord pour une seule et même commande, tout en
        restant assez court pour ne jamais afficher une information périmée
        (statut, bannière ou décoration changés entre-temps).
        """
        cache_entry = self._user_fetch_cache.get(user_id)
        if cache_entry is not None:
            cached_user, cached_at = cache_entry
            if (time.monotonic() - cached_at) < USER_FETCH_CACHE_SECONDS:
                return cached_user

        inflight = self._user_fetch_inflight.get(user_id)
        if inflight is not None:
            # shield : l'annulation d'UN appelant n'annule pas le fetch partagé.
            return await asyncio.shield(inflight)

        async def _do_fetch() -> Optional[discord.User]:
            try:
                return await self.bot.fetch_user(user_id)
            except (discord.NotFound, discord.HTTPException, discord.Forbidden):
                return None
            except Exception:
                log.exception("Erreur fetch_user complet pour user_id=%s", user_id)
                return None

        task = asyncio.ensure_future(_do_fetch())
        self._user_fetch_inflight[user_id] = task

        def _on_done(t: "asyncio.Future[Optional[discord.User]]", uid: int = user_id) -> None:
            if self._user_fetch_inflight.get(uid) is t:
                self._user_fetch_inflight.pop(uid, None)
            if not t.cancelled():
                self._user_fetch_cache[uid] = (t.result(), time.monotonic())

        task.add_done_callback(_on_done)
        return await asyncio.shield(task)

    async def _get_member_for_presence(self, guild_id: int, user_id: int) -> Optional[discord.Member]:
        """
        Récupère le Member nécessaire pour lire son statut de présence
        (status / desktop_status / mobile_status / web_status).

        IMPORTANT — pourquoi le badge de statut/plateforme peut ne jamais
        s'afficher si on ne fait que `guild.get_member()` :
          1. `guild.get_member()` ne regarde QUE le cache local du bot. Ce
             cache de membres n'est peuplé que si l'intent PRIVILÉGIÉ
             `Intents.members` est activé à la fois dans le code (au
             moment de créer le bot : `intents.members = True`) ET dans
             l'onglet "Bot" du Developer Portal Discord (case "Server
             Members Intent"). Sans ça, `get_member()` renvoie None pour
             la quasi-totalité des membres, même s'ils sont bien présents
             sur le serveur.
          2. Même avec le cache de membres peuplé, le STATUT (en ligne /
             absent / ne pas déranger / hors ligne, ainsi que la
             plateforme desktop/mobile/web) nécessite en PLUS l'intent
             PRIVILÉGIÉ `Intents.presences` (case "Presence Intent"). Sans
             lui, tous les membres apparaissent systématiquement comme
             `offline`, peu importe leur statut réel — c'est la cause la
             plus fréquente du badge qui ne s'affiche jamais.
        Ce cog ne peut pas activer ces intents à la place de l'hébergeur du
        bot (ça se fait au niveau de la création de `commands.Bot(...)`,
        en dehors de ce fichier). Si le membre est absent du cache local
        (intent désactivé, cache pas encore rempli, membre rejoint très
        récemment...), on renvoie directement None SANS tenter de fetch
        HTTP de secours (voir OPTIMISATION VITESSE ci-dessous pour la
        raison : ce fetch ne peut de toute façon jamais rapporter de vraie
        présence).
        """
        guild = self.bot.get_guild(int(guild_id))
        if guild is None:
            log.debug("Statut/plateforme : guild %s introuvable dans le cache du bot.", guild_id)
            return None

        member = guild.get_member(int(user_id))
        if member is not None:
            return member

        # OPTIMISATION VITESSE (important) : on NE fait plus de fetch HTTP
        # de secours ici. Raison : Discord ne renvoie JAMAIS la présence
        # (status/desktop/mobile/web) via un appel HTTP classique
        # (guild.fetch_member) — la présence n'existe QUE via le
        # websocket/gateway, et seulement si l'intent PRIVILÉGIÉ
        # `Intents.presences` est activé côté bot. Un fetch_member() ici
        # renverrait donc un Member dont le statut est TOUJOURS "offline",
        # pour un coût d'un aller-retour HTTP complet (300ms-1s+) payé à
        # chaque commande dès que le membre n'est pas dans le cache local
        # (cache pas chunké, intent members désactivé, etc.) — sans le
        # moindre bénéfice fonctionnel, puisque le résultat affiché
        # (badge "offline") est rigoureusement identique à celui obtenu en
        # renvoyant None directement. On économise donc cet appel dans
        # 100% des cas où il aurait été inutile.
        log.debug(
            "Statut/plateforme : membre %s absent du cache local (intent members "
            "désactivé ou cache pas encore chunké) — statut affiché 'offline' par défaut.",
            user_id,
        )
        return None

    async def _download_image_bytes(self, url: str) -> Optional[bytes]:
        try:
            session = await self._get_http_session()
            async with session.get(url, timeout=aiohttp.ClientTimeout(total=10)) as resp:
                if resp.status != 200:
                    return None
                # Garde-fou mémoire : refuse les fichiers anormalement gros.
                if resp.content_length is not None and resp.content_length > MAX_IMAGE_DOWNLOAD_BYTES:
                    log.warning("Image trop volumineuse ignorée (%s octets) : %s", resp.content_length, url)
                    return None
                # CORRECTION : StreamReader.read(n) renvoie « jusqu'à » n octets
                # (seulement ce qui est déjà arrivé), pas le fichier entier —
                # d'où des images tronquées (« image file is truncated »). On
                # lit donc par morceaux jusqu'à la fin du flux, avec plafond.
                buf = bytearray()
                async for chunk in resp.content.iter_chunked(64 * 1024):
                    buf.extend(chunk)
                    if len(buf) > MAX_IMAGE_DOWNLOAD_BYTES:
                        log.warning("Image trop volumineuse ignorée (> %s octets) : %s", MAX_IMAGE_DOWNLOAD_BYTES, url)
                        return None
                if (
                    resp.content_length is not None
                    and "Content-Encoding" not in resp.headers  # taille compressée ≠ taille décodée
                    and len(buf) != resp.content_length
                ):
                    log.warning("Image incomplète (%s/%s octets) : %s", len(buf), resp.content_length, url)
                    return None
                return bytes(buf)
        except Exception as exc:
            log.warning("Impossible de télécharger l'image : %s (%r)", url, exc)
            return None

    @staticmethod
    def _extract_flags_value(flags_obj: object) -> int:
        """
        Normalise n'importe quelle représentation de public_flags
        (objet PublicUserFlags de discord.py, ou entier brut) en un
        simple entier de bits, pour pouvoir tester chaque bit un par un
        de façon fiable quelle que soit la version de discord.py utilisée.
        """
        if flags_obj is None:
            return 0
        if isinstance(flags_obj, int):
            return flags_obj
        for attr in ("value", "flags"):
            val = getattr(flags_obj, attr, None)
            if isinstance(val, int):
                return val
        try:
            return int(flags_obj)
        except Exception:
            return 0

    @staticmethod
    def _flag_bit_set(flags_value: int, bit: int) -> bool:
        return bool(flags_value & bit)

    @staticmethod
    def _get_premium_type(user: object) -> int:
        """
        0 = pas de Nitro, 1 = Nitro Classic, 2 = Nitro, 3 = Nitro Basic.
        Renvoie 0 si l'information n'est pas disponible (cas normal pour
        un utilisateur qui n'a jamais eu de Nitro, ou si l'API ne renvoie
        pas ce champ pour cet utilisateur précis).
        """
        pt = getattr(user, "premium_type", None)
        if pt is None:
            return 0
        val = getattr(pt, "value", pt)
        try:
            return int(val)
        except Exception:
            return 0

    @staticmethod
    def _build_clan_badge_cdn_url(guild_id: object, badge_hash: str, size: int = 512) -> Optional[str]:
        """
        Construit l'URL CDN officielle Discord pour un badge de Server Tag.
        Format officiel : https://cdn.discordapp.com/clan-badges/{guild_id}/{badge_hash}.png
        """
        if not badge_hash or not guild_id:
            return None
        clean = badge_hash.strip()
        if clean.startswith("http"):
            return clean
        if "/" in clean:
            clean = clean.rstrip("/").split("/")[-1].split(".")[0].split("?")[0]
        if not clean:
            return None
        return f"https://cdn.discordapp.com/clan-badges/{guild_id}/{clean}.png?size={size}"

    @staticmethod
    def _get_tag_badge_emoji_from_hash(badge_hash: Optional[str]) -> Optional[str]:
        """
        Cherche l'emoji custom correspondant à un hash de Server Tag dans
        _TAG_BADGE_HASH_TO_NAME. Renvoie None si le hash n'est pas encore
        identifié — c'est volontaire : afficher un emoji au hasard pour un
        hash inconnu donnerait un FAUX badge à l'utilisateur, exactement
        le problème à éviter. Tant qu'un hash n'est pas explicitement
        enregistré ici après vérification visuelle, on se contente
        d'afficher le texte du tag (toujours fiable, lui, car il vient
        directement de l'API).
        """
        if not badge_hash:
            return None
        clean = badge_hash.strip()
        if "/" in clean:
            clean = clean.rstrip("/").split("/")[-1].split(".")[0].split("?")[0]
        name = _TAG_BADGE_HASH_TO_NAME.get(clean) or _TAG_BADGE_HASH_TO_NAME.get(badge_hash.strip())
        if name:
            return SERVER_TAG_BADGE_EMOJIS.get(name)
        return None

    @staticmethod
    def _get_server_tag(
        member: Optional[discord.Member],
        user_full: Optional[discord.User],
    ) -> Tuple[Optional[str], Optional[str], Optional[str]]:
        """
        Retourne (tag, emoji, badge_cdn_url) pour le "Server Tag" (le badge
        de clan affiché à côté du pseudo sur le vrai client Discord,
        introduit en 2024).

        tag           : texte du tag (4 caractères max), ou None si absent
        emoji         : emoji custom SI le hash du badge est reconnu dans
                        notre table (voir _get_tag_badge_emoji_from_hash),
                        sinon None — jamais un emoji "deviné"
        badge_cdn_url : URL CDN officielle de l'image du badge, utilisable
                        comme lien cliquable même quand `emoji` est None

        Ordre de priorité (du plus récent au plus ancien champ connu de
        l'API Discord) :
          1. user.primary_guild (champ stable depuis mai 2024)
          2. member.clan (ancien champ, conservé en repli)
        """
        for obj in (user_full, member):
            if obj is None:
                continue

            pg = getattr(obj, "primary_guild", None)
            if pg is not None:
                tag = getattr(pg, "tag", None)
                identity_enabled = getattr(pg, "identity_enabled", None)
                if tag and identity_enabled is not False:
                    badge_raw = getattr(pg, "badge", None)
                    identity_guild_id = (
                        getattr(pg, "identity_guild_id", None)
                        or getattr(pg, "guild_id", None)
                        or getattr(pg, "id", None)
                    )

                    badge_hash_str: Optional[str] = None
                    if isinstance(badge_raw, str):
                        badge_hash_str = badge_raw.strip()
                    elif badge_raw is not None:
                        for a in ("key", "url", "cdn_url"):
                            v = getattr(badge_raw, a, None)
                            if v and isinstance(v, str):
                                badge_hash_str = v.strip()
                                break

                    badge_cdn_url: Optional[str] = None
                    if badge_hash_str and identity_guild_id:
                        badge_cdn_url = ConnectionManagerWWTest._build_clan_badge_cdn_url(
                            identity_guild_id, badge_hash_str
                        )

                    emoji = ConnectionManagerWWTest._get_tag_badge_emoji_from_hash(badge_hash_str)
                    if not emoji:
                        for attr in ("emoji", "display_emoji", "badge_emoji"):
                            val = getattr(pg, attr, None)
                            if val:
                                emoji = str(val)
                                break

                    return str(tag)[:4], emoji, badge_cdn_url

            clan = getattr(obj, "clan", None)
            if clan is not None:
                tag = getattr(clan, "tag", None)
                if tag:
                    clan_badge_raw = getattr(clan, "badge", None)
                    clan_guild_id  = getattr(clan, "identity_guild_id", None) or getattr(clan, "guild_id", None)
                    clan_emoji_obj = getattr(clan, "emoji", None)

                    clan_badge_hash = str(clan_badge_raw).strip() if isinstance(clan_badge_raw, str) else None
                    clan_badge_url  = (
                        ConnectionManagerWWTest._build_clan_badge_cdn_url(clan_guild_id, clan_badge_hash)
                        if clan_badge_hash and clan_guild_id else None
                    )
                    clan_emoji = ConnectionManagerWWTest._get_tag_badge_emoji_from_hash(clan_badge_hash)
                    if not clan_emoji and clan_emoji_obj:
                        clan_emoji = str(clan_emoji_obj)

                    return str(tag)[:4], clan_emoji, clan_badge_url

        return None, None, None

    def get_user_badges(
        self,
        member: Optional[discord.Member],
        user: Optional[discord.User],
    ) -> List[str]:
        """
        Construit la liste des badges Discord OFFICIELS d'un utilisateur,
        uniquement à partir de sources vérifiables — jamais devinés.

        Contrairement à une approche par "inférence" (qui tenterait de
        deviner des badges manquants à partir d'indices indirects comme
        l'ancienneté du compte ou la présence de cosmétiques), CHAQUE
        badge listé ici correspond à un signal explicite et fiable envoyé
        par l'API Discord elle-même :
          • bits officiels de public_flags (UserFlags) — la source de
            vérité pour Staff / Partner / HypeSquad / Bug Hunter / Early
            Supporter / Verified Developer / Certified Moderator / Active
            Developer / Verified Bot ;
          • premium_type pour Nitro ;
          • member.premium_since pour le boost de serveur.
        Aucune "déduction probable" n'est faite : un utilisateur qui n'a
        PAS explicitement le bit ou l'attribut correspondant ne se verra
        jamais attribuer le badge, pour éviter d'afficher un faux badge à
        quelqu'un qui ne le possède pas réellement.
        """
        if user is None:
            return []

        badges: List[str] = []
        seen: set = set()

        def add(emoji: Optional[str]) -> None:
            if emoji and emoji not in seen:
                seen.add(emoji)
                badges.append(emoji)

        flags_obj   = getattr(user, "public_flags", None)
        flags_value = self._extract_flags_value(flags_obj)

        # ── Badges officiels par bit (source unique : l'API Discord) ──
        for bit, emoji in _OFFICIAL_BADGE_BITS:
            if self._flag_bit_set(flags_value, bit):
                add(emoji)

        # Le badge "Bug Hunter Level 1" est redondant si le niveau 2 est
        # déjà présent (Discord n'affiche que le plus élevé des deux).
        if EMOJI_BUGHUNTER_L2 in seen and EMOJI_BUGHUNTER_L1 in seen:
            try:
                badges.remove(EMOJI_BUGHUNTER_L1)
                seen.discard(EMOJI_BUGHUNTER_L1)
            except ValueError:
                pass

        # ── Nitro & Boost (signaux directs de l'API, pas une déduction) ──
        premium_type = self._get_premium_type(user)
        if premium_type in (1, 2, 3):
            add(EMOJI_NITRO_FULL)
        if member is not None and getattr(member, "premium_since", None):
            add(EMOJI_NITRO_BOOST)

        return badges

    @staticmethod
    def _get_decoration_url(user_obj: object) -> Optional[str]:
        """
        Récupère l'URL de la décoration d'avatar Discord d'un utilisateur,
        en meilleure qualité possible.

        IMPORTANT — BUG CORRIGÉ : le CDN Discord ne sert JAMAIS les
        décorations d'avatar au format .gif, même quand la décoration est
        animée (le hash commence alors par "a_", comme pour les avatars,
        mais contrairement aux avatars le endpoint
        `avatar-decoration-presets` ne fournit QUE du .png — l'animation
        est décodée par le client Discord lui-même à partir de ce PNG,
        pas via un GIF séparé). Une version précédente de ce code forçait
        `.with_format("gif")` sur les décorations animées, ce qui pointait
        vers une URL qui n'existe pas côté CDN → le téléchargement
        échouait silencieusement et la décoration disparaissait totalement
        de l'avatar composé. On force donc ici SYSTÉMATIQUEMENT le .png,
        que la décoration soit animée ou non.

        IMPORTANT (autre point) : sur les versions récentes de discord.py,
        la décoration se trouve sur `avatar_decoration_data.asset` (un
        objet Asset) — l'ancien attribut `avatar_decoration` (Asset direct)
        n'est plus toujours renseigné selon les versions/objets. On essaie
        donc les deux, dans cet ordre, pour couvrir tous les cas.

        OPTIMISATION VITESSE : on demande une taille CDN réduite
        (ASSET_ANIMATED_SIZE) plutôt que la taille maximale — la
        décoration est un petit anneau superposé sur l'avatar, jamais
        affiché à pleine résolution, et beaucoup de décorations sont
        animées (donc potentiellement multi-frames), ce qui rend cette
        réduction d'autant plus rentable en temps de téléchargement et de
        composition PIL.
        """
        deco_data = getattr(user_obj, "avatar_decoration_data", None)
        if deco_data is not None:
            asset = getattr(deco_data, "asset", None)
            if asset:
                try:
                    # `asset` peut déjà être un Asset discord.py, ou un
                    # simple hash string selon le contexte d'appel.
                    if hasattr(asset, "with_size"):
                        sized = asset.with_size(ASSET_ANIMATED_SIZE)
                        # Toujours .png : voir note ci-dessus, le CDN des
                        # décorations ne sert jamais de .gif.
                        try:
                            return sized.with_format("png").url
                        except Exception:
                            try:
                                return sized.with_static_format("png").url
                            except Exception:
                                return sized.url
                    if isinstance(asset, str):
                        clean = asset.strip()
                        if clean.startswith("http"):
                            return clean.split("?")[0] + f"?size={ASSET_ANIMATED_SIZE}"
                        # Hash brut : reconstruction de l'URL CDN officielle
                        # des décorations d'avatar — toujours en .png.
                        return f"https://cdn.discordapp.com/avatar-decoration-presets/{clean}.png?size={ASSET_ANIMATED_SIZE}"
                except Exception as exc:
                    log.debug("URL de décoration (avatar_decoration_data) illisible : %r", exc)
            for attr in ("url", "cdn_url", "display_url"):
                val = getattr(deco_data, attr, None)
                if val:
                    return str(val).split("?")[0] + f"?size={ASSET_ANIMATED_SIZE}"

        # Repli : ancien attribut direct (Asset), certaines versions de
        # discord.py ou certains objets Member l'exposent encore ainsi.
        decoration_asset = getattr(user_obj, "avatar_decoration", None)
        if decoration_asset is not None:
            try:
                if hasattr(decoration_asset, "with_size"):
                    sized = decoration_asset.with_size(ASSET_ANIMATED_SIZE)
                    try:
                        return sized.with_format("png").url
                    except Exception:
                        try:
                            return sized.with_static_format("png").url
                        except Exception:
                            return sized.url
                return str(decoration_asset)
            except Exception:
                return None
        return None

    async def _build_final_avatar(
        self,
        guild_id: int,
        user_id: int,
        avatar_url: Optional[str],
    ) -> Tuple[Optional[discord.File], Optional[str]]:
        """
        Compose l'image finale d'avatar à afficher en thumbnail :
          1. Avatar de base (meilleure qualité)
          2. + décoration d'avatar Discord par-dessus, si l'utilisateur en a une
          3. + badge de statut de présence (en ligne / inactif / ne pas
             déranger / hors ligne), à la même position et avec les mêmes
             couleurs que sur le vrai profil Discord (bas-droite de l'avatar)

        ── ANIMATION (GIF) ──
        Si l'avatar ET/OU la décoration est animé (GIF Nitro), le résultat
        final est lui-même un GIF animé plutôt qu'un PNG figé sur la
        première frame : voir _compose_final_avatar_sync pour le détail de
        la recomposition image par image.

        Si Pillow n'est pas installé, ou en cas d'erreur à n'importe quelle
        étape : retombe sur l'avatar seul (ou aucune image), sans jamais
        faire planter le message.
        """
        if not avatar_url:
            return None, None

        if not PIL_AVAILABLE:
            avatar_bytes = await self._download_image_bytes(avatar_url)
            if not avatar_bytes:
                return None, None
            filename = f"avatar_{user_id}.png"
            file = discord.File(io.BytesIO(avatar_bytes), filename=filename)
            return file, f"attachment://{filename}"

        # OPTIMISATION VITESSE : le téléchargement de l'avatar, le fetch
        # complet de l'utilisateur (nécessaire pour connaître sa
        # décoration) ET la résolution du membre (nécessaire pour le badge
        # de statut) sont trois opérations totalement indépendantes — on
        # les lance toutes les trois en même temps plutôt que l'une après
        # l'autre. `_get_member_for_presence` ne fait plus de fetch HTTP
        # (voir sa docstring) donc il est en pratique quasi instantané,
        # mais le paralléliser reste correct et à l'épreuve d'une future
        # évolution qui y réintroduirait un appel réseau.
        avatar_bytes, user, member = await asyncio.gather(
            self._download_image_bytes(avatar_url),
            self._fetch_user_full(user_id),
            self._get_member_for_presence(guild_id, user_id),
        )
        if not avatar_bytes:
            return None, None

        decoration_bytes: Optional[bytes] = None
        decoration_url = self._get_decoration_url(user) if user else None
        if decoration_url:
            try:
                decoration_bytes = await self._download_image_bytes(decoration_url)
            except Exception:
                decoration_bytes = None

        status = member.status if member else None

        try:
            composed_bytes, is_gif = await asyncio.to_thread(
                self._compose_final_avatar_sync, avatar_bytes, decoration_bytes, status
            )
        except Exception:
            log.exception("Erreur composition avatar/décoration/statut pour user_id=%s", user_id)
            composed_bytes, is_gif = None, False

        if composed_bytes is None:
            filename = f"avatar_{user_id}.png"
            file = discord.File(io.BytesIO(avatar_bytes), filename=filename)
            return file, f"attachment://{filename}"

        ext = "gif" if is_gif else "png"
        filename = f"avatar_final_{user_id}.{ext}"
        file = discord.File(io.BytesIO(composed_bytes), filename=filename)
        return file, f"attachment://{filename}"

    _shared_thread_pool: Optional[ThreadPoolExecutor] = None

    @classmethod
    def _get_shared_thread_pool(cls) -> ThreadPoolExecutor:
        """
        OPTIMISATION VITESSE : un seul ThreadPoolExecutor est créé pour
        toute la durée de vie du cog (plutôt qu'un nouveau pool créé PUIS
        détruit à chaque commande avec avatar/décoration animé). Créer un
        pool de threads a un coût non nul (allocation des threads du
        système) ; le réutiliser l'élimine complètement à partir de la
        deuxième commande. `max_workers=8` reste un bon compromis entre
        parallélisme (jusqu'à MAX_OUTPUT_FRAMES frames à traiter, voir
        plus bas) et nombre de threads simultanés sur un serveur qui peut
        traiter plusieurs commandes de plusieurs utilisateurs en même temps.
        """
        with _THREAD_POOL_LOCK:
            if cls._shared_thread_pool is None:
                cls._shared_thread_pool = ThreadPoolExecutor(
                    max_workers=8, thread_name_prefix="avatar-compose"
                )
            return cls._shared_thread_pool

    @staticmethod
    def _extract_frames(image_bytes: bytes) -> Tuple[List["Image.Image"], List[int], bool]:
        """
        Ouvre une image (potentiellement un GIF animé) et renvoie :
          - la liste de ses frames, chacune convertie en RGBA et "unifiée"
            sur la frame complète (un GIF stocke souvent chaque frame comme
            un simple delta par rapport à la précédente ; Pillow expose ça
            via ImageSequence.Iterator, qui recompose déjà chaque frame
            correctement si on itère avec `Image.open(...).convert("RGBA")`
            à chaque étape sur l'image "vivante") ;
          - la liste des durées (ms) de chaque frame (issues du GIF, avec
            une valeur plancher raisonnable pour éviter un GIF illisible
            si le fichier source annonce des durées à 0 ou 10ms) ;
          - un booléen indiquant si l'image est réellement animée
            (plusieurs frames).
        """
        frames: List["Image.Image"] = []
        durations: List[int] = []
        with Image.open(io.BytesIO(image_bytes)) as im:
            n_frames = getattr(im, "n_frames", 1)
            if n_frames <= 1:
                frames.append(im.convert("RGBA"))
                durations.append(0)
                return frames, durations, False

            # CORRECTION (mémoire) : avant, TOUTES les frames étaient
            # converties en RGBA (≈1 Mo chacune en 512 px) puis seules 20
            # étaient gardées — un GIF de 500 frames pouvait consommer
            # plusieurs centaines de Mo. On n'en convertit plus qu'au plus
            # MAX_SOURCE_FRAMES (échantillonnage uniforme) ; la durée des
            # frames sautées est reportée sur la frame conservée précédente
            # pour garder la même durée totale d'animation.
            MAX_SOURCE_FRAMES = 40
            if n_frames > MAX_SOURCE_FRAMES:
                step = n_frames / MAX_SOURCE_FRAMES
                keep = {int(i * step) for i in range(MAX_SOURCE_FRAMES)}
            else:
                keep = set(range(n_frames))

            for frame_index in range(n_frames):
                im.seek(frame_index)
                duration = im.info.get("duration", 100)
                try:
                    duration = int(duration)
                except (TypeError, ValueError):
                    duration = 100
                # Beaucoup de lecteurs (dont Discord) traitent une durée
                # trop basse (<20ms) comme "aussi vite que possible", ce qui
                # rend l'animation illisible ou saccadée. On applique le
                # même plancher que la plupart des navigateurs (20ms).
                duration = max(20, duration)
                if frame_index in keep or not frames:
                    frames.append(im.convert("RGBA"))
                    durations.append(duration)
                else:
                    durations[-1] += duration
        return frames, durations, True

    @staticmethod
    def _compose_single_frame(
        avatar: "Image.Image",
        decoration: Optional["Image.Image"],
        status: Optional["discord.Status"],
    ) -> "Image.Image":
        """
        Compose UNE frame finale (avatar rond + décoration éventuelle +
        badge de statut éventuel), déjà convertie en RGBA en entrée.

        Étape 1 — recadrage carré + découpe circulaire en super-sampling
        pour un contour d'avatar net et parfaitement rond.

        Étape 2 — décoration (si présente) : le VRAI cercle visible de la
        décoration est mesuré à partir de son canal alpha (bounding box
        des pixels non transparents), et l'avatar y est calibré exactement
        (avec une petite marge de sécurité), quelle que soit la décoration.

        Étape 3 — badge de statut : cercle en bas à droite de l'avatar,
        diamètre réduit (voir STATUS_BADGE_RATIO), avec un contour
        "découpé" (couleur de fond du message) et la forme officielle
        propre à chaque statut.

        OPTIMISATION VITESSE : cette fonction est appelée UNE FOIS PAR
        FRAME pour un avatar/décoration animé (jusqu'à MAX_OUTPUT_FRAMES
        fois) — son coût est donc multiplié directement par le nombre de
        frames. Le facteur de super-sampling et la résolution de travail
        des badges sont donc volontairement plus modestes qu'avant : le
        rendu final n'est de toute façon jamais affiché à une taille où la
        différence serait perceptible (c'est une miniature Discord), alors
        que le gain de vitesse (surtout multiplié par le nombre de frames)
        est direct et net.
        """
        # Recadrage carré de l'avatar (au cas où il ne serait pas déjà 1:1)
        w, h = avatar.size
        side = min(w, h)
        left = (w - side) // 2
        top  = (h - side) // 2
        avatar = avatar.crop((left, top, left + side, top + side))

        # ── Découpe circulaire en super-sampling ──
        # x4 au lieu de x8 : toujours suffisant pour un contour net vu la
        # taille d'affichage réelle, mais divise par 4 le nombre de pixels
        # à traiter pour le masque (donc le temps de calcul) par rapport à
        # x8.
        SUPERSAMPLE = 4
        ss_size = side * SUPERSAMPLE
        mask_ss = Image.new("L", (ss_size, ss_size), 0)
        ImageDraw.Draw(mask_ss).ellipse((0, 0, ss_size - 1, ss_size - 1), fill=255)
        mask = mask_ss.resize((side, side), Image.LANCZOS)
        avatar_round = Image.new("RGBA", (side, side), (0, 0, 0, 0))
        avatar_round.paste(avatar, (0, 0), mask)
        avatar = avatar_round

        if decoration is not None:
            try:
                canvas_size = decoration.size[0]  # carré : width == height

                alpha = decoration.split()[-1]
                bbox = alpha.getbbox()
                if bbox is not None:
                    visible_w = bbox[2] - bbox[0]
                    visible_h = bbox[3] - bbox[1]
                    visible_diameter = max(visible_w, visible_h)
                else:
                    visible_diameter = round(canvas_size / 1.2)

                avatar_target_size = max(1, round(visible_diameter * 0.94))
                avatar_resized = avatar.resize((avatar_target_size, avatar_target_size), Image.LANCZOS)

                canvas = Image.new("RGBA", (canvas_size, canvas_size), (0, 0, 0, 0))
                offset = (canvas_size - avatar_target_size) // 2
                canvas.paste(avatar_resized, (offset, offset), avatar_resized)
                canvas.alpha_composite(decoration)
                avatar = canvas
            except Exception:
                log.exception("Impossible de composer la décoration sur cette frame, avatar seul conservé.")

        if status is not None:
            # OPTIMISATION VITESSE (mesurée et vérifiée visuellement) : le
            # badge est dessiné directement à la taille finale de l'avatar,
            # sans passer par un upscale x2 puis un downscale. Comparaison
            # zoomée pixel par pixel : le rendu du badge (cercle + anneau
            # découpé) est rigoureusement identique avec ou sans ce
            # passage par une résolution de travail plus grande — Pillow
            # dessine déjà l'ellipse avec anti-aliasing suffisant à la
            # taille finale pour une miniature Discord. Ce double resize
            # (upscale + downscale par frame, répété jusqu'à
            # MAX_OUTPUT_FRAMES fois) coûtait à lui seul plus de la moitié
            # du temps de cette fonction sans aucun gain visuel.
            avatar = ConnectionManagerWWTest._draw_status_badge(avatar, status)

        return avatar

    @staticmethod
    def _compose_final_avatar_sync(
        avatar_bytes: bytes,
        decoration_bytes: Optional[bytes],
        status: Optional["discord.Status"],
    ) -> Tuple[Optional[bytes], bool]:
        """
        Composition PIL synchrone (exécutée dans un thread séparé via
        asyncio.to_thread pour ne jamais bloquer la boucle d'événements).

        Renvoie (bytes_de_l_image, est_un_gif_anime).

        ── SUPPORT DE L'ANIMATION ──
        Si l'avatar ET/OU la décoration sont des GIF animés (Nitro), le
        résultat final est lui-même recomposé frame par frame et exporté en
        GIF animé, plutôt que figé sur la première frame :
          - le nombre de frames du résultat est celui de la source la plus
            longue (avatar ou décoration) ;
          - chaque frame de la source la plus courte est répétée en
            boucle (modulo) pour rester synchronisée sur toute la durée du
            GIF final, plutôt que de s'arrêter en cours d'animation ;
          - la durée de chaque frame du GIF final reprend celle de la
            source qui a le plus de frames (c'est cette source qui "mène"
            le rythme de l'animation).
        Si ni l'avatar ni la décoration ne sont animés, le comportement
        reste inchangé : une seule image PNG statique est produite.
        """
        if not PIL_AVAILABLE:
            return None, False

        avatar_frames, avatar_durations, avatar_is_anim = ConnectionManagerWWTest._extract_frames(avatar_bytes)

        decoration_frames: List["Image.Image"] = []
        decoration_durations: List[int] = []
        decoration_is_anim = False
        if decoration_bytes:
            try:
                decoration_frames, decoration_durations, decoration_is_anim = (
                    ConnectionManagerWWTest._extract_frames(decoration_bytes)
                )
            except Exception:
                log.exception("Impossible de décoder la décoration, avatar seul conservé.")
                decoration_frames, decoration_durations, decoration_is_anim = [], [], False

        is_animated = avatar_is_anim or decoration_is_anim

        if not is_animated:
            composed = ConnectionManagerWWTest._compose_single_frame(
                avatar_frames[0],
                decoration_frames[0] if decoration_frames else None,
                status,
            )
            buf = io.BytesIO()
            composed.save(buf, format="PNG")
            return buf.getvalue(), False

        # ── Chemin animé ──
        # La source "meneuse" (celle qui dicte le nombre de frames et le
        # rythme) est celle qui a le plus de frames : en général, une
        # décoration Nitro tourne sur un cycle très court comparé à un
        # avatar GIF, donc prendre le maximum donne l'animation la plus
        # fluide et la plus fidèle aux deux sources.
        total_frames = max(len(avatar_frames), len(decoration_frames) or 1)
        if len(avatar_frames) >= len(decoration_frames or [1]):
            out_durations = avatar_durations
        else:
            out_durations = decoration_durations

        # Garde-fou : un GIF avec un nombre de frames déraisonnable
        # (décoration + avatar tous deux très longs) coûterait trop cher à
        # composer et produirait un fichier trop volumineux pour Discord.
        # On plafonne donc à un nombre de frames raisonnable, en
        # ré-échantillonnant uniformément si besoin.
        # OPTIMISATION VITESSE (mesurée) : 20 plutôt que 30 — encore moins
        # de frames à composer ET à encoder (chacune passant par le
        # recadrage, la découpe circulaire, la décoration éventuelle ET le
        # badge de statut), pour un gain net supplémentaire mesuré sur le
        # temps total, tout en restant largement fluide à l'œil sur une
        # miniature Discord (la plupart des GIF/APNG Discord tournent déjà
        # sur un cycle très court).
        MAX_OUTPUT_FRAMES = 20
        frame_indices = list(range(total_frames))
        if total_frames > MAX_OUTPUT_FRAMES:
            step = total_frames / MAX_OUTPUT_FRAMES
            frame_indices = [int(i * step) for i in range(MAX_OUTPUT_FRAMES)]
            # Les durées ré-échantillonnées doivent compenser les frames
            # sautées pour que la durée totale de l'animation reste fidèle
            # à l'original plutôt que de sembler accélérée.
            compact_durations = []
            for idx, fi in enumerate(frame_indices):
                next_fi = frame_indices[idx + 1] if idx + 1 < len(frame_indices) else total_frames
                span = max(1, next_fi - fi)
                base_dur = out_durations[fi % len(out_durations)] if out_durations else 100
                compact_durations.append(base_dur * span)
            out_durations = compact_durations

        # OPTIMISATION VITESSE : les frames sont indépendantes les unes des
        # autres (chacune ne dépend que de sa propre paire avatar/déco), on
        # peut donc les composer EN PARALLÈLE plutôt que séquentiellement.
        # Pillow relâche le GIL pendant la plupart de ses opérations
        # lourdes (resize, composite), donc un pool de threads apporte un
        # vrai gain ici sur une machine multi-cœurs, particulièrement
        # sensible quand il y a beaucoup de frames à traiter.
        def _compose_at(src_idx: int) -> "Image.Image":
            av_frame = avatar_frames[src_idx % len(avatar_frames)]
            deco_frame = (
                decoration_frames[src_idx % len(decoration_frames)]
                if decoration_frames else None
            )
            composed = ConnectionManagerWWTest._compose_single_frame(av_frame, deco_frame, status)
            return composed.convert("RGBA")

        pool = ConnectionManagerWWTest._get_shared_thread_pool()
        output_frames: List["Image.Image"] = list(pool.map(_compose_at, frame_indices))

        durations_ms = (
            out_durations[: len(output_frames)]
            if len(out_durations) >= len(output_frames)
            else (out_durations * (len(output_frames) // max(1, len(out_durations)) + 1))[: len(output_frames)]
        )

        # NOTE (résultat de mesures réelles) : deux pistes ont été testées
        # pour accélérer davantage cette étape d'encodage GIF final :
        #   1. une "palette GIF partagée" calculée une seule fois puis
        #      appliquée à toutes les frames (au lieu de laisser Pillow
        #      quantifier chaque frame indépendamment) ;
        #   2. réduire la résolution juste avant l'encodage final (après
        #      composition à pleine résolution).
        # Les deux ont été mesurées PLUS LENTES au global, ou n'apportant
        # aucun gain net, une fois que la vraie source de lenteur — la
        # composition PIL par frame (crop, découpe circulaire en
        # supersampling, décoration, badge) — est réduite à la source via
        # MAX_OUTPUT_FRAMES (voir plus bas) : c'est là, et non dans
        # l'encodage GIF lui-même, que se trouve le vrai gain mesuré
        # (environ -50% de temps total sur un avatar/décoration animé).
        buf = io.BytesIO()
        first, rest = output_frames[0], output_frames[1:]
        first.save(
            buf,
            format="GIF",
            save_all=True,
            append_images=rest,
            duration=durations_ms,
            loop=0,
            disposal=2,
        )
        return buf.getvalue(), True

    @staticmethod
    def _draw_status_badge(base: "Image.Image", status: "discord.Status") -> "Image.Image":
        """
        Dessine le badge de statut Discord en bas à droite de l'avatar :
            🟢 cercle plein vert        → en ligne
            🌙 croissant jaune          → inactif
            🔴 cercle rouge + tiret     → ne pas déranger
            ⚪ anneau gris creux        → hors ligne / invisible

        CORRECTION (rév. 15) :
          • la « découpe » autour du badge et les évidements (croissant,
            tiret, anneau) sont désormais réellement TRANSPARENTS, comme sur
            Discord : on voit le fond du message, en thème sombre comme en
            thème clair (avant : un anneau gris foncé opaque #313338) ;
          • dessin suréchantillonné x4 puis réduit : bords lisses.
        """
        size = base.size[0]
        badge_d = max(1.0, size * STATUS_BADGE_RATIO)
        cutout_d = badge_d * 1.22
        cx = size - badge_d / 2 - size * 0.02
        cy = size - badge_d / 2 - size * 0.02
        ss = 4
        big = size * ss

        def _bbox(x: float, y: float, d: float) -> Tuple[float, float, float, float]:
            r = d * ss / 2
            return (x * ss - r, y * ss - r, x * ss + r, y * ss + r)

        # 1) Découpe transparente dans l'avatar autour du badge.
        cut = Image.new("L", (big, big), 0)
        ImageDraw.Draw(cut).ellipse(_bbox(cx, cy, cutout_d), fill=255)
        cut = cut.resize((size, size), Image.LANCZOS)
        result = base.convert("RGBA")
        result.putalpha(ImageChops.subtract(result.getchannel("A"), cut))

        # 2) Forme du badge (masque) avec ses évidements transparents.
        shape = Image.new("L", (big, big), 0)
        d = ImageDraw.Draw(shape)
        d.ellipse(_bbox(cx, cy, badge_d), fill=255)
        if status == discord.Status.online:
            color = STATUS_COLOR_ONLINE
        elif status == discord.Status.idle:
            color = STATUS_COLOR_IDLE
            # croissant de lune : disque décalé vers le haut à gauche
            d.ellipse(_bbox(cx - badge_d * 0.28, cy - badge_d * 0.28, badge_d * 0.78), fill=0)
        elif status == discord.Status.dnd:
            color = STATUS_COLOR_DND
            bar_w, bar_h = badge_d * 0.56 * ss, max(1.0, badge_d * 0.18) * ss
            d.rounded_rectangle(
                (cx * ss - bar_w / 2, cy * ss - bar_h / 2, cx * ss + bar_w / 2, cy * ss + bar_h / 2),
                radius=bar_h / 2, fill=0,
            )
        else:
            color = STATUS_COLOR_OFFLINE
            d.ellipse(_bbox(cx, cy, badge_d * 0.5), fill=0)
        shape = shape.resize((size, size), Image.LANCZOS)
        layer = Image.new("RGBA", (size, size), color)
        layer.putalpha(shape)
        return Image.alpha_composite(result, layer)

    # ─────────────────────────────────────────
    # Bannière par défaut + badge Roblox (nouveau)
    # ─────────────────────────────────────────

    @staticmethod
    def _build_roblox_badge_image(size: int) -> "Image.Image":
        """
        Dessine un badge stylisé évoquant Roblox : carré noir arrondi avec
        un "R" blanc en gras au centre.

        IMPORTANT (droits d'auteur) : ceci n'est PAS le logo officiel
        Roblox — c'est une reproduction simplifiée dessinée entièrement
        par PIL (mêmes principes que _draw_status_badge un peu plus haut),
        pour éviter d'embarquer un asset de marque protégé dans le code.
        Le rendu reste immédiatement reconnaissable comme "logo Roblox"
        pour l'usage voulu (indiquer visuellement qu'un compte Roblox est
        associé à cette bannière) sans reproduire le tracé exact de la
        marque déposée.
        """
        SUPERSAMPLE = 4
        ss = size * SUPERSAMPLE
        img = Image.new("RGBA", (ss, ss), (0, 0, 0, 0))
        d = ImageDraw.Draw(img)

        margin = ss * 0.05
        box = (margin, margin, ss - margin, ss - margin)
        radius = ss * 0.20
        d.rounded_rectangle(box, radius=radius, fill=(15, 15, 17, 235))
        d.rounded_rectangle(box, radius=radius, outline=(255, 255, 255, 50), width=max(1, int(ss * 0.01)))

        try:
            font = ImageFont.truetype(
                "/usr/share/fonts/truetype/google-fonts/Poppins-Bold.ttf", int(ss * 0.62)
            )
        except Exception:
            try:
                font = ImageFont.truetype(
                    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", int(ss * 0.62)
                )
            except Exception:
                font = ImageFont.load_default()

        text = "R"
        bbox = d.textbbox((0, 0), text, font=font)
        tw, th = bbox[2] - bbox[0], bbox[3] - bbox[1]
        tx = ss / 2 - tw / 2 - bbox[0]
        ty = ss / 2 - th / 2 - bbox[1]
        d.text((tx, ty), text, font=font, fill=(255, 255, 255, 255))

        return img.resize((size, size), Image.LANCZOS)

    @classmethod
    def _compose_default_banner_sync(cls, with_roblox_badge: bool) -> Optional[bytes]:
        """
        Compose (une seule fois, voir cache ci-dessous) l'image de bannière
        par défaut, avec le badge Roblox superposé en haut à droite si
        `with_roblox_badge` est vrai. Renvoie les bytes PNG résultants, ou
        None si l'asset source est introuvable ou si Pillow est absent.
        """
        if not PIL_AVAILABLE:
            return None
        if not os.path.isfile(DEFAULT_BANNER_ASSET_PATH):
            log.warning(
                "Asset de bannière par défaut introuvable : %s", DEFAULT_BANNER_ASSET_PATH
            )
            return None

        try:
            banner = Image.open(DEFAULT_BANNER_ASSET_PATH).convert("RGBA")
        except Exception:
            log.exception("Impossible d'ouvrir l'asset de bannière par défaut.")
            return None

        if with_roblox_badge:
            bw, _bh = banner.size
            badge_size = max(1, round(bw * DEFAULT_BANNER_ROBLOX_BADGE_RATIO))
            badge = cls._build_roblox_badge_image(badge_size)
            margin_px = round(bw * DEFAULT_BANNER_ROBLOX_BADGE_MARGIN_RATIO)
            pos = (bw - badge_size - margin_px, margin_px)
            banner.paste(badge, pos, badge)

        buf = io.BytesIO()
        banner.convert("RGB").save(buf, format="PNG")
        return buf.getvalue()

    async def _get_default_banner_attachment(
        self, *, with_roblox_badge: bool
    ) -> Tuple[Optional[discord.File], Optional[str]]:
        """
        Renvoie (discord.File, "attachment://...") pour la bannière par
        défaut, avec ou sans le badge Roblox selon `with_roblox_badge`.

        OPTIMISATION VITESSE : les deux variantes possibles (avec/sans
        badge) sont composées UNE SEULE FOIS au premier appel puis mises
        en cache en mémoire pour la durée de vie du process — inutile de
        refaire tourner PIL à chaque connexion pour une image qui ne
        change jamais tant que l'asset source ne change pas.
        """
        cache = self._default_banner_bytes_cache
        cached = cache.get(with_roblox_badge)
        if cached is None:
            composed = await asyncio.to_thread(
                self._compose_default_banner_sync, with_roblox_badge
            )
            if composed is None:
                return None, None
            cache[with_roblox_badge] = composed
            cached = composed

        suffix = "_roblox" if with_roblox_badge else ""
        filename = f"default_banner{suffix}.png"
        file = discord.File(io.BytesIO(cached), filename=filename)
        return file, f"attachment://{filename}"

    # ─────────────────────────────────────────
    # Rapport de bug -> DM au propriétaire
    # ─────────────────────────────────────────

    async def send_report_to_owner(
        self,
        interaction: discord.Interaction,
        content: str,
        *,
        category: Optional[str] = None,
        attachments: Sequence[object] = (),
    ) -> Tuple[bool, Optional[float]]:
        """
        Envoie le contenu du formulaire de signalement en DM au propriétaire
        du bot, avec sa catégorie et les captures jointes (formulaire V2).

        Renvoie (succès, secondes_restantes_de_cooldown) :
          - (True, None) : envoyé avec succès.
          - (False, remaining) : bloqué par le cooldown anti-spam, avec le
            nombre de secondes restantes à afficher à l'utilisateur.
          - (False, None) : échec technique (DM fermés, erreur réseau...).

        ── ANTI-ABUS ──
        Le cooldown est posé AVANT l'envoi effectif pour qu'un double-clic
        très rapide ne puisse jamais passer les deux fois. Les pièces
        jointes sont limitées en nombre (REPORT_MAX_FILES) et en taille
        (REPORT_MAX_FILE_BYTES).
        """
        reporter_id = interaction.user.id
        now_mono = time.monotonic()
        last_sent = self._report_last_sent.get(reporter_id, 0.0)
        elapsed = now_mono - last_sent
        if elapsed < REPORT_COOLDOWN_SECONDS:
            return False, REPORT_COOLDOWN_SECONDS - elapsed
        self._report_last_sent[reporter_id] = now_mono

        try:
            owner = self.bot.get_user(BOT_OWNER_ID) or await self.bot.fetch_user(BOT_OWNER_ID)
            if owner is None:
                self._report_last_sent.pop(reporter_id, None)
                return False, None

            reporter = interaction.user
            guild_name = interaction.guild.name if interaction.guild else "DM"
            channel_name = getattr(interaction.channel, "name", "inconnu")
            files, images, others, missing = await self._collect_report_files(attachments)
            avatar = getattr(getattr(reporter, "display_avatar", None), "url", None)

            report_layout = ReportDMLayout(
                content=self._truncate(content, 1500),
                reporter=reporter,
                reporter_id=reporter.id,
                guild_name=str(guild_name),
                channel_name=str(channel_name),
                category=category,
                images=images,
                other_files=others,
                missing_files=missing,
                reporter_avatar=str(avatar) if avatar else None,
            )
            await owner.send(view=report_layout, files=files, allowed_mentions=discord.AllowedMentions.none())
            return True, None
        except Exception:
            log.exception("Impossible d'envoyer le rapport en DM au propriétaire.")
            # Échec technique : on rend le cooldown pour que l'utilisateur
            # puisse réessayer tout de suite (il n'a rien « consommé »).
            if self._report_last_sent.get(reporter_id) == now_mono:
                self._report_last_sent.pop(reporter_id, None)
            return False, None

    @staticmethod
    async def _collect_report_files(attachments: Sequence[object]):
        """Télécharge les pièces jointes du formulaire (taille et nombre limités).

        Renvoie (fichiers, noms d'images, noms d'autres fichiers, nb ignorés).
        Les fichiers sont renommés (piece_1.png…) : noms sûrs pour attachment://."""
        files: List[discord.File] = []
        images: List[str] = []
        others: List[str] = []
        missing = 0
        for index, att in enumerate(list(attachments)[:REPORT_MAX_FILES], start=1):
            size = int(getattr(att, "size", 0) or 0)
            raw_name = str(getattr(att, "filename", "") or "")
            ext = raw_name.rsplit(".", 1)[-1].lower() if "." in raw_name else "bin"
            ext = re.sub(r"[^a-z0-9]", "", ext)[:8] or "bin"
            if size > REPORT_MAX_FILE_BYTES or not hasattr(att, "to_file"):
                missing += 1
                continue
            name = f"piece_{index}.{ext}"
            try:
                files.append(await att.to_file(filename=name))
            except Exception as exc:
                log.warning("Pièce jointe de signalement ignorée (%r).", exc)
                missing += 1
                continue
            ctype = str(getattr(att, "content_type", "") or "")
            (images if ctype.startswith("image/") or ext in ("png", "jpg", "jpeg", "gif", "webp") else others).append(name)
        return files, images, others, missing

    # ─────────────────────────────────────────
    # Roblox — présence du joueur (inchangé)
    # ─────────────────────────────────────────

    async def _confirm_roblox(self, row, username, display):
        """Consommer la preuve et associer le compte dans le même commit."""
        async with self._db_write_lock:
            db = self._db
            if db is None:
                raise RuntimeError('SQLite fermée')
            try:
                await db.execute('BEGIN IMMEDIATE')
                async with db.execute('DELETE FROM roblox_verifications WHERE guild_id=? AND user_id=? '
                    'AND verification_code=? AND roblox_user_id=? AND expires_at>? AND attempts<?',
                    (row['guild_id'],row['user_id'],row['verification_code'],row['roblox_user_id'],int(time.time()),ROBLOX_VERIFY_MAX_ATTEMPTS)) as cur:
                    consumed = cur.rowcount == 1
                if consumed:
                    await db.execute('INSERT INTO connections(guild_id,user_id,roblox_user_id,roblox_username,roblox_display_name) '
                        'VALUES(?,?,?,?,?) ON CONFLICT(guild_id,user_id) DO UPDATE SET roblox_user_id=excluded.roblox_user_id, '
                        'roblox_username=excluded.roblox_username,roblox_display_name=excluded.roblox_display_name',
                        (row['guild_id'],row['user_id'],row['roblox_user_id'],username,display))
                await db.commit()
                return consumed
            except BaseException:
                await db.rollback()
                raise

    async def create_roblox_verification(
        self, guild_id: int, user_id: int, username: str
    ) -> Tuple[Optional[Dict[str, object]], Optional[str], Optional[int], str]:
        """Crée un code à usage limité ; aucune association n'est écrite avant preuve publique."""
        clean_username = (username or "").strip()
        if not is_plausible_roblox_username(clean_username):
            return None, None, None, "invalid_username"
        now = int(time.time())
        existing = await self._read(
            "SELECT created_at FROM roblox_verifications WHERE guild_id=? AND user_id=?",
            (int(guild_id), int(user_id)),
        )
        if existing and now - int(existing[0]["created_at"]) < ROBLOX_VERIFY_COOLDOWN_SECONDS:
            return None, None, None, "cooldown"
        resolved = await self.resolve_roblox_username(clean_username)
        if not resolved or not resolved.get("id"):
            return None, None, None, "lookup_failed"
        code = f"VALMORIA-{secrets.token_hex(8).upper()}"
        now = int(time.time())
        expires = now + ROBLOX_VERIFY_TTL_SECONDS
        changed = await self._write(
            """
            INSERT INTO roblox_verifications(guild_id, user_id, roblox_user_id, roblox_username,
                verification_code, created_at, expires_at, attempts)
            VALUES (?, ?, ?, ?, ?, ?, ?, 0)
            ON CONFLICT(guild_id, user_id) DO UPDATE SET
                roblox_user_id=excluded.roblox_user_id, roblox_username=excluded.roblox_username,
                verification_code=excluded.verification_code, created_at=excluded.created_at,
                expires_at=excluded.expires_at, attempts=0
            WHERE roblox_verifications.created_at <= excluded.created_at - ?
            """,
            (int(guild_id), int(user_id), int(resolved["id"]),
             str(resolved.get("name") or clean_username), code, now, expires, ROBLOX_VERIFY_COOLDOWN_SECONDS),
            require_change=True,
        )
        if not changed:
            return None, None, None, "cooldown"
        return resolved, code, expires, "ok"

    async def get_roblox_presence(self, roblox_user_id: Optional[int]) -> dict:
        """Récupère la présence Roblox avec cache TTL et déduplication des appels simultanés."""
        if not roblox_user_id:
            return {"visible": False, "reason": "no_id"}

        uid = int(roblox_user_id)
        now_mono = time.monotonic()
        cached = self._roblox_presence_cache.get(uid)
        if cached and now_mono - cached[1] < ROBLOX_PRESENCE_CACHE_SECONDS:
            return dict(cached[0])

        lock = self._roblox_api_locks.setdefault(("presence", uid), asyncio.Lock())
        async with lock:
            now_mono = time.monotonic()
            cached = self._roblox_presence_cache.get(uid)
            if cached and now_mono - cached[1] < ROBLOX_PRESENCE_CACHE_SECONDS:
                return dict(cached[0])

            result: dict
            try:
                session = await self._get_http_session()
                async with session.post(
                    "https://presence.roblox.com/v1/presence/users",
                    json={"userIds": [uid]},
                    timeout=aiohttp.ClientTimeout(total=8),
                    headers=ROBLOX_HTTP_HEADERS,
                ) as resp:
                    if resp.status != 200:
                        result = {"visible": False, "reason": "http_error"}
                    else:
                        data = await resp.json()
                        presences = data.get("userPresences", [])
                        if not presences:
                            result = {"visible": False, "reason": "no_presence"}
                        else:
                            presence = presences[0]
                            presence_type = presence.get("userPresenceType", 0)
                            place_id = presence.get("placeId")
                            result = {
                                "visible": bool(place_id),
                                "in_game": presence_type == 2,
                                "is_online": presence_type == 1,
                                "game_name": presence.get("lastLocation") or "Inconnu",
                                "place_id": place_id,
                                "status": presence_type,
                            }
            except Exception as exc:
                log.debug("Erreur Roblox API de présence user=%s : %s", uid, exc)
                result = {"visible": False, "reason": "exception"}

            self._roblox_presence_cache[uid] = (dict(result), time.monotonic())
            return result

    async def resolve_roblox_username(self, username: str) -> Optional[Dict[str, object]]:
        """
        Convertit un pseudo Roblox (tel que tapé par un utilisateur, ex:
        "Builderman") en identifiants Roblox via l'API officielle
        users.roblox.com/v1/usernames/users — nécessaire pour la commande
        ?roblox <pseudo>, qui accepte un pseudo plutôt qu'un ID numérique.

        Renvoie un dict {"id": int, "name": str, "display_name": str} si le
        pseudo existe bien, sinon None (pseudo introuvable ou erreur API).
        """
        username = (username or "").strip()
        if not username:
            return None
        if not is_plausible_roblox_username(username):
            # Format impossible pour un pseudo Roblox : inutile d'appeler l'API.
            log.info("Nom d’utilisateur Roblox refusé (format invalide) : %r", username[:40])
            return None

        url = "https://users.roblox.com/v1/usernames/users"
        try:
            session = await self._get_http_session()
            async with session.post(
                url,
                json={"usernames": [username], "excludeBannedUsers": False},
                timeout=aiohttp.ClientTimeout(total=10),
                headers=ROBLOX_HTTP_HEADERS,
            ) as resp:
                if resp.status != 200:
                    body_preview = (await resp.text())[:200]
                    log.warning(
                        "Résolution pseudo Roblox a échoué (HTTP %s) pour %r : %s",
                        resp.status, username, body_preview,
                    )
                    return None
                data = await resp.json()
                results = data.get("data", [])
                if not results:
                    return None
                r = results[0]
                return {
                    "id": r.get("id"),
                    "name": r.get("name"),
                    "display_name": r.get("displayName") or r.get("name"),
                }
        except Exception:
            log.warning("Impossible de résoudre le pseudo Roblox %r.", username)
            return None

    async def _refresh_roblox_identity(
        self, guild_id: int, discord_user_id: int, roblox_user_id: int,
        old_username: Optional[str], old_display_name: Optional[str],
    ) -> Tuple[Optional[str], Optional[str]]:
        """Rafraîchit pseudo et nom d'affichage depuis l'ID Roblox, avec cache TTL."""
        now_mono = time.monotonic()
        cached = self._roblox_profile_cache.get(int(roblox_user_id))
        if cached and now_mono - cached[1] < ROBLOX_PROFILE_CACHE_SECONDS:
            profile = cached[0]
        else:
            try:
                session = await self._get_http_session()
                async with session.get(
                    f"https://users.roblox.com/v1/users/{int(roblox_user_id)}",
                    timeout=aiohttp.ClientTimeout(total=8), headers=ROBLOX_HTTP_HEADERS,
                ) as resp:
                    if resp.status != 200:
                        return old_username, old_display_name
                    data = await resp.json()
                profile = {
                    "name": str(data.get("name") or old_username or ""),
                    "display_name": str(data.get("displayName") or data.get("name") or old_display_name or ""),
                }
                self._roblox_profile_cache[int(roblox_user_id)] = (profile, now_mono)
            except Exception:
                log.debug("Rafraîchissement identité Roblox indisponible pour id=%s", roblox_user_id, exc_info=True)
                return old_username, old_display_name
        username = str(profile.get("name") or old_username or "")
        display_name = str(profile.get("display_name") or username or old_display_name or "")
        if username and (username != old_username or display_name != old_display_name):
            await self.set_roblox_id_for_user(
                guild_id, discord_user_id, int(roblox_user_id),
                roblox_username=username, roblox_display_name=display_name,
            )
        return username or old_username, display_name or old_display_name

    async def get_roblox_headshot_url(self, roblox_user_id: int) -> Optional[str]:
        """Récupère le headshot Roblox avec cache long et déduplication des appels."""
        uid = int(roblox_user_id)
        now_mono = time.monotonic()
        cached = self._roblox_headshot_cache.get(uid)
        if cached and now_mono - cached[1] < ROBLOX_HEADSHOT_CACHE_SECONDS:
            return cached[0]

        lock = self._roblox_api_locks.setdefault(("headshot", uid), asyncio.Lock())
        async with lock:
            now_mono = time.monotonic()
            cached = self._roblox_headshot_cache.get(uid)
            if cached and now_mono - cached[1] < ROBLOX_HEADSHOT_CACHE_SECONDS:
                return cached[0]

            result: Optional[str] = None
            url = (
                "https://thumbnails.roblox.com/v1/users/avatar-headshot"
                f"?userIds={uid}&size=420x420&format=Png&isCircular=false"
            )
            try:
                session = await self._get_http_session()
                async with session.get(
                    url, timeout=aiohttp.ClientTimeout(total=8), headers=ROBLOX_HTTP_HEADERS
                ) as resp:
                    if resp.status == 200:
                        data = await resp.json()
                        results = data.get("data", [])
                        if results:
                            result = results[0].get("imageUrl")
            except Exception:
                log.debug("Impossible de récupérer le headshot Roblox user_id=%s", uid, exc_info=True)

            self._roblox_headshot_cache[uid] = (result, time.monotonic())
            return result

    # ─────────────────────────────────────────
    # Roblox — statistiques du jeu (API officielle games.roblox.com)
    # ─────────────────────────────────────────

    async def _get_roblox_universe_id(self) -> Optional[int]:
        """
        Convertit le place_id configuré (ROBLOX_GAME_CONFIG) en universe_id,
        requis par l'API games.roblox.com. Mis en cache indéfiniment le
        temps de vie du process (un universe_id ne change jamais pour un
        place_id donné).
        """
        if self._roblox_universe_id_cache is not None:
            return self._roblox_universe_id_cache

        place_id = ROBLOX_GAME_CONFIG.get("place_id")
        if not place_id:
            return None

        url = f"https://apis.roblox.com/universes/v1/places/{place_id}/universe"
        try:
            session = await self._get_http_session()
            async with session.get(
                url,
                timeout=aiohttp.ClientTimeout(total=10),
                headers=ROBLOX_HTTP_HEADERS,
            ) as resp:
                if resp.status != 200:
                    # Log explicite du code retourné : certains hébergeurs
                    # (VPS/datacenter) se voient répondre 403 par le WAF de
                    # Roblox — sans ce log, l'échec est totalement silencieux
                    # et impossible à diagnostiquer depuis les messages Discord.
                    body_preview = (await resp.text())[:200]
                    log.warning(
                        "Roblox universe lookup a échoué (HTTP %s) pour place_id=%s : %s",
                        resp.status, place_id, body_preview,
                    )
                    return None
                data = await resp.json()
                universe_id = data.get("universeId")
                if universe_id:
                    self._roblox_universe_id_cache = int(universe_id)
                    log.info("Universe Roblox résolu : place_id=%s -> universe_id=%s", place_id, universe_id)
                    return self._roblox_universe_id_cache
                log.warning("Réponse Roblox universe lookup sans universeId : %s", data)
        except Exception:
            log.exception("Impossible de convertir place_id -> universe_id.")
        return None

    async def get_roblox_game_stats(self) -> Optional[Dict[str, object]]:
        """
        Enveloppe avec verrou : quand le cache expire et que plusieurs ?tc
        arrivent en même temps, UN SEUL appel réseau est fait ; les autres
        attendent puis lisent le cache tout juste rempli.
        """
        now = time.monotonic()
        if (
            self._roblox_game_stats_cache is not None
            and (now - self._roblox_game_stats_cached_at) < ROBLOX_STATS_CACHE_SECONDS
        ):
            return self._roblox_game_stats_cache
        async with self._roblox_stats_lock:
            return await self._get_roblox_game_stats_unlocked()

    async def _get_roblox_game_stats_unlocked(self) -> Optional[Dict[str, object]]:
        """
        Récupère les statistiques réelles du jeu Roblox configuré via
        l'API officielle https://games.roblox.com/v1/games?universeIds=...
        Champs retournés : joueurs actuellement en jeu (playing), visites
        totales (visits), date de création (created), date de dernière
        mise à jour (updated), nom du créateur (creator_name).

        Mis en cache pendant ROBLOX_STATS_CACHE_SECONDS pour éviter de
        spammer l'API Roblox à chaque connexion (potentiellement des
        dizaines de fois par minute avec plusieurs serveurs actifs).
        """
        now = time.monotonic()
        if (
            self._roblox_game_stats_cache is not None
            and (now - self._roblox_game_stats_cached_at) < ROBLOX_STATS_CACHE_SECONDS
        ):
            return self._roblox_game_stats_cache

        universe_id = await self._get_roblox_universe_id()
        if not universe_id:
            return self._roblox_game_stats_cache  # renvoie l'ancien cache si dispo, sinon None

        url = f"https://games.roblox.com/v1/games?universeIds={universe_id}"
        try:
            session = await self._get_http_session()
            async with session.get(
                url,
                timeout=aiohttp.ClientTimeout(total=10),
                headers=ROBLOX_HTTP_HEADERS,
            ) as resp:
                if resp.status != 200:
                    body_preview = (await resp.text())[:200]
                    log.warning(
                        "Roblox games API a échoué (HTTP %s) pour universe_id=%s : %s",
                        resp.status, universe_id, body_preview,
                    )
                    return self._roblox_game_stats_cache
                data = await resp.json()
                games = data.get("data", [])
                if not games:
                    log.warning("Roblox games API : aucune donnée pour universe_id=%s", universe_id)
                    return self._roblox_game_stats_cache

                g = games[0]
                creator = g.get("creator") or {}
                stats = {
                    "playing": g.get("playing"),
                    "visits": g.get("visits"),
                    "created": g.get("created"),
                    "updated": g.get("updated"),
                    "creator_name": creator.get("name"),
                    "favorited_count": g.get("favoritedCount"),
                }
                self._roblox_game_stats_cache = stats
                self._roblox_game_stats_cached_at = now
                return stats
        except Exception:
            log.warning("Impossible de récupérer les statistiques du jeu Roblox.")
            return self._roblox_game_stats_cache

    @staticmethod
    def _format_roblox_iso_date(iso_str: Optional[str]) -> str:
        """Formate une date ISO 8601 renvoyée par l'API Roblox en 'JJ/MM/AAAA'."""
        if not iso_str:
            return "inconnue"
        try:
            cleaned = iso_str.replace("Z", "+00:00")
            dt = datetime.fromisoformat(cleaned)
            return dt.strftime("%d/%m/%Y")
        except Exception:
            return "inconnue"

    async def _build_roblox_stats_line(self) -> str:
        """
        Construit la ligne compacte de statistiques réelles du jeu, affichée
        directement sous le nom d'affichage : nombre de joueurs actuellement
        en ligne sur le jeu, nombre de visites totales, et date de la
        dernière mise à jour. Ces données proviennent de l'API officielle
        games.roblox.com (voir get_roblox_game_stats) ; si elles ne sont pas
        disponibles (API indisponible), la ligne l'indique clairement plutôt
        que d'afficher un chiffre à zéro trompeur.
        """
        stats = await self.get_roblox_game_stats()
        if not stats:
            return "-# 🎮 Stats du jeu indisponibles pour l’instant"

        playing     = stats.get("playing")
        visits      = stats.get("visits")
        updated_str = self._format_roblox_iso_date(stats.get("updated"))

        playing_str = self._format_number_fr(playing) if playing is not None else "?"
        visits_str  = self._format_number_fr(visits) if visits is not None else "?"

        return (
            f"-# <:IMG_6518:1436855759186034822> **{playing_str}**"
            f"  <:IMG_7394:1456763472271380522> **{visits_str}**"
            f"  <:IMG_5636:1420403214016057426> **{updated_str}**"
        )

    def _build_roblox_presentation_block(self) -> str:
        """
        Texte de présentation de Valmoria RolePlay V.2, adapté et traduit en
        français à partir du texte fourni, reformulé en un vrai petit
        paragraphe suivi (plutôt qu'une liste à puces) pour que la lecture
        s'enchaîne naturellement d'une idée à l'autre : l'impact du joueur
        sur la ville, l'expérience RP immersive, l'économie et les
        opportunités, la communauté sérieuse et respectueuse, puis les
        mises à jour régulières, avant une phrase de conclusion.
        """
        game_name = ROBLOX_GAME_CONFIG.get("game_name", "Valmoria RolePlay FR")
        return (
            f"  <:Valmoria:1456847040511213748> Bienvenue sur **{game_name} V.2**. En ville, ce que tu fais a des "
            "conséquences. <:IMG_0271:1524942508180901970> **Du vrai RP**, "
            "<:IMG_0269:1524940008006488165> **une économie tenue par les joueurs**, "
            "<:IMG_0272:1524942509929660497> **une communauté qui respecte le jeu**, et "
            "<:IMG_6084:1434204465417945249> **des events et des mises à jour** régulièrement. Bon jeu !"
        )

    # ─────────────────────────────────────────
    # Couleur dynamique selon le type de connexion
    # ─────────────────────────────────────────

    async def _determine_connection_color_and_label(
        self,
        guild_id: int,
        user_id: int,
        is_new: bool,
    ) -> Tuple[int, str]:
        """
        Détermine la couleur (et un petit libellé texte) du container selon
        le type de connexion :
            🟢 première connexion sur ce serveur
            🟣 premium (rôle premium détecté sur le membre)
            🟡 administrateur (permission "administrator" détectée)
            🔵 connexion normale (cas par défaut)
        """
        if is_new:
            return COLOR_FIRST_CONNECTION, "<:actif:1500137188749344789> Première connexion"

        guild = self.bot.get_guild(int(guild_id))
        member = guild.get_member(int(user_id)) if guild else None

        if member is not None:
            try:
                if member.guild_permissions.administrator:
                    return COLOR_ADMIN, "<:IMG_9105:1504246687743344690> Administrateur"
            except Exception as exc:
                log.debug("Lecture des permissions impossible pour user=%s : %r", user_id, exc)

            premium_role_id = self._get_premium_role_id(guild_id)
            if premium_role_id and any(r.id == premium_role_id for r in getattr(member, "roles", [])):
                return COLOR_PREMIUM, "🟣"

        return COLOR_NORMAL, "<a:IMG_6682:1441477092175908935>"

    def _is_guild_owner(self, guild_id: int, user_id: int) -> bool:
        """Renvoie True si l'utilisateur est le propriétaire de CE serveur Discord."""
        guild = self.bot.get_guild(int(guild_id))
        if guild is None or guild.owner_id is None:
            return False
        return int(guild.owner_id) == int(user_id)

    # ─────────────────────────────────────────
    # Construction des layouts (Components V2) — TEXTES IDENTIQUES À L'ORIGINAL (allégés)
    # ─────────────────────────────────────────

    async def _build_connect_layout(
        self,
        user_id: int,
        connected_at: Optional[int],
        guild_id: int,
        reference_now_ts: Optional[int] = None,
        status: Optional[str] = None,
        is_new: bool = False,
    ) -> ConnectionLayout:
        """
        Construit le layout de connexion.

        OPTIMISATION VITESSE : toutes les informations ci-dessous sont
        totalement indépendantes les unes des autres (nom/avatar de
        l'utilisateur, nombre de connectés, présence Roblox du joueur,
        statistiques du jeu, couleur dynamique, bannière de profil, avatar
        composé). Auparavant elles étaient récupérées une par une avec
        `await` (donc en attendant chaque appel réseau l'un après l'autre),
        ce qui rendait la réponse du bot lente. Elles sont maintenant
        lancées TOUTES EN MÊME TEMPS via asyncio.gather : le temps total
        d'attente devient celui de l'appel le plus lent, et non plus la
        somme de tous les appels — le bot répond donc beaucoup plus vite.
        """
        now_ts = int(reference_now_ts or time.time())
        # Point de départ pour mesurer le temps de réponse affiché en bas
        # du message (voir response_time_ms plus bas) — time.monotonic()
        # plutôt que time.time() car insensible aux ajustements d'horloge
        # système, donc plus fiable pour mesurer une durée.
        build_start_mono = time.monotonic()

        # Préférences de personnalisation de l'utilisateur (couleur, badges,
        # rôle, bannière, tag de serveur, infos Roblox, menu déplié) : simple
        # lecture SQLite, quasi instantanée, nécessaire AVANT de décider quoi
        # récupérer sur le réseau.
        prefs = await self.get_user_prefs(guild_id, user_id)

        # OPTIMISATION VITESSE (important) : on récupère d'abord UNIQUEMENT
        # l'URL de l'avatar (opération quasi gratuite, voir
        # _quick_avatar_url), ce qui permet de démarrer IMMÉDIATEMENT le
        # téléchargement + la composition PIL de l'avatar — de très loin
        # l'opération la plus lente de toute cette fonction (surtout pour
        # un avatar/décoration animé). Avant, cette étape ne démarrait
        # qu'une fois TOUTES les autres informations (nom, compteur,
        # stats Roblox, couleur, badges, pause...) entièrement terminées,
        # ce qui ajoutait leur temps cumulé au temps de composition de
        # l'avatar au lieu de les faire se recouvrir.
        avatar_url = await self._quick_avatar_url(user_id)
        avatar_task = asyncio.create_task(
            self._build_final_avatar(guild_id, user_id, avatar_url)
        )

        try:
            (
                (name, _avatar_url_unused),
                count,
                (roblox_id, roblox_username, roblox_display_name),
                stats_line,
                (color, color_label),
                badges_line,
                (is_paused, paused_at, paused_seconds, pause_count),
            ) = await asyncio.gather(
                self._safe_user_info(guild_id, user_id, show_server_tag=prefs.show_server_tag),
                self.get_current_connected_count(guild_id),
                self.get_roblox_profile_for_user(guild_id, user_id),
                self._build_roblox_stats_line(),
                self._determine_connection_color_and_label(guild_id, user_id, is_new),
                (
                    self._get_badges_line(guild_id, user_id)
                    if prefs.show_badges else self._empty_str()
                ),
                self.get_pause_state(guild_id, user_id),
            )
        except Exception:
            # Fiabilité : si une des infos ci-dessus échoue, avatar_task
            # continuerait de tourner en arrière-plan sans jamais être
            # attendue nulle part (fuite de task + éventuel warning
            # "exception never retrieved" si elle échoue aussi). On
            # l'annule proprement avant de relancer l'exception d'origine.
            avatar_task.cancel()
            raise

        if roblox_id and prefs.show_roblox:
            roblox_username, roblox_display_name = await self._refresh_roblox_identity(
                guild_id, user_id, int(roblox_id), roblox_username, roblox_display_name
            )

        # Couleur personnalisée choisie par l'utilisateur : prioritaire sur
        # la couleur automatique (le libellé de statut reste affiché).
        if prefs.custom_color is not None:
            color = prefs.custom_color

        # Texte de présentation du serveur : statique (ne dépend d'aucun
        # appel réseau), donc calculé directement sans passer par gather.
        presentation_block = self._build_roblox_presentation_block()

        # La présence Roblox du joueur, sa photo de profil, et son
        # nom/pseudo (si un roblox_id est associé) dépendent tous de
        # roblox_id (obtenu ci-dessus) ; la bannière et l'avatar composé
        # (déjà en cours depuis le tout début, voir avatar_task) sont
        # indépendants. On attend ici la fin de tout ce qui reste EN
        # PARALLÈLE — voir _build_roblox_profile_card pour l'encart dédié
        # affiché sur le message si roblox_id est renseigné.
        banner_task = (
            self._safe_user_banner(user_id) if prefs.show_banner and not prefs.custom_banner_url else self._none_value()
        )

        # Infos Roblox masquées par l'utilisateur => on ne les récupère pas
        # du tout (ni présence, ni photo) et on n'affiche pas le logo Roblox
        # sur la bannière par défaut.
        roblox_active = roblox_id if prefs.show_roblox else None

        if roblox_active:
            roblox_info, roblox_headshot_url, banner_url, (avatar_file, avatar_attachment_url) = await asyncio.gather(
                self.get_roblox_presence(roblox_id),
                self.get_roblox_headshot_url(roblox_id),
                banner_task,
                avatar_task,
            )
        else:
            roblox_info = None
            roblox_headshot_url = None
            banner_url, (avatar_file, avatar_attachment_url) = await asyncio.gather(
                banner_task,
                avatar_task,
            )

        # Une bannière personnalisée est appliquée seulement après validation
        # HTTPS en base ; sinon on retombe sur la bannière de profil/serveur.
        if prefs.custom_banner_url and prefs.show_banner and prefs.custom_banner_url.startswith("https://"):
            banner_url = prefs.custom_banner_url

        # ── Bannière par défaut (nouveau) ──
        # Si l'utilisateur n'a pas de bannière Discord personnalisée,
        # utilise l'image d'illustration du bot (assets/default_banner.png)
        # plutôt que de ne rien afficher — avec, en plus, le logo Roblox
        # ajouté en haut à droite si un compte Roblox est associé à cette
        # session (voir _get_default_banner_attachment).
        default_banner_file: Optional[discord.File] = None
        if prefs.show_banner:
            if not banner_url:
                banner_url = self._get_server_banner_url(guild_id)
            if not banner_url:
                default_banner_file, banner_url = await self._get_default_banner_attachment(
                    with_roblox_badge=bool(roblox_active)
                )
        else:
            # Bannière masquée par l'utilisateur : aucune image du tout.
            banner_url = None

        count_line = (
            f"\n**{count} personne{'s' if count > 1 else ''} "
            f"connectée{'s' if count > 1 else ''} actuellement**"
        )

        status_line = f"\nStatut actif : `{status}`" if status else ""
        pause_line = (
            "\n<:IMG_5159:1409710574656295053> **Session en pause.** "
            "Le chrono reprendra à la fin de la pause.\n"
            if is_paused else ""
        )

        if connected_at:
            # ── Correction : utiliser le temps effectif (hors pause) ──
            # Au lieu du temps brut (now_ts - connected_at), on calcule le
            # temps réellement connecté en soustrayant le temps de pause.
            # On réutilise les valeurs déjà récupérées par get_pause_state
            # ci-dessus (dans le asyncio.gather) pour éviter une requête DB
            # redondante.
            raw_elapsed = max(0, now_ts - int(connected_at))
            total_pause = paused_seconds
            if is_paused and paused_at is not None:
                # CORRECTION (rév. 15) : même plafond que le calcul réel
                # (get_effective_elapsed_seconds) — une pause oubliée ne
                # « mange » plus du temps au-delà de la durée max.
                total_pause += min(MAX_PAUSE_DURATION_SECONDS, max(0, now_ts - paused_at))
            elapsed = max(0, raw_elapsed - total_pause)
            dur       = self._format_duration(elapsed)
            since_line = (
                f"\n<:IMG_0273:1524944190323298377> En ligne depuis **{dur}** "
                f"· <t:{int(connected_at)}:R>\n"
            )
        else:
            since_line = "\n<:IMG_5159:1409710574656295053> En ligne depuis : `inconnu`\n"

        # Message allégé : les lignes "?mesco" / "?panel" ont été retirées
        # à la demande ; le reste des phrases et emojis d'origine est
        # conservé, avec le nouveau texte de présentation du serveur.
        # NOTE : la ligne Roblox n'est plus incluse ici — elle a maintenant
        # son propre encart séparé (voir roblox_card ci-dessous et
        # _build_roblox_profile_card dans ConnectionLayout), comme demandé.
        ordered_lines = {
            "status": status_line,
            "session": since_line,
            "pause": pause_line,
            "stats": count_line,
        }
        orders = {
            "session_first": ("session", "status", "pause", "stats"),
            "status_first": ("status", "session", "pause", "stats"),
            "stats_first": ("stats", "session", "status", "pause"),
        }
        ordered_details = "".join(ordered_lines[key] for key in orders.get(prefs.card_order, orders["session_first"]))
        game_link = _game_markdown_link()
        if prefs.card_style == "minimal":
            intro = f"<a:IMG_2771:1378532183009919067> **Connexion active** · {game_link}"
            outro = ""
        elif prefs.card_style == "accent":
            intro = f"<a:IMG_2771:1378532183009919067> **Te voilà connecté** · {game_link} <a:IMG_4931:1402870223991734343>"
            outro = ""
        else:
            intro = f"<a:IMG_2771:1378532183009919067> Tu es **connecté** à <:IMG_6084:1434204465417945249> {game_link} <a:IMG_4931:1402870223991734343>"
            outro = ""
        support_line = "" if prefs.compact_mode else "\n\n<:IMG_6104:1429938366279061726> Un souci ? Écris en MP à <@1109570292117938256> ou au <@1375158855176294441>."
        body = f"{intro}{presentation_block if not prefs.compact_mode else ''}\n\n{ordered_details}{support_line}{outro}"

        owner_emoji = "<:OWNER:1433982475058675805>" if self._is_guild_owner(guild_id, user_id) else ""
        role_display_line = (
            self._format_role_display_line(guild_id) if prefs.show_role else ""
        )
        badges_display_line = f"\n{badges_line}" if badges_line else ""
        title_line = (
            f"# <:IMG_6084:1434204465417945249> Connexion réussie\n"
            f"# {name}{owner_emoji}"
            f"{badges_display_line}\n"
            f"{stats_line}"
            f"{role_display_line}\n"
            f"-# {color_label}"
        )

        # ── Encart Roblox dédié (nouveau) ──
        # N'apparaît que si un compte Roblox est associé à cette session
        # (voir roblox_username sur ?tc <pseudo>) — une "petite cage"
        # séparée du reste des informations, avec la photo de profil
        # Roblox en thumbnail et le statut en jeu / hors ligne.
        roblox_card: Optional[Dict[str, object]] = None
        if roblox_active:
            roblox_card = {
                "display_name": roblox_display_name or roblox_username or f"ID {roblox_id}",
                "username": roblox_username,
                "headshot_url": roblox_headshot_url,
                "profile_url": f"https://www.roblox.com/users/{roblox_id}/profile",
                "presence": roblox_info,
            }

        # ── Temps de réponse (nouveau) ──
        # Mesuré depuis l'entrée dans cette fonction jusqu'à l'instant
        # présent (juste avant l'envoi) — couvre donc l'essentiel du
        # travail réel (téléchargements, composition d'avatar, requêtes
        # DB/API) sans compter le temps d'acheminement réseau Discord
        # lui-même (impossible à mesurer côté bot). Affiché en bas du
        # message, comme demandé.
        response_time_ms = round((time.monotonic() - build_start_mono) * 1000)
        gateway_latency = getattr(self.bot, "latency", None)
        gateway_ping_ms = (
            round(float(gateway_latency) * 1000)
            if isinstance(gateway_latency, (int, float)) and 0 <= gateway_latency < 60
            else None
        )

        layout = ConnectionLayout(
            self,
            banner_url=banner_url,
            avatar_attachment_url=avatar_attachment_url,
            title_line=title_line,
            body_markdown=self._truncate(body),
            accent_color=color,
            show_pause_button=True,
            is_paused=is_paused,
            pause_count=pause_count,
            roblox_card=roblox_card,
            response_time_ms=response_time_ms,
            gateway_ping_ms=gateway_ping_ms,
            menu_open=prefs.menu_open,
        )
        # On attache les FICHIERS sous forme de BYTES réutilisables (pas
        # d'objets discord.File, qui sont consommés au premier envoi et ne
        # peuvent PAS être réutilisés pour une édition ou un second envoi).
        # La propriété `_pending_files` (définie dans ConnectionLayout)
        # recrée un NOUVEAU discord.File à chaque accès, à partir de ces
        # octets — ce qui permet d'envoyer PUIS d'éditer le même message avec
        # les mêmes pièces jointes sans jamais réutiliser un fichier fermé.
        # (Correction du bug "discord.File consommé" de la version
        # précédente, où _do_disconnect et la boucle auto envoyaient puis
        # réutilisaient les MÊMES fichiers pour éditer la fiche originale.)
        self._attach_files_bytes(layout, avatar_file, default_banner_file)
        return layout

    async def _build_disconnect_layout(
        self,
        user_id: int,
        connected_at: Optional[int],
        disconnected_at: Optional[int],
        guild_id: int,
        reference_now_ts: Optional[int] = None,
        status: Optional[str] = None,
        auto: bool = False,
        session_snapshot: Optional[Dict[str, object]] = None,
    ) -> ConnectionLayout:
        """
        Fiche de DÉCONNEXION. La durée affichée vient de l'instantané
        `session_snapshot` (calculé par finish_session AVANT la remise à zéro
        des pauses) : elle est donc exacte, pauses déduites.
        """
        now_ts = int(reference_now_ts or time.time())
        disc_ts = int(disconnected_at) if disconnected_at else now_ts

        # L'avatar (opération la plus lente) est composé en parallèle du reste.
        avatar_url = await self._quick_avatar_url(user_id)
        avatar_task = asyncio.create_task(
            self._build_final_avatar(guild_id, user_id, avatar_url)
        )
        try:
            (name, _avatar_url_unused), count, prefs = await asyncio.gather(
                self._safe_user_info(guild_id, user_id),
                self.get_current_connected_count(guild_id),
                self.get_user_prefs(guild_id, user_id),
            )
        except Exception:
            avatar_task.cancel()
            raise

        # CORRECTION (rév. 15) : la fiche de fin respecte les préférences de
        # bannière (masquée / bannière personnalisée), comme la fiche active.
        if not prefs.show_banner:
            banner_task = self._none_value()
        elif prefs.custom_banner_url and prefs.custom_banner_url.startswith("https://"):
            banner_task = self._none_value()
        else:
            banner_task = self._safe_user_banner(user_id)
        banner_url, (avatar_file, avatar_attachment_url) = await asyncio.gather(banner_task, avatar_task)
        if prefs.show_banner:
            if prefs.custom_banner_url and prefs.custom_banner_url.startswith("https://"):
                banner_url = prefs.custom_banner_url
            if not banner_url:
                banner_url = self._get_server_banner_url(guild_id)
        else:
            banner_url = None

        plural = "s" if count > 1 else ""
        count_line = f"\n**{count} personne{plural} connectée{plural} actuellement**"
        status_line = f"\nStatut actif : `{status}`" if status else ""

        if session_snapshot is not None and session_snapshot.get("duration_effective_seconds") is not None:
            duration_str = self._format_duration(int(session_snapshot["duration_effective_seconds"]))
            if connected_at is None:
                connected_at = session_snapshot.get("started_at")  # toujours défini si la durée l'est
            pause_count = int(session_snapshot.get("pause_count") or 0)
            pause_note = ""
            if pause_count:
                pause_note = (
                    f" · {pause_count} pause{'s' if pause_count > 1 else ''} "
                    f"({self._format_duration(int(session_snapshot.get('total_pause_seconds') or 0))})"
                )
            time_info = (
                f"Temps compté : **{duration_str}**{pause_note}\n"
                f"-# Session ouverte le <t:{int(connected_at)}:F>"
            )
        elif connected_at:
            duration_str = self._format_duration(max(0, disc_ts - int(connected_at)))
            time_info = (
                f"Temps compté : **{duration_str}**\n"
                f"-# Session ouverte le <t:{int(connected_at)}:F>"
            )
        else:
            time_info = "Je n’ai pas pu retrouver l’heure de début de ta session."

        auto_note = (
            "\n<a:IMG_4388:1391771466944610335> *Ta session s’est fermée toute seule : durée max atteinte.*"
            if auto else ""
        )

        # CORRECTION (rév. 15) : il manquait un retour à la ligne entre la
        # phrase d'introduction et la durée (tout était collé sur une ligne).
        body = (
            "<a:IMG_5219:1411425126016225300> Tu viens de **te déconnecter** de "
            f"<:IMG_6084:1434204465417945249> {_game_markdown_link()} <a:IMG_4931:1402870223991734343>\n\n"
            f"<a:IMG_4386:1391769936745201754> {time_info}"
            f"{auto_note}\n\n"
            "<:IMG_6104:1429938366279061726> Un souci ? Écris en MP à "
            "<@1109570292117938256> ou au <@1375158855176294441>.\n"
            f"{status_line}"
            f"{count_line}"
            "\n*À bientôt sur Valmoria !*"
        )

        owner_emoji = "<:OWNER:1433982475058675805>" if self._is_guild_owner(guild_id, user_id) else ""
        title_line = (
            f"# <:IMG_6084:1434204465417945249> Déconnexion réussie\n"
            f"# {name}{owner_emoji}\n"
            f"-# <:IMG_6084:1434204465417945249> Déconnexion"
        )

        layout = ConnectionLayout(
            self,
            banner_url=banner_url,
            avatar_attachment_url=avatar_attachment_url,
            title_line=title_line,
            body_markdown=self._truncate(body),
            accent_color=COLOR_ERROR,
        )
        self._attach_files_bytes(layout, avatar_file)
        return layout

    @staticmethod
    def _attach_files_bytes(layout: ConnectionLayout, *files: Optional[discord.File]) -> None:
        """Copie le contenu des discord.File en BYTES réutilisables dans le layout."""
        for f in files:
            if f is None:
                continue
            try:
                layout._pending_files_bytes.append((f.fp.read(), f.filename))
            except Exception:
                log.exception("Impossible de lire la pièce jointe %r pour le layout.", getattr(f, "filename", "?"))
            finally:
                try:
                    f.close()
                except Exception as exc:
                    log.debug("Fermeture du fichier impossible : %r", exc)

    # ─────────────────────────────────────────
    # Recréation du message de connexion manquant
    # ─────────────────────────────────────────

    async def _too_short_preview(self, remaining_seconds: int) -> Preview:
        """Image « Encore un peu de patience » avec la barre du temps minimum."""
        total = max(1, MIN_SESSION_SECONDS)
        done = max(0, min(total, total - int(remaining_seconds)))
        return await build_preview_file(
            "disconnect",
            kicker="TEMPS MINIMUM",
            title="Encore un peu de patience",
            subtitle=(f"Il faut au moins {total // 60} min de session "
                      "(hors pauses) avant de te déconnecter."),
            progress=done / total,
            progress_label=f"Temps effectif : {self._format_duration(done)} sur {self._format_duration(total)}",
            progress_right=f"Encore {self._format_duration(remaining_seconds)}",
            chips=(f"Minimum {total // 60} min", "Les pauses ne comptent pas"),
        )

    async def _recreate_connection_message(
        self,
        guild_id: int,
        user_id: int,
        connected_at: Optional[int],
    ) -> Optional[int]:
        """
        Recrée le message de connexion s'il a été supprimé.
        Retourne le nouvel ID de message ou None.
        """
        if connected_at is None:
            return None

        connect_channel_id = self._get_connect_channel_id(guild_id)
        if connect_channel_id is None:
            return None

        conn_channel = await self._get_channel_safe(connect_channel_id)
        if not conn_channel:
            return None

        layout = await self._build_connect_layout(
            user_id,
            connected_at,
            guild_id=guild_id,
            reference_now_ts=int(time.time()),
        )

        sent = await self._send_layout_safe(
            conn_channel, layout, files=layout._pending_files
        )
        if sent and sent.id:
            await self._write(
                "UPDATE connections SET connection_msg_id=? WHERE guild_id=? AND user_id=?",
                (sent.id, guild_id, user_id),
            )
            return sent.id
        return None

    # ─────────────────────────────────────────
    # Commandes (test) — noms changés : tc / td (français uniquement)
    # ─────────────────────────────────────────

    async def _do_connect(
        self,
        ctx: commands.Context,
        target_user_id: Optional[int] = None,
        roblox_username: Optional[str] = None,
    ) -> None:
        """
        Logique de connexion, protégée par un verrou par utilisateur.

        target_user_id : si fourni (uniquement possible pour BOT_OWNER_ID,
        vérifié par l'appelant), la connexion est effectuée AU NOM de cet
        utilisateur plutôt que de ctx.author — le message affiche alors le
        profil de la cible (avatar, statut, etc.), exactement comme si
        c'était elle qui s'était connectée elle-même.

        roblox_username : pseudo Roblox optionnel fourni en argument de
        `?tc <pseudo>` (voir on_message/cmd_connect_test). S'il est fourni
        et se résout correctement, il est associé à CETTE session (stocké
        en base, réutilisé automatiquement aux connexions suivantes) et un
        encart dédié avec ses informations Roblox (en jeu / hors ligne,
        photo de profil) apparaît sur le message de connexion. Si le
        pseudo ne se résout pas (introuvable), un message d'avertissement
        est envoyé mais la connexion se poursuit normalement — un pseudo
        Roblox invalide ne doit jamais empêcher de se connecter.
        """
        if ctx.guild is None or not self._is_allowed_guild(ctx.guild.id):
            return await self._send_error_layout(ctx.channel, err("not_configured_guild"))

        connect_channel_id = self._get_connect_channel_id(ctx.guild.id)
        if connect_channel_id is None or ctx.channel.id != connect_channel_id:
            return await self._send_error_layout(ctx.channel, err("wrong_connect_channel"))

        guild_id = ctx.guild.id
        user_id  = target_user_id if target_user_id is not None else ctx.author.id

        # Verrou PAR UTILISATEUR (celui qui est réellement connecté, pas
        # celui qui a tapé la commande) : deux utilisateurs différents
        # (même sur le même serveur), ou le même utilisateur sur deux
        # serveurs différents, exécutent leur commande en parallèle sans
        # jamais s'attendre. Seul un double-appel du MÊME utilisateur sur le
        # MÊME serveur est sérialisé, pour éviter une double-connexion.
        await self._startup[guild_id].wait()
        if guild_id not in self._ready_guilds:
            return await self._send_error_layout(ctx.channel, 'Je n’arrive pas à lire l’historique du salon. Ta session n’a pas bougé, réessaie dans un instant.')
        lock = await self._get_user_lock(guild_id, user_id)
        async with lock:
            is_new = await self.is_first_connection(guild_id, user_id)
            now_ts = int(ctx.message.created_at.timestamp())
            result, _ = await self._apply_event(ctx.message,user_id,'connect')
            if result == 'relecture':
                return
            if result != 'connexion':
                return await self._send_error_layout(ctx.channel, err('already_connected') if result == 'deja_connecte' else 'Cette commande ne correspond plus à ta session. Rien n’a changé.')

            # Association Roblox uniquement après preuve de propriété.
            # Un administrateur ne peut pas vérifier le compte d'un autre membre.
            if roblox_username:
                if user_id != ctx.author.id:
                    await self._send_error_layout(
                        ctx.channel,
                        "Seul le titulaire de la session peut lancer la vérification Roblox.",
                    )
                else:
                    resolved, code, expires, verify_status = await self.create_roblox_verification(
                        guild_id, user_id, roblox_username
                    )
                    if resolved and code and expires:
                        try:
                            user = self.bot.get_user(user_id) or await self.bot.fetch_user(user_id)
                            await user.send(
                                view=RobloxVerificationPrompt(self, guild_id, user_id, code, expires)
                            )
                            await self._send_notice_layout(
                                ctx.channel,
                                "🔐 Je t’ai envoyé un code en MP. "
                                "Ton compte Roblox sera lié une fois le code vérifié.",
                                title="Vérification Roblox",
                            )
                        except discord.Forbidden:
                            await self._send_error_layout(
                                ctx.channel,
                                "Je n’arrive pas à t’envoyer de MP. Passe par le bouton **Roblox** de ta fiche.",
                            )
                    elif verify_status == "cooldown":
                        await self._send_error_layout(ctx.channel, "Attends une minute avant de demander un nouveau code Roblox.")
                    else:
                        await self._send_error_layout(
                            ctx.channel,
                            "Je ne trouve pas ce compte Roblox. Ta connexion compte quand même, mais aucun compte n’a été lié.",
                        )

            # OPTIMISATION VITESSE : la récupération du salon Discord ne
            # dépend de rien d'autre — on la lance en même temps que la
            # construction (plus longue) du layout, au lieu d'attendre que
            # le layout soit fini pour seulement ensuite aller chercher le
            # salon. Le bot répond ainsi dès que le layout est prêt, sans
            # temps mort supplémentaire.
            layout, channel = await asyncio.gather(
                self._build_connect_layout(
                    user_id, now_ts, guild_id=guild_id, reference_now_ts=int(time.time()), is_new=is_new
                ),
                self._get_channel_safe(connect_channel_id),
            )

            sent_msg = (
                await self._send_layout_safe(channel, layout, files=layout._pending_files)
                if channel else None
            )

            if sent_msg and sent_msg.id:
                await self._write(
                    "UPDATE connections SET connection_msg_id=? WHERE guild_id=? AND user_id=?",
                    (sent_msg.id, guild_id, user_id),
                )

    async def _do_disconnect(
        self, ctx: commands.Context, target_user_id: Optional[int] = None,
    ) -> None:
        """
        Logique de déconnexion, protégée par un verrou par utilisateur.

        target_user_id : si fourni (uniquement possible pour BOT_OWNER_ID,
        vérifié par l'appelant), la déconnexion FORCÉE de cette cible est
        effectuée par le propriétaire du bot, avec un bypass TOTAL de la
        durée minimale de 10 minutes (peu importe depuis quand la cible
        est connectée) — utile par exemple si un utilisateur n'a pas
        terminé sa connexion et doit être déconnecté avant les 10 minutes.
        """
        if ctx.guild is None or not self._is_allowed_guild(ctx.guild.id):
            return await self._send_error_layout(ctx.channel, err("not_configured_guild"))

        disconnect_channel_id = self._get_disconnect_channel_id(ctx.guild.id)
        if disconnect_channel_id is None or ctx.channel.id != disconnect_channel_id:
            return await self._send_error_layout(ctx.channel, err("wrong_disconnect_channel"))

        guild_id = ctx.guild.id
        acting_as_owner_on_other = target_user_id is not None and ctx.author.id == BOT_OWNER_ID
        user_id  = target_user_id if acting_as_owner_on_other else ctx.author.id
        # Bypass de la durée minimale : soit c'est le propriétaire du bot
        # qui se déconnecte lui-même, soit il force la déconnexion d'un
        # autre utilisateur en son nom — dans les deux cas, aucune limite.

        await self._startup[guild_id].wait()
        if guild_id not in self._ready_guilds:
            return await self._send_error_layout(ctx.channel, 'Je n’arrive pas à lire l’historique du salon. Ta session n’a pas bougé, réessaie dans un instant.')
        lock = await self._get_user_lock(guild_id, user_id)
        async with lock:
            now_ts = int(ctx.message.created_at.timestamp())
            result, session_snapshot = await self._apply_event(ctx.message,user_id,'disconnect',forced=acting_as_owner_on_other)
            if result == 'relecture':
                return
            if result == 'trop_court':
                # NOUVEAU : barre de progression illustrée du temps minimum.
                remaining = max(0, int(session_snapshot['remaining']))
                return await self._send_error_layout(
                    ctx.channel,
                    'Pas encore assez de temps. Il reste **' + self._format_duration(remaining) + '**.',
                    preview=await self._too_short_preview(remaining),
                )
            if result != 'deconnexion':
                return await self._send_error_layout(ctx.channel, err('not_connected') if result == 'deconnexion_sans_session' else 'Cette commande ne correspond plus à ta session. Rien n’a changé.')
            connected_at = session_snapshot['started_at']
            conn_msg_id = session_snapshot['connection_msg_id']

            # OPTIMISATION VITESSE : même principe que _do_connect — le
            # salon Discord est récupéré EN MÊME TEMPS que le layout est
            # construit, plutôt que l'un après l'autre.
            # NOTE (nouveau) : on passe session_snapshot au layout pour que
            # la durée affichée utilise duration_effective_seconds (calculé
            # AVANT la remise à zéro des pauses), sans relire les pauses
            # depuis la base (elles sont déjà à zéro à cet instant).
            layout, channel = await asyncio.gather(
                self._build_disconnect_layout(
                    user_id,
                    connected_at,
                    now_ts,
                    guild_id=guild_id,
                    reference_now_ts=now_ts,
                    session_snapshot=session_snapshot,
                ),
                self._get_channel_safe(disconnect_channel_id),
            )

            if channel:
                await self._send_layout_safe(channel, layout, files=layout._pending_files)

            # ── Correction : mettre à jour le message de connexion original ──
            # Le message de connexion dans le salon dédié doit être édité pour
            # refléter la déconnexion, sinon il reste affiché avec des
            # informations obsolètes ("Connecté depuis..." avec le bouton pause
            # toujours actif). On édite donc ce message avec le layout de
            # déconnexion, comme le fait déjà la background_loop pour
            # l'auto-déconnexion.
            connect_channel_id = self._get_connect_channel_id(guild_id)
            if connect_channel_id and conn_msg_id:
                conn_ch = await self._get_channel_safe(connect_channel_id)
                if conn_ch:
                    # Session déjà archivée : un souci de lecture ne doit pas faire échouer ?td.
                    conn_msg = await self._fetch_message_quiet(conn_ch, conn_msg_id)
                    if conn_msg is not None:
                        # On réutilise le même layout que celui envoyé dans le
                        # salon de déconnexion (même contenu, même avatar).
                        await self._edit_layout_safe(
                            conn_msg, layout,
                            files=layout._pending_files,
                        )

    # ─────────────────────────────────────────
    # Bouton pause/reprendre
    # ─────────────────────────────────────────

    async def handle_pause_toggle(self, interaction: discord.Interaction) -> None:
        """
        Bouton « Mettre en pause » / « Reprendre » de la fiche.

        NOUVEAU (rév. 15) : le clic n'agit plus directement. Il ouvre un
        APERÇU PRIVÉ illustré qui montre ce qui va se passer (chrono gelé,
        durée max, pauses restantes / temps passé en pause) avec un bouton
        de confirmation. Évite de « gâcher » une des pauses limitées par un
        clic accidentel. L'action est ensuite exécutée par _execute_pause_toggle,
        qui revérifie TOUT sous le verrou (l'état a pu changer entre-temps).

        Seul le propriétaire de la session (ou le propriétaire du bot) peut
        la mettre en pause / la reprendre.
        """
        if interaction.guild is None or interaction.message is None:
            return await self._ack_ephemeral(interaction, "Ça ne marche que sur le serveur.")
        guild_id = interaction.guild.id
        if not self._is_allowed_guild(guild_id):
            return await self._ack_ephemeral(interaction, "Le système de connexion n'est pas activé sur ce serveur.")
        if guild_id not in self._ready_guilds:
            return await self._ack_ephemeral(interaction, "Le bot rattrape l’historique. Réessaie dans un instant.")

        # Acquittement immédiat (limite Discord de 3 s) : l'aperçu est une image.
        try:
            await interaction.response.defer(ephemeral=True, thinking=True)
        except discord.InteractionResponded:
            pass
        except Exception:
            log.exception("Impossible de defer l'interaction du bouton pause.")

        owner_user_id = await self._find_user_id_by_connection_msg(guild_id, interaction.message.id)
        if owner_user_id is None:
            return await self._ack_ephemeral(
                interaction,
                "Cette session n’existe plus. Elle est sans doute déjà terminée.",
            )
        if interaction.user.id not in (owner_user_id, BOT_OWNER_ID):
            return await self._ack_ephemeral(
                interaction, "Seule la personne de cette fiche peut la mettre en pause."
            )

        is_paused, paused_at, _paused_seconds, pause_count = await self.get_pause_state(guild_id, owner_user_id)
        now_ts = int(time.time())
        if not is_paused and pause_count >= MAX_PAUSES_PER_SESSION:
            return await self._ack_ephemeral(
                interaction,
                f"Tu as déjà utilisé tes {MAX_PAUSES_PER_SESSION} pauses. "
                "Déconnecte-toi puis reconnecte-toi pour en avoir de nouvelles.",
            )

        if not is_paused:
            remaining_after = MAX_PAUSES_PER_SESSION - pause_count - 1
            plural = "s" if remaining_after > 1 else ""
            preview = await build_visual(
                "pause", steps=True,
                chips=(f"Pause max {max(1, MAX_PAUSE_DURATION_SECONDS // 60)} min",
                       f"{remaining_after} pause{plural} restante{plural} ensuite"),
            )
            title = "⏸️ Mettre ta session en pause ?"
            text = (
                "Le chrono s’arrête jusqu’à ce que tu reprennes, "
                f"**{self._format_duration(MAX_PAUSE_DURATION_SECONDS)}** maximum. Après, il repart tout seul.\n"
                f"-# Pause {pause_count + 1} sur {MAX_PAUSES_PER_SESSION}."
            )
            label, emoji, style, color = "Mettre en pause", E("pause"), discord.ButtonStyle.primary, 0xF0B232
        else:
            paused_for = min(MAX_PAUSE_DURATION_SECONDS, max(0, now_ts - (paused_at or now_ts)))
            preview = await build_visual(
                "resume", steps=True,
                chips=(f"En pause depuis {self._format_duration(paused_for)}", "Aucune pause consommée"),
            )
            title = "▶️ Reprendre ta session ?"
            text = ("Le chrono repart là où il s’était arrêté.\n"
                    "-# Le temps de pause n’est pas compté.")
            label, emoji, style, color = "Reprendre", E("resume"), discord.ButtonStyle.success, COLOR_FIRST_CONNECTION

        source_message = interaction.message
        expected_paused = is_paused

        async def _confirm(i: discord.Interaction) -> None:
            await self._execute_pause_toggle(i, guild_id, owner_user_id, source_message, expected_paused=expected_paused)

        view = ActionConfirmLayout(
            owner_id=interaction.user.id,
            preview=preview,
            title=title,
            text=text,
            color=color,
            confirm_label=label,
            confirm_emoji=emoji,
            confirm_style=style,
            on_confirm=_confirm,
        )
        await send_ephemeral_with_preview(interaction, view, preview)

    async def _execute_pause_toggle(
        self,
        interaction: discord.Interaction,
        guild_id: int,
        owner_user_id: int,
        source_message: discord.Message,
        *,
        expected_paused: bool,
    ) -> None:
        """Exécute la pause / reprise confirmée depuis l'aperçu, puis met à jour la fiche publique."""
        # Anti-spam (après confirmation, sur la session visée).
        cooldown_key = (guild_id, owner_user_id)
        now_mono = time.monotonic()
        last_click = self._pause_toggle_last_click.get(cooldown_key, 0.0)
        if now_mono - last_click < PAUSE_TOGGLE_COOLDOWN_SECONDS:
            remaining = PAUSE_TOGGLE_COOLDOWN_SECONDS - (now_mono - last_click)
            return await interaction.response.edit_message(
                view=NoticeLayout(f"Attends encore {remaining:.1f} s avant de recliquer.",
                                  color=COLOR_ERROR),
                attachments=[],
            )
        self._pause_toggle_last_click[cooldown_key] = now_mono

        try:
            await interaction.response.defer()
        except discord.InteractionResponded:
            pass

        async def _finish(text: str, color: int) -> None:
            try:
                await interaction.edit_original_response(view=NoticeLayout(text, color=color), attachments=[])
            except Exception:
                log.exception("Impossible de confirmer la pause à l'utilisateur.")

        lock = await self._get_user_lock(guild_id, owner_user_id)
        async with lock:
            if (not await self.is_connected(guild_id, owner_user_id) or
                    await self.get_connection_msg_id(guild_id, owner_user_id) != source_message.id):
                return await _finish("Cette session est déjà terminée.", COLOR_ERROR)
            now_ts = int(time.time())
            is_paused, paused_at, paused_seconds, pause_count = await self.get_pause_state(guild_id, owner_user_id)
            if is_paused != expected_paused:
                return await _finish(
                    "La pause a changé entre-temps. "
                    "Rien n’a été modifié.", COLOR_ERROR)
            if is_paused:
                # Reprise : on ajoute la durée de la pause terminée (plafonnée).
                extra = min(MAX_PAUSE_DURATION_SECONDS, max(0, now_ts - (paused_at or now_ts)))
                await self.set_pause_state(
                    guild_id, owner_user_id, paused=False, paused_at=None, paused_seconds=paused_seconds + extra,
                )
                result_text, result_color = (
                    f"▶️ C’est reparti. Ta pause a duré **{self._format_duration(extra)}**, elle ne compte pas.",
                    COLOR_FIRST_CONNECTION,
                )
            else:
                if pause_count >= MAX_PAUSES_PER_SESSION:
                    return await _finish(
                        f"Tu as déjà utilisé tes {MAX_PAUSES_PER_SESSION} pauses pour cette session.", COLOR_ERROR)
                await self.set_pause_state(
                    guild_id, owner_user_id, paused=True, paused_at=now_ts,
                    paused_seconds=paused_seconds, pause_count=pause_count + 1,
                )
                result_text, result_color = (
                    "⏸️ Session en pause. "
                    f"Le chrono repart tout seul <t:{now_ts + MAX_PAUSE_DURATION_SECONDS}:R> si tu oublies.",
                    0xF0B232,
                )
            connected_at = await self.get_connection_time(guild_id, owner_user_id)
            new_layout = await self._build_connect_layout(
                owner_user_id, connected_at, guild_id=guild_id, reference_now_ts=now_ts,
            )
        updated = await self._edit_layout_safe(source_message, new_layout, files=new_layout._pending_files)
        if not updated:
            result_text += "\n-# Ta fiche publique se mettra à jour dans quelques minutes."
        await _finish(result_text, result_color)

    # ─────────────────────────────────────────
    # Menu d'options + personnalisation
    # ─────────────────────────────────────────

    async def _resolve_session_owner(
        self, interaction: discord.Interaction, *, action: str
    ) -> Optional[int]:
        """
        Vérifications communes aux boutons du message de connexion
        (« Options », « Personnaliser ») : serveur configuré, session
        retrouvée via l'ID du message, et clic effectué par le propriétaire
        de la session (ou par le propriétaire du bot). Envoie elle-même la
        réponse éphémère d'erreur et renvoie None si une vérification échoue.
        """
        if interaction.guild is None or interaction.message is None:
            await self._ack_ephemeral(interaction, "Ça ne marche que sur le serveur.")
            return None

        guild_id = interaction.guild.id
        if not self._is_allowed_guild(guild_id):
            await self._ack_ephemeral(interaction, "Le système de connexion n'est pas activé sur ce serveur.")
            return None

        owner_user_id = await self._find_user_id_by_connection_msg(guild_id, interaction.message.id)
        if owner_user_id is None:
            await self._ack_ephemeral(
                interaction,
                "Cette session n’existe plus. Elle est sans doute déjà terminée.",
            )
            return None

        clicker_id = interaction.user.id
        if clicker_id != owner_user_id and clicker_id != BOT_OWNER_ID:
            await self._ack_ephemeral(
                interaction, f"Tu dois être la personne connectée pour {action}."
            )
            return None
        return owner_user_id

    async def handle_menu_toggle(self, interaction: discord.Interaction) -> None:
        """
        Bouton « Options » / « ✖️ » : déplie ou replie la ligne de SIX boutons
        (2 lignes) sous le message. L'état est enregistré en base
        (menu_open) pour survivre aux rafraîchissements automatiques.

        OPTIMISATION VITESSE (nouveau) : la version précédente reconstruisait
        TOUT le profil (téléchargement avatar/décoration + recomposition PIL
        + fetch utilisateur + requêtes Roblox) pour simplement montrer/cacher
        des boutons — c'était la source de latence ressentie. Ici, on
        utilise LayoutView.from_message pour récupérer le layout EXISTANT du
        message, puis on remplace UNIQUEMENT les lignes de contrôles (boutons)
        par les nôtres (reconstruits avec nos callbacks), en conservant
        INTACT le contenu, les images et les attachments du message.
        Aucun appel réseau, aucune recomposition d'avatar, aucune requête
        Roblox : la bascule du menu est quasi instantanée.
        """
        # 1. Acquitte immédiatement (limite Discord de 3 s) pour éviter
        #    "Cette interaction a échoué" pendant les vérifications ci-dessous.
        try:
            await interaction.response.defer()
        except discord.InteractionResponded:
            pass
        except Exception:
            log.exception("Impossible de defer l'interaction du bouton options.")

        if interaction.guild is None or interaction.message is None:
            return await self._followup_ephemeral(interaction, "Ça ne marche que sur le serveur.")

        guild_id = interaction.guild.id
        if not self._is_allowed_guild(guild_id):
            return await self._followup_ephemeral(interaction, "Le système de connexion n'est pas activé sur ce serveur.")

        # Vérifie que le message provient bien du bot (le clic est autorisé
        # pour tout le monde : menu_options est accessible à tout utilisateur,
        # pas seulement au propriétaire de la session).
        # NOTE : on ne force pas ici la vérification "propriétaire de la
        # session" comme pour Pause/Personnaliser, car le menu_options
        # doit être utilisable par tous (les boutons "Connectés", "Historique"
        # et "Roblox" ouvrent des panneaux PRIVÉS du CLIQUEUR, pas du
        # propriétaire).
        clicker_id = interaction.user.id

        # Anti-abus : cooldown court sur le clic.
        key = (guild_id, clicker_id)
        now_mono = time.monotonic()
        last_click = self._menu_toggle_last_click.get(key, 0.0)
        if now_mono - last_click < MENU_TOGGLE_COOLDOWN_SECONDS:
            return await self._followup_ephemeral(
                interaction,
                "<:IMG_6084:1434204465417945249> Pas si vite, attends une seconde."
            )
        self._menu_toggle_last_click[key] = now_mono

        # 2. Détermine l'OWNER de la session associée à CE message (si
        #    la session est ACTIVE). Si la session est terminée (message
        #    de déconnexion), l'owner est le CLIQUEUR (le menu doit
        #    fonctionner aussi sur une fiche terminée).
        # NOTE (nouveau) : on prend le verrou utilisateur pour éviter qu'un
        #    double-clic très rapide (avant l'expiration du cooldown) ne
        #    bascule le menu DEUX fois dans le même sens — le cooldown
        #    anti-spam est déjà posé mais ce verrou protège en plus les
        #    écritures concurrentes sur la même ligne DB.
        owner_user_id = await self._find_user_id_by_connection_msg(guild_id, interaction.message.id)
        is_active_session = owner_user_id is not None
        if is_active_session:
            # Session ACTIVE : l'état est stocké en base sur la ligne du
            # PROPRIÉTAIRE de la session. CORRECTION : le verrou pris est
            # désormais celui du propriétaire (c'est sa ligne qu'on écrit),
            # et non celui du cliqueur.
            user_lock = await self._get_user_lock(guild_id, owner_user_id)
            async with user_lock:
                prefs = await self.get_user_prefs(guild_id, owner_user_id)
                new_menu_open = not bool(prefs.menu_open)
                await self.set_user_prefs(guild_id, owner_user_id, {"menu_open": new_menu_open})
        else:
            # Fiche TERMINÉE (déconnexion) : CORRECTION — l'ancienne version
            # écrivait menu_open sur la ligne du CLIQUEUR, ce qui (a) modifiait
            # l'état du menu de SA propre session active ailleurs, et (b) ne
            # faisait rien s'il n'avait pas de ligne en base => le menu ne
            # pouvait plus jamais être refermé. L'état est maintenant déduit
            # du message lui-même (présence du bouton Connectés = menu ouvert).
            owner_user_id = clicker_id
            new_menu_open = not self._message_menu_is_open(interaction.message)

        # 5. Récupère le layout ACTUEL du message via LayoutView.from_message
        #    (sans reconstruction d'avatar ni appel réseau) et remplace
        #    UNIQUEMENT les lignes de boutons.
        try:
            existing_layout = ui.LayoutView.from_message(interaction.message)
        except Exception:
            log.exception("Impossible de décoder le layout du message pour l'édition du menu.")
            return await self._followup_ephemeral(
                interaction, "Le menu ne s’est pas mis à jour. Réessaie dans quelques secondes."
            )

        # Seules les lignes de boutons (et la petite ligne d'aide) changent :
        # avatar, bannière et textes restent intacts, sans appel réseau.
        try:
            if is_active_session:
                is_paused, _paused_at, _paused_seconds, pause_count = await self.get_pause_state(
                    guild_id, owner_user_id
                )
            else:
                is_paused, pause_count = False, 0
            rows = build_menu_rows(
                self, active=is_active_session, menu_open=new_menu_open,
                is_paused=is_paused, pause_count=pause_count,
            )
            hint = (
                menu_hint_text(is_paused=is_paused, pause_count=pause_count, menu_open=new_menu_open)
                if is_active_session else None
            )
            apply_menu_rows(existing_layout, rows, hint)
        except Exception:
            log.exception("Erreur lors de la reconstruction des boutons du menu.")
            return await self._followup_ephemeral(
                interaction, "Le menu ne s’est pas mis à jour. Réessaie dans quelques secondes."
            )

        try:
            # Layout éphémère : ne pas le garder dans le ViewStore (les clics
            # sont routés par custom_id vers PersistentControlsView).
            existing_layout.stop()
            await interaction.edit_original_response(view=existing_layout)
        except Exception:
            log.exception("Impossible d'éditer le message après ouverture/fermeture du menu.")
            await self._followup_ephemeral(
                interaction, "Le menu ne s’est pas mis à jour. Réessaie dans quelques secondes."
            )

    @staticmethod
    def _message_menu_is_open(message: discord.Message) -> bool:
        """True si le message affiche actuellement le menu Options déplié."""
        def _walk(components) -> bool:
            for comp in components or []:
                if getattr(comp, "custom_id", None) == CID_CONNECTED_LIST:
                    return True
                if _walk(getattr(comp, "children", None) or getattr(comp, "components", None)):
                    return True
                accessory = getattr(comp, "accessory", None)
                if accessory is not None and getattr(accessory, "custom_id", None) == CID_CONNECTED_LIST:
                    return True
            return False
        try:
            return _walk(message.components)
        except Exception as exc:
            log.warning("Lecture de l'état du menu impossible : %r", exc)
            return False

    async def _customize_preview(self, prefs: UserPrefs) -> Preview:
        """Image d'en-tête du panneau (omise si la bannière perso occupe déjà
        une galerie : Discord limite un message à 40 composants)."""
        if prefs.custom_banner_url and prefs.show_banner:
            return None
        return await build_preview_file("customize")

    async def handle_customize_open(self, interaction: discord.Interaction) -> None:
        """Ouvre le panneau éphémère de personnalisation (propriétaire de la session uniquement)."""
        owner_user_id = await self._resolve_session_owner(
            interaction, action="personnaliser ce message"
        )
        if owner_user_id is None:
            return
        guild_id = interaction.guild.id  # type: ignore[union-attr]
        self._customize_drafts.setdefault((int(guild_id), int(owner_user_id)), {})
        prefs = await self.get_user_prefs(guild_id, owner_user_id)
        preview = await self._customize_preview(prefs)
        await interaction.response.send_message(
            view=CustomizeLayout(self, guild_id, owner_user_id, prefs, preview=preview),
            files=preview_files(preview),
            ephemeral=True,
        )

    async def handle_customize_change(
        self,
        interaction: discord.Interaction,
        guild_id: int,
        owner_id: int,
        changes: Dict[str, object],
    ) -> None:
        """
        Applique un ou plusieurs réglages depuis le panneau de
        personnalisation : mise à jour du brouillon en mémoire et aperçu
        immédiat dans le panneau ; seule l'action de confirmation écrit en
        base puis programme le rafraîchissement de la fiche publique.
        """
        if interaction.user.id not in (owner_id, BOT_OWNER_ID):
            return await self._ack_ephemeral(
                interaction, "Ce panneau n’est pas à toi."
            )

        if not await self.is_connected(guild_id, owner_id):
            try:
                await interaction.response.edit_message(
                    view=NoticeLayout(
                        "Cette session est terminée. Reconnecte-toi pour modifier ta fiche.",
                        color=COLOR_ERROR,
                    )
                )
            except Exception:
                await self._ack_ephemeral(interaction, "Cette session est déjà terminée.")
            return

        draft = self._customize_drafts.setdefault((int(guild_id), int(owner_id)), {})
        for key, value in changes.items():
            if key not in PREF_ALL_COLUMNS:
                continue
            if key == "custom_color":
                draft[key] = None if value is None else int(value)
            elif key == "card_order" and value in {"session_first", "status_first", "stats_first"}:
                draft[key] = str(value)
            elif key == "card_style" and value in {"classic", "minimal", "accent"}:
                draft[key] = str(value)
            elif key == "custom_banner_url":
                banner = None if value is None else str(value).strip()
                if banner is None or (banner.startswith("https://") and len(banner) <= 500):
                    draft[key] = banner
            elif key in PREF_BOOL_COLUMNS:
                draft[key] = bool(value)
        prefs = await self.get_user_prefs(guild_id, owner_id)
        preview = await self._customize_preview(prefs)
        try:
            await interaction.response.edit_message(
                view=CustomizeLayout(self, guild_id, owner_id, prefs, preview=preview),
                attachments=preview_files(preview),
            )
        except discord.InteractionResponded:
            pass
        except Exception:
            log.exception("Impossible de mettre à jour l'aperçu de personnalisation.")
            await self._ack_ephemeral(interaction, "C’est noté, mais l’aperçu ne s’est pas mis à jour.")

    async def handle_customize_finish(
        self, interaction: discord.Interaction, guild_id: int, owner_id: int, *, confirm: bool
    ) -> None:
        if interaction.user.id not in (owner_id, BOT_OWNER_ID):
            return await self._ack_ephemeral(interaction, "Ce panneau n’est pas à toi.")
        draft_key = (int(guild_id), int(owner_id))
        # Ne retire le brouillon qu'après confirmation persistée : si SQLite
        # échoue, l'utilisateur ne perd pas ses réglages en attente.
        draft = dict(self._customize_drafts.get(draft_key, {}))
        saved = True
        if confirm and draft:
            try:
                saved = await self.set_user_prefs(guild_id, owner_id, draft)
            except Exception:
                log.exception("Enregistrement des réglages impossible.")
                saved = False
            if saved:
                self._schedule_connection_refresh(guild_id, owner_id)
        if not saved:
            # Le brouillon est conservé : un nouvel essai reste possible.
            return await self._ack_ephemeral(
                interaction,
                "Tes réglages ne sont pas enregistrés (ta session est peut-être terminée). "
                "Réessaie dans un instant.",
            )
        self._customize_drafts.pop(draft_key, None)
        text = (
            "✅ Enregistré. Ta fiche se met à jour."
            if confirm else "↩️ Annulé. Tes réglages n’ont pas changé."
        )
        try:
            await interaction.response.edit_message(
                view=NoticeLayout(text, color=COLOR_FIRST_CONNECTION if confirm else COLOR_NORMAL),
                attachments=[],
            )
        except Exception:
            await self._ack_ephemeral(interaction, text)

    # ─────────────────────────────────────────
    # NOUVEAU : « Connectés » (liste paginée des sessions actives)
    # ─────────────────────────────────────────

    async def handle_open_connected_list(self, interaction: discord.Interaction) -> None:
        """
        Bouton « 👥 Connectés » : ouvre un panneau PRIVÉ paginé listant les
        sessions ACTIVES sur CE serveur, avec nom Discord, durée de session
        et indicateur de pause pour chacune.

        NOTE (accès) : contrairement à Pause / Personnaliser, ce bouton est
        accessible à TOUT UTILISATEUR (pas seulement au propriétaire de la
        session) : le panneau affiche la liste des connectés du serveur,
        pas des données personnelles d'un autre utilisateur.
        """
        if interaction.guild is None:
            return await self._ack_ephemeral(interaction, "Ça ne marche que sur le serveur.")
        guild_id = interaction.guild.id
        if not self._is_allowed_guild(guild_id):
            return await self._ack_ephemeral(interaction, "Le système de connexion n'est pas activé sur ce serveur.")

        # Acquitte immédiat (limite Discord de 3 s) puis affiche le panneau.
        try:
            await interaction.response.defer(ephemeral=True, thinking=True)
        except discord.InteractionResponded:
            pass
        except Exception:
            log.exception("Impossible de defer l'interaction connectés.")

        requester_id = interaction.user.id
        view = await self.build_connected_list_view(guild_id, requester_id, page=0)
        try:
            await interaction.edit_original_response(view=view)
        except Exception:
            log.exception("Impossible d'envoyer le panneau connectés.")
            await self._followup_ephemeral(interaction, "Je n’arrive pas à afficher la liste pour l’instant.")

    async def build_connected_list_view(
        self, guild_id: int, requester_id: int, *, page: int = 0
    ) -> ui.LayoutView:
        """
        Page du panneau « Connectés » : sessions ACTIVES de CE serveur.

        CORRECTION (rév. 15) : les deux requêtes passent par la connexion de
        LECTURE (_read). Avant, elles prenaient le verrou d'ÉCRITURE : ouvrir
        la liste bloquait les ?tc / ?td / pauses de tout le monde.
        """
        page = max(0, int(page))
        total_rows = await self._read(
            "SELECT COUNT(*) AS n FROM connections WHERE guild_id=? AND connected=1", (guild_id,)
        )
        total = int(total_rows[0]["n"]) if total_rows else 0
        paused_rows = await self._read(
            "SELECT COUNT(*) AS n FROM connections WHERE guild_id=? AND connected=1 AND paused=1", (guild_id,)
        )
        paused_total = int(paused_rows[0]["n"]) if paused_rows else 0
        max_pages = max(0, (total + PAGE_SIZE_CONNECTED_LIST - 1) // PAGE_SIZE_CONNECTED_LIST)
        page = min(page, max(0, max_pages - 1)) if max_pages else 0
        rows = await self._read(
            """
            SELECT user_id, connected_at, paused, paused_at, paused_seconds, pause_count
            FROM connections
            WHERE guild_id=? AND connected=1
            ORDER BY connected_at, user_id
            LIMIT ? OFFSET ?
            """,
            (guild_id, PAGE_SIZE_CONNECTED_LIST, page * PAGE_SIZE_CONNECTED_LIST),
        )

        if total == 0:
            return NoticeLayout(
                "<:IMG_2186:1558955618138587217> Personne n’est connecté pour l’instant.",
                color=COLOR_NORMAL,
            )

        view = ConnectedListPanel(self, guild_id, requester_id)
        view.page = page
        now_ts = int(time.time())
        guild = self.bot.get_guild(guild_id)

        container = ui.Container(accent_color=COLOR_NORMAL)
        active_total = max(0, total - paused_total)
        summary = f"**{active_total}** en cours"
        if paused_total:
            summary += f" · **{paused_total}** en pause"
        if max_pages > 1:
            summary += f" · page {page + 1}/{max_pages}"
        container.add_item(TD(
            "# <:IMG_2186:1558955618138587217> Sessions en cours\n"
            f"-# {summary}"
        ))
        container.add_item(ui.Separator())
        for row in rows:
            user_id = int(row["user_id"])
            connected_at = row["connected_at"]
            is_paused = bool(row["paused"] or 0)
            paused_at = row["paused_at"]
            paused_seconds = int(row["paused_seconds"] or 0)

            member = guild.get_member(user_id) if guild else None
            user = member or self.bot.get_user(user_id)
            name = discord.utils.escape_markdown(str(user.display_name))[:64] if user is not None else f"<@{user_id}>"

            if connected_at is not None:
                raw_elapsed = max(0, now_ts - int(connected_at))
                total_pause = paused_seconds
                if is_paused and paused_at is not None:
                    total_pause += min(MAX_PAUSE_DURATION_SECONDS, max(0, now_ts - int(paused_at)))
                dur = self._format_duration(max(0, raw_elapsed - total_pause))
                since = f"<t:{int(connected_at)}:R>"
            else:
                dur, since = "inconnu", "`inconnu`"
            pause_indicator = " · <:IMG_5159:1409710574656295053> en pause" if is_paused else ""
            line = TD(f"**{name}**{pause_indicator}\n**{dur}** de temps effectif\n-# Session ouverte {since}")
            avatar = _avatar_thumb_url(user)
            if avatar:
                container.add_item(ui.Section(line, accessory=ui.Thumbnail(media=avatar, description=str(name)[:256])))
            else:
                container.add_item(line)

        container.add_item(ui.Separator())
        container.add_item(view.build_nav_row(page=page, max_pages=max_pages))
        view.add_item(container)
        return view

    # ─────────────────────────────────────────
    # NOUVEAU : « Historique » (sessions terminées paginées)
    # ─────────────────────────────────────────

    async def handle_open_history(self, interaction: discord.Interaction) -> None:
        """
        Bouton « 📜 Historique » : ouvre un panneau PRIVÉ paginé listant les
        10 dernières sessions TERMÉNÉES de l'utilisateur qui CLIQUE (pas
        du propriétaire de la fiche — l'historique est PERSONNEL).
        """
        if interaction.guild is None:
            return await self._ack_ephemeral(interaction, "Ça ne marche que sur le serveur.")
        guild_id = interaction.guild.id
        if not self._is_allowed_guild(guild_id):
            return await self._ack_ephemeral(interaction, "Le système de connexion n'est pas activé sur ce serveur.")

        # Acquitte immédiat (limite Discord de 3 s) puis affiche le panneau.
        try:
            await interaction.response.defer(ephemeral=True, thinking=True)
        except discord.InteractionResponded:
            pass
        except Exception:
            log.exception("Impossible de defer l'interaction historique.")

        requester_id = interaction.user.id
        view = await self.build_history_view(guild_id, requester_id, page=0)
        try:
            await interaction.edit_original_response(view=view)
        except Exception:
            log.exception("Impossible d'envoyer le panneau historique.")
            await self._followup_ephemeral(interaction, "Je n’arrive pas à afficher ton historique pour l’instant.")

    async def build_history_view(
        self, guild_id: int, requester_id: int, *, page: int = 0
    ) -> ui.LayoutView:
        """Page du panneau « Historique » : sessions TERMINÉES du demandeur (connexion de lecture)."""
        page = max(0, int(page))
        total_rows = await self._read(
            "SELECT COUNT(*) AS n FROM session_history WHERE guild_id=? AND user_id=?",
            (guild_id, requester_id),
        )
        total = int(total_rows[0]["n"]) if total_rows else 0
        max_pages = max(0, (total + PAGE_SIZE_HISTORY - 1) // PAGE_SIZE_HISTORY)
        page = min(page, max(0, max_pages - 1)) if max_pages else 0
        rows = await self._read(
            """
            SELECT started_at, ended_at, duration_effective_seconds,
                   total_pause_seconds, pause_count, end_reason
            FROM session_history
            WHERE guild_id=? AND user_id=?
            ORDER BY ended_at DESC, id DESC
            LIMIT ? OFFSET ?
            """,
            (guild_id, requester_id, PAGE_SIZE_HISTORY, page * PAGE_SIZE_HISTORY),
        )

        if total == 0:
            return NoticeLayout(
                "<:IMG_2191:1558955626355232948> Pas encore de session dans ton historique.\n"
                "-# Seules les sessions terminées depuis l’arrivée de l’historique y apparaissent.",
                color=COLOR_NORMAL,
            )

        view = HistoryPanel(self, guild_id, requester_id)
        view.page = page
        plural = "s" if total > 1 else ""
        stats = await self._read(
            "SELECT COALESCE(SUM(duration_effective_seconds), 0) AS total_s, "
            "COALESCE(MAX(duration_effective_seconds), 0) AS best_s "
            "FROM session_history WHERE guild_id=? AND user_id=?",
            (guild_id, requester_id),
        )
        total_s = int(stats[0]["total_s"] or 0) if stats else 0
        best_s = int(stats[0]["best_s"] or 0) if stats else 0
        container = ui.Container(accent_color=COLOR_NORMAL)
        pages = f" · page {page + 1}/{max_pages}" if max_pages > 1 else ""
        container.add_item(TD(
            "# <:IMG_2191:1558955626355232948> Mes dernières sessions\n"
            f"-# **{total}** session{plural}{pages}\n"
            f"**{self._format_duration(total_s)}** au total · record : **{self._format_duration(best_s)}**"
        ))
        container.add_item(ui.Separator())
        reason_labels = {
            END_REASON_MANUAL: "Déconnexion manuelle",
            END_REASON_AUTO: "Fermée toute seule (durée max)",
            END_REASON_FORCED: "Fermée par le staff",
            END_REASON_GUILD_LEFT: "Départ du serveur",
        }
        for row in rows:
            started_at, ended_at = row["started_at"], row["ended_at"]
            pause_count = int(row["pause_count"] or 0)
            reason_label = reason_labels.get(str(row["end_reason"]), str(row["end_reason"]))
            dur = self._format_duration(row["duration_effective_seconds"])
            pause_note = (
                f" ({pause_count} pause{'s' if pause_count > 1 else ''}, "
                f"{self._format_duration(row['total_pause_seconds'])} cumulé)" if pause_count else ""
            )
            start_str = f"<t:{int(started_at)}:f>" if started_at is not None else "`inconnu`"
            end_str = f"<t:{int(ended_at)}:f>" if ended_at is not None else "`inconnu`"
            container.add_item(TD(
                f"**{dur}**{pause_note}\n"
                f"-# {start_str} → {end_str} · {reason_label}"
            ))
        container.add_item(ui.Separator())
        container.add_item(view.build_nav_row(page=page, max_pages=max_pages))
        view.add_item(container)
        return view

    # ─────────────────────────────────────────
    # NOUVEAU : « Gérer mon compte Roblox » (panneau privé)
    # ─────────────────────────────────────────

    async def handle_open_roblox_manage(self, interaction: discord.Interaction) -> None:
        """Panneau PRIVÉ « Compte Roblox » (associer / modifier / retirer / consulter)."""
        if interaction.guild is None:
            return await self._ack_ephemeral(interaction, "Ça ne marche que sur le serveur.")
        guild_id = interaction.guild.id
        if not self._is_allowed_guild(guild_id):
            return await self._ack_ephemeral(interaction, "Le système de connexion n'est pas activé sur ce serveur.")
        requester_id = interaction.user.id
        roblox_profile = await self.get_roblox_profile_for_user(guild_id, requester_id)
        preview = await build_preview_file("roblox")
        try:
            await interaction.response.send_message(
                view=RobloxManagePanel(self, guild_id, requester_id, roblox_profile, preview=preview),
                files=preview_files(preview),
                ephemeral=True,
            )
        except Exception:
            log.exception("Impossible d'ouvrir le panneau Roblox.")
            # CORRECTION : _ack_ephemeral gère le cas « pas encore répondu »
            # (followup.send échouait systématiquement dans ce cas).
            await self._ack_ephemeral(interaction, "Je n’arrive pas à ouvrir le panneau pour l’instant.")

    async def handle_view_roblox_public_info(self, interaction: discord.Interaction) -> None:
        """
        Bouton « Voir les infos » du panneau Roblox : affiche le statut
        public (en jeu / hors ligne / privé) et la photo de profil du
        compte Roblox actuellement associé au CLIQUEUR. Utilise les mêmes
        fonctions que la fiche publique (get_roblox_presence / get_roblox_headshot_url).
        """
        if interaction.guild is None:
            return await self._ack_ephemeral(interaction, "Ça ne marche que sur le serveur.")
        guild_id = interaction.guild.id
        if not self._is_allowed_guild(guild_id):
            return await self._ack_ephemeral(interaction, "Le système de connexion n'est pas activé sur ce serveur.")

        requester_id = interaction.user.id

        # Acquitte immédiat (limite Discord de 3 s) : les requêtes réseau
        # Roblox (présence + photo) peuvent être plus lentes.
        try:
            await interaction.response.defer(ephemeral=True, thinking=True)
        except discord.InteractionResponded:
            pass
        except Exception:
            log.exception("Impossible de defer l'interaction infos Roblox.")

        roblox_id, roblox_username, roblox_display_name = await self.get_roblox_profile_for_user(
            guild_id, requester_id
        )
        if roblox_id is None:
            return await self._followup_ephemeral(
                interaction, "Aucun compte Roblox lié."
            )

        presence, headshot_url = await asyncio.gather(
            self.get_roblox_presence(roblox_id),
            self.get_roblox_headshot_url(roblox_id),
        )

        if presence.get("in_game"):
            game_name = discord.utils.escape_markdown(str(presence.get("game_name") or "un jeu"))
            place_id = presence.get("place_id")
            game_link = f"https://www.roblox.com/games/{place_id}/" if place_id else None
            game_value = f"[{game_name}]({game_link})" if game_link else game_name
            status_text = f"actuellement **en jeu** sur {game_value}"
        elif presence.get("is_online"):
            status_text = "actuellement **en ligne** sur Roblox"
        else:
            status_text = "hors ligne ou statut privé"

        info_text = (
            f"<:IMG_6518:1436855759186034822> Compte Roblox lié : "
            f"**{discord.utils.escape_markdown(str(roblox_display_name or roblox_username))}** (`@{roblox_username}`) · {status_text}.\n"
            "-# Compte vérifié."
        )
        try:
            if headshot_url:
                # CORRECTION : la photo de profil Roblox était récupérée
                # mais jamais affichée.
                info_view = ui.LayoutView(timeout=None)
                info_container = ui.Container(accent_color=COLOR_NORMAL)
                info_container.add_item(
                    ui.Section(TD(info_text), accessory=ui.Thumbnail(headshot_url))
                )
                info_view.add_item(info_container)
            else:
                info_view = NoticeLayout(info_text, color=COLOR_NORMAL)
            await interaction.edit_original_response(view=info_view)
        except Exception:
            log.exception("Impossible d'afficher les infos Roblox.")
            await self._followup_ephemeral(
                interaction, "Roblox ne répond pas pour l’instant."
            )

    @staticmethod
    async def _defer_private(interaction: discord.Interaction) -> None:
        """Acquitte tout de suite (« réfléchit… » privé) : le rendu des images
        ne risque jamais de dépasser la limite de 3 s de Discord."""
        if interaction.response.is_done():
            return
        try:
            await interaction.response.defer(ephemeral=True, thinking=True)
        except discord.InteractionResponded:
            pass
        except Exception as exc:
            log.warning("Acquittement impossible : %r", exc)

    async def handle_report_preview(self, interaction: discord.Interaction) -> None:
        """Bouton « Signaler » : aperçu illustré, puis le formulaire s'ouvre sur demande."""
        last = self._report_last_sent.get(interaction.user.id)
        if last is not None:
            remaining = REPORT_COOLDOWN_SECONDS - (time.monotonic() - last)
            if remaining > 0:
                return await self._ack_ephemeral(
                    interaction,
                    f"Tu pourras en envoyer un autre dans {remaining:.0f} s.",
                )
        await self._defer_private(interaction)
        preview = await build_visual("report", steps=True)
        cog = self

        async def _open_form(i: discord.Interaction) -> None:
            await i.response.send_modal(ReportProblemModal(cog))

        view = ActionConfirmLayout(
            owner_id=interaction.user.id,
            preview=preview,
            title="🚩 Signaler un problème",
            text=("Un formulaire s’ouvre pour décrire le problème"
                  + (", avec une capture si tu veux.\n" if HAS_MODAL_UPLOAD else ".\n")
                  + "-# Seule l’équipe du bot le lit. Rien n’est publié dans le salon."),
            color=COLOR_REPORT,
            confirm_label="Ouvrir le formulaire",
            confirm_emoji=E("write"),
            confirm_style=discord.ButtonStyle.danger,
            on_confirm=_open_form,
            single_use=False,   # l'utilisateur peut rouvrir le formulaire s'il l'a fermé
        )
        await send_ephemeral_with_preview(interaction, view, preview)

    async def handle_open_guide(self, interaction: discord.Interaction) -> None:
        """Bouton « Guide » du menu : guide illustré privé."""
        await self._defer_private(interaction)
        preview = await build_visual("guide", steps=True)
        view = GuidePanel(self, current="guide", preview=preview)
        await send_ephemeral_with_preview(interaction, view, preview)

    async def _prewarm_previews(self) -> None:
        """Pré-calcule les images au démarrage : le premier clic sur un
        bouton affiche sa réponse visuelle instantanément."""
        if not PIL_AVAILABLE:
            return
        jobs: List[Tuple[str, Dict[str, object], bool]] = []
        for key in dict.fromkeys(["guide", "report", "pause", "resume", "roblox_unlink"]
                                 + [k for k, _l, _d in GUIDE_ENTRIES]):
            jobs.append((key, {}, True))
        for key in ("customize", "roblox", "admin"):
            jobs.append((key, {}, False))
        for enabled in (True, False):
            for minutes in REMINDER_MINUTES:
                jobs.append(("reminders", {"chips": ReminderPanel.chips_for(enabled, minutes)}, False))
        done = 0
        for key, overrides, steps in jobs:
            if self._closing:
                return
            spec = preview_spec(key, **overrides)
            if spec is None:
                continue
            try:
                await asyncio.to_thread(_render_visual_sync, key, spec, steps)
                done += 1
            except Exception as exc:
                log.warning("Pré-calcul de l'aperçu « %s » impossible : %r", key, exc)
        log.info("Réponses visuelles prêtes (%d pré-calculées, %d images en cache).", done, len(PREVIEW_CACHE))

    def _schedule_connection_refresh(self, guild_id: int, user_id: int) -> None:
        """
        Planifie (avec debounce) la mise à jour du message de connexion
        public. Si l'utilisateur enchaîne plusieurs réglages, seule la
        dernière demande est exécutée : une seule recomposition d'avatar.
        """
        key = (int(guild_id), int(user_id))
        previous = self._pending_refresh_tasks.get(key)
        if previous is not None and not previous.done():
            previous.cancel()

        task = asyncio.create_task(self._debounced_refresh(key))
        self._pending_refresh_tasks[key] = task

        def _cleanup(t: asyncio.Task, key: Tuple[int, int] = key) -> None:
            if self._pending_refresh_tasks.get(key) is t:
                self._pending_refresh_tasks.pop(key, None)

        task.add_done_callback(_cleanup)

    async def _debounced_refresh(self, key: Tuple[int, int]) -> None:
        try:
            await asyncio.sleep(PREFS_REFRESH_DEBOUNCE_SECONDS)
            await self._refresh_connection_message(key[0], key[1])
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("Erreur lors du rafraîchissement différé (guild=%s user=%s).", key[0], key[1])

    async def _refresh_connection_message(self, guild_id: int, user_id: int) -> None:
        """Reconstruit et édite le message de connexion d'un utilisateur (recrée s'il a été supprimé)."""
        lock = await self._get_user_lock(guild_id, user_id)
        async with lock:
            if not await self.is_connected(guild_id, user_id):
                return
            connect_channel_id = self._get_connect_channel_id(guild_id)
            if connect_channel_id is None:
                return
            channel = await self._get_channel_safe(connect_channel_id)
            if channel is None:
                return

            connected_at = await self.get_connection_time(guild_id, user_id)
            msg_id = await self.get_connection_msg_id(guild_id, user_id)
            message = await self._fetch_message_safe(channel, msg_id) if msg_id else None

            if message is None:
                await self._recreate_connection_message(guild_id, user_id, connected_at)
                return

            layout = await self._build_connect_layout(user_id, connected_at, guild_id=guild_id)
            await self._edit_layout_safe(
                message, layout, files=layout._pending_files
            )

    @staticmethod
    async def _followup_ephemeral(interaction: discord.Interaction, text: str) -> None:
        try:
            await interaction.followup.send(view=NoticeLayout(text), ephemeral=True)
        except Exception:
            log.exception("Impossible d'envoyer le followup éphémère.")

    async def _find_user_id_by_connection_msg(self, guild_id: int, message_id: int) -> Optional[int]:
        rows = await self._read(
            "SELECT user_id FROM connections WHERE guild_id=? AND connection_msg_id=? AND connected=1",
            (guild_id, message_id),
        )
        if not rows:
            return None
        try:
            return int(rows[0]["user_id"])
        except Exception:
            return None

    @staticmethod
    async def _ack_ephemeral(interaction: discord.Interaction, text: str) -> None:
        """
        NOTE (correction) : gère AUSSI le cas où l'interaction a déjà été
        acquittée (defer) — on utilise alors edit_original_response.
        """
        try:
            await _send_private_notice(interaction, NoticeLayout(text))
        except Exception:
            log.exception("Impossible d'envoyer la réponse éphémère.")

    async def _resolve_admin_target(
        self, ctx: commands.Context, target: Optional[str]
    ) -> Optional[int]:
        """
        Résout un argument de commande ("@mention" ou ID Discord brut) en
        user_id, UNIQUEMENT si celui qui tape la commande est le
        propriétaire du bot (BOT_OWNER_ID) — c'est cette fonction qui
        applique la restriction d'accès à la fonctionnalité "se connecter /
        se déconnecter au nom d'un autre utilisateur".

        IMPORTANT (changement) : ne résout plus que les MENTIONS et les ID
        DISCORD NUMÉRIQUES BRUTS — plus la recherche par pseudo. Un
        argument texte non-numérique n'est donc PLUS interprété comme une
        cible admin ; voir `_dispatch_test_arg`, qui l'interprète à la
        place comme un pseudo Roblox (fonctionnalité disponible pour tout
        le monde, pas réservée au propriétaire). Ce découpage net (chiffres
        => ID admin, texte => pseudo Roblox) évite toute ambiguïté entre
        les deux usages.

        Renvoie None si `target` est vide (comportement normal : la
        commande s'applique à ctx.author lui-même), ou si l'appelant n'est
        pas le propriétaire du bot (dans ce cas, un message d'erreur est
        envoyé et l'appelant doit alors ignorer/arrêter la commande).
        """
        if not target:
            return None

        if ctx.author.id != BOT_OWNER_ID:
            await self._send_error_layout(
                ctx.channel,
                "<:IMG_4044:1383130510880018502> Seul le propriétaire du bot peut lancer une connexion ou une déconnexion pour un autre membre.",
            )
            return -1  # sentinelle : "erreur déjà envoyée, arrête-toi"

        # 1. Mention Discord classique (résolue nativement par discord.py
        #    dans ctx.message.mentions, plus fiable qu'un parsing manuel).
        if ctx.message.mentions:
            return ctx.message.mentions[0].id

        cleaned = target.strip().strip("<@!>")

        # 2. ID Discord brut (uniquement des chiffres).
        if cleaned.isdigit():
            return int(cleaned)

        await self._send_error_layout(
            ctx.channel,
            "<:IMG_4044:1383130510880018502> Pour agir au nom d’un autre membre, indique son ID Discord (chiffres uniquement) ou mentionne-le.",
        )
        return -1

    @staticmethod
    def _looks_like_discord_id_or_mention(arg: str) -> bool:
        """
        True si `arg` ressemble à une cible admin (mention Discord ou ID
        numérique brut), False si c'est un texte quelconque — dans ce
        dernier cas, `arg` est interprété comme un pseudo Roblox (voir
        _dispatch_test_arg).
        """
        cleaned = arg.strip()
        if cleaned.startswith("<@") and cleaned.endswith(">"):
            return True
        return cleaned.strip("<@!>").isdigit()


    @commands.command(name="tc")
    async def cmd_connect_test(self, ctx: commands.Context, *, target: Optional[str] = None) -> None:
        """
        [TEST] Connexion au système.

        Réservé au propriétaire du bot : `?tc <ID Discord>` ou `?tc
        @utilisateur` connecte CET utilisateur au système, comme si c'était
        lui qui avait tapé la commande.

        Pour tout le monde (y compris le propriétaire, sur sa propre
        session) : `?tc <pseudo Roblox>` lance une vérification temporaire
        de propriété en MP ; l'association est enregistrée après validation
        du code public. `?tc` seul reste inchangé.
        """
        roblox_username: Optional[str] = None
        target_user_id: Optional[int] = None
        if target:
            if self._looks_like_discord_id_or_mention(target):
                target_user_id = await self._resolve_admin_target(ctx, target)
                if target_user_id == -1:
                    return  # erreur d'autorisation déjà expliquée à l'utilisateur
            else:
                roblox_username = target
        await self._do_connect(ctx, target_user_id=target_user_id, roblox_username=roblox_username)

    @commands.command(name="td")
    async def cmd_disconnect_test(self, ctx: commands.Context, *, target: Optional[str] = None) -> None:
        """
        [TEST] Déconnexion du système.

        Réservé au propriétaire du bot : `?td <ID Discord>` ou `?td
        @utilisateur` force la déconnexion de CET utilisateur (avec bypass
        total de la durée minimale de 10 minutes) — pour tout le monde
        d'autre, `?td` ne déconnecte que soi-même (l'argument est
        simplement ignoré s'il ne s'agit pas d'un ID/mention valide).
        """
        target_user_id: Optional[int] = None
        if target and self._looks_like_discord_id_or_mention(target):
            target_user_id = await self._resolve_admin_target(ctx, target)
            if target_user_id == -1:
                return  # erreur d'autorisation déjà expliquée à l'utilisateur
        await self._do_disconnect(ctx, target_user_id=target_user_id)

    # ─────────────────────────────────────────
    # Listener on_message — accepte ?tc / ?td
    # ─────────────────────────────────────────

    @commands.command(name="tguide", aliases=["taide"])
    async def cmd_guide(self, ctx: commands.Context) -> None:
        """
        ?tguide (ou ?taide) : publie le GUIDE ILLUSTRÉ dans le salon. Chaque
        membre choisit une action dans la liste et reçoit son aperçu en PRIVÉ
        (le message public ne change jamais). Supprimé automatiquement.
        """
        if ctx.guild is None or not self._is_allowed_guild(ctx.guild.id):
            return await self._send_error_layout(ctx.channel, err("not_configured_guild"))
        preview = await build_visual("guide", steps=True)
        view = GuidePanel(self, current="guide", preview=preview, public=True)
        await self._send_view_safe(
            ctx.channel, view, delete_after=GUIDE_TIMEOUT_SECONDS, files=(preview_files(preview) or None)
        )

    @commands.Cog.listener()
    async def on_message(self, message: discord.Message) -> None:
        """Traite les commandes ?tc / ?td envoyées en direct (préfixes alternatifs inclus)."""
        await self._process_command_message(message)

    # ─────────────────────────────────────────
    # Nettoyage automatique quand un membre quitte un serveur
    # ─────────────────────────────────────────

    @commands.Cog.listener()
    async def on_member_remove(self, member: discord.Member) -> None:
        """Clôture la session et actualise l'ancien message avant le nettoyage prévu par la politique actuelle."""
        guild_id = member.guild.id
        if not self._is_allowed_guild(guild_id):
            return
        lock = await self._get_user_lock(guild_id, member.id)
        async with lock:
            try:
                connected = await self.is_connected(guild_id, member.id)
                connected_at = await self.get_connection_time(guild_id, member.id) if connected else None
                old_message_id = await self.get_connection_msg_id(guild_id, member.id) if connected else None
                snapshot = None
                if connected:
                    snapshot = await self.finish_session(
                        guild_id, member.id, reason=END_REASON_GUILD_LEFT
                    )
                    if snapshot is None:
                        # Ne supprime jamais une session dont la clôture atomique a échoué.
                        log.error("Départ membre : clôture non confirmée, données conservées pour user=%s guild=%s", member.id, guild_id)
                        return
                    public_update_ok = True
                    try:
                        disconnect_at = int(snapshot.get("ended_at") or time.time())
                        layout = await self._build_disconnect_layout(
                            member.id, connected_at, disconnect_at,
                            guild_id=guild_id, reference_now_ts=int(time.time()),
                            auto=False, session_snapshot=snapshot,
                        )
                        connect_channel_id = self._get_connect_channel_id(guild_id)
                        if connect_channel_id and old_message_id:
                            channel = await self._get_channel_safe(connect_channel_id)
                            if channel is None:
                                public_update_ok = False
                            else:
                                old_message = await self._fetch_message_safe(channel, old_message_id)
                                if old_message and not await self._edit_layout_safe(
                                    old_message, layout, files=layout._pending_files
                                ):
                                    public_update_ok = False
                        disconnect_channel_id = self._get_disconnect_channel_id(guild_id)
                        if disconnect_channel_id:
                            channel = await self._get_channel_safe(disconnect_channel_id)
                            if channel is None or await self._send_layout_safe(
                                channel, layout, files=layout._pending_files
                            ) is None:
                                public_update_ok = False
                    except Exception:
                        public_update_ok = False
                        log.exception("Impossible d'actualiser les messages publics au départ de user=%s guild=%s", member.id, guild_id)
                    if not public_update_ok:
                        # La session est clôturée en DB, mais les données sont conservées
                        # pour permettre une réparation manuelle sans perdre la trace.
                        log.error("Départ membre : clôture faite mais mise à jour publique incomplète ; données conservées user=%s guild=%s", member.id, guild_id)
                        return
                # Politique existante conservée : toutes les données locales de ce membre
                # sur CE serveur, y compris l'historique, sont supprimées après clôture.
                await self.wipe_user_for_guild(guild_id, member.id)
            except Exception:
                log.exception("Erreur lors du nettoyage on_member_remove pour user=%s", member.id)

    # ─────────────────────────────────────────
    # Background loop — auto-déconnexion & mise à jour des layouts
    # ─────────────────────────────────────────

    def _prune_stale_caches(self, now_ts: int) -> None:
        """
        Purge périodique des structures en mémoire qui, sans ça,
        grossiraient indéfiniment au fil du temps (une entrée ajoutée par
        utilisateur/canal vu au moins une fois, jamais retirée) :

          - _user_locks : verrous par (guild_id, user_id). On ne retire
            que les verrous actuellement LIBRES (jamais un verrou tenu),
            donc aucun risque de retirer un verrou en cours d'utilisation.
          - _user_fetch_cache : cache très court terme (USER_FETCH_CACHE_
            SECONDS) — les entrées expirées depuis longtemps n'ont aucune
            raison de rester en mémoire.
          - _pause_toggle_last_click : cooldown anti-spam du bouton pause
            — une entrée bien plus ancienne que PAUSE_TOGGLE_COOLDOWN_
            SECONDS ne sert plus à rien.
          - _send_locks / _last_outbound_ts_by_channel : throttle par
            canal — un canal qui n'a rien reçu depuis longtemps n'a pas
            besoin de garder son verrou/timestamp en mémoire.

        Appelée une fois par itération de background_loop (donc toutes
        les CHECK_INTERVAL_SECONDS secondes) : le coût est négligeable
        comparé à la fréquence, et empêche toute fuite mémoire lente sur
        un bot utilisé par beaucoup de monde pendant longtemps.
        """
        # Verrous utilisateur (guild_id, user_id) : uniquement ceux libres
        # ET sans coroutine en attente. CORRECTION (course) : juste après un
        # release(), locked() vaut False alors qu'un waiter n'a pas encore
        # repris le verrou — le purger à cet instant faisait créer un
        # SECOND verrou pour la même clé => deux ?tc simultanés possibles.
        stale_user_locks = [
            key for key, lock in self._user_locks.items() if _lock_is_idle(lock)
        ]
        for key in stale_user_locks:
            self._user_locks.pop(key, None)

        # Cache court-terme fetch_user : purge des entrées expirées.
        stale_fetch_keys = [
            uid for uid, (_, cached_at) in self._user_fetch_cache.items()
            if (time.monotonic() - cached_at) >= USER_FETCH_CACHE_SECONDS
        ]
        for uid in stale_fetch_keys:
            self._user_fetch_cache.pop(uid, None)

        stale_roblox_profiles = [
            uid for uid, (_profile, cached_at) in self._roblox_profile_cache.items()
            if time.monotonic() - cached_at >= ROBLOX_PROFILE_CACHE_SECONDS * 2
        ]
        for uid in stale_roblox_profiles:
            self._roblox_profile_cache.pop(uid, None)

        now_mono = time.monotonic()
        for cache, ttl in (
            (self._roblox_presence_cache, ROBLOX_PRESENCE_CACHE_SECONDS),
            (self._roblox_headshot_cache, ROBLOX_HEADSHOT_CACHE_SECONDS),
        ):
            for uid, (_value, cached_at) in list(cache.items()):
                if now_mono - cached_at >= ttl * 2:
                    cache.pop(uid, None)
        active_cache_keys = {
            (kind, uid)
            for kind, cache in (("presence", self._roblox_presence_cache), ("headshot", self._roblox_headshot_cache))
            for uid in cache
        }
        for key, lock in list(self._roblox_api_locks.items()):
            if key not in active_cache_keys and _lock_is_idle(lock):
                self._roblox_api_locks.pop(key, None)

        # Cooldown bouton pause : purge des entrées bien plus vieilles que
        # le cooldown lui-même (marge x10 pour rester tranquille même en
        # cas d'horloge légèrement décalée).
        stale_after = time.monotonic() - (PAUSE_TOGGLE_COOLDOWN_SECONDS * 10)
        stale_pause_keys = [
            key for key, last_click in self._pause_toggle_last_click.items()
            if last_click < stale_after
        ]
        for key in stale_pause_keys:
            self._pause_toggle_last_click.pop(key, None)

        # Cooldown bouton « Options » : même principe, marge x10.
        stale_menu_after = time.monotonic() - (MENU_TOGGLE_COOLDOWN_SECONDS * 10)
        for key in [
            k for k, last in self._menu_toggle_last_click.items() if last < stale_menu_after
        ]:
            self._menu_toggle_last_click.pop(key, None)

        # Cooldown signalement : même principe, marge x10.
        stale_report_after = time.monotonic() - (REPORT_COOLDOWN_SECONDS * 10)
        stale_report_keys = [
            uid for uid, last_sent in self._report_last_sent.items()
            if last_sent < stale_report_after
        ]
        for uid in stale_report_keys:
            self._report_last_sent.pop(uid, None)

        # Throttle d'envoi par canal : purge des canaux inactifs depuis
        # bien plus longtemps que le throttle lui-même.
        stale_send_after = time.monotonic() - max(MIN_OUTBOUND_INTERVAL_SECS * 20, 60.0)
        stale_channel_ids = [
            cid for cid, ts in self._last_outbound_ts_by_channel.items()
            if ts < stale_send_after
        ]
        for cid in stale_channel_ids:
            self._last_outbound_ts_by_channel.pop(cid, None)
            lock = self._send_locks.get(cid)
            if lock is not None and _lock_is_idle(lock):
                self._send_locks.pop(cid, None)

        # Derniers refresh layout : purger les entrées très anciennes
        stale_layout_after = time.monotonic() - (LAYOUT_REFRESH_INTERVAL_SECONDS * 4)
        stale_layout_keys = [
            key for key, ts in self._last_layout_refresh.items()
            if ts < stale_layout_after
        ]
        for key in stale_layout_keys:
            self._last_layout_refresh.pop(key, None)

        total_pruned = (
            len(stale_user_locks) + len(stale_fetch_keys)
            + len(stale_pause_keys) + len(stale_report_keys) + len(stale_channel_ids)
            + len(stale_layout_keys)
        )
        if total_pruned:
            log.debug("Nettoyage mémoire : %d entrées obsolètes purgées.", total_pruned)

    @tasks.loop(seconds=CHECK_INTERVAL_SECONDS)
    async def background_loop(self) -> None:
        """
        Garde-fou _loop_running pour éviter les exécutions concurrentes
        si une itération dure plus longtemps que CHECK_INTERVAL_SECONDS.
        """
        if self._loop_running:
            log.debug("background_loop : itération précédente encore en cours, on skip.")
            return
        self._loop_running = True
        try:
            await self._background_loop_body()
        except Exception:
            log.exception("Erreur dans background_loop")
        finally:
            self._loop_running = False

    async def _background_loop_body(self) -> None:
        auto_seconds = int(AUTO_DISCONNECT_HOURS * 3600)

        await asyncio.gather(*(self._sync_guild(g) for gid in SERVER_CONFIGS
                               if (g := self.bot.get_guild(gid)) is not None and not g.unavailable))
        connected_entries = await self._list_connected()
        now_ts            = int(time.time())

        for entry in connected_entries:
            try:
                if entry.guild_id not in self._ready_guilds:
                    continue
                if entry.connected_at is None:
                    continue

                cfg                   = self._get_server_config(entry.guild_id)
                connect_channel_id    = cfg.get("connect_channel_id")    if cfg else None
                disconnect_channel_id = cfg.get("disconnect_channel_id") if cfg else None

                lock = await self._get_user_lock(entry.guild_id, entry.user_id)
                async with lock:
                    # CORRECTION (course) : la liste `connected_entries` a été
                    # lue AVANT de prendre le verrou. Si l'utilisateur s'est
                    # déconnecté entre-temps (?td, départ du serveur), la
                    # suite rééditait sa fiche de déconnexion en « Connexion
                    # réussie » ou recréait un message de connexion fantôme.
                    if not await self.is_connected(entry.guild_id, entry.user_id):
                        continue
                    if await self.get_connection_time(entry.guild_id, entry.user_id) != entry.connected_at:
                        continue
                    current_msg_id = await self.get_connection_msg_id(entry.guild_id, entry.user_id)
                    if current_msg_id != entry.msg_id:
                        entry = entry._replace(msg_id=current_msg_id)
                    # Calculé SOUS le verrou (avant : hors verrou, donc
                    # potentiellement périmé si la pause venait d'être basculée).
                    elapsed = await self.get_effective_elapsed_seconds(
                        entry.guild_id, entry.user_id, entry.connected_at, now_ts
                    )
                    # ── Levée automatique d'une pause trop longue ──
                    # Anti-abus : une session ne doit jamais rester "gelée"
                    # indéfiniment via le bouton pause. Si la pause en cours
                    # dépasse MAX_PAUSE_DURATION_SECONDS, elle est levée ici
                    # d'office (le temps déjà passé en pause reste cumulé
                    # normalement, seule la pause EN COURS est arrêtée).
                    is_paused, paused_at, paused_seconds, _pause_count = await self.get_pause_state(
                        entry.guild_id, entry.user_id
                    )
                    if is_paused and paused_at is not None:
                        pause_elapsed = max(0, now_ts - paused_at)
                        if pause_elapsed >= MAX_PAUSE_DURATION_SECONDS:
                            log.info(
                                "Levée automatique d'une pause trop longue : guild=%s user=%s (pause_elapsed=%ss)",
                                entry.guild_id, entry.user_id, pause_elapsed,
                            )
                            await self.set_pause_state(
                                entry.guild_id, entry.user_id,
                                paused=False, paused_at=None,
                                paused_seconds=paused_seconds + MAX_PAUSE_DURATION_SECONDS,
                            )
                            # Recalcul immédiat : le elapsed effectif ci-dessus
                            # a été calculé AVANT cette levée, donc on le
                            # recalcule pour rester cohérent sur cette
                            # itération (auto-déconnexion / mise à jour layout).
                            elapsed = await self.get_effective_elapsed_seconds(
                                entry.guild_id, entry.user_id, entry.connected_at, now_ts
                            )

                    # ── Auto-déconnexion ────────────────────────
                    if elapsed >= auto_seconds:
                        log.info(
                            "Auto-déconnexion : guild=%s user=%s (elapsed=%ss)",
                            entry.guild_id, entry.user_id, elapsed,
                        )
                        # ── NOUVEAU : clôture ATOMIQUE via finish_session ──
                        # Remplace l'ancien `set_connection(False)` pour
                        # ARCHIVER la session dans session_history dans la
                        # même transaction. Si la session a déjà été clôturée
                        # (déconnexion manuelle concurrente), finish_session
                        # renvoie None et on NE PASSE PAS la suite (pas de
                        # double fiche, pas de double archive — le
                        # session_uid UNIQUE l'aurait de toute façon empêché
                        # via rollback).
                        # NOTE (fichiers) : on NE PASSE PAS les fichiers du
                        # layout au second appel (édition de la fiche
                        # originale) — les mêmes discord.File sont consommés
                        # après le premier send, donc on recrée les fichiers
                        # pour l'édition séparément.
                        session_snapshot = await self.finish_session(
                            entry.guild_id, entry.user_id,
                            reason=END_REASON_AUTO, ended_at=now_ts - (elapsed - auto_seconds),
                        )
                        if session_snapshot is None:
                            continue

                        if disconnect_channel_id:
                            ch = await self._get_channel_safe(disconnect_channel_id)
                            if ch:
                                layout = await self._build_disconnect_layout(
                                    entry.user_id,
                                    entry.connected_at,
                                    now_ts,
                                    guild_id=entry.guild_id,
                                    reference_now_ts=now_ts,
                                    auto=True,
                                    session_snapshot=session_snapshot,
                                )
                                await self._send_layout_safe(
                                    ch, layout, files=layout._pending_files
                                )
                        else:
                            layout = None

                        # Éditer le message de connexion original pour signaler la fin
                        # ── Correction : réutiliser le layout déjà construit ci-dessus ──
                        # Au lieu de reconstruire un second layout identique, on
                        # réutilise celui déjà construit (ou on le construit ici
                        # uniquement si le salon de déconnexion n'existe pas).
                        if entry.msg_id and connect_channel_id:
                            conn_ch = await self._get_channel_safe(connect_channel_id)
                            if conn_ch:
                                msg = await self._fetch_message_quiet(conn_ch, entry.msg_id)
                                if msg is not None:
                                    ended_layout = layout if layout is not None else await self._build_disconnect_layout(
                                        entry.user_id,
                                        entry.connected_at,
                                        now_ts,
                                        guild_id=entry.guild_id,
                                        reference_now_ts=now_ts,
                                        auto=True,
                                        session_snapshot=session_snapshot,
                                    )
                                    # NOTE (fichiers) : la propriété `_pending_files`
                                    # de ConnectionLayout recrée un NOUVEAU
                                    # discord.File à CHAQUE accès à partir des
                                    # bytes stockés — on peut donc réutiliser
                                    # les mêmes pièces jointes pour l'édition
                                    # sans jamais réutiliser un fichier fermé
                                    # (correction du bug "discord.File consommé").
                                    await self._edit_layout_safe(
                                        msg, ended_layout,
                                        files=ended_layout._pending_files,
                                    )
                        continue

                    # ── Mise à jour du layout de connexion (throttlée) ──
                    # On ne reconstruit PAS l'avatar/bannière toutes les 60 s :
                    # uniquement toutes les LAYOUT_REFRESH_INTERVAL_SECONDS,
                    # ou si le message a disparu (recréation obligatoire).
                    refresh_key = (entry.guild_id, entry.user_id)
                    last_refresh = self._last_layout_refresh.get(refresh_key, 0.0)
                    needs_layout_refresh = (
                        (time.monotonic() - last_refresh) >= LAYOUT_REFRESH_INTERVAL_SECONDS
                    )

                    if entry.msg_id and connect_channel_id:
                        if not needs_layout_refresh:
                            continue
                        conn_ch = await self._get_channel_safe(connect_channel_id)
                        if not conn_ch:
                            continue

                        msg = await self._fetch_message_safe(conn_ch, entry.msg_id)

                        if msg is not None:
                            new_layout = await self._build_connect_layout(
                                entry.user_id,
                                entry.connected_at,
                                guild_id=entry.guild_id,
                                reference_now_ts=now_ts,
                            )
                            await self._edit_layout_safe(
                                msg, new_layout,
                                files=new_layout._pending_files,
                            )
                            self._last_layout_refresh[refresh_key] = time.monotonic()
                        else:
                            # Message supprimé : on en recrée un
                            await self._recreate_connection_message(
                                entry.guild_id, entry.user_id, entry.connected_at
                            )
                            self._last_layout_refresh[refresh_key] = time.monotonic()

                    elif not entry.msg_id and connect_channel_id:
                        # Pas de msg_id connu : recréation
                        await self._recreate_connection_message(
                            entry.guild_id, entry.user_id, entry.connected_at
                        )
                        self._last_layout_refresh[refresh_key] = time.monotonic()

            except Exception:
                log.exception(
                    "Erreur background pour guild=%s user=%s",
                    entry.guild_id,
                    entry.user_id,
                )

        # Rappels privés et réparations de faible risque.
        await self._process_due_reminders(now_ts)
        if time.monotonic() - self._last_maintenance_mono >= 300:
            await self._maintenance_cleanup(now_ts)
            self._last_maintenance_mono = time.monotonic()

        # ── Nettoyage mémoire (fiabilité long-terme) ──
        # Voir _prune_stale_caches : purge périodique des dicts qui, sans
        # ça, grossiraient indéfiniment (une entrée par utilisateur/canal
        # vu au moins une fois, jamais retirée).
        self._prune_stale_caches(now_ts)

    # ─────────────────────────────────────────
    # Analyse des commandes ?tc / ?td (messages en direct uniquement)
    # ─────────────────────────────────────────

    def _parse_connection_command(self, message: discord.Message) -> Optional[Tuple[str, Optional[str]]]:
        if message.author.bot or message.guild is None or not self._is_allowed_guild(message.guild.id):
            return None
        if message.channel.id not in (
            self._get_connect_channel_id(message.guild.id),
            self._get_disconnect_channel_id(message.guild.id),
        ):
            return None
        content = (message.content or "").strip()
        if not content:
            return None
        if content[0] in VALID_PREFIXES:
            content = content[1:].strip()
        if not content[:1].lower() == "t":
            return None
        parts = content[1:].split(maxsplit=1)
        if not parts:
            return None
        action = COMMAND_KEYWORDS.get(parts[0].lower())
        if action is None:
            return None
        expected = self._get_connect_channel_id(message.guild.id) if action == "connect" else self._get_disconnect_channel_id(message.guild.id)
        if message.channel.id != expected:
            return None
        argument = parts[1].strip() if len(parts) > 1 else None
        return action, argument

    async def _process_command_message(self, message: discord.Message) -> None:
        """
        Traite une commande ?tc / ?td reçue EN DIRECT.

        La reprise historique utilise séparément le même journal transactionnel.
        """
        parsed = self._parse_connection_command(message)
        if parsed is None:
            return
        action, target_arg = parsed
        try:
            ctx = await self.bot.get_context(message)
            if ctx.valid:
                # Préfixe natif du bot : discord.py exécute déjà la commande
                # (cmd_connect_test / cmd_disconnect_test) — pas de doublon.
                return
            target_user_id: Optional[int] = None
            roblox_username: Optional[str] = None
            if target_arg:
                if self._looks_like_discord_id_or_mention(target_arg):
                    target_user_id = await self._resolve_admin_target(ctx, target_arg)
                    if target_user_id == -1:
                        return
                elif action == "connect":
                    roblox_username = target_arg
            if action == "connect":
                await self._do_connect(ctx, target_user_id=target_user_id, roblox_username=roblox_username)
            else:
                await self._do_disconnect(ctx, target_user_id=target_user_id)
        except Exception:
            log.exception("Échec du traitement de la commande message_id=%s", message.id)

    # ─────────────────────────────────────────
    # Rappels privés
    # ─────────────────────────────────────────

    async def get_reminder_preferences(self, guild_id: int, user_id: int) -> Tuple[bool, int]:
        rows = await self._read(
            "SELECT enabled, interval_minutes FROM reminder_preferences WHERE guild_id=? AND user_id=?",
            (guild_id, user_id),
        )
        if not rows:
            return False, 60
        row = rows[0]
        interval = int(row["interval_minutes"] or 60)
        return bool(row["enabled"]), interval if interval in REMINDER_MINUTES else 60

    async def set_reminder_preferences(self, guild_id: int, user_id: int, *, enabled: bool, interval_minutes: int) -> None:
        if int(interval_minutes) not in REMINDER_MINUTES:
            raise ValueError("Fréquence de rappel non autorisée.")
        await self._write(
            """
            INSERT INTO reminder_preferences(guild_id, user_id, enabled, interval_minutes, last_sent_at, last_attempt_at)
            VALUES (?, ?, ?, ?, ?, NULL)
            ON CONFLICT(guild_id, user_id) DO UPDATE SET
                last_sent_at=CASE
                    WHEN excluded.enabled=1 AND reminder_preferences.enabled=0 THEN excluded.last_sent_at
                    ELSE reminder_preferences.last_sent_at END,
                enabled=excluded.enabled, interval_minutes=excluded.interval_minutes,
                last_attempt_at=NULL
            """,
            (int(guild_id), int(user_id), 1 if enabled else 0, int(interval_minutes), int(time.time())),
        )

    async def handle_open_reminders(self, interaction: discord.Interaction) -> None:
        if interaction.guild is None or interaction.message is None:
            return await self._ack_ephemeral(interaction, "Ouvre les réglages des rappels depuis ta fiche de connexion.")
        owner_id = await self._find_user_id_by_connection_msg(interaction.guild.id, interaction.message.id)
        if owner_id is None or owner_id != interaction.user.id:
            return await self._ack_ephemeral(interaction, "Seule la personne à qui appartient cette fiche peut modifier ses rappels.")
        enabled, interval = await self.get_reminder_preferences(interaction.guild.id, owner_id)
        panel, preview = await ReminderPanel.create(self, interaction.guild.id, owner_id, enabled, interval)
        await interaction.response.send_message(
            view=panel, files=preview_files(preview), ephemeral=True
        )

    _REMINDER_SESSION = (' AND EXISTS (SELECT 1 FROM connections c WHERE '
        'c.guild_id=reminder_preferences.guild_id AND c.user_id=reminder_preferences.user_id '
        'AND c.connected=1 AND c.session_uid=?)')

    async def _claim_reminder_attempt(self, guild_id, user_id, now_ts, session_uid, interval):
        return await self._write('UPDATE reminder_preferences SET last_attempt_at=? '
            'WHERE guild_id=? AND user_id=? AND enabled=1 AND interval_minutes=? '
            'AND COALESCE(last_attempt_at,0)<=? AND COALESCE(last_sent_at,0)<=?' + self._REMINDER_SESSION,
            (now_ts,guild_id,user_id,interval,now_ts-REMINDER_RETRY_SECONDS,now_ts-interval*60,session_uid),
            require_change=True)

    async def _process_due_reminders(self, now_ts: int) -> None:
        rows = await self._read(
            """
            SELECT r.guild_id, r.user_id, r.interval_minutes, r.last_sent_at,
                   r.last_attempt_at, c.connected_at, c.paused, c.paused_at,
                   c.paused_seconds, c.session_uid
            FROM reminder_preferences r
            JOIN connections c ON c.guild_id=r.guild_id AND c.user_id=r.user_id
            WHERE r.enabled=1 AND c.connected=1
            """
        )
        for row in rows:
            guild_id, user_id = int(row["guild_id"]), int(row["user_id"])
            try:
                if guild_id not in self._ready_guilds:
                    continue
                interval = int(row["interval_minutes"] or 60)
                if interval not in REMINDER_MINUTES:
                    interval = 60
                last_sent = int(row["last_sent_at"]) if row["last_sent_at"] is not None else int(row["connected_at"] or now_ts)
                last_attempt = int(row["last_attempt_at"]) if row["last_attempt_at"] is not None else 0
                if now_ts - last_sent < interval * 60 or now_ts - last_attempt < REMINDER_RETRY_SECONDS:
                    continue
                # Réservation anti-doublon avant tout appel réseau.
                if not await self._claim_reminder_attempt(guild_id, user_id, now_ts, row["session_uid"], interval):
                    continue
                if not await self.is_connected(guild_id, user_id):
                    continue
                connected_at = int(row["connected_at"]) if row["connected_at"] is not None else now_ts
                elapsed = await self.get_effective_elapsed_seconds(guild_id, user_id, connected_at, now_ts)
                is_paused = bool(row["paused"])
                text = (
                    f"## 🔔 Ta session tourne depuis {self._format_duration(elapsed)}\n"
                    + ("⏸️ Elle est en pause en ce moment.\n" if is_paused else "")
                    + "Quand tu as fini, tape `?td` dans le salon de déconnexion.\n"
                    f"-# Ouverte le <t:{connected_at}:F>"
                )
                user = self.bot.get_user(user_id)
                if user is None:
                    user = await self.bot.fetch_user(user_id)
                await user.send(view=NoticeLayout(text, color=COLOR_NORMAL))
                await self._write(
                    "UPDATE reminder_preferences SET last_sent_at=?, last_attempt_at=? WHERE guild_id=? AND user_id=? AND last_attempt_at=?" + self._REMINDER_SESSION,
                    (now_ts, now_ts, guild_id, user_id,now_ts,row["session_uid"]),
                )
            except discord.Forbidden:
                # DM fermé : désactive ce canal de rappel plutôt que de réessayer à chaque minute.
                await self._write(
                    "UPDATE reminder_preferences SET enabled=0, last_attempt_at=? WHERE guild_id=? AND user_id=? AND last_attempt_at=?" + self._REMINDER_SESSION,
                    (now_ts, guild_id, user_id,now_ts,row["session_uid"]),
                )
                log.info("Rappels privés désactivés après refus DM : guild=%s user=%s", guild_id, user_id)
            except discord.NotFound:
                await self._write(
                    "UPDATE reminder_preferences SET enabled=0, last_attempt_at=? WHERE guild_id=? AND user_id=? AND last_attempt_at=?" + self._REMINDER_SESSION,
                    (now_ts, guild_id, user_id,now_ts,row["session_uid"]),
                )
            except Exception:
                log.exception("Échec d'un rappel privé pour guild=%s user=%s", guild_id, user_id)

    # ─────────────────────────────────────────
    # Maintenance sans risque : réparer uniquement des états déterministes
    # ─────────────────────────────────────────

    async def _maintenance_cleanup(self, now_ts: int) -> None:
        """Répare les champs de pause incohérents et identifie les sessions à examiner."""
        await self._write(
            """
            UPDATE connections
            SET paused=0, paused_at=NULL, paused_seconds=0, pause_count=0
            WHERE connected=0 AND (paused<>0 OR paused_at IS NOT NULL OR paused_seconds<>0 OR pause_count<>0)
            """
        )
        await self._write(
            "UPDATE connections SET session_uid=lower(hex(randomblob(16))) "
            "WHERE connected=1 AND session_uid IS NULL"
        )
        for row in await self._audit_sessions(now_ts):
            log.warning('Audit %s : serveur=%s utilisateur=%s',row['code'],row['guild_id'],row['user_id'])

    async def _audit_sessions(self, now):
        return await self._read("""
            SELECT guild_id,user_id,'session_incoherente' AS code FROM connections WHERE connected=1 AND
                (typeof(connected_at)<>'integer' OR connected_at<=0 OR connected_at>? OR session_uid IS NULL
                 OR paused NOT IN (0,1) OR paused<>(paused_at IS NOT NULL) OR paused_at<connected_at
                 OR paused_at>? OR paused_seconds<0 OR paused_seconds>?-connected_at OR pause_count<0)
            UNION ALL SELECT guild_id,user_id,'archive_incoherente' FROM session_history WHERE
                started_at IS NULL OR started_at<=0 OR ended_at<started_at OR ended_at>? OR
                duration_effective_seconds IS NULL OR duration_effective_seconds<0 OR total_pause_seconds<0 OR
                duration_effective_seconds+total_pause_seconds<>ended_at-started_at
            UNION ALL SELECT guild_id,user_id,'archive_en_double' FROM session_history
                GROUP BY guild_id,user_id,started_at,ended_at HAVING COUNT(*)>1
            UNION ALL SELECT c.guild_id,c.user_id,'session_deja_archivee' FROM connections c
                JOIN session_history h ON h.session_uid=c.session_uid WHERE c.connected=1
            LIMIT 100""",(now,now,now,now))

    @background_loop.before_loop
    async def _before_loop(self) -> None:
        """Attend Discord avant la première synchronisation des salons."""
        await self.bot.wait_until_ready()

    # ─────────────────────────────────────────
    # Lifecycle
    # ─────────────────────────────────────────

    async def cog_load(self) -> None:
        """
        wait_until_ready() n'est pas appelé ici (deadlock possible).
        Il est géré par background_loop.before_loop.
        """
        await self._ensure_schema()
        await self._admin_init()
        self._emoji_task = asyncio.create_task(self._sync_app_emojis())
        self._preview_task = asyncio.create_task(self._prewarm_previews())
        for gid in SERVER_CONFIGS:
            await self._write("INSERT OR IGNORE INTO ww_checkpoint VALUES(?,?)", (gid,self._load_cut))
        self._check_presence_intents()

        # ── Persistance des boutons après redémarrage (CRITIQUE) ──
        # Discord route les clics UNIQUEMENT par custom_id. On enregistre
        # une View classique plate (PersistentControlsView) qui contient
        # EXACTEMENT un bouton par custom_id — méthode la plus fiable
        # avec discord.py, y compris Components V2.
        # Sans cet enregistrement, tout message envoyé AVANT un redémarrage
        # aurait des boutons "morts" (clic → rien / "interaction failed").
        try:
            self.bot.add_view(PersistentControlsView(self))
            log.info(
                "Vues persistantes enregistrées : %s",
                ", ".join([
                    CID_REPORT, CID_PAUSE, CID_MENU, CID_CUSTOM,
                    CID_CONNECTED_LIST, CID_HISTORY, CID_ROBLOX_MANAGE, CID_REMINDERS,
                    CID_PLAYERS, CID_ADMIN, CID_GUIDE,
                ]),
            )
        except Exception:
            log.exception("Échec de l'enregistrement des vues persistantes.")

        if not self.background_loop.is_running():
            self.background_loop.start()
            log.info("background_loop démarrée.")

    def _check_presence_intents(self) -> None:
        """
        Vérifie au démarrage si les intents privilégiés `members` et
        `presences` sont bien activés côté bot, et avertit clairement dans
        les logs si ce n'est pas le cas — c'est la cause la plus fréquente
        du badge de statut / plateforme qui ne s'affiche jamais sur
        l'avatar. Ces intents se configurent à DEUX endroits obligatoires :
          1. Dans le code qui crée le bot (en dehors de ce fichier) :
             intents = discord.Intents.default()
             intents.members = True
             intents.presences = True
             bot = commands.Bot(command_prefix=..., intents=intents)
          2. Dans le Developer Portal Discord : onglet "Bot" de
             l'application -> activer "Server Members Intent" ET
             "Presence Intent".
        Sans les deux à la fois (code + portail), Discord ne transmettra
        jamais le statut réel des membres, et tous les utilisateurs
        apparaîtront comme hors ligne quel que soit leur statut réel.
        """
        intents = getattr(self.bot, "intents", None)
        if intents is None:
            return

        missing = []
        if not getattr(intents, "members", False):
            missing.append("members (Server Members Intent)")
        if not getattr(intents, "presences", False):
            missing.append("presences (Presence Intent)")
        if not getattr(intents, "message_content", False):
            log.warning(
                "L'intent message_content est désactivé : les commandes ?tc/?td avec préfixe alternatif ne pourront pas être analysées."
            )

        if missing:
            log.warning(
                "⚠️ Intent(s) manquant(s) : %s. Le badge de statut et de plateforme "
                "sur l'avatar ne pourra PAS s'afficher correctement tant que ces "
                "intents ne sont pas activés à la fois dans le code (intents.members "
                "= True / intents.presences = True lors de la création du bot) ET "
                "dans le Developer Portal Discord (onglet Bot -> Server Members "
                "Intent + Presence Intent). Sans cela, tous les membres apparaissent "
                "comme hors ligne quel que soit leur statut réel.",
                ", ".join(missing),
            )
        else:
            log.info("Intents members + presences activés : le badge de statut/plateforme peut fonctionner normalement.")

    async def cog_unload(self) -> None:
        self._closing = True
        self._ready_guilds.clear()
        for gate in self._startup.values():
            gate.set()
        loop_task = self.background_loop.get_task()
        for attr in ("_emoji_task", "_preview_task"):
            side_task = getattr(self, attr, None)
            if side_task is not None and not side_task.done():
                side_task.cancel()
        if self.background_loop.is_running():
            self.background_loop.cancel()
            log.info("background_loop arrêtée.")
        # Annule les rafraîchissements différés encore en attente.
        pending = [t for t in self._pending_refresh_tasks.values() if not t.done()]
        for task in pending:
            task.cancel()
        self._pending_refresh_tasks.clear()

        # CORRECTION : on ATTEND la fin réelle de la boucle et des tâches
        # annulées (au plus 10 s) avant de fermer HTTP et SQLite — sinon une
        # itération en cours pouvait utiliser une connexion déjà fermée.
        waitables = [t for t in pending]
        if loop_task is not None and not loop_task.done():
            waitables.append(loop_task)
        if waitables:
            _done, still_pending = await asyncio.wait(waitables, timeout=10)
            if still_pending:
                log.warning("cog_unload : %d tâche(s) encore actives après 10 s.", len(still_pending))

        # CORRECTION (?reload) : retire du ViewStore de discord.py les vues
        # liées à CETTE instance du cog (vue persistante + éventuels layouts
        # mémorisés par message par les anciennes versions). Sinon, après un
        # rechargement, les clics pouvaient être routés vers l'ANCIENNE
        # instance (base fermée) au lieu de la nouvelle.
        try:
            for view in list(getattr(self.bot, "persistent_views", [])):
                if any(getattr(item, "cog", None) is self for item in view.walk_children()):
                    view.stop()
        except Exception:
            log.exception("cog_unload : impossible de retirer les vues persistantes.")

        if self._http_session and not self._http_session.closed:
            await self._http_session.close()
        await self._close_db()

        # Ferme proprement le pool de threads partagé (composition PIL) —
        # important en cas de reload du cog (?reload / redémarrage à chaud)
        # pour ne pas accumuler des pools de threads orphelins en mémoire.
        with _THREAD_POOL_LOCK:
            if ConnectionManagerWWTest._shared_thread_pool is not None:
                ConnectionManagerWWTest._shared_thread_pool.shutdown(wait=False)
                ConnectionManagerWWTest._shared_thread_pool = None

        # Retire le handler d'erreurs Discord — évite d'en accumuler un
        # par rechargement du cog (?reload), ce qui enverrait sinon
        # chaque erreur en double, triple, etc. dans le salon.
        for h in list(log.handlers):
            if isinstance(h, DiscordErrorLogHandler):
                log.removeHandler(h)


# ─────────────────────────────────────────────
# Setup
# ─────────────────────────────────────────────

async def setup(bot: commands.Bot) -> None:
    await bot.add_cog(ConnectionManagerWWTest(bot))