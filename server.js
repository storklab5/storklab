'use strict';
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { shopDb, ordersDb, usersDb, UPLOAD_DIR, uid } = require('./store');
const core = require('./core');
const { sniff, ext, LIMITS } = require('./uploads');
const { createBot } = require('./bot');

const { BOT_TOKEN = '', ADMIN_PASSWORD = '', OWNER_CHAT_ID = '', PORT = 3000 } = process.env;
// URL publique : WEBAPP_URL, sinon celle fournie automatiquement par l'hébergeur (Railway, Render, Fly).
const WEBAPP_URL = process.env.WEBAPP_URL
  || (process.env.RAILWAY_PUBLIC_DOMAIN && 'https://' + process.env.RAILWAY_PUBLIC_DOMAIN)
  || process.env.RENDER_EXTERNAL_URL
  || (process.env.FLY_APP_NAME && `https://${process.env.FLY_APP_NAME}.fly.dev`) || '';
// Gérants de confiance : OWNER_CHAT_ID + ADMIN_IDS (séparés par des virgules) + comptes déjà validés par mot de passe.
const ADMIN_IDS = new Set([OWNER_CHAT_ID, ...String(process.env.ADMIN_IDS || '').split(/[\s,;]+/)].filter(Boolean).map(String));
const isTrusted = (u) => !!u && (ADMIN_IDS.has(String(u.id)) || !!u.isAdmin);
const DRY = process.env.BOT_DRY_RUN === '1';

const botApi = createBot({ token: BOT_TOKEN, webappUrl: WEBAPP_URL, ownerChatId: OWNER_CHAT_ID, adminIds: String(process.env.ADMIN_IDS || ''), adminPassword: ADMIN_PASSWORD, dryRun: DRY });
const app = express();
// Express 4 n'attrape pas les erreurs des routes async : on les renvoie au gestionnaire d'erreurs au lieu de faire planter le serveur.
for (const m of ['get', 'post']) {
  const orig = app[m].bind(app);
  app[m] = (route, ...hs) => (hs.length ? orig(route, ...hs.map((h) => (typeof h === 'function' && h.length < 4 ? (req, res, next) => { try { const r = h(req, res, next); if (r && r.catch) r.catch(next); } catch (e) { next(e); } } : h))) : orig(route));
}
process.on('unhandledRejection', (e) => console.error('[serveur] erreur non gérée :', e && (e.stack || e.message || e)));
process.on('uncaughtException', (e) => console.error('[serveur] exception :', e && (e.stack || e.message || e)));
app.disable('x-powered-by');
app.get('/health', (req, res) => res.json({ ok: true }));
app.set('trust proxy', 1);

