'use strict';
// Test de bout en bout (API + bot simulé) : catalogue → captcha → panier → commande → notif gérant
// → changement de statut via bouton inline → avis → roue → musique via MP3 envoyé au bot.
// Lancer : npm test  (aucun appel réseau : le bot tourne en mode "dry run").
const os = require('os');
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'tgshop-'));
Object.assign(process.env, {
  DATA_DIR: DATA, BOT_TOKEN: '123456:TEST_TOKEN_abcdefghijklmnopqrstuvw', BOT_DRY_RUN: '1',
  ADMIN_PASSWORD: 'secret-pass', OWNER_CHAT_ID: '999', WEBAPP_URL: 'https://shop.example.com',
});
const { app, botApi } = require('../server');
const core = require('../core');

const USER = { id: 4242, first_name: 'Alice', username: 'alice', language_code: 'fr' };
const USER2 = { id: 5151, first_name: 'Bob', language_code: 'en' };
const OWNER = { id: 999, first_name: 'Patron', username: 'patron' };
const init = (u) => core.signInitData(u, process.env.BOT_TOKEN);

let base, adminToken = '';
async function call(method, p, body, u = USER, headers = {}) {
  const h = { 'x-init-data': u ? init(u) : '', ...headers };
  if (adminToken) h['x-admin-token'] = adminToken;
  let payload;
  if (Buffer.isBuffer(body)) { h['content-type'] = 'application/octet-stream'; payload = body; }
  else if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  const r = await fetch(base + '/api/' + p, { method, headers: h, body: payload });
  return { status: r.status, ...(await r.json()) };
}
const get = (p, u) => call('GET', p, undefined, u);
const post = (p, b, u, h) => call('POST', p, b, u, h);
const lastTo = (chat) => [...botApi.outbox].reverse().find((m) => String(m.payload.chat_id) === String(chat));
let upd = 1;
const update = (x) => botApi.bot.handleUpdate({ update_id: upd++, ...x });
const msg = (from, extra) => ({ message: { message_id: upd + 100, date: Math.floor(Date.now() / 1000), chat: { id: from.id, type: 'private' }, from: { ...from, is_bot: false }, ...extra } });

const steps = [];
const step = (name, fn) => steps.push([name, fn]);

step('initData invalide refusé', async () => {
  const r = await call('GET', 'me', undefined, null, { 'x-init-data': 'user=%7B%22id%22%3A1%7D&hash=' + 'a'.repeat(64) });
  assert.equal(r.status, 401);
});

step('catalogue public', async () => {
  const m = await get('menu');
  assert.equal(m.shop.name, 'Maison Brasa');
  assert.equal(m.products.length, 6);
  assert.deepEqual(m.categories.map((c) => c.name), ['Burgers', 'Accompagnements', 'Desserts', 'Boissons']);
  assert.ok(!('chance' in m.shop.wheel.rewards[0]), 'les chances de la roue ne sont pas publiques');
  assert.equal(m.products.find((p) => p.id === 'cookie').available, false);
});

step('commande refusée tant que le captcha n’est pas passé', async () => {
  const r = await post('order', { items: [{ pid: 'fries', opt: 0, qty: 1 }] });
  assert.equal(r.status, 403); assert.equal(r.error, 'captcha_required');
});

step('captcha : mauvaise position puis bonne position', async () => {
  let c = await post('captcha/new', {});
  const bad = await post('captcha', { x: core.captchaTarget(c.seed).x + 0.1, moves: 20 });
  assert.equal(bad.ok, false);
  c = await post('captcha/new', {});
  await new Promise((r) => setTimeout(r, 450));
  const good = await post('captcha', { x: core.captchaTarget(c.seed).x + 0.02, moves: 18 });
  assert.equal(good.ok, true);
  assert.equal((await get('me')).me.verified, true);
});

