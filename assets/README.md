# Avatars des webhooks

Le dossier `webhook-avatars/` contient 36 PNG de 512 × 512 px, un par identité de webhook définie dans `src/lib/webhook_identity.js`. Ils partagent un même style : fond dégradé vif propre à chaque rubrique, reflet doux, anneaux discrets et une grande icône blanche pleine avec ombre portée. L'icône reste dans le cercle central, car Discord affiche les avatars en rond, et reste lisible à la taille réelle d'un avatar (environ 40 px). `preview.png` est une planche de contrôle ; Discord ne l'utilise pas.

Les images sont produites par `scripts/gen_avatars.js` :

```sh
npm i --no-save @phosphor-icons/core@2 sharp
node scripts/gen_avatars.js
```

Après une régénération, incrémenter `AVATAR_VERSION` dans `src/lib/webhook_identity.js` (et le `?v=` de `src/lib/utils.js`) : Discord met les avatars en cache par URL.

Les icônes proviennent de [Phosphor Icons](https://phosphoricons.com), sous licence MIT. Ce sont des pictogrammes, pas des portraits de personnes.

Les PNG sont servis via raw.githubusercontent pour que Discord puisse les charger. Une variable d’environnement `WEBHOOK_AVATAR_<NOM_DU_SYSTEME>` peut remplacer l’avatar d’une identité précise, par exemple `WEBHOOK_AVATAR_NEWS_FOOT`.
