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

step('téléphone facultatif (mais vérifié s\'il est saisi)', async () => {
  const { shopDb, usersDb } = require('../store');
  const db = { ...shopDb.data }, u = usersDb.data['4242'];
  const base = { items: [{ pid: 'smoky', opt: 0, qty: 3 }], mode: 'delivery', zoneId: 'centre', address: '12 rue des Lilas' };
  const none = core.computeOrder(db, u, base);
  assert.notEqual(none.error, 'bad_phone', 'commande possible sans téléphone');
  assert.equal(core.computeOrder(db, u, { ...base, phone: 'abc' }).error, 'bad_phone');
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
  assert.equal(order.payment, 'cash', 'carte refusée : espèces uniquement');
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
  // /start : d'abord le choix de la langue, rien d'autre
  const lg = (from, data) => update({ callback_query: { id: String(upd), from: { ...from, is_bot: false }, chat_instance: '1', data, message: { message_id: 9, date: 0, chat: { id: from.id, type: 'private' }, text: 'x' } } });
  const start = (from, txt = '/start') => update(msg(from, { text: txt, entities: [{ type: 'bot_command', offset: 0, length: 6 }] }));
  let before = botApi.outbox.length;
  await start(USER2, '/start p_smoky');
  let sent = botApi.outbox.slice(before);
  assert.equal(sent.filter((x) => String(x.payload.chat_id) === '5151').length, 1, 'seulement le choix de langue');
  const pick = sent[0].payload.reply_markup.inline_keyboard[0];
  assert.deepEqual(pick.map((b) => b.callback_data), ['lg:fr:p_smoky', 'lg:en:p_smoky']);
  // choix « English » → bienvenue en anglais + bouton boutique (produit conservé) + contact + audio
  before = botApi.outbox.length;
  await lg(USER2, 'lg:en:p_smoky');
  sent = botApi.outbox.slice(before);
  const welcome = sent.find((x) => x.method === 'sendAnimation');
  assert.ok(welcome && welcome.payload.animation, 'GIF de bienvenue envoyé');
  welcome.payload.text = welcome.payload.caption;
  assert.ok(sent.some((x) => x.method === 'deleteMessage'), 'le sélecteur est retiré');
  assert.equal(welcome.payload.reply_markup.inline_keyboard[0][0].web_app.url, 'https://shop.example.com/?p=smoky');
  assert.equal(welcome.payload.reply_markup.inline_keyboard[0][0].text, '🛍 Open the shop');
  assert.equal(welcome.payload.reply_markup.inline_keyboard.length, 1, 'un seul bouton : la boutique');
  assert.match(welcome.payload.text, /<b>.+<\/b>[\s\S]*Welcome[\s\S]*(Open|Closed)/);
  assert.ok(sent.some((x) => x.method === 'setChatMenuButton'));
  assert.ok(sent.some((x) => x.method === 'sendAudio' && String(x.payload.chat_id) === '5151'), 'audio envoyé après le choix');
  assert.equal((await get('me', USER2)).me.lang, 'en', 'langue mémorisée pour la mini-app');
  // choix « Français » → bienvenue en français
  await start(USER2); await lg(USER2, 'lg:fr:');
  const lastMsg = () => { const m = [...botApi.outbox].reverse().find((x) => /^send(Message|Animation)$/.test(x.method) && String(x.payload.chat_id) === '5151'); return m.payload.caption || m.payload.text; };
  assert.match(lastMsg(), /Salut Bob 👋 Bienvenue/);
  if (process.env.SHOW_WELCOME) console.log(lastMsg());
  // messages personnalisés FR / EN depuis les réglages
  adminToken = (await post('admin/login', { password: 'secret-pass' }, OWNER)).token;
  await post('admin/config', { shop: { startMsg: 'Yo {prenom} <3 bienvenue chez {boutique}', startMsgEn: 'Hi {prenom}, welcome to {boutique}' } }, OWNER);
  await start(USER2); await lg(USER2, 'lg:fr:');
  assert.match(lastMsg(), /Yo Bob &lt;3 bienvenue chez /);
  await start(USER2); await lg(USER2, 'lg:en:');
  assert.match(lastMsg(), /Hi Bob, welcome to /);
  // ancien contact @staff corrigé automatiquement
  const store = require('../store'); store.shopDb.data.shop.startMsg = 'Support : @staff'; store.migrate();
  assert.equal(store.shopDb.data.shop.startMsg, 'Support : @storkindustrysupport');
  await post('admin/config', { shop: { startMsg: '', startMsgEn: '' } }, OWNER);
  adminToken = '';
});