step('gérant : mauvais mot de passe puis connexion, boutique forcée ouverte', async () => {
  // Un client lambda : mot de passe exigé
  assert.equal((await post('admin/login', { password: 'nope' }, USER)).status, 403);
  assert.equal((await get('admin/state', OWNER)).status, 403);
  // Le gérant (OWNER_CHAT_ID) est reconnu par son ID Telegram : connexion sans mot de passe
  assert.equal((await get('me', OWNER)).me.isAdmin, true);
  const l = await post('admin/login', {}, OWNER);
  assert.ok(l.token); adminToken = l.token;
  // Le jeton est lié à l'ID Telegram : un autre utilisateur ne peut pas s'en servir.
  assert.equal((await get('admin/state', USER)).status, 403);
  const r = await post('admin/config', { shop: { hours: { mode: 'open', h24: false, open: '11:00', close: '23:00' }, sav: '@maison_sav' } }, OWNER);
  assert.equal(r.ok, true); assert.equal(r.menu.shop.sav, 'maison_sav');
  adminToken = '';
});

step('minimum de zone non atteint', async () => {
  const r = await post('order', { items: [{ pid: 'lemonade', opt: 0, qty: 1 }], mode: 'delivery', zoneId: 'centre', phone: '0612345678', address: '12 rue des Lilas' });
  assert.equal(r.error, 'min_not_reached');
});

step('produit indisponible refusé', async () => {
  const r = await post('order', { items: [{ pid: 'cookie', opt: 0, qty: 5 }], mode: 'delivery', zoneId: 'centre', phone: '0612345678', address: '12 rue des Lilas' });
  assert.equal(r.error, 'unavailable');
});