/* ---------- Petits utilitaires ---------- */
const str = (v, max = 100) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
const num = (v, min, max, def = 0) => { const n = Number(v); return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n * 100) / 100)) : def; };
const bool = (v) => v === true || v === 'true' || v === 1;
const hex = (v, def) => (/^#[0-9a-fA-F]{6}$/.test(v) ? v.toUpperCase() : def);
const hhmm = (v, def) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : def);
const handle = (v) => { const s = String(v || '').trim().replace(/^@/, '').replace(/^https?:\/\/t\.me\//, ''); return /^[A-Za-z0-9_]{3,32}$/.test(s) ? s : ''; };
const media = (v) => { const s = String(v || ''); return /^\/uploads\/[a-f0-9]{8,32}\.(jpg|png|gif|webp|mp4|webm|mp3)$/.test(s) && fs.existsSync(path.join(UPLOAD_DIR, path.basename(s))) ? s : ''; };
const slug = (s) => (String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'x') + '-' + uid(4);
const fail = (res, code, error, extra = {}) => res.status(code).json({ ok: false, error, ...extra });

// Limiteur très simple en mémoire : clé → horodatages récents.
const hits = new Map();
function limited(key, max, windowMs) {
  const now = Date.now();
  const arr = (hits.get(key) || []).filter((t) => now - t < windowMs);
  if (arr.length >= max) { hits.set(key, arr); return true; }
  arr.push(now); hits.set(key, arr); return false;
}
setInterval(() => { const now = Date.now(); for (const [k, a] of hits) if (!a.some((t) => now - t < 36e5)) hits.delete(k); }, 6e5).unref();

/* ---------- Auth Telegram ---------- */
function auth(req, res, next) {
  const v = core.validateInitData(req.get('x-init-data'), BOT_TOKEN);
  if (!v) return fail(res, 401, 'bad_init_data');
  const tu = v.user;
  const id = String(tu.id);
  let u = usersDb.data[id];
  if (!u) {
    u = usersDb.data[id] = {
      id, first_name: '', last_name: '', username: '', lang: '', favs: [],
      notif: { orders: true, promo: true }, verified: false, credit: 0, reward: null,
      wheel: { last: '' }, createdAt: Date.now(),
    };
  }
  const changed = u.first_name !== (tu.first_name || '') || u.username !== (tu.username || '');
  u.first_name = str(tu.first_name, 64); u.last_name = str(tu.last_name, 64); u.username = str(tu.username, 32);
  if (!u.lang && tu.language_code) u.lang = String(tu.language_code).slice(0, 2);
  if (changed) usersDb.save();
  req.user = u;
  next();
}
const verified = (req, res, next) => (req.user.verified ? next() : fail(res, 403, 'captcha_required'));

const adminSessions = new Map(); // token → { uid, exp }
function admin(req, res, next) {
  const s = adminSessions.get(req.get('x-admin-token') || '');
  if (!s || s.exp < Date.now() || s.uid !== req.user.id) return fail(res, 403, 'admin_required');
  next();
}

/* ---------- Statique ---------- */
app.use((req, res, next) => { res.set('X-Content-Type-Options', 'nosniff'); res.set('Referrer-Policy', 'no-referrer'); next(); });
app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '30d', immutable: true, fallthrough: false }));
app.use(express.static(path.join(__dirname, 'public'), { maxAge: 0, extensions: ['html'] }));

/* ---------- Menu public ---------- */
function publicMenu() {
  const db = shopDb.data;
  const S = db.shop;
  const sold = {};
  for (const o of ordersDb.data) if (o.status !== 'cancelled') for (const l of o.lines) sold[l.pid] = (sold[l.pid] || 0) + l.qty;
  const byProd = {};
  for (const r of db.reviews) (byProd[r.pid] ||= []).push(r);
  const all = db.reviews;
  return {
    shop: {
      botUsername: botApi.username(),
      name: S.name, slogan: S.slogan, logo: S.logo, wordmark: S.wordmark || '', intro: S.intro || 'cinematic', video: S.video, bgImage: S.bgImage || '', accent: S.accent, sav: S.sav, owner: S.owner,
      hours: S.hours, status: core.openStatus(S.hours),
      delivery: S.delivery, postal: S.postal, welcome: S.welcome,
      music: { enabled: S.music.enabled, shuffle: S.music.shuffle, volume: S.music.volume, welcomeTrack: S.music.welcomeTrack || '', tracks: S.music.tracks.map(({ id, name, url }) => ({ id, name, url })) },
      wheel: { enabled: S.wheel.enabled, rewards: S.wheel.rewards.map(({ id, label, color, type }) => ({ id, label, color, type })) },
      rating: all.length ? Math.round((all.reduce((s, r) => s + r.stars, 0) / all.length) * 10) / 10 : 0,
      reviewsCount: all.length,
    },
    categories: db.categories,
    products: db.products.map((p, i) => {
      const rv = byProd[p.id] || [];
      return {
        ...p, order: i, sold: sold[p.id] || 0,
        rating: rv.length ? Math.round((rv.reduce((s, r) => s + r.stars, 0) / rv.length) * 10) / 10 : 0,
        reviewsCount: rv.length,
        reviews: rv.slice(-15).reverse().map(({ name, stars, text, date }) => ({ name, stars, text, date })),
      };
    }),
    zones: db.zones,
  };
}
app.get('/api/menu', (req, res) => res.json({ ok: true, ...publicMenu() }));