step('contact : relai au gérant puis réponse renvoyée au client', async () => {
  assert.equal((await post('contact', { text: 'Vous livrez à Villeurbanne ?' })).ok, true);
  const fw = lastTo(999);
  assert.match(fw.payload.text, /#u4242/);
  await update(msg(OWNER, { text: 'Oui, zone Périphérie 🙂', reply_to_message: { message_id: 5, date: 0, chat: { id: 999, type: 'private' }, text: fw.payload.text.replace(/<[^>]+>/g, '') } }));
  const note = lastTo(4242);
  assert.match(note.payload.text, /Oui, zone Périphérie/);
  assert.equal(note.payload.reply_markup.inline_keyboard[0][0].web_app.url, 'https://shop.example.com/?tab=contact');
  assert.match(lastTo(999).payload.text, /Réponse envoyée/);
  // La réponse est visible dans la mini-app (onglet Contact)
  assert.equal((await get('me')).me.chatUnread, 1);
  const peek = await get('chat?peek=1');
  assert.equal(peek.unread, 1);
  assert.deepEqual(peek.messages.map((m) => [m.from, m.text]), [['user', 'Vous livrez à Villeurbanne ?'], ['shop', 'Oui, zone Périphérie 🙂']]);
  assert.equal((await get('chat')).unread, 1);
  assert.equal((await get('chat')).unread, 0, 'marqué comme lu');
  assert.equal((await get('me')).me.chatUnread, 0);
  // Le client répond directement dans Telegram à la réponse de la boutique → transmis au gérant + visible dans la mini-app
  const shopMsg = { message_id: 7, date: 0, chat: { id: 4242, type: 'private' }, from: { id: 1, is_bot: true, first_name: 'TestBot' }, text: note.payload.text.replace(/<[^>]+>/g, '') };
  await update(msg(USER, { text: 'Super, merci !', reply_to_message: shopMsg }));
  assert.match(lastTo(999).payload.text, /Message client[\s\S]*#u4242[\s\S]*Super, merci/);
  assert.match(lastTo(4242).payload.text, /Message transmis à la boutique/);
  assert.deepEqual((await get('chat?peek=1')).messages.map((m) => m.text).slice(-1), ['Super, merci !']);
  // Un gérant avec une saisie de relance en cours qui répond à la boutique : pas capturé par la saisie
  await update({ callback_query: { id: 'q', from: { ...OWNER, is_bot: false }, chat_instance: '1', data: 'rl:chan:x', message: { message_id: 70, date: 0, chat: { id: 999, type: 'private' }, text: 'x' } } });
  assert.match(lastTo(999).payload.text, /nom du canal|@nom/i, 'saisie du canal demandée');
  const ownerShopMsg = { ...shopMsg, chat: { id: 999, type: 'private' } };
  await update(msg(OWNER, { text: 'test côté gérant', reply_to_message: ownerShopMsg }));
  assert.doesNotMatch(lastTo(999).payload.text, /nom de canal valide/);
  await update(msg(OWNER, { text: '/annuler', entities: [{ type: 'bot_command', offset: 0, length: 8 }] }));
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

step('relances canal : créer, modifier, publier, programmer', async () => {
  const { shopDb } = require('../store');
  const cb = (from, data) => update({ callback_query: { id: String(upd), from: { ...from, is_bot: false }, chat_instance: '1', data, message: { message_id: 77, date: 0, chat: { id: from.id, type: 'private' }, text: 'x' } } });
  const say = (from, extra) => update(msg(from, extra));
  const R = () => shopDb.data.relances;
  // Le tableau de bord /admin propose les relances
  await say(OWNER, { text: '/admin', entities: [{ type: 'bot_command', offset: 0, length: 6 }] });
  assert.ok(lastTo(999).payload.reply_markup.inline_keyboard.flat().some((b) => b.callback_data === 'rl:list:'));
  // Canal
  await cb(OWNER, 'rl:chan:');
  await say(OWNER, { text: '@storkindustry' });
  assert.equal(R().channel, '@storkindustry');
  // Nouvelle relance avec mise en forme (gras conservé)
  await cb(OWNER, 'rl:new:');
  await say(OWNER, { text: '🔥 Ce soir -10 % sur les burgers !', entities: [{ type: 'bold', offset: 3, length: 14 }] });
  assert.equal(R().messages.length, 1);
  const m = R().messages[0];
  assert.equal(m.entities[0].type, 'bold'); assert.equal(m.button.enabled, true);
  // Un client ne peut ni lister ni publier
  await cb(USER, `rl:send:${m.id}`);
  assert.ok(!botApi.outbox.some((x) => x.payload.chat_id === '@storkindustry'));
  // Publier : message sur le canal + bouton vers la boutique
  await cb(OWNER, `rl:send:${m.id}`);
  let post = [...botApi.outbox].reverse().find((x) => x.payload.chat_id === '@storkindustry');
  assert.equal(post.method, 'sendMessage');
  assert.equal(post.payload.text, '🔥 Ce soir -10 % sur les burgers !');
  assert.match(post.payload.reply_markup.inline_keyboard[0][0].url, /^https:\/\/t\.me\/test_bot\?startapp=relance$/);
  // Modifier : nom, texte du bouton, contenu → photo + légende
  await cb(OWNER, `rl:name:${m.id}`); await say(OWNER, { text: 'Promo du soir' });
  await cb(OWNER, `rl:blabel:${m.id}`); await say(OWNER, { text: '🍔 Je commande' });
  await cb(OWNER, `rl:text:${m.id}`);
  await say(OWNER, { photo: [{ file_id: 'small', file_unique_id: 'a', width: 90, height: 90 }, { file_id: 'BIG', file_unique_id: 'b', width: 900, height: 900 }], caption: 'Nouveau visuel 😋' });
  assert.equal(m.name, 'Promo du soir'); assert.equal(m.media.file_id, 'BIG'); assert.equal(m.text, 'Nouveau visuel 😋');
  // Aperçu dans le chat du gérant
  await cb(OWNER, `rl:prev:${m.id}`);
  const prev = lastTo(999); assert.equal(prev.method, 'sendPhoto'); assert.equal(prev.payload.reply_markup.inline_keyboard[0][0].text, '🍔 Je commande');
  // Remplacer l'ancien post : l'ancien est supprimé avant la nouvelle publication
  await cb(OWNER, `rl:repl:${m.id}`);
  const before = botApi.outbox.length;
  await cb(OWNER, `rl:send:${m.id}`);
  const after = botApi.outbox.slice(before);
  assert.ok(after.some((x) => x.method === 'deleteMessage'));
  assert.ok(after.some((x) => x.method === 'sendPhoto' && x.payload.chat_id === '@storkindustry'));
  // Programmation : publiée à l'heure, une seule fois par créneau
  await cb(OWNER, `rl:times:${m.id}`); await say(OWNER, { text: '12h00, 18:30' });
  assert.deepEqual(m.times, ['12:00', '18:30']);
  const at = (h, mi) => { const d = new Date(); for (let k = 0; k < 1440; k++) { const x = new Date(d.getTime() + k * 6e4); const p = core.localParts(x); if (p.minutes === h * 60 + mi) return x; } };
  const t1830 = at(18, 30);
  assert.equal((await botApi.relanceTick(t1830)).length, 1);
  assert.equal((await botApi.relanceTick(t1830)).length, 0, 'pas de doublon');
  assert.equal((await botApi.relanceTick(at(18, 31))).length, 0);
  // Pause → plus de publication auto
  await cb(OWNER, `rl:act:${m.id}`); m.lastRun = '';
  assert.equal((await botApi.relanceTick(t1830)).length, 0);
  // /annuler, puis suppression avec confirmation
  await cb(OWNER, `rl:name:${m.id}`); await say(OWNER, { text: '/annuler', entities: [{ type: 'bot_command', offset: 0, length: 8 }] });
  assert.equal(m.name, 'Promo du soir');
  await cb(OWNER, `rl:del:${m.id}`); assert.equal(R().messages.length, 1);
  await cb(OWNER, `rl:delok:${m.id}`); assert.equal(R().messages.length, 0);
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

step('sauvegarde /backup puis restauration en envoyant le fichier au bot', async () => {
  const cmd = (from, c) => update(msg(from, { text: '/' + c, entities: [{ type: 'bot_command', offset: 0, length: c.length + 1 }] }));
  const { shopDb } = require('../store');
  const before = shopDb.data.shop.name;
  await cmd(OWNER, 'backup');
  const doc = [...botApi.outbox].reverse().find((m) => m.method === 'sendDocument');
  assert.ok(doc, 'document envoyé');
  assert.match(doc.payload.caption, /Sauvegarde : 5 commande/);
  const input = doc.payload.document;
  assert.ok(Buffer.isBuffer(input.fileData)); assert.match(input.filename, /^sauvegarde-boutique-.*\.gz$/);
  botApi.testFiles.BK1 = input.fileData;
  // Un client ne peut pas restaurer
  await update(msg(USER, { document: { file_id: 'BK1', file_unique_id: 'u', file_name: 'sauvegarde-boutique.gz', file_size: 100 } }));
  // On modifie la boutique, puis on restaure
  shopDb.data.shop.name = 'Nom modifié';
  await update(msg(OWNER, { document: { file_id: 'BK1', file_unique_id: 'u', file_name: 'sauvegarde-boutique.gz', file_size: 100 } }));
  assert.match(lastTo(999).payload.text, /Restaurer cette sauvegarde/);
  await update({ callback_query: { id: 'bk', from: { ...OWNER, is_bot: false }, chat_instance: '1', data: 'bk:ok', message: { message_id: 80, date: 0, chat: { id: 999, type: 'private' }, text: 'x' } } });
  const done = [...botApi.outbox].reverse().find((m) => m.method === 'editMessageText');
  assert.match(done.payload.text, /Sauvegarde restaurée : 5 commande/);
  assert.equal(shopDb.data.shop.name, before);
  assert.equal((await get('menu')).shop.name, before);
});

step('mini-app gérant : supprimer une commande terminée (retirée du CA)', async () => {
  adminToken = (await post('admin/login', {}, OWNER)).token;
  const all = (await get('admin/orders?filter=all', OWNER)).orders;
  const active = all.find((o) => !['delivered', 'cancelled'].includes(o.status));
  assert.equal((await post('admin/order/delete', { id: active.id }, OWNER)).error, 'order_active');
  const done = all.find((o) => o.status === 'delivered');
  const before = botApi.stats();
  const r = await post('admin/order/delete', { id: done.id }, OWNER);
  assert.equal(r.ok, true); assert.equal(r.number, done.number);
  assert.equal(r.stats.orders, before.orders - 1);
  assert.equal(r.stats.revenue, before.revenue - done.total);
  assert.ok(!(await get('admin/orders?filter=all', OWNER)).orders.some((o) => o.id === done.id));
  const { shopDb } = require('../store');
  assert.ok(shopDb.data.lastOrderNumber >= Math.max(...all.map((o) => o.number)), 'numéros jamais réutilisés');
  adminToken = '';
  assert.equal((await post('admin/order/delete', { id: active.id }, USER)).status, 403);
});

step('fichiers JSON écrits sur disque', async () => {
  await new Promise((r) => setTimeout(r, 100));
  const orders = JSON.parse(fs.readFileSync(path.join(DATA, 'orders.json')));
  const users = JSON.parse(fs.readFileSync(path.join(DATA, 'users.json')));
  assert.equal(orders.length, 4); assert.ok(users['4242'] && users['5151']);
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