let order;
step('commande : prix recalculés côté serveur + remise de bienvenue', async () => {
  const r = await post('order', {
    items: [{ pid: 'classic', opt: 2, qty: 1, price: 0.01 }, { pid: 'fries', opt: 1, qty: 1 }],
    mode: 'delivery', zoneId: 'centre', slot: '20h – 21h', address: '12 rue des Lilas', phone: '06 12 34 56 78', note: 'Code 1234', payment: 'card',
    total: 1, // ignoré
  });
  assert.equal(r.ok, true, JSON.stringify(r));
  order = r.order;
  assert.equal(order.subtotal, 1850); // 14 + 4,50
  assert.equal(order.fee, 250);
  assert.equal(order.welcome, 185); // 10 %
  assert.equal(order.total, 1850 - 185 + 250);
  assert.equal(order.number, 1001);
  const notif = lastTo(999);
  assert.match(notif.payload.text, /Commande #1001/);
  assert.match(notif.payload.text, /Total 19,15 €/);
  const buttons = notif.payload.reply_markup.inline_keyboard.flat().map((b) => b.callback_data);
  assert.deepEqual(buttons, [`st:${order.id}:accepted`, `st:${order.id}:cancelled`]);
  assert.match(lastTo(4242).payload.text, /#1001 reçue/);
});

step('statuts via boutons inline du bot → client notifié', async () => {
  const cb = (from, data) => update({ callback_query: { id: String(upd), from: { ...from, is_bot: false }, chat_instance: '1', data, message: { message_id: 1, date: 0, chat: { id: from.id, type: 'private' } } } });
  await cb(USER, `st:${order.id}:accepted`); // un client ne peut pas changer le statut
  assert.equal((await get('orders')).orders[0].status, 'new');
  for (const [s, re] of [['accepted', /prise en charge/], ['enroute', /en route/], ['delivered', /livrée/]]) {
    await cb(OWNER, `st:${order.id}:${s}`);
    assert.match(lastTo(4242).payload.text, re);
  }
  const o = (await get('orders')).orders[0];
  assert.equal(o.status, 'delivered');
  assert.deepEqual(o.history.map((h) => h.status), ['new', 'accepted', 'enroute', 'delivered']);
  assert.ok(botApi.outbox.some((m) => m.method === 'editMessageText'));
});

step('avis : uniquement produits achetés, un seul par commande', async () => {
  assert.equal((await post('review', { orderId: order.id, pid: 'smoky', stars: 5 })).error, 'not_purchased');
  const ok = await post('review', { orderId: order.id, pid: 'classic', stars: 4, text: 'Très bon '.repeat(60) });
  assert.equal(ok.ok, true);
  assert.equal((await post('review', { orderId: order.id, pid: 'classic', stars: 5 })).status, 409);
  const m = await get('menu');
  const p = m.products.find((x) => x.id === 'classic');
  assert.equal(p.reviewsCount, 1); assert.equal(p.rating, 4); assert.equal(m.shop.rating, 4);
  assert.ok(p.reviews[0].text.length <= 400);
  assert.equal((await get('orders')).reviewed[0], order.id + ':classic');
  assert.match(lastTo(999).payload.text, /Nouvel avis/);
});

step('roue : gérant règle les récompenses + chances, 1 tour par jour', async () => {
  adminToken = (await post('admin/login', { password: 'secret-pass' }, OWNER)).token;
  const r = await post('admin/config', { shop: { wheel: { enabled: true, rewards: [
    { id: 'big', label: '3 € offerts', type: 'credit', value: 3, chance: 100, color: '#22C55E' },
    { id: 'lose', label: 'Perdu', type: 'none', value: 0, chance: 0, color: '#333333' },
  ] } } }, OWNER);
  assert.equal(r.state.shop.wheel.rewards[0].chance, 100);
  adminToken = '';
  // Bob passe le captcha puis tourne la roue
  const c = await post('captcha/new', {}, USER2); await new Promise((res) => setTimeout(res, 450));
  assert.equal((await post('captcha', { x: core.captchaTarget(c.seed).x, moves: 10 }, USER2)).ok, true);
  const s = await post('wheel/spin', {}, USER2);
  assert.equal(s.ok, true); assert.equal(s.index, 0); assert.equal(s.me.credit, 3); assert.equal(s.me.wheel.canSpin, false);
  assert.equal((await post('wheel/spin', {}, USER2)).status, 429);
  // Le crédit est utilisé à la commande suivante (en plus de la remise de bienvenue)
  const o = await post('order', { items: [{ pid: 'smoky', opt: 0, qty: 2 }], mode: 'postal', address: '3 place du Marché', postcode: '69001', city: 'Lyon', phone: '+33611223344' }, USER2);
  assert.equal(o.ok, true, JSON.stringify(o));
  assert.equal(o.order.subtotal, 2380); assert.equal(o.order.fee, 690); assert.equal(o.order.welcome, 238); assert.equal(o.order.creditUsed, 300);
  assert.equal(o.order.total, 2380 - 238 + 690 - 300);
  assert.equal(o.me.credit, 0);
  assert.match(lastTo(5151).payload.text, /Order #1002 received/); // client anglophone
});

step('roue : récompense % appliquée puis consommée', async () => {
  adminToken = (await post('admin/login', { password: 'secret-pass' }, OWNER)).token;
  await post('admin/config', { shop: { wheel: { enabled: true, rewards: [
    { id: 'p20', label: '-20 %', type: 'percent', value: 20, chance: 50, color: '#7C5CFF' },
    { id: 'p20b', label: '-20 % bis', type: 'percent', value: 20, chance: 50, color: '#EC4899' },
  ] } } }, OWNER);
  adminToken = '';
  const s = await post('wheel/spin', {}, USER);
  assert.equal(s.me.reward.type, 'percent');
  const o = await post('order', { items: [{ pid: 'smoky', opt: 0, qty: 2 }], mode: 'delivery', zoneId: 'peri', address: '8 av. Foch', phone: '0600000000' });
  assert.equal(o.order.rewardDisc, 476); assert.equal(o.order.welcome, 0); assert.equal(o.order.fee, 400);
  assert.equal(o.me.reward, null);
});

step('roue : « livraison offerte » conservée si la livraison est déjà gratuite', async () => {
  const { usersDb } = require('../store');
  usersDb.data['4242'].reward = { id: 'fs', label: 'Livraison offerte', type: 'freeship', value: 0, exp: Date.now() + 864e5 };
  const o = await post('order', { items: [{ pid: 'smoky', opt: 0, qty: 3 }], mode: 'delivery', zoneId: 'centre', address: '8 av. Foch', phone: '0600000000' });
  assert.equal(o.order.fee, 0); // 35,70 € ≥ 30 € : déjà offerte
  assert.equal(o.me.reward.type, 'freeship', 'récompense non consommée');
  const o2 = await post('order', { items: [{ pid: 'smoky', opt: 0, qty: 2 }], mode: 'delivery', zoneId: 'peri', address: '8 av. Foch', phone: '0600000000' });
  assert.equal(o2.order.fee, 0); assert.equal(o2.me.reward, null, 'consommée quand elle sert');
});

step('upload : types vérifiés par signature', async () => {
  adminToken = (await post('admin/login', { password: 'secret-pass' }, OWNER)).token;
  const mp3 = Buffer.concat([Buffer.from('ID3'), Buffer.alloc(200, 1)]);
  const up = await post('admin/upload?kind=audio', mp3, OWNER, { 'x-filename': encodeURIComponent('Ambiance.mp3') });
  assert.equal(up.ok, true); assert.match(up.url, /^\/uploads\/[a-f0-9]+\.mp3$/); assert.equal(up.name, 'Ambiance');
  const fake = await post('admin/upload?kind=image', Buffer.from('<?php echo 1; ?>  hello world'), OWNER);
  assert.equal(fake.status, 415);
  const served = await fetch(base + up.url); assert.equal(served.status, 200);
  const cfg = await post('admin/config', { shop: { music: { enabled: true, shuffle: false, volume: 0.5, botWelcome: true, tracks: [{ id: 'deadbeef', name: 'Ambiance', url: up.url }, { id: 'cafebabe', name: 'Hack', url: '/etc/passwd' }] } } }, OWNER);
  assert.equal(cfg.state.shop.music.tracks.length, 1, 'les chemins hors /uploads sont rejetés');
  adminToken = '';
});

step('musique : le gérant envoie un MP3 au bot → ajouté + joué au /start', async () => {
  botApi.testFiles.F1 = Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x64]), Buffer.alloc(500, 7)]);
  await update(msg(OWNER, { audio: { file_id: 'F1', file_unique_id: 'u1', duration: 120, title: 'Lo-fi du soir', mime_type: 'audio/mpeg', file_size: 504 } }));
  assert.match(lastTo(999).payload.text, /Lo-fi du soir.*ajouté/);
  const m = await get('menu');
  assert.equal(m.shop.music.enabled, true);
  assert.deepEqual(m.shop.music.tracks.map((t) => t.name), ['Ambiance', 'Lo-fi du soir']);
  // un client ne peut pas ajouter de musique
  botApi.testFiles.F2 = botApi.testFiles.F1;
  await update(msg(USER, { audio: { file_id: 'F2', file_unique_id: 'u2', duration: 1, title: 'Spam' } }));
  assert.equal((await get('menu')).shop.music.tracks.length, 2);
  // /start : bouton WebApp + audio d'accueil
  const before = botApi.outbox.length;
  await update(msg(USER2, { text: '/start p_smoky', entities: [{ type: 'bot_command', offset: 0, length: 6 }] }));
  const sent = botApi.outbox.slice(before);
  const welcome = sent.find((x) => x.method === 'sendMessage');
  assert.equal(welcome.payload.reply_markup.inline_keyboard[0][0].web_app.url, 'https://shop.example.com/?p=smoky');
  assert.ok(sent.some((x) => x.method === 'setChatMenuButton'));
  assert.ok(sent.some((x) => x.method === 'sendAudio' && String(x.payload.chat_id) === '5151'), 'audio envoyé au /start');
});