app.use('/api', express.json({ limit: '60kb' }));
// Erreurs d'affichage remontées par la mini-app (visibles dans les logs de l'hébergeur)
const clientLogHits = new Map();
app.post('/api/clientlog', (req, res) => {
  const ip = req.ip || '?'; const now = Date.now(); const h = (clientLogHits.get(ip) || []).filter((t) => now - t < 6e5);
  if (h.length >= 5) return res.json({ ok: true }); h.push(now); clientLogHits.set(ip, h);
  const b = req.body || {}; const cut = (x, n) => String(x == null ? '' : x).slice(0, n);
  console.warn(`[mini-app] ⚠️ ne s'ouvre pas (${cut(b.why, 300)}) · Telegram ${cut(b.tg, 40)} · ${cut(b.ua, 200)}\n   ${(Array.isArray(b.errs) ? b.errs : []).slice(0, 5).map((e) => cut(e, 300)).join('\n   ') || 'aucune erreur JS (réseau lent ou bloqué ?)'}`);
  res.json({ ok: true });
});

/* ---------- Utilisateur ---------- */
function userOrders(uidStr) { return ordersDb.data.filter((o) => o.customer.id === uidStr); }
function meView(u) {
  const mine = userOrders(u.id);
  const W = shopDb.data.shop.wheel;
  return {
    id: u.id, first_name: u.first_name, last_name: u.last_name, username: u.username, lang: u.lang,
    favs: u.favs, notif: u.notif, verified: u.verified, isAdmin: isTrusted(u),
    credit: u.credit || 0, reward: core.activeReward(u),
    firstOrder: !mine.some((o) => o.status !== 'cancelled'),
    stats: { orders: mine.length, delivered: mine.filter((o) => o.status === 'delivered').length },
    chatUnread: (u.chat || []).filter((m) => m.from === 'shop' && m.at > (u.chatRead || 0)).length,
    wheel: { enabled: !!W.enabled && W.rewards.length >= 2, canSpin: !!W.enabled && u.wheel?.last !== core.today() },
  };
}
app.get('/api/me', auth, (req, res) => res.json({ ok: true, me: meView(req.user) }));
app.post('/api/me', auth, (req, res) => {
  const u = req.user; const b = req.body || {};
  if (b.fav && typeof b.fav.pid === 'string') {
    const set = new Set(u.favs);
    if (b.fav.on && shopDb.data.products.some((p) => p.id === b.fav.pid)) set.add(b.fav.pid); else set.delete(b.fav.pid);
    u.favs = [...set].slice(0, 200);
  }
  if (b.lang && /^(fr|en|es|de|it|ar)$/.test(b.lang)) u.lang = b.lang;
  if (b.notif) u.notif = { orders: b.notif.orders !== false, promo: b.notif.promo !== false };
  usersDb.save();
  res.json({ ok: true, me: meView(u) });
});

/* ---------- Captcha ---------- */
app.post('/api/captcha/new', auth, (req, res) => {
  if (limited('cap:' + req.user.id, 20, 6e5)) return fail(res, 429, 'rate_limited');
  const seed = crypto.randomBytes(4).readUInt32BE(0);
  req.user.captcha = { seed, exp: Date.now() + 5 * 6e4, at: Date.now() };
  usersDb.save();
  res.json({ ok: true, seed });
});
app.post('/api/captcha', auth, (req, res) => {
  const c = req.user.captcha;
  if (!c || c.exp < Date.now()) return fail(res, 400, 'expired');
  req.user.captcha = null; // un seul essai par puzzle
  const x = Number(req.body?.x), moves = Number(req.body?.moves);
  const t = core.captchaTarget(c.seed);
  const human = moves >= 4 && Date.now() - c.at > 400;
  const ok = Number.isFinite(x) && Math.abs(x - t.x) <= 0.03 && human;
  if (ok) req.user.verified = true;
  usersDb.save();
  res.json({ ok });
});

