# discord-canary-scraper

Datamining du client Discord Canary : builds, expériences, strings, routes, rollouts, quêtes, boutique, blog, versions mobiles, veille X, veille IA.

Les nouveautés sont postées sur Discord via webhooks.

## Démarrage rapide

```bash
npm ci
node src/index.js
```

Variables d'environnement utiles :

- `WEBHOOK_URL` / `DISCORD_WEBHOOK_URL` — notifications Discord
- Aucune authentification par compte Discord n'est utilisée ; seules les sources publiques et les webhooks configurés sont employés.
- `NEWS_WEBHOOK_URL`, `SHOP_WEBHOOK_URL`, `QUEST_WEBHOOK_URL`, etc.
- `AI_NEWS_WEBHOOK_URL` — veille IA (nouveaux modèles, fonctionnalités, retraits) ; `AI_NEWS_PING_ROLE_ID` (variable de dépôt, facultative) mentionne un rôle à chaque nouveau modèle

## Scripts npm

| Commande | Description |
|----------|-------------|
| `npm start` / `npm run scrape` | Scrape Canary (build + extract) |
| `npm run quests` | Suivi des quêtes |
| `npm run mobile` | Versions mobiles |
| `npm run mirrors` | Versions beta/alpha Android depuis APKMirror (navigateur) |
| `npm run shop` | Boutique |
| `npm run news` | Actus RSS (monde, régions, foot, tech…) : médias reconnus, rubriques/promos/guides écartés, mémoire des sujets sur 36 h, classement par nombre de médias qui reprennent l'info |
| `npm run status` | Statut Discord (discordstatus.com) |
| `npm run ai-news` | Veille IA : nouveaux modèles, fonctionnalités et retraits (OpenAI, Anthropic, Google, Meta, Mistral, DeepSeek, Microsoft, Apple, Amazon, NVIDIA…) |
| `npm run ai-news:preview` | Aperçu de ce que la veille IA posterait pour les 7 derniers jours (aucun envoi) |
| `npm run emojis` | Récupère tous les emojis Discord (SVG + index) du dernier build Canary dans `discord-emojis/` |
| `npm run phoenix` | Builds du client natif Phoenix (Rust/GPUI) : manifestes, mesures du binaire, carte Components V2 |
| `npm test` | Tests unitaires |
| `npm run lint` | ESLint |
| `npm run verify` | check + lint + test |

## Architecture

- `src/index.js` — entrypoint scrape
- `src/lib/canary.js` — fetch HTML + BUILD_NUMBER + assets
- `src/lib/download.js` — téléchargement robuste
- `src/lib/extract.js` — expériences / routes / strings
- `src/lib/notify.js` + `webhook*.js` — notifications Discord
- `discord-emojis/` — tous les emojis Unicode de Discord extraits du dernier build Canary : un SVG par emoji, `index.json` (noms, catégories, teints) et `GALERIE.md` (aperçu) ; régénérés par `scripts/fetch_discord_emojis.js`
- `assets/webhook-avatars/` — photos de profil des webhooks (une image par système, servies via raw.githubusercontent ; régénérées par `scripts/gen_avatars.js`)
- `src/lib/state.js` / `atomic.js` — persistance
- `scripts/` — triggers Python, commit-state, utilitaires
- `src/discord_status.js` — incidents Discord en quasi temps réel (discordstatus.com)
- `src/ai_news.js` — veille IA en quasi temps réel : blogs officiels (RSS, sitemaps), notes de version des API OpenAI et Claude (nouveaux modèles, retraits avec date), catalogue OpenRouter, presse filtrée ; un même modèle n'est annoncé qu'une fois toutes sources confondues ; cartes Components V2
- `src/phoenix_builds.js` — builds Phoenix (client natif) : manifestes officiels, mesures, carte Discord
- `src/lib/phoenix_distro.js` / `phoenix_binary.js` — lecture des paquets `.distro` et analyse statique du binaire
- `.github/workflows/` — jobs planifiés (scrape, news, status, shop, quests, mobile, phoenix, pages…)

## Versions mobiles (stable / beta / alpha)

