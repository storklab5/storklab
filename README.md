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
| `PORT` | port HTTP (3000 par défaut) |

## 4. Lancer / déployer

```bash
npm start
```

Le serveur doit être joignable en HTTPS :
- **Test rapide** : `npx cloudflared tunnel --url http://localhost:3000` (ou ngrok) → mets l'URL obtenue dans `WEBAPP_URL` et dans BotFather.
- **Production** : un VPS (pm2 + Caddy/Nginx pour le HTTPS), Railway, Render, Fly.io… Garde le dossier `data/` sur un disque persistant (il contient boutique, commandes, clients et fichiers envoyés).

## 5. Utiliser

- **Client** : `/start` → bouton « Ouvrir la boutique ». Lien direct vers un produit : `https://t.me/<bot>?start=p_<idProduit>`.
- **Gérant** : ouvre la mini-app avec `?admin=1` à la fin de l'URL, ou via **Profil → Espace gérant** (visible une fois connecté) → mot de passe. Tout se modifie directement dans la boutique (produits, réglages, roue, musique…).
- **Commandes** : chaque commande arrive dans le chat `OWNER_CHAT_ID` avec les boutons *Prendre en charge / En route / Livrée / Annuler* ; le client est prévenu à chaque étape.
- **Messages clients** : l'onglet Contact les transfère au gérant ; **réponds** au message dans Telegram pour répondre au client.
- **Musique** : envoie simplement un **MP3 au bot** depuis le compte gérant → ajouté à la playlist, joué à l'entrée dans la boutique (et envoyé au `/start` si activé). `/music` pour les réglages rapides.
- **Roue du jour** : Réglages → Roue des récompenses : libellés, type (remise %, remise €, livraison offerte, crédit, perdu), valeur et % de chance.
- Autres commandes bot gérant : `/orders` (commandes en cours), `/promo <texte>` (envoi aux clients abonnés).

Ouverte hors Telegram, la page passe en **mode démo** (données « Maison Brasa ») pour la montrer.

## Tests

```bash
npm test                      # flux API + bot simulé (aucun appel réseau)
node test/ui.e2e.js           # optionnel, navigateur (nécessite Playwright)
```