/* ---------- Commandes ---------- */
app.post('/api/order', auth, verified, async (req, res) => {
  const u = req.user;
  if (limited('order:' + u.id, 8, 6e4)) return fail(res, 429, 'rate_limited');
  const db = shopDb.data;
  if (!core.openStatus(db.shop.hours).open) return fail(res, 400, 'closed');
  const firstOrder = !u.hasOrdered && !userOrders(u.id).some((o) => o.status !== 'cancelled');
  const calc = core.computeOrder(db, u, req.body, { firstOrder });
  if (!calc.ok) return fail(res, 400, calc.error, calc);
  // Numéro jamais réutilisé, même si des commandes ont été supprimées
  const number = Math.max(ordersDb.data.reduce((m, o) => Math.max(m, o.number), 1000), db.lastOrderNumber || 0) + 1;
  db.lastOrderNumber = number; u.hasOrdered = true;
  const order = {
    id: uid(12), number, status: 'new', createdAt: Date.now(),
    customer: { id: u.id, name: [u.first_name, u.last_name].filter(Boolean).join(' ') || 'Client', username: u.username },
    ...calc, reward: calc.reward ? { label: calc.reward.label, type: calc.reward.type, value: calc.reward.value } : null,
    history: [{ status: 'new', at: Date.now() }],
  };
  delete order.ok; delete order.rewardUsed;
  if (calc.rewardUsed) u.reward = null;
  if (calc.creditUsed) u.credit = Math.max(0, Math.round((u.credit * 100 - calc.creditUsed)) / 100);
  ordersDb.data.push(order);
  await Promise.all([ordersDb.save(), usersDb.save()]);
  botApi.notifyNewOrder(order).catch((e) => console.error(e));
  res.json({ ok: true, order, me: meView(u) });
});

app.get('/api/orders', auth, (req, res) => {
  const reviewed = shopDb.data.reviews.filter((r) => r.userId === req.user.id).map((r) => r.orderId + ':' + r.pid);
  res.json({ ok: true, orders: userOrders(req.user.id).slice().reverse(), reviewed });
});

app.post('/api/review', auth, verified, (req, res) => {
  const u = req.user; const b = req.body || {};
  const o = ordersDb.data.find((x) => x.id === b.orderId && x.customer.id === u.id);
  if (!o) return fail(res, 404, 'not_found');
  if (o.status !== 'delivered') return fail(res, 400, 'not_delivered');
  if (!o.lines.some((l) => l.pid === b.pid)) return fail(res, 400, 'not_purchased');
  const db = shopDb.data;
  if (db.reviews.some((r) => r.orderId === o.id && r.pid === b.pid)) return fail(res, 409, 'already_reviewed');
  const stars = Math.round(Number(b.stars));
  if (!(stars >= 1 && stars <= 5)) return fail(res, 400, 'bad_stars');
  const r = { id: uid(10), pid: b.pid, orderId: o.id, userId: u.id, name: u.first_name || 'Client', stars, text: str(b.text, 400), date: Date.now() };
  db.reviews.push(r);
  shopDb.save();
  botApi.notifyReview(r, db.products.find((p) => p.id === r.pid)).catch(() => {});
  res.json({ ok: true });
});

app.post('/api/contact', auth, verified, async (req, res) => {
  const text = str(req.body?.text, 1000);
  if (!text) return fail(res, 400, 'empty');
  if (limited('contact:' + req.user.id, 5, 6e4)) return fail(res, 429, 'rate_limited');
  const msg = botApi.pushChat(req.user.id, 'user', text);
  req.user.chatRead = Date.now();
  await botApi.forwardContact(req.user, text);
  res.json({ ok: true, message: msg });
});

// Conversation client ↔ boutique (les réponses du gérant faites dans Telegram arrivent ici)
app.get('/api/chat', auth, (req, res) => {
  const u = req.user;
  const messages = u.chat || [];
  const unread = messages.filter((m) => m.from === 'shop' && m.at > (u.chatRead || 0)).length;
  if (req.query.peek !== '1' && unread) { u.chatRead = Date.now(); usersDb.save(); }
  res.json({ ok: true, messages, unread });
});

/* ---------- Roue des récompenses (1 fois par jour) ---------- */
app.post('/api/wheel/spin', auth, verified, (req, res) => {
  const u = req.user; const W = shopDb.data.shop.wheel;
  if (!W.enabled || W.rewards.length < 2) return fail(res, 400, 'disabled');
  const day = core.today();
  if (u.wheel?.last === day) return fail(res, 429, 'already_spun');
  const index = core.pickReward(W.rewards, () => crypto.randomInt(0, 1e9) / 1e9);
  if (index < 0) return fail(res, 400, 'disabled');
  const r = W.rewards[index];
  u.wheel = { last: day, lastReward: r.id };
  if (r.type === 'credit') u.credit = Math.round(((u.credit || 0) + Number(r.value)) * 100) / 100;
  else if (['percent', 'amount', 'freeship'].includes(r.type)) u.reward = { id: r.id, label: r.label, type: r.type, value: Number(r.value), exp: Date.now() + 7 * 864e5 };
  usersDb.save();
  res.json({ ok: true, index, reward: { id: r.id, label: r.label, type: r.type, value: r.value }, me: meView(u) });
});