Sources réellement disponibles :

| Canal | Source | Remarque |
|-------|--------|----------|
| iOS stable | iTunes lookup | OK |
| iOS beta | page publique TestFlight + repli `external_versions.json` | la page n'expose une version que si la bêta accepte des testeurs ; sinon `beta is full` |
| Android stable | OTA `discord.com/android/{v}/manifest.json` + stores | OK |
| Android alpha | commits de `Wumpus-Central/discord-mobile-datamining` | OK (track 2) |
| Android beta | APKMirror / Aptoide | pages derrière Cloudflare : un fetch HTTP reçoit 403 |

Le manifeste OTA de Discord ne publie **que** les builds stables : il n'existe
aucun `discord.com/android/{v}/manifest.json` pour un build beta/alpha, donc le
décodage du track depuis l'OTA ne peut rien trouver. Les miroirs
(APKMirror, Aptoide) sont la seule source beta, et ils bloquent les fetches
automatisés.

Deux façons de récupérer les betas aujourd'hui :

1. `npm run mirrors` — lit APKMirror avec un vrai navigateur
   (`npm i -D playwright && npx playwright install chromium`, puis
   `xvfb-run -a node scripts/mobile_mirrors.js` sans écran) et fusionne
   beta/alpha dans `data/external_versions.json`. Le script lit aussi la page
   TestFlight (iOS beta quand la bêta est ouverte) et n'écrit jamais une version
   plus ancienne que celle déjà connue. Le workflow mobile exécute ce step à
   chaque run (non bloquant) ; le désactiver avec la variable de dépôt
   `MOBILE_MIRROR_BROWSER=0`. `src/mobile_versions.js` interroge en plus, sans
   navigateur, l'API JSON d'Aptoide, le flux RSS d'APKMirror et la page
   TestFlight.
2. Édition manuelle de `data/external_versions.json` (`android.beta`,
   `android.alpha`, `ios.beta`) : c'est le fichier de repli lu par
   `src/mobile_versions.js`, qui ne régresse jamais une version connue.

## Données

- `data/` — état (build, experiments, strings, routes…)
- `assets/` — JS/CSS téléchargés (non versionnés) et photos de profil des webhooks (`assets/webhook-avatars/`, versionnées)
- `builds/` — archives par build
- `chunks/` / `css/` — publication plate

## Notes

Ce dépôt a été reconstruit progressivement à partir du ZIP source. Certains modules secondaires (`src/quests.js`, `src/shop.js`, etc.) et le README/workflows originaux complets peuvent encore être complétés.

## Licence

Voir le dépôt.

## Builds Phoenix (client natif)

Phoenix est le client Discord réécrit en Rust (interface GPUI), publié en
parallèle des clients Electron et React Native. Les manifestes sont publics :

```
https://updates.discord.com/distributions/phoenix/manifests/latest?channel=canary&platform=win&arch=x64
```

Le job télécharge le paquet `.distro` (un flux Brotli contenant un tar), vérifie
son SHA-256, puis en tire des mesures reproductibles : chemins de sources,
crates internes, imports PE, chaînes lisibles, routes littérales, mentions
d'expérimentation, taille de l'exécutable, fichiers modifiés et delta disponible
depuis la version précédente. Le premier passage amorce l'état sans
rien publier ; ensuite chaque nouveau build (ou republication, ou retour
arrière) produit une carte Components V2.

| Variable | Défaut | Rôle |
|----------|--------|------|
| `PHOENIX_WEBHOOK_URL` | `BUILD_WEBHOOK_URL` → `DISCORD_WEBHOOK_URL` | webhook de destination |
| `PHOENIX_CHANNELS` | `canary` | canaux suivis |
| `PHOENIX_PLATFORMS` / `PHOENIX_ARCHS` | `win,osx,linux` / `x64,arm64` | cibles interrogées |
| `PHOENIX_ANALYZE` | `1` | analyse du paquet (mesures) |
| `PHOENIX_ANALYZE_TARGET` | `win/x64` | cible analysée en priorité |
| `PHOENIX_MAX_EVENTS` | `4` | messages maximum par passage |
