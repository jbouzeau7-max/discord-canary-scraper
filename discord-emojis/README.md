# Emojis Discord (build Canary 699531)

Tous les emojis Unicode intégrés à Discord, extraits du build Canary
**699531** (`518c959946`), relevé du 2026-12-19.

- **3975** emojis nommés : 1945 de base + 2030 variantes de teint
- **34** SVG présents dans le build hors de la liste nommée (voir `extras`)
- **4009** fichiers SVG au total dans [`svg/`](svg/)
- Aperçu visuel : [GALERIE.md](GALERIE.md)

| Catégorie | Emojis (hors teints) |
| --- | ---: |
| Personnes | 513 |
| Nature | 218 |
| Nourriture | 130 |
| Activités | 123 |
| Voyages | 131 |
| Objets | 227 |
| Symboles | 328 |
| Drapeaux | 270 |

## Fichiers

- `svg/<codepoints>.svg` : le SVG exact servi par Discord. Nom = codepoints
  Unicode en hexadécimal séparés par `-` (ex. `1f600.svg` = 😀).
- `index.json` : une entrée par emoji :
  `name` (nom Discord, `:name:`), `names` (alias), `emoji` (caractère),
  `category`, `unicodeVersion`, `skinTone` (1 à 5, ou `null`),
  `parent` (emoji de base d'une variante de teint), `file`, `url` (asset
  d'origine sur canary.discord.com).

## Mettre à jour

```sh
npm run emojis
```

Le script relit le dernier build Canary et remplace le contenu de ce dossier
(les SVG disparus du build sont supprimés).

## Licence

Graphismes **Twemoji** : © Twitter, Inc. et autres contributeurs, sous licence
[CC-BY 4.0](https://creativecommons.org/licenses/by/4.0/), tels que distribués
par Discord. Noms et catégories : données du client Discord.