/* ---------- Gérant ---------- */
function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}
app.post('/api/admin/login', auth, (req, res) => {
  // Gérant reconnu par son ID Telegram (validé par l'initData) : pas besoin de mot de passe.
  if (!isTrusted(req.user)) {
    if (limited('login:' + req.user.id, 5, 10 * 6e4)) return fail(res, 429, 'rate_limited');
    if (!ADMIN_PASSWORD || !safeEqual(req.body?.password || '', ADMIN_PASSWORD)) return fail(res, 403, 'bad_password');
  }
  const token = crypto.randomBytes(24).toString('hex');
  adminSessions.set(token, { uid: req.user.id, exp: Date.now() + 12 * 36e5 });
  req.user.isAdmin = true; req.user.verified = true;
  usersDb.save();
  res.json({ ok: true, token });
});

const adminState = () => ({ ...shopDb.data, stats: botApi.stats() });
app.get('/api/admin/state', auth, admin, (req, res) => res.json({ ok: true, state: adminState() }));

// Commandes côté gérant (mini-app)
app.get('/api/admin/orders', auth, admin, (req, res) => {
  const all = req.query.filter === 'all';
  const list = ordersDb.data.filter((o) => all || !['delivered', 'cancelled'].includes(o.status)).slice(-150).reverse();
  res.json({ ok: true, orders: list, stats: botApi.stats() });
});
// Supprimer une commande terminée (livrée ou annulée) : elle disparaît des stats / du CA et de l'historique
app.post('/api/admin/order/delete', auth, admin, async (req, res) => {
  const i = ordersDb.data.findIndex((o) => o.id === String(req.body?.id || ''));
  if (i < 0) return fail(res, 404, 'not_found');
  const o = ordersDb.data[i];
  if (!['delivered', 'cancelled'].includes(o.status)) return fail(res, 400, 'order_active');
  ordersDb.data.splice(i, 1);
  await Promise.all([ordersDb.save(), shopDb.save(), usersDb.save()]);
  console.log(`[admin] commande #${o.number} supprimée par ${req.user.id}`);
  res.json({ ok: true, number: o.number, stats: botApi.stats() });
});
app.post('/api/admin/order/status', auth, admin, async (req, res) => {
  const r = await botApi.applyStatus(String(req.body?.id || ''), String(req.body?.status || ''), req.user.id);
  if (!r.ok) return fail(res, 400, r.error);
  res.json({ ok: true, order: r.order, stats: botApi.stats() });
});