step('contact : relai au gérant puis réponse renvoyée au client', async () => {
  assert.equal((await post('contact', { text: 'Vous livrez à Villeurbanne ?' })).ok, true);
  const fw = lastTo(999);
  assert.match(fw.payload.text, /#u4242/);
  await update(msg(OWNER, { text: 'Oui, zone Périphérie 🙂', reply_to_message: { message_id: 5, date: 0, chat: { id: 999, type: 'private' }, text: fw.payload.text.replace(/<[^>]+>/g, '') } }));
  assert.match(lastTo(4242).payload.text, /Oui, zone Périphérie/);
});

step('bot /admin : tableau de bord, ouvrir/fermer, stock, commandes', async () => {
  const cb = (from, data) => update({ callback_query: { id: String(upd), from: { ...from, is_bot: false }, chat_instance: '1', data, message: { message_id: 77, date: 0, chat: { id: from.id, type: 'private' }, text: 'x' } } });
  // Client sans mot de passe : refusé
  await update(msg(USER, { text: '/admin', entities: [{ type: 'bot_command', offset: 0, length: 6 }] }));
  assert.match(lastTo(4242).payload.text, /Réservé au gérant/);
  // Gérant : tableau de bord + bouton mini-app
  await update(msg(OWNER, { text: '/admin', entities: [{ type: 'bot_command', offset: 0, length: 6 }] }));
  const dash = lastTo(999);
  assert.match(dash.payload.text, /Espace gérant — Maison Brasa/);
  assert.match(dash.payload.text, /Aujourd'hui : <b>\d+<\/b> commande/);
  const kb = dash.payload.reply_markup.inline_keyboard.flat();
  assert.equal(kb[0].web_app.url, 'https://shop.example.com/?admin=1');
  // Cycle ouverture : open → closed
  await cb(OWNER, 'ad:hours');
  assert.equal((await get('menu')).shop.status.open, false);
  await cb(OWNER, 'ad:hours'); await cb(OWNER, 'ad:hours'); // closed → auto → open
  assert.equal((await get('menu')).shop.status.open, true);
  // Stock : mettre le cookie en vente
  await cb(OWNER, 'ad:p:cookie');
  assert.equal((await get('menu')).products.find((p) => p.id === 'cookie').available, true);
  await cb(OWNER, 'ad:p:cookie');
  // Un client ne peut pas utiliser les boutons
  await cb(USER, 'ad:p:cookie');
  assert.equal((await get('menu')).products.find((p) => p.id === 'cookie').available, false);
  // Nouveau gérant via mot de passe
  await update(msg(USER2, { text: '/admin mauvais', entities: [{ type: 'bot_command', offset: 0, length: 6 }] }));
  assert.match(lastTo(5151).payload.text, /incorrect/);
  await update(msg(USER2, { text: '/admin secret-pass', entities: [{ type: 'bot_command', offset: 0, length: 6 }] }));
  assert.ok(botApi.outbox.some((m) => m.method === 'deleteMessage' && String(m.payload.chat_id) === '5151'), 'mot de passe effacé du chat');
  assert.equal((await get('me', USER2)).me.isAdmin, true);
  await cb(OWNER, 'ad:rm:5151');
  assert.equal((await get('me', USER2)).me.isAdmin, false);
});

step('mini-app gérant : liste des commandes + changement de statut', async () => {
  adminToken = (await post('admin/login', {}, OWNER)).token;
  const r = await get('admin/orders?filter=all', OWNER);
  assert.ok(r.orders.length >= 4); assert.ok('todayRevenue' in r.stats);
  const active = (await get('admin/orders', OWNER)).orders;
  assert.ok(active.every((o) => !['delivered', 'cancelled'].includes(o.status)));
  const s = await post('admin/order/status', { id: active[0].id, status: 'accepted' }, OWNER);
  assert.equal(s.order.status, 'accepted');
  assert.equal((await post('admin/order/status', { id: active[0].id, status: 'new' }, OWNER)).error, 'backwards');
  adminToken = '';
  assert.equal((await get('admin/orders', USER)).status, 403);
});

step('annulation : le crédit utilisé est rendu', async () => {
  const o = (await get('orders', USER2)).orders[0];
  await botApi.applyStatus(o.id, 'cancelled', 999);
  assert.equal((await get('me', USER2)).me.credit, 3);
  assert.equal((await botApi.applyStatus(o.id, 'delivered', 999)).error, 'final');
});

step('fichiers JSON écrits sur disque', async () => {
  await new Promise((r) => setTimeout(r, 100));
  const orders = JSON.parse(fs.readFileSync(path.join(DATA, 'orders.json')));
  const users = JSON.parse(fs.readFileSync(path.join(DATA, 'users.json')));
  assert.equal(orders.length, 5); assert.ok(users['4242'] && users['5151']);
});

(async () => {
  const srv = app.listen(0);
  await new Promise((r) => srv.once('listening', r));
  base = 'http://127.0.0.1:' + srv.address().port;
  let fail = 0;
  for (const [name, fn] of steps) {
    try { await fn(); console.log('  ✔', name); } catch (e) { fail++; console.log('  ✘', name, '\n   ', e.message); }
  }
  srv.close();
  console.log(fail ? `\n${fail} échec(s)` : `\nTous les tests passent (${steps.length}).`);
  process.exit(fail ? 1 : 0);
})();
