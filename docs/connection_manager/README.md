# ConnectionManagerWWTest — rév. 15

Cog discord.py (Components V2) : `cogs/ConnectionManagerWWTest.py`.

![Aperçus illustrés](previews/apercus.png)

## Aperçus illustrés des actions

Chaque action importante affiche d'abord une **image d'aperçu** (1200×540,
générée avec Pillow, mise en cache) qui montre ce qui va se passer, avec un
bouton de confirmation :

| Action | Ce que voit l'utilisateur |
| --- | --- |
| Pause / Reprise | Aperçu + confirmation (pauses restantes, temps passé en pause) |
| Signaler un problème | Aperçu, puis le formulaire s'ouvre |
| Retirer le compte Roblox | Aperçu + confirmation (avant : suppression immédiate) |
| Déconnexion forcée (admin) | Aperçu + confirmation |
| `?td` trop tôt | Barre de progression vers les 10 minutes minimum |
| Personnaliser, Roblox, Rappels, Administration | Image d'en-tête du panneau |
| Guide (`?tguide` / `?taide`, bouton « Guide » du menu) | Toutes les actions, une image chacune |

Les images utilisent les polices Inter / DejaVu si elles sont installées
(ou `cogs/assets/fonts/`), sinon la police intégrée de Pillow.

## Tests

```bash
pip install -r test/py/requirements.txt
python -m pytest test/py -q
```

151 tests : rendu de chaque aperçu, limite des 40 composants Discord,
position des boutons du menu, badge de statut transparent, base SQLite
temporaire (connexion, déconnexion, pause plafonnée, listes), et parcours
cliqués (aperçu → confirmation → base) avec une fausse interaction.