function sanitizeShop(cur, b) {
  const s = cur;
  if ('name' in b) s.name = str(b.name, 40) || s.name;
  if ('slogan' in b) s.slogan = str(b.slogan, 80);
  if ('startMsg' in b) s.startMsg = String(b.startMsg || '').replace(/\r/g, '').slice(0, 800);
  if ('startMsgEn' in b) s.startMsgEn = String(b.startMsgEn || '').replace(/\r/g, '').slice(0, 800);
  if ('logo' in b) s.logo = media(b.logo);
  if ('wordmark' in b) s.wordmark = media(b.wordmark);
  if ('intro' in b) s.intro = b.intro === 'classic' ? 'classic' : 'cinematic';
  if ('video' in b) s.video = media(b.video);
  if ('bgImage' in b) s.bgImage = media(b.bgImage);
  if ('accent' in b) s.accent = hex(b.accent, s.accent);
  if ('sav' in b) s.sav = handle(b.sav);
  if ('owner' in b) s.owner = handle(b.owner);
  if (b.hours) s.hours = { mode: ['auto', 'open', 'closed'].includes(b.hours.mode) ? b.hours.mode : 'auto', h24: bool(b.hours.h24), open: hhmm(b.hours.open, s.hours.open), close: hhmm(b.hours.close, s.hours.close) };
  if (b.delivery) s.delivery = {
    enabled: bool(b.delivery.enabled), eta: str(b.delivery.eta, 40), freeFrom: num(b.delivery.freeFrom, 0, 10000),
    slots: (Array.isArray(b.delivery.slots) ? b.delivery.slots : []).map((x) => str(x, 30)).filter(Boolean).slice(0, 24),
  };
  if (b.postal) s.postal = { enabled: bool(b.postal.enabled), fee: num(b.postal.fee, 0, 1000) };
  if (b.welcome) s.welcome = { enabled: bool(b.welcome.enabled), percent: num(b.welcome.percent, 0, 50) };
  if (b.music) {
    const old = Object.fromEntries(s.music.tracks.map((t) => [t.id, t]));
    const tracks = (Array.isArray(b.music.tracks) ? b.music.tracks : []).slice(0, 50).map((t) => {
      const url = media(t.url); if (!url.endsWith('.mp3')) return null;
      const id = /^[a-f0-9]{8}$/.test(t.id) ? t.id : uid(8);
      return { id, name: str(t.name, 80) || 'Morceau', url, tgFileId: old[id]?.url === url ? old[id].tgFileId || '' : '' };
    }).filter(Boolean);
    s.music = {
      enabled: bool(b.music.enabled), shuffle: bool(b.music.shuffle), volume: num(b.music.volume, 0, 1, 0.6),
      botWelcome: 'botWelcome' in b.music ? bool(b.music.botWelcome) : s.music.botWelcome,
      welcomeTrack: tracks.some((t) => t.id === b.music.welcomeTrack) ? b.music.welcomeTrack : tracks[0]?.id || '',
      tracks,
    };
  }
  if (b.wheel) {
    const rewards = (Array.isArray(b.wheel.rewards) ? b.wheel.rewards : []).slice(0, 12).map((r) => ({
      id: /^[\w-]{2,16}$/.test(r.id) ? r.id : 'w' + uid(5),
      label: str(r.label, 24) || '?',
      type: ['none', 'percent', 'amount', 'freeship', 'credit'].includes(r.type) ? r.type : 'none',
      value: r.type === 'percent' ? num(r.value, 0, 90) : num(r.value, 0, 1000),
      chance: num(r.chance, 0, 100),
      color: hex(r.color, '#3F3F46'),
    }));
    s.wheel = { enabled: bool(b.wheel.enabled) && rewards.length >= 2, rewards };
  }
  return s;
}
function sanitizeZones(list) {
  return (Array.isArray(list) ? list : []).slice(0, 30).map((z) => ({
    id: /^[\w-]{2,40}$/.test(z.id) ? z.id : slug(z.name || 'zone'),
    name: str(z.name, 40) || 'Zone', fee: num(z.fee, 0, 1000), min: num(z.min, 0, 10000),
    postcodes: (Array.isArray(z.postcodes) ? z.postcodes : String(z.postcodes || '').split(/[\s,;]+/)).map((p) => str(p, 12)).filter(Boolean).slice(0, 200),
  }));
}
app.post('/api/admin/config', auth, admin, async (req, res) => {
  const b = req.body || {};
  if (b.shop) sanitizeShop(shopDb.data.shop, b.shop);
  if (b.zones) shopDb.data.zones = sanitizeZones(b.zones);
  await shopDb.save();
  res.json({ ok: true, state: adminState(), menu: publicMenu() });
});

