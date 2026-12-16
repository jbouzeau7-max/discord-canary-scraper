# ConnectionManagerWWTest — rév. 16

Cog discord.py (Components V2) : `cogs/ConnectionManagerWWTest.py`.

## Réponses visuelles

Comme les réponses illustrées des assistants récents : les images arrivent
**en haut de la réponse** et chacune s'ouvre en grand avec sa légende.

![Simulation dans Discord](previews/discord_simulation.png)

*(simulation du thème sombre de Discord, générée hors de Discord)*

- **Image principale** (1200×600) : titre et explication à gauche, et à
  droite une **maquette du résultat** : la fiche après l'action (chrono
  gelé, compte lié, liste des connectés…).
- **« Ce qui va se passer »** : galerie de 3 cartes d'étapes (720×720),
  légendées « Étape 1 sur 3 — … ».
- **Guide illustré** (`?tguide`, `?taide`, bouton « Guide ») parcourable
  avec Précédent / Suivant.

![Toutes les images principales](previews/apercus.png)

| Action | Réponse |
| --- | --- |
| Pause / Reprise, Signaler, Retirer le compte Roblox, Déconnexion forcée | Image + étapes en images + Confirmer / Annuler |
| `?td` trop tôt | Jauge circulaire du temps minimum |
| Personnaliser, Roblox, Rappels, Administration | Image d'en-tête |

### Règles de design appliquées

- quasi-noir teinté de la couleur de l'action (jamais de noir ni de blanc purs) ;
- espacements sur une grille de 8 px, angles cohérents ;
- hiérarchie par la graisse et la couleur ;
- contraste du texte ≥ 4,5:1 (WCAG), **vérifié par les tests** ;
- une seule lumière d'ambiance discrète ;
- tailles pensées pour l'affichage réduit de Discord (~450 px de large) ;
- zone de sécurité centrale sur les cartes d'étapes : Discord recadre les
  vignettes d'une galerie, rien d'important n'est coupé (testé).

Polices : Inter si installée (ou dans `cogs/assets/fonts/`), sinon DejaVu,
sinon la police intégrée de Pillow. Sans Pillow, tout fonctionne en texte.

## Tests

```bash
pip install -r test/py/requirements.txt
python -m pytest test/py -q
```

230 tests : contrastes, zone de sécurité, débordements de texte, poids des
images, galeries et légendes, carrousel du guide, limite des 40
composants, base SQLite temporaire, parcours cliqués (aperçu → confirmation
→ base) avec une fausse interaction, repli sans police et sans Pillow.
