# Boutique Telegram — mini-app en marque blanche

Mini-app Telegram (WebApp) de boutique / commande-livraison, revendable à n'importe quel commerce.
Front : `public/index.html` + `public/i18n.js` (vanilla, zéro build). Back : Node 20 + Express + grammy, stockage JSON dans `data/`.

## 1. Installer

```bash
git clone https://github.com/storklab5/storklab.git && cd storklab
npm install
cp .env.example .env
```

## 2. Créer le bot (BotFather)

1. Dans Telegram, ouvre **@BotFather** → `/newbot` → choisis un nom et un @username → copie le **token** dans `BOT_TOKEN`.
2. `/mybots` → ton bot → **Bot Settings → Configure Mini App → Enable Mini App** → colle ton `WEBAPP_URL` (HTTPS obligatoire).
3. (Optionnel) **Bot Settings → Menu Button** : le serveur le configure déjà tout seul au démarrage.

## 3. Configurer `.env`

| Variable | Rôle |
|---|---|
| `BOT_TOKEN` | token BotFather (sert aussi à vérifier l'`initData` des clients) |
| `WEBAPP_URL` | URL HTTPS publique du serveur |
| `ADMIN_PASSWORD` | mot de passe de l'espace gérant |
| `OWNER_CHAT_ID` | ID qui reçoit les commandes. Lance le serveur, envoie `/id` au bot, recopie le nombre, redémarre |
| `ADMIN_IDS` | (optionnel) autres gérants, IDs séparés par des virgules |
| `CHANNEL_ID` | (optionnel) canal des relances, ex. `@storkindustry` — modifiable dans `/admin` |
| `PORT` | port HTTP (3000 par défaut) |

## 4. Lancer / déployer

```bash
npm start
```

Le serveur doit être joignable en HTTPS :
- **Test rapide** : `npx cloudflared tunnel --url http://localhost:3000` (ou ngrok) → mets l'URL obtenue dans `WEBAPP_URL` et dans BotFather.
- **En ligne 24h/24** : voir ci-dessous (Railway conseillé).

### Héberger en ligne sur Railway (conseillé)

Le projet est prêt pour Railway (`railway.json`) : chaque `git push` sur GitHub redéploie automatiquement.

1. Sur railway.com : **New Project → Deploy from GitHub repo** → choisis ce dépôt.
2. Onglet **Variables** : ajoute `BOT_TOKEN`, `ADMIN_PASSWORD`, `OWNER_CHAT_ID` (+ `ADMIN_IDS`, `CHANNEL_ID` si besoin).
   Inutile de mettre `PORT` ou `WEBAPP_URL` : ils sont détectés tout seuls.
3. **Settings → Networking → Generate Domain** → tu obtiens `https://xxx.up.railway.app`.
4. Ajoute un **Volume** au service (clic droit sur le service → *Attach volume*, chemin `/data`) :
   c'est le disque qui garde boutique, commandes, clients, images et MP3 entre deux déploiements. Sans volume, tout est effacé à chaque mise à jour.
5. Dans BotFather : `/mybots` → ton bot → *Bot Settings* → *Menu Button* / *Configure Mini App* → mets l'URL Railway.
6. **Arrête le serveur sur ton PC** : un même bot ne peut tourner qu'à un seul endroit à la fois (sinon erreur 409 dans les logs).

**Transférer ta boutique actuelle** : avant d'éteindre ton PC, envoie `/backup` au bot → il t'envoie un fichier
`sauvegarde-boutique-….gz`. Une fois en ligne, **renvoie ce fichier au bot** → bouton *Restaurer*. Produits, réglages,
commandes, clients, images et musiques sont repris. `/backup` sert aussi à garder une copie de temps en temps.
Si le bot tourne déjà en ligne, crée la sauvegarde depuis ton PC sans lancer le bot : `npm run backup` dans le dossier qui contient ton `data/`,
puis envoie le fichier créé au bot.

Autres hébergeurs : le `Dockerfile` fonctionne sur Fly.io, Render (avec disque persistant) ou un VPS. Monte un disque sur `/data` et mets `WEBAPP_URL`.

## 5. Utiliser

- **Client** : `/start` → bouton « Ouvrir la boutique ». Lien direct vers un produit : `https://t.me/<bot>?start=p_<idProduit>`.
- **Gérant dans le bot : `/admin`** → tableau de bord (commandes et CA du jour, en cours, note) + boutons :
  ouvrir l'espace gérant de la mini-app, commandes en cours (avec boutons de statut), dernières commandes,
  ouvrir / fermer la boutique, stock des produits (en vente / hors stock), roue et musique ON/OFF, liste des gérants.
- **Gérant dans la mini-app** : le compte `OWNER_CHAT_ID` (et ceux de `ADMIN_IDS`) entre **sans mot de passe** via
  l'icône ⚙️ en haut de la boutique, **Profil → Espace gérant**, ou le bouton du `/admin`. Barre gérant : 📦 Commandes
  (stats + changement de statut), ⚙️ Réglages, et édition directe (logo, nom, crayon sur chaque produit, « + Nouveau produit »).
- **Ajouter un gérant** : il envoie `/admin motdepasse` au bot en privé (le message est effacé), ou ajoute son ID dans `ADMIN_IDS`.
  On le retire depuis `/admin` → 👥 Gérants.
- **Relances sur un canal** (`/admin` → 📣 Relances canal) : le bot publie des messages sur ton canal
  (ex. `@storkindustry`). Ajoute d'abord le bot comme **administrateur du canal** avec le droit « Publier des messages ».
  Pour chaque relance : texte ou photo / vidéo / GIF avec légende (mise en forme conservée), bouton « Commander » vers la boutique,
  📤 publication immédiate, 👁 aperçu en privé, ⏰ publication automatique chaque jour aux heures choisies (`12:00, 18:30`),
  ♻️ remplacement de l'ancien post, pause, renommage, suppression. Le canal se change via 📡 Canal (ou `CHANNEL_ID` dans `.env`).
- **Commandes** : chaque commande arrive dans le chat `OWNER_CHAT_ID` avec les boutons *Prendre en charge / En route / Livrée / Annuler* ; le client est prévenu à chaque étape.
- **Messages clients** : l'onglet Contact les transfère au gérant ; **réponds** au message dans Telegram : le client reçoit la réponse directement dans la mini-app (onglet Contact, avec badge non lu) + une notif Telegram.
- **Musique** : envoie simplement un **MP3 au bot** depuis le compte gérant → ajouté à la playlist, joué à l'entrée dans la boutique (et envoyé au `/start` si activé). `/music` pour les réglages rapides.
- **Animation d'entrée** : cinématique pixel art (ville sous la neige, cigogne qui passe devant la lune, lettres STORK qui tombent, atterrissage sur le K) ; un tap la passe. Réglages → Identité → Animation d'entrée : 🎬 Cinématique ou Classique (logo / nom de la boutique). Les images sont dans `public/intro/`.
- **Roue du jour** : Réglages → Roue des récompenses : libellés, type (remise %, remise €, livraison offerte, crédit, perdu), valeur et % de chance.
- Autres commandes bot gérant : `/orders` (commandes en cours), `/promo <texte>` (envoi aux clients abonnés), `/music`, `/backup` (sauvegarde complète, à renvoyer au bot pour restaurer), `/id`.

Ouverte hors Telegram, la page passe en **mode démo** (données « Maison Brasa ») pour la montrer.

## Tests

```bash
npm test                      # flux API + bot simulé (aucun appel réseau)
node test/ui.e2e.js           # optionnel, navigateur (nécessite Playwright)
```