app.post('/api/admin/product', auth, admin, async (req, res) => {
  const b = req.body || {}; const db = shopDb.data;
  let cat = String(b.cat || '');
  if (b.newCat && str(b.newCat, 30)) { const c = { id: slug(b.newCat), name: str(b.newCat, 30) }; db.categories.push(c); cat = c.id; }
  if (cat && !db.categories.some((c) => c.id === cat)) return fail(res, 400, 'bad_category');
  const name = str(b.name, 60); if (!name) return fail(res, 400, 'name_required');
  const options = (Array.isArray(b.options) ? b.options : []).slice(0, 12).map((o) => ({ label: str(o.label, 30), price: num(o.price, 0, 10000) })).filter((o) => o.label);
  const price = options.length ? Math.min(...options.map((o) => o.price)) : num(b.price, 0, 10000);
  const fields = { name, cat, price, options: options.length >= 2 ? options : [], desc: str(b.desc, 1000), photo: media(b.photo), video: media(b.video), available: b.available !== false };
  let p = b.id && db.products.find((x) => x.id === b.id);
  if (p) Object.assign(p, fields);
  else { p = { id: slug(name), createdAt: Date.now(), ...fields }; db.products.unshift(p); }
  await shopDb.save();
  res.json({ ok: true, product: p, menu: publicMenu() });
});
app.post('/api/admin/product/delete', auth, admin, async (req, res) => {
  const db = shopDb.data; const i = db.products.findIndex((p) => p.id === req.body?.id);
  if (i < 0) return fail(res, 404, 'not_found');
  db.products.splice(i, 1); await shopDb.save();
  res.json({ ok: true, menu: publicMenu() });
});
app.post('/api/admin/product/move', auth, admin, async (req, res) => {
  const db = shopDb.data; const i = db.products.findIndex((p) => p.id === req.body?.id);
  const j = i + (Number(req.body?.dir) < 0 ? -1 : 1);
  if (i < 0) return fail(res, 404, 'not_found');
  if (j >= 0 && j < db.products.length) [db.products[i], db.products[j]] = [db.products[j], db.products[i]];
  await shopDb.save();
  res.json({ ok: true, menu: publicMenu() });
});
app.post('/api/admin/cat', auth, admin, async (req, res) => {
  const db = shopDb.data; const b = req.body || {};
  const i = db.categories.findIndex((c) => c.id === b.id);
  if (b.action === 'add') { const name = str(b.name, 30); if (!name) return fail(res, 400, 'name_required'); db.categories.push({ id: slug(name), name }); }
  else if (i < 0) return fail(res, 404, 'not_found');
  else if (b.action === 'rename') { const name = str(b.name, 30); if (name) db.categories[i].name = name; }
  else if (b.action === 'up') { if (i > 0) [db.categories[i - 1], db.categories[i]] = [db.categories[i], db.categories[i - 1]]; }
  else if (b.action === 'down') { if (i < db.categories.length - 1) [db.categories[i + 1], db.categories[i]] = [db.categories[i], db.categories[i + 1]]; }
  else if (b.action === 'delete') { const id = db.categories[i].id; db.categories.splice(i, 1); db.products.forEach((p) => { if (p.cat === id) p.cat = ''; }); }
  else return fail(res, 400, 'bad_action');
  await shopDb.save();
  res.json({ ok: true, menu: publicMenu() });
});

app.post('/api/admin/upload', auth, admin,
  express.raw({ type: 'application/octet-stream', limit: LIMITS.video + 1024 }),
  async (req, res) => {
    const kind = String(req.query.kind || '');
    if (!LIMITS[kind]) return fail(res, 400, 'bad_kind');
    const buf = req.body;
    if (!Buffer.isBuffer(buf) || !buf.length) return fail(res, 400, 'empty');
    if (buf.length > LIMITS[kind]) return fail(res, 413, 'too_big', { max: LIMITS[kind] });
    if (sniff(buf) !== kind) return fail(res, 415, 'bad_type');
    const name = uid(16) + '.' + ext(buf, kind);
    await fs.promises.writeFile(path.join(UPLOAD_DIR, name), buf);
    res.json({ ok: true, url: '/uploads/' + name, name: str(decodeURIComponent(req.get('x-filename') || ''), 80).replace(/\.[a-z0-9]+$/i, '') });
  });

app.use('/api', (req, res) => fail(res, 404, 'not_found'));
app.use((err, req, res, _next) => {
  if (err.type === 'entity.too.large') return fail(res, 413, 'too_big');
  console.error(err); fail(res, 500, 'server_error');
});

if (require.main === module) {
  if (!BOT_TOKEN) console.warn('⚠️  BOT_TOKEN manquant : l\'API utilisateur refusera les requêtes (initData non vérifiable). Le front passera en mode DÉMO.');
  if (!WEBAPP_URL) console.warn('⚠️  WEBAPP_URL manquant : le bot n\'affichera pas le bouton de la mini-app. Mets l\'adresse publique HTTPS (ex. https://xxx.up.railway.app).');
  if (!ADMIN_PASSWORD) console.warn('⚠️  ADMIN_PASSWORD manquant : espace gérant inaccessible.');
  app.listen(PORT, '0.0.0.0', () => console.log(`🛍  Boutique sur http://localhost:${PORT}${WEBAPP_URL ? ' · en ligne : ' + WEBAPP_URL : ''}`));
  botApi.start();
}

module.exports = { app, botApi };
