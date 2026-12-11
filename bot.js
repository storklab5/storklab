'use strict';
// Bot Telegram (grammy) : /start → WebApp, notifs gérant, statuts client, relai contact,
// et ajout de musique d'ambiance en envoyant simplement un MP3 au bot.
const fs = require('fs');
const zlib = require('zlib');
const path = require('path');
const { Bot, InlineKeyboard, InputFile } = require('grammy');
const { shopDb, ordersDb, usersDb, UPLOAD_DIR, uid, migrate, makeBackupForTelegram } = require('./store');
const { sniff } = require('./uploads');
const { openStatus, localParts, TZ } = require('./core');

const esc = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const eur = (c) => (c / 100).toFixed(2).replace('.', ',') + ' €';

/* Message du /start : en-tête (nom + slogan), texte (perso ou par défaut), état d'ouverture */
const WELCOME = {
  fr: { hi: "Salut {p} 👋 Bienvenue !", pts: ["🛍 Toute la carte, en photos, dans la mini-app", "🛵 Commande en 2 minutes, suivi en direct ici", "🎡 Roue du jour : un cadeau à gagner chaque jour", "💬 Une question ? Écris-nous depuis l'onglet Contact"], open: "🟢 Ouvert maintenant{u}", until: " — jusqu'à {h}", closed: "🔴 Fermé pour le moment{u} — tu peux quand même parcourir la carte", reopen: " · réouverture à {h}", cta: "👇 Touche le bouton pour commander", contact: "💬 Nous contacter" },
  en: { hi: "Hey {p} 👋 Welcome!", pts: ["🛍 The whole menu, with photos, in the mini-app", "🛵 Order in 2 minutes, live tracking right here", "🎡 Daily wheel: a gift to win every day", "💬 A question? Message us from the Contact tab"], open: "🟢 Open now{u}", until: " — until {h}", closed: "🔴 Closed right now{u} — you can still browse the menu", reopen: " · reopens at {h}", cta: "👇 Tap the button to order", contact: "💬 Contact us" },
  es: { hi: "Hola {p} 👋 ¡Bienvenido!", pts: ["🛍 Toda la carta, con fotos, en la mini-app", "🛵 Pide en 2 minutos, seguimiento en directo aquí", "🎡 Ruleta del día: un regalo cada día", "💬 ¿Una pregunta? Escríbenos desde la pestaña Contacto"], open: "🟢 Abierto ahora{u}", until: " — hasta las {h}", closed: "🔴 Cerrado por ahora{u} — puedes ver la carta igualmente", reopen: " · reabre a las {h}", cta: "👇 Toca el botón para pedir", contact: "💬 Contactar" },
  de: { hi: "Hallo {p} 👋 Willkommen!", pts: ["🛍 Die ganze Karte mit Fotos in der Mini-App", "🛵 In 2 Minuten bestellen, Live-Verfolgung hier", "🎡 Glücksrad: jeden Tag ein Geschenk", "💬 Eine Frage? Schreib uns im Tab Kontakt"], open: "🟢 Jetzt geöffnet{u}", until: " — bis {h}", closed: "🔴 Gerade geschlossen{u} — du kannst trotzdem stöbern", reopen: " · öffnet um {h}", cta: "👇 Tippe auf den Button, um zu bestellen", contact: "💬 Kontakt" },
  it: { hi: "Ciao {p} 👋 Benvenuto!", pts: ["🛍 Tutto il menu, con foto, nella mini-app", "🛵 Ordina in 2 minuti, tracciamento in diretta qui", "🎡 Ruota del giorno: un regalo ogni giorno", "💬 Una domanda? Scrivici dalla scheda Contatto"], open: "🟢 Aperto ora{u}", until: " — fino alle {h}", closed: "🔴 Chiuso al momento{u} — puoi comunque sfogliare il menu", reopen: " · riapre alle {h}", cta: "👇 Tocca il pulsante per ordinare", contact: "💬 Contattaci" },
  ar: { hi: "أهلاً {p} 👋 مرحبًا بك!", pts: ["🛍 القائمة كاملة بالصور في التطبيق المصغر", "🛵 اطلب في دقيقتين وتابع طلبك هنا", "🎡 عجلة اليوم: هدية كل يوم", "💬 سؤال؟ راسلنا من تبويب التواصل"], open: "🟢 مفتوح الآن{u}", until: " — حتى {h}", closed: "🔴 مغلق حاليًا{u} — يمكنك تصفح القائمة", reopen: " · يفتح في {h}", cta: "👇 اضغط على الزر للطلب", contact: "💬 تواصل معنا" },
};
const STATUS = ['new', 'accepted', 'enroute', 'delivered', 'cancelled'];
const T = {
  fr: { new: 'Nouvelle', accepted: 'Prise en charge', enroute: 'En route', delivered: 'Livrée', cancelled: 'Annulée',
    st_accepted: '👨‍🍳 Ta commande #{n} est prise en charge !', st_enroute: '🛵 Ta commande #{n} est en route !',
    st_delivered: '✅ Commande #{n} livrée. Bon appétit ! Tu peux la noter dans l\'Historique.', st_cancelled: '❌ Ta commande #{n} a été annulée. Contacte-nous pour toute question.',
    confirm: '🧾 Commande #{n} reçue — total {t}. On te tient au courant ici.', open: '🛍 Ouvrir la boutique', welcome: 'Bienvenue chez <b>{s}</b> 👋\nTouche le bouton ci-dessous pour commander.', reply: '💬 Réponse de la boutique :', open_chat: '💬 Voir la conversation', fwd_ok: '✅ Message transmis à la boutique. La réponse arrivera ici et dans la mini-app.' },
  en: { new: 'New', accepted: 'Accepted', enroute: 'On the way', delivered: 'Delivered', cancelled: 'Cancelled',
    st_accepted: '👨‍🍳 Your order #{n} is being prepared!', st_enroute: '🛵 Your order #{n} is on the way!',
    st_delivered: '✅ Order #{n} delivered. Enjoy! You can rate it in History.', st_cancelled: '❌ Your order #{n} was cancelled. Contact us with any question.',
    confirm: '🧾 Order #{n} received — total {t}. We\'ll keep you posted here.', open: '🛍 Open the shop', welcome: 'Welcome to <b>{s}</b> 👋\nTap the button below to order.', reply: '💬 Reply from the shop:', open_chat: '💬 Open the chat', fwd_ok: '✅ Message sent to the shop. The reply will arrive here and in the mini-app.' },
  es: { new: 'Nuevo', accepted: 'En preparación', enroute: 'En camino', delivered: 'Entregado', cancelled: 'Cancelado',
    st_accepted: '👨‍🍳 ¡Tu pedido #{n} está en preparación!', st_enroute: '🛵 ¡Tu pedido #{n} está en camino!',
    st_delivered: '✅ Pedido #{n} entregado. ¡Buen provecho!', st_cancelled: '❌ Tu pedido #{n} ha sido cancelado.',
    confirm: '🧾 Pedido #{n} recibido — total {t}.', open: '🛍 Abrir la tienda', welcome: 'Bienvenido a <b>{s}</b> 👋\nToca el botón para pedir.', reply: '💬 Respuesta de la tienda:', open_chat: '💬 Ver la conversación', fwd_ok: '✅ Mensaje enviado a la tienda. La respuesta llegará aquí y en la mini-app.' },
  de: { new: 'Neu', accepted: 'In Bearbeitung', enroute: 'Unterwegs', delivered: 'Geliefert', cancelled: 'Storniert',
    st_accepted: '👨‍🍳 Deine Bestellung #{n} wird zubereitet!', st_enroute: '🛵 Deine Bestellung #{n} ist unterwegs!',
    st_delivered: '✅ Bestellung #{n} geliefert. Guten Appetit!', st_cancelled: '❌ Deine Bestellung #{n} wurde storniert.',
    confirm: '🧾 Bestellung #{n} erhalten — Summe {t}.', open: '🛍 Shop öffnen', welcome: 'Willkommen bei <b>{s}</b> 👋\nTippe unten, um zu bestellen.', reply: '💬 Antwort des Shops:', open_chat: '💬 Unterhaltung öffnen', fwd_ok: '✅ Nachricht an den Shop gesendet. Die Antwort kommt hier und in der Mini-App an.' },
  it: { new: 'Nuovo', accepted: 'In preparazione', enroute: 'In consegna', delivered: 'Consegnato', cancelled: 'Annullato',
    st_accepted: '👨‍🍳 Il tuo ordine #{n} è in preparazione!', st_enroute: '🛵 Il tuo ordine #{n} è in consegna!',
    st_delivered: '✅ Ordine #{n} consegnato. Buon appetito!', st_cancelled: '❌ Il tuo ordine #{n} è stato annullato.',
    confirm: '🧾 Ordine #{n} ricevuto — totale {t}.', open: '🛍 Apri il negozio', welcome: 'Benvenuto da <b>{s}</b> 👋\nTocca il pulsante per ordinare.', reply: '💬 Risposta del negozio:', open_chat: '💬 Apri la conversazione', fwd_ok: '✅ Messaggio inviato al negozio. La risposta arriverà qui e nella mini-app.' },
  ar: { new: 'جديد', accepted: 'قيد التحضير', enroute: 'في الطريق', delivered: 'تم التوصيل', cancelled: 'ملغى',
    st_accepted: '👨‍🍳 طلبك #{n} قيد التحضير!', st_enroute: '🛵 طلبك #{n} في الطريق!',
    st_delivered: '✅ تم توصيل الطلب #{n}. بالهناء!', st_cancelled: '❌ تم إلغاء طلبك #{n}.',
    confirm: '🧾 تم استلام الطلب #{n} — المجموع {t}.', open: '🛍 افتح المتجر', welcome: 'مرحبًا بك في <b>{s}</b> 👋\nاضغط على الزر للطلب.', reply: '💬 رد المتجر:', open_chat: '💬 افتح المحادثة', fwd_ok: '✅ تم إرسال رسالتك إلى المتجر. سيصلك الرد هنا وفي التطبيق المصغر.' },
};
const tr = (lang, k, vars = {}) => String((T[lang] || T.fr)[k] ?? T.fr[k] ?? k).replace(/\{(\w+)\}/g, (_, v) => vars[v] ?? '');

function createBot({ token, webappUrl, ownerChatId, adminIds = '', adminPassword = '', dryRun = false }) {
  const outbox = [];
  const testFiles = {}; // mode test : file_id → Buffer
  if (!token) {
    console.warn('[bot] BOT_TOKEN absent : bot désactivé (les notifications sont seulement loguées).');
  }
  const bot = token
    ? new Bot(token, dryRun ? { botInfo: { id: 1, is_bot: true, first_name: 'TestBot', username: 'test_bot', can_join_groups: true, can_read_all_group_messages: false, supports_inline_queries: false } } : undefined)
    : null;

  // Mode test : on intercepte tous les appels API au lieu de parler à Telegram.
  if (bot && dryRun) {
    let mid = 1000;
    bot.api.config.use(async (_prev, method, payload) => {
      outbox.push({ method, payload });
      const result = method === 'getFile' ? { file_id: payload.file_id, file_path: 'test/' + payload.file_id }
        : method.startsWith('send') ? { message_id: ++mid, chat: { id: payload.chat_id }, date: 0, audio: { file_id: 'AUDIO_' + mid } } : true;
      return { ok: true, result };
    });
  }

  const pending = new Map(); // ID gérant → { kind, id, chat, msg, at, prompt } : relances, on attend sa prochaine saisie
  const send = async (chatId, text, extra = {}) => {
    if (!chatId) return null;
    if (!bot) { console.log(`[bot:off] → ${chatId}: ${text.replace(/<[^>]+>/g, '')}`); return null; }
    try { return await bot.api.sendMessage(chatId, text, { parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...extra }); }
    catch (e) { console.error('[bot] sendMessage', chatId, e.description || e.message); return null; }
  };

  const isStaff = (fromId, chatId) => {
    if (ownerChatId && (String(fromId) === String(ownerChatId) || String(chatId) === String(ownerChatId))) return true;
    if (String(adminIds).split(/[\s,;]+/).filter(Boolean).includes(String(fromId))) return true;
    return !!usersDb.data[fromId]?.isAdmin;
  };

  const webAppUrl = (q = '') => (webappUrl || '').replace(/\/$/, '') + '/' + q;

  /* ----- Messages gérant ----- */
  function orderText(o) {
    const lines = o.lines.map((l) => `• ${l.qty} × ${esc(l.name)}${l.optLabel ? ' (' + esc(l.optLabel) + ')' : ''} — ${eur(l.total)}`).join('\n');
    const where = o.mode === 'postal'
      ? `📦 Envoi postal\n${esc(o.address)}, ${esc(o.postcode)} ${esc(o.city)}`
      : `🛵 ${esc(o.zone?.name)} · ${o.slot === 'asap' ? 'Dès que possible' : esc(o.slot)}\n${esc(o.address)}${o.postcode ? ', ' + esc(o.postcode) : ''}`;
    const disc = [o.welcome ? `Remise bienvenue −${eur(o.welcome)}` : '', o.rewardDisc ? `Roue −${eur(o.rewardDisc)}` : '', o.creditUsed ? `Crédit −${eur(o.creditUsed)}` : '']
      .filter(Boolean).join(' · ');
    return [
      `🧾 <b>Commande #${o.number}</b> — ${tr('fr', o.status)}`,
      `👤 ${esc(o.customer.name)}${o.customer.username ? ' (@' + esc(o.customer.username) + ')' : ''} · <code>${o.customer.id}</code>`,
      o.phone ? `📞 ${esc(o.phone)}` : '📞 —',
      where,
      o.note ? `📝 ${esc(o.note)}` : '',
      '',
      lines,
      '',
      `Sous-total ${eur(o.subtotal)} · Frais ${eur(o.fee)}${disc ? '\n' + disc : ''}`,
      `<b>Total ${eur(o.total)}</b> · ${o.payment === 'card' ? '💳 Carte' : '💶 Espèces'} à la livraison`,
    ].filter((x) => x !== '').join('\n');
  }
  function orderKeyboard(o) {
    const kb = new InlineKeyboard();
    const btn = { accepted: '👨‍🍳 Prendre en charge', enroute: '🛵 En route', delivered: '✅ Livrée', cancelled: '❌ Annuler' };
    const next = { new: ['accepted', 'cancelled'], accepted: ['enroute', 'cancelled'], enroute: ['delivered', 'cancelled'] }[o.status] || [];
    next.forEach((s) => kb.text(btn[s], `st:${o.id}:${s}`));
    return next.length ? kb : undefined;
  }

  async function notifyNewOrder(o) {
    const m = await send(ownerChatId, orderText(o), { reply_markup: orderKeyboard(o) });
    if (m) { o.ownerMsg = { chat: m.chat.id, id: m.message_id }; ordersDb.save(); }
    const u = usersDb.data[o.customer.id];
    if (!u || u.notif?.orders !== false) await send(o.customer.id, tr(u?.lang, 'confirm', { n: o.number, t: eur(o.total) }));
  }

  /** Change le statut d'une commande (utilisé par les boutons inline et réutilisable ailleurs). */
  async function applyStatus(orderId, status, actorId) {
    const o = ordersDb.data.find((x) => x.id === orderId);
    if (!o) return { ok: false, error: 'not_found' };
    if (!STATUS.includes(status)) return { ok: false, error: 'bad_status' };
    if (o.status === 'delivered' || o.status === 'cancelled') return { ok: false, error: 'final' };
    if (STATUS.indexOf(status) <= STATUS.indexOf(o.status) && status !== 'cancelled') return { ok: false, error: 'backwards' };
    o.status = status;
    o.history.push({ status, at: Date.now(), by: actorId });
    // Annulation : on rend le crédit utilisé.
    if (status === 'cancelled' && o.creditUsed) {
      const u = usersDb.data[o.customer.id];
      if (u) { u.credit = Math.round(((u.credit || 0) * 100 + o.creditUsed)) / 100; usersDb.save(); }
    }
    await ordersDb.save();
    if (bot && o.ownerMsg) {
      try { await bot.api.editMessageText(o.ownerMsg.chat, o.ownerMsg.id, orderText(o), { parse_mode: 'HTML', reply_markup: orderKeyboard(o) }); } catch (e) { /* message identique / supprimé */ }
    }
    const u = usersDb.data[o.customer.id];
    if (!u || u.notif?.orders !== false) await send(o.customer.id, tr(u?.lang, 'st_' + status, { n: o.number }), status === 'delivered' && webappUrl ? { reply_markup: new InlineKeyboard().webApp('⭐ Noter', webAppUrl('?tab=history')) } : {});
    return { ok: true, order: o };
  }

  /** Ajoute un message à la conversation client ↔ boutique (affichée dans l'onglet Contact). */
  function pushChat(userId, from, text) {
    const u = usersDb.data[String(userId)];
    if (!u) return null;
    const msg = { id: uid(8), from, text: String(text).slice(0, 2000), at: Date.now() };
    u.chat = [...(u.chat || []), msg].slice(-100);
    usersDb.save();
    return msg;
  }

  async function forwardContact(user, text) {
    const who = `${esc([user.first_name, user.last_name].filter(Boolean).join(' '))}${user.username ? ' (@' + esc(user.username) + ')' : ''}`;
    return send(ownerChatId, `💬 <b>Message client</b> — ${who}\n#u${user.id}\n\n${esc(text)}\n\n<i>Réponds à ce message pour répondre au client.</i>`);
  }
  async function notifyReview(r, product) {
    return send(ownerChatId, `⭐ <b>Nouvel avis</b> ${'★'.repeat(r.stars)}${'☆'.repeat(5 - r.stars)}\n${esc(product?.name)} — ${esc(r.name)}\n${esc(r.text || '')}`);
  }

  /* ----- Ajout de musique : MP3 envoyé au bot ----- */
  async function downloadTelegramFile(fileId) {
    const f = await bot.api.getFile(fileId);
    if (dryRun) return testFiles[fileId] || Buffer.alloc(0);
    const res = await fetch(`https://api.telegram.org/file/bot${token}/${f.file_path}`);
    if (!res.ok) throw new Error('download ' + res.status);
    return Buffer.from(await res.arrayBuffer());
  }
  async function addTrackFromTelegram({ fileId, name, bytes }) {
    const buf = bytes || await downloadTelegramFile(fileId);
    if (buf.length > 20 * 1024 * 1024) throw new Error('too_big');
    if (sniff(buf) !== 'audio') throw new Error('not_mp3');
    const fname = uid(12) + '.mp3';
    await fs.promises.writeFile(path.join(UPLOAD_DIR, fname), buf);
    const m = shopDb.data.shop.music;
    const track = { id: uid(8), name: String(name || 'Morceau').slice(0, 80), url: '/uploads/' + fname, tgFileId: fileId || '' };
    m.tracks.push(track);
    m.enabled = true;
    if (!m.welcomeTrack) m.welcomeTrack = track.id;
    await shopDb.save();
    return track;
  }

  async function sendWelcomeAudio(chatId) {
    const m = shopDb.data.shop.music;
    if (!m.enabled || !m.botWelcome || !m.tracks.length) return;
    const t = m.tracks.find((x) => x.id === m.welcomeTrack) || m.tracks[0];
    const fp = path.join(UPLOAD_DIR, path.basename(t.url));
    try {
      const src = t.tgFileId || (fs.existsSync(fp) ? new InputFile(fp, t.name + '.mp3') : null);
      if (!src) return;
      const msg = await bot.api.sendAudio(chatId, src, { title: t.name, performer: shopDb.data.shop.name, disable_notification: true });
      if (!t.tgFileId && msg?.audio?.file_id) { t.tgFileId = msg.audio.file_id; shopDb.save(); }
    } catch (e) { console.error('[bot] sendAudio', e.description || e.message); }
  }

  if (bot) {
    bot.catch((e) => console.error('[bot] error', e.error?.description || e.error?.message || e.message));

    const WL = (lang) => WELCOME[lang] || WELCOME.fr;
    // Bienvenue : GIF animé (public/intro/topper.gif) avec le texte en légende ; texte seul si le GIF manque
    // ou si le texte dépasse la limite des légendes Telegram (1024 caractères visibles).
    const TOPPER = path.join(__dirname, 'public', 'intro', 'topper.gif');
    let topperId = '';
    const sendWelcome = async (api, chatId, text, kb) => {
      const extra = { parse_mode: 'HTML', reply_markup: kb };
      const visible = text.replace(/<[^>]+>/g, '').replace(/&(amp|lt|gt|quot);/g, '_').length;
      if ((topperId || fs.existsSync(TOPPER)) && visible <= 1024) {
        try {
          const m = await api.sendAnimation(chatId, topperId || new InputFile(TOPPER, 'bienvenue.gif'), { caption: text, ...extra });
          if (m && m.animation && m.animation.file_id) topperId = m.animation.file_id; // réutilisé ensuite (pas de ré-upload)
          return m;
        } catch (e) { topperId = ''; console.error('[bot] topper', e.description || e.message); }
      }
      return api.sendMessage(chatId, text, { ...extra, link_preview_options: { is_disabled: true } });
    };
    const welcomeText = (lang, S, from) => {
      const L = WL(lang), first = esc((from && from.first_name) || '').slice(0, 40);
      const head = `✨ <b>${esc(S.name)}</b>` + (S.slogan ? `\n<i>${esc(S.slogan)}</i>` : '');
      const custom = String((lang === 'en' ? S.startMsgEn : S.startMsg) || '').trim();
      const body = custom
        ? esc(custom).replace(/\{(prenom|prénom|name|boutique|shop)\}/gi, (m, k) => (/^(prenom|prénom|name)$/i.test(k) ? first : esc(S.name)))
        : [L.hi.replace(' {p}', first ? ' ' + first : ''), '', ...L.pts.filter((x, i) => i !== 2 || (S.wheel && S.wheel.enabled))].join('\n');
      const st = openStatus(S.hours);
      const status = st.open ? L.open.replace('{u}', '') + (st.closesAt ? L.until.replace('{h}', st.closesAt) : '')
        : L.closed.replace('{u}', st.opensAt ? L.reopen.replace('{h}', st.opensAt) : '');
      return `${head}\n\n${body}\n\n${status}\n\n${L.cta}`;
    };
    // /start : d'abord le choix de la langue (FR / EN), puis le message de bienvenue dans cette langue
    bot.command('start', async (ctx) => {
      const payload = /^p_[\w-]{1,48}$/.test(ctx.match || '') ? ctx.match : '';
      const kb = new InlineKeyboard().text('🇫🇷 Français', `lg:fr:${payload}`).text('🇬🇧 English', `lg:en:${payload}`);
      await ctx.reply('🌍 <b>Choisis ta langue</b>\n<i>Choose your language</i>', { parse_mode: 'HTML', reply_markup: kb });
      if (!webappUrl && isStaff(ctx.from?.id, ctx.chat.id)) await ctx.reply('⚠️ Gérant : aucune adresse de mini-app configurée, le bouton « Ouvrir la boutique » est masqué. Ajoute la variable WEBAPP_URL (ex. https://xxx.up.railway.app) sur ton hébergeur puis redémarre.');
    });
    bot.callbackQuery(/^lg:(fr|en):(p_[\w-]{1,48})?$/, async (ctx) => {
      const lang = ctx.match[1], payload = ctx.match[2] || '', S = shopDb.data.shop, f = ctx.from, id = String(f.id);
      await ctx.answerCallbackQuery({ text: lang === 'fr' ? '🇫🇷 Français' : '🇬🇧 English' }).catch(() => {});
      // langue mémorisée : bot (notifications) + mini-app
      const u = usersDb.data[id] || (usersDb.data[id] = { id, first_name: f.first_name || '', last_name: f.last_name || '', username: f.username || '', lang: '', favs: [], notif: { orders: true, promo: true }, verified: false, credit: 0, reward: null, wheel: { last: '' }, createdAt: Date.now() });
      u.lang = lang; await usersDb.save();
      try { await ctx.deleteMessage(); } catch {}
      const q = payload ? '?p=' + payload.slice(2) : '';
      const kb = webappUrl ? new InlineKeyboard().webApp(tr(lang, 'open'), webAppUrl(q)).row().webApp(WL(lang).contact, webAppUrl('?tab=contact')) : undefined;
      const chatId = ctx.chat?.id || f.id;
      await sendWelcome(ctx.api, chatId, welcomeText(lang, S, f), kb);
      if (webappUrl) {
        try { await ctx.api.setChatMenuButton({ chat_id: chatId, menu_button: { type: 'web_app', text: S.name.slice(0, 16) || 'Shop', web_app: { url: webAppUrl() } } }); } catch {}
      }
      await sendWelcomeAudio(chatId);
    });

    bot.command('id', (ctx) => ctx.reply(`Chat ID : <code>${ctx.chat.id}</code>\nTon ID : <code>${ctx.from?.id}</code>`, { parse_mode: 'HTML' }));

    bot.command('orders', async (ctx) => {
      if (!isStaff(ctx.from?.id, ctx.chat.id)) return;
      const open = ordersDb.data.filter((o) => !['delivered', 'cancelled'].includes(o.status)).slice(-10);
      if (!open.length) return ctx.reply('Aucune commande en cours 🎉');
      for (const o of open) await ctx.reply(orderText(o), { parse_mode: 'HTML', reply_markup: orderKeyboard(o) });
    });

    bot.command('promo', async (ctx) => {
      if (!isStaff(ctx.from?.id, ctx.chat.id)) return;
      const text = (ctx.match || '').trim();
      if (!text) return ctx.reply('Usage : /promo Ton message promo');
      let n = 0;
      for (const u of Object.values(usersDb.data)) {
        if (u.notif?.promo === false) continue;
        if (await send(u.id, '🎁 ' + esc(text))) n++;
        await new Promise((r) => setTimeout(r, 40)); // reste sous les limites Telegram
      }
      ctx.reply(`Promo envoyée à ${n} client(s).`);
    });

    bot.command('music', async (ctx) => {
      if (!isStaff(ctx.from?.id, ctx.chat.id)) return;
      const m = shopDb.data.shop.music;
      const list = m.tracks.map((t, i) => `${i + 1}. ${esc(t.name)}${t.id === m.welcomeTrack ? ' ⭐' : ''}`).join('\n') || '—';
      ctx.reply(`🎵 Musique : ${m.enabled ? 'activée' : 'désactivée'} · audio au /start : ${m.botWelcome ? 'oui' : 'non'}\n${list}\n\nEnvoie-moi un MP3 pour l'ajouter.`, { parse_mode: 'HTML', reply_markup: new InlineKeyboard().text(m.botWelcome ? '🔇 Ne plus envoyer au /start' : '🔊 Envoyer au /start', 'mu:toggle').text(m.enabled ? '⏸ Couper la musique' : '▶️ Activer', 'mu:enable') });
    });

    /* ----- Sauvegarde / restauration (pour passer du PC à un hébergeur, ou garder une copie) ----- */
    const pendingRestore = new Map(); // chatId → file_id
    bot.command(['backup', 'sauvegarde'], async (ctx) => {
      if (!isStaff(ctx.from?.id, ctx.chat.id)) return;
      const b = await makeBackupForTelegram();
      const name = `sauvegarde-boutique-${new Date().toISOString().slice(0, 10)}.gz`;
      await ctx.replyWithDocument(new InputFile(b.gz, name), {
        caption: `💾 Sauvegarde : ${ordersDb.data.length} commande(s), ${Object.keys(usersDb.data).length} client(s), ${b.n} fichier(s)${b.skipped ? ` (${b.skipped} gros média(s) non inclus, à renvoyer à la main)` : ''}.\n\nPour la restaurer sur un autre serveur : envoie ce fichier au bot.`,
      });
    });
    bot.on(':document', async (ctx, next) => {
      const d = ctx.msg.document;
      if (!/^sauvegarde.*\.gz$/i.test(d.file_name || '')) return next();
      if (!isStaff(ctx.from?.id, ctx.chat.id)) return;
      if ((d.file_size || 0) > 20 * 1024 * 1024) return ctx.reply('Fichier trop lourd (20 Mo max via le bot).');
      pendingRestore.set(String(ctx.chat.id), d.file_id);
      ctx.reply('♻️ <b>Restaurer cette sauvegarde ?</b>\nProduits, réglages, commandes, clients et images actuels seront <b>remplacés</b>.', {
        parse_mode: 'HTML', reply_markup: new InlineKeyboard().text('✅ Oui, restaurer', 'bk:ok').text('Annuler', 'bk:no'),
      });
    });
    bot.callbackQuery(/^bk:(ok|no)$/, async (ctx) => {
      if (!isStaff(ctx.from.id, ctx.chat?.id)) return ctx.answerCallbackQuery({ text: 'Réservé au gérant' });
      const fid = pendingRestore.get(String(ctx.chat.id)); pendingRestore.delete(String(ctx.chat.id));
      await ctx.answerCallbackQuery();
      if (ctx.match[1] === 'no' || !fid) return ctx.editMessageText('Restauration annulée.');
      try {
        const b = JSON.parse(zlib.gunzipSync(await downloadTelegramFile(fid)).toString('utf8'));
        if (b.kind !== 'tgshop-backup' || !b.shop || !Array.isArray(b.orders) || typeof b.users !== 'object') throw new Error('fichier invalide');
        let n = 0;
        for (const [f, data] of Object.entries(b.files || {})) {
          const safe = path.basename(f); if (!safe || safe.startsWith('.')) continue;
          await fs.promises.writeFile(path.join(UPLOAD_DIR, safe), Buffer.from(data, 'base64')); n++;
        }
        shopDb.data = b.shop; ordersDb.data = b.orders; usersDb.data = b.users; migrate();
        await Promise.all([shopDb.save(), ordersDb.save(), usersDb.save()]);
        await ctx.editMessageText(`✅ Sauvegarde restaurée : ${b.orders.length} commande(s), ${Object.keys(b.users).length} client(s), ${n} fichier(s). La boutique est à jour.`);
      } catch (e) {
        await ctx.editMessageText('❌ Restauration impossible : ' + (e.message || e));
      }
    });

    // Le gérant envoie un MP3 (audio ou fichier) → ajouté à la playlist + joué à l'arrivée.
    bot.on([':audio', ':document'], async (ctx, next) => {
      const a = ctx.msg.audio || ctx.msg.document;
      const isAudio = !!ctx.msg.audio || /audio\/(mpeg|mp3)/.test(a.mime_type || '') || /\.mp3$/i.test(a.file_name || '');
      if (!isAudio) return next();
      if (!isStaff(ctx.from?.id, ctx.chat.id)) return ctx.reply('🎵 Merci ! Seul le gérant peut ajouter de la musique.');
      if ((a.file_size || 0) > 20 * 1024 * 1024) return ctx.reply('Fichier trop lourd (20 Mo max via le bot).');
      try {
        const name = a.title || (a.file_name || 'Morceau').replace(/\.mp3$/i, '');
        const t = await addTrackFromTelegram({ fileId: a.file_id, name });
        const m = shopDb.data.shop.music;
        await ctx.reply(`✅ « ${esc(t.name)} » ajouté à la playlist (${m.tracks.length} morceau·x). La musique démarre quand les clients entrent dans la boutique.`, {
          parse_mode: 'HTML',
          reply_markup: new InlineKeyboard().text('⭐ Jouer celui-ci à l\'arrivée', `mu:welcome:${t.id}`).row().text(m.botWelcome ? '🔇 Ne pas l\'envoyer au /start' : '🔊 L\'envoyer aussi au /start', 'mu:toggle'),
        });
      } catch (e) {
        ctx.reply(e.message === 'not_mp3' ? 'Ce fichier n\'est pas un MP3 valide.' : 'Impossible d\'ajouter ce fichier : ' + esc(e.message));
      }
    });

    bot.callbackQuery(/^mu:(toggle|enable|welcome):?(\w*)$/, async (ctx) => {
      if (!isStaff(ctx.from.id, ctx.chat?.id)) return ctx.answerCallbackQuery({ text: 'Réservé au gérant' });
      const m = shopDb.data.shop.music;
      const [, act, id] = ctx.match;
      if (act === 'toggle') m.botWelcome = !m.botWelcome;
      if (act === 'enable') m.enabled = !m.enabled;
      if (act === 'welcome' && m.tracks.some((t) => t.id === id)) { m.welcomeTrack = id; m.enabled = true; }
      await shopDb.save();
      await ctx.answerCallbackQuery({ text: act === 'toggle' ? (m.botWelcome ? 'Envoyé au /start' : 'Plus envoyé au /start') : act === 'enable' ? (m.enabled ? 'Musique activée' : 'Musique coupée') : 'Morceau d\'accueil défini ⭐' });
    });

    bot.callbackQuery(/^st:([\w-]+):(\w+)$/, async (ctx) => {
      if (!isStaff(ctx.from.id, ctx.chat?.id)) return ctx.answerCallbackQuery({ text: 'Réservé au gérant' });
      const r = await applyStatus(ctx.match[1], ctx.match[2], ctx.from.id);
      await ctx.answerCallbackQuery({ text: r.ok ? 'Statut : ' + tr('fr', ctx.match[2]) : 'Impossible (' + r.error + ')' });
    });

    // Le gérant répond à un message client relayé → on renvoie au client.
    bot.on('message:text', async (ctx, next) => {
      const rep = ctx.msg.reply_to_message;
      const m = rep && /#u(\d+)/.exec(rep.text || '');
      if (!m || !isStaff(ctx.from.id, ctx.chat.id)) return next();
      const u = usersDb.data[m[1]];
      const saved = pushChat(m[1], 'shop', ctx.msg.text);
      const kb = webappUrl ? new InlineKeyboard().webApp(tr(u?.lang, 'open_chat'), webAppUrl('?tab=contact')) : undefined;
      const ok = await send(m[1], `${tr(u?.lang, 'reply')}\n${esc(ctx.msg.text)}`, kb ? { reply_markup: kb } : {});
      await ctx.reply(saved
        ? `↪️ Réponse envoyée : visible dans la mini-app (onglet Contact)${ok ? ' et en notification Telegram' : ' (notification Telegram impossible : le client a peut-être bloqué le bot)'}.`
        : (ok ? '↪️ Envoyé au client sur Telegram.' : 'Échec de l\'envoi (client introuvable ou bot bloqué).'));
    });

    // Le client répond directement dans Telegram (à une réponse de la boutique, ou message libre) → transmis au gérant.
    const REPLY_PREFIXES = Object.values(T).map((x) => x.reply).filter(Boolean);
    bot.on('message:text', async (ctx, next) => {
      if (ctx.chat.type !== 'private' || ctx.msg.text.startsWith('/')) return next();
      const rep = ctx.msg.reply_to_message;
      const toShopReply = !!(rep && rep.from && rep.from.is_bot && REPLY_PREFIXES.some((pr) => (rep.text || '').startsWith(pr)));
      if (isStaff(ctx.from.id, ctx.chat.id) && !toShopReply) return next();
      if (!toShopReply && pending.has(String(ctx.from.id))) return next();
      const u = usersDb.data[String(ctx.from.id)] || ctx.from;
      pushChat(ctx.from.id, 'user', ctx.msg.text);
      await forwardContact(u, ctx.msg.text);
      const lang = (usersDb.data[String(ctx.from.id)] || {}).lang || ctx.from.language_code;
      const kb = webappUrl ? new InlineKeyboard().webApp(tr(lang, 'open_chat'), webAppUrl('?tab=contact')) : undefined;
      await ctx.reply(tr(lang, 'fwd_ok'), kb ? { reply_markup: kb } : {});
    });
  }

  /* ----- Espace gérant dans le bot : /admin ----- */
  const ACTIVE = (o) => !['delivered', 'cancelled'].includes(o.status);
  function stats() {
    const day = localParts().day;
    const o = ordersDb.data;
    const today = o.filter((x) => x.status !== 'cancelled' && localParts(new Date(x.createdAt)).day === day);
    const rv = shopDb.data.reviews;
    return {
      orders: o.length, open: o.filter(ACTIVE).length, users: Object.keys(usersDb.data).length,
      todayCount: today.length, todayRevenue: today.reduce((s, x) => s + x.total, 0),
      revenue: o.filter((x) => x.status === 'delivered').reduce((s, x) => s + x.total, 0),
      rating: rv.length ? Math.round((rv.reduce((s, r) => s + r.stars, 0) / rv.length) * 10) / 10 : 0, reviews: rv.length,
    };
  }
  const HOURS_LABEL = { auto: 'selon horaires', open: 'ouverte (forcé)', closed: 'fermée (forcé)' };
  function adminText() {
    const S = shopDb.data.shop, st = stats(), o = openStatus(S.hours), h = S.hours;
    return [
      `🛠 <b>Espace gérant — ${esc(S.name)}</b>`,
      '',
      `${o.open ? '🟢 Ouverte' : '🔴 Fermée'} · ${HOURS_LABEL[h.mode] || h.mode}${h.mode === 'auto' ? (h.h24 ? ' (24h/24)' : ` (${h.open} – ${h.close})`) : ''}`,
      `📊 Aujourd'hui : <b>${st.todayCount}</b> commande(s) · <b>${eur(st.todayRevenue)}</b>`,
      `📦 En cours : <b>${st.open}</b> · 👥 Clients : ${st.users}`,
      `💶 Total livré : ${eur(st.revenue)} · ⭐ ${st.reviews ? st.rating + '/5 (' + st.reviews + ' avis)' : 'pas encore d\'avis'}`,
      `🍔 ${shopDb.data.products.filter((p) => p.available).length}/${shopDb.data.products.length} produits en vente`,
    ].join('\n');
  }
  function adminKb(chatType) {
    const S = shopDb.data.shop, st = stats();
    const kb = new InlineKeyboard();
    if (webappUrl && chatType === 'private') kb.webApp('🛠 Ouvrir l\'espace gérant (mini-app)', webAppUrl('?admin=1')).row();
    kb.text(`📦 En cours (${st.open})`, 'ad:orders').text('📜 Dernières', 'ad:last').row();
    kb.text(`🏪 Boutique : ${S.hours.mode === 'auto' ? 'auto' : S.hours.mode === 'open' ? 'ouverte' : 'fermée'} ↻`, 'ad:hours').text('🍔 Stock', 'ad:stock').row();
    kb.text(`🎡 Roue : ${S.wheel.enabled ? 'ON' : 'OFF'}`, 'ad:wheel').text(`🎵 Musique : ${S.music.enabled ? 'ON' : 'OFF'}`, 'ad:music').row();
    kb.text(`📣 Relances canal (${shopDb.data.relances.messages.length})`, 'rl:list:').row();
    kb.text('👥 Gérants', 'ad:admins').text('🔄 Actualiser', 'ad:home');
    return kb;
  }
  function stockView() {
    const kb = new InlineKeyboard();
    shopDb.data.products.slice(0, 40).forEach((p, i) => { kb.text(`${p.available ? '✅' : '⛔'} ${p.name}`.slice(0, 40), `ad:p:${p.id}`); if (i % 2) kb.row(); });
    kb.row().text('⬅️ Retour', 'ad:home');
    return { text: '🍔 <b>Stock</b> — touche un produit pour le mettre en vente ✅ ou hors stock ⛔.', kb };
  }
  function adminsView() {
    const kb = new InlineKeyboard();
    const env = [ownerChatId, ...String(adminIds || '').split(/[\s,;]+/)].filter(Boolean).map(String);
    const lines = env.map((id) => `• <code>${id}</code> ${esc(usersDb.data[id]?.first_name || '')} (fichier .env)`);
    for (const u of Object.values(usersDb.data)) {
      if (!u.isAdmin || env.includes(String(u.id))) continue;
      lines.push(`• <code>${u.id}</code> ${esc(u.first_name)}${u.username ? ' @' + esc(u.username) : ''}`);
      kb.text(`🗑 Retirer ${u.first_name || u.id}`.slice(0, 40), `ad:rm:${u.id}`).row();
    }
    kb.text('⬅️ Retour', 'ad:home');
    return { text: `👥 <b>Gérants</b>\n${lines.join('\n') || '—'}\n\nPour ajouter quelqu'un : il envoie <code>/admin motdepasse</code> au bot (en privé), ou ajoute son ID dans <code>ADMIN_IDS</code>.`, kb };
  }
  const tries = new Map();

  if (bot) {
    bot.command('admin', async (ctx) => {
      const pwd = (ctx.match || '').trim();
      if (!isStaff(ctx.from?.id, ctx.chat.id)) {
        if (!pwd) return ctx.reply('🔒 Réservé au gérant. Si tu es gérant : <code>/admin ton_mot_de_passe</code>', { parse_mode: 'HTML' });
        if (ctx.chat.type !== 'private') return ctx.reply('Envoie le mot de passe en message privé au bot, pas dans un groupe.');
        try { await ctx.deleteMessage(); } catch {} // ne laisse pas traîner le mot de passe
        const n = (tries.get(ctx.from.id) || []).filter((t) => Date.now() - t < 6e5);
        if (n.length >= 5) return ctx.reply('Trop d\'essais, réessaie dans 10 minutes.');
        n.push(Date.now()); tries.set(ctx.from.id, n);
        if (!adminPassword || pwd !== adminPassword) return ctx.reply('❌ Mot de passe incorrect.');
        const id = String(ctx.from.id);
        usersDb.data[id] = { ...(usersDb.data[id] || { id, favs: [], notif: { orders: true, promo: true }, credit: 0, wheel: { last: '' }, createdAt: Date.now() }), first_name: ctx.from.first_name || '', username: ctx.from.username || '', isAdmin: true, verified: true };
        await usersDb.save();
        await ctx.reply('✅ Tu es maintenant gérant de la boutique.');
      }
      return ctx.reply(adminText(), { parse_mode: 'HTML', reply_markup: adminKb(ctx.chat.type) });
    });

    bot.callbackQuery(/^ad:(\w+):?([\w-]*)$/, async (ctx) => {
      if (!isStaff(ctx.from.id, ctx.chat?.id)) return ctx.answerCallbackQuery({ text: 'Réservé au gérant' });
      const [, act, arg] = ctx.match;
      const S = shopDb.data.shop;
      const show = async (text, kb) => { try { await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: kb }); } catch {} };
      const home = () => show(adminText(), adminKb(ctx.chat?.type));
      switch (act) {
        case 'home': await home(); return ctx.answerCallbackQuery({ text: 'À jour ✓' });
        case 'hours': S.hours.mode = { auto: 'open', open: 'closed', closed: 'auto' }[S.hours.mode] || 'auto'; await shopDb.save(); await home(); return ctx.answerCallbackQuery({ text: 'Boutique : ' + HOURS_LABEL[S.hours.mode] });
        case 'wheel': S.wheel.enabled = !S.wheel.enabled && S.wheel.rewards.length >= 2; await shopDb.save(); await home(); return ctx.answerCallbackQuery({ text: 'Roue ' + (S.wheel.enabled ? 'activée' : 'désactivée') });
        case 'music':
          if (!S.music.tracks.length) return ctx.answerCallbackQuery({ text: 'Envoie d\'abord un MP3 au bot 🎵', show_alert: true });
          S.music.enabled = !S.music.enabled; await shopDb.save(); await home(); return ctx.answerCallbackQuery({ text: 'Musique ' + (S.music.enabled ? 'activée' : 'coupée') });
        case 'stock': { const v = stockView(); await show(v.text, v.kb); return ctx.answerCallbackQuery(); }
        case 'p': {
          const p = shopDb.data.products.find((x) => x.id === arg);
          if (p) { p.available = !p.available; await shopDb.save(); }
          const v = stockView(); await show(v.text, v.kb);
          return ctx.answerCallbackQuery({ text: p ? `${p.name} : ${p.available ? 'en vente ✅' : 'hors stock ⛔'}` : 'Produit introuvable' });
        }
        case 'admins': { const v = adminsView(); await show(v.text, v.kb); return ctx.answerCallbackQuery(); }
        case 'rm': { if (usersDb.data[arg]) { usersDb.data[arg].isAdmin = false; await usersDb.save(); } const v = adminsView(); await show(v.text, v.kb); return ctx.answerCallbackQuery({ text: 'Gérant retiré' }); }
        case 'orders': {
          const open = ordersDb.data.filter(ACTIVE).slice(-10);
          await ctx.answerCallbackQuery({ text: open.length ? `${open.length} commande(s)` : 'Aucune commande en cours 🎉' });
          for (const o of open) {
            const m = await send(ctx.chat.id, orderText(o), { reply_markup: orderKeyboard(o) });
            if (m) { o.ownerMsg = { chat: m.chat.id, id: m.message_id }; }
          }
          return ordersDb.save();
        }
        case 'last': {
          const last = ordersDb.data.slice(-10).reverse();
          const icon = { new: '🔵', accepted: '🟠', enroute: '🟣', delivered: '🟢', cancelled: '⚪️' };
          await show(`📜 <b>Dernières commandes</b>\n\n${last.map((o) => `${icon[o.status]} #${o.number} · ${esc(o.customer.name)} · ${eur(o.total)} · ${tr('fr', o.status)}`).join('\n') || '—'}`, new InlineKeyboard().text('⬅️ Retour', 'ad:home'));
          return ctx.answerCallbackQuery();
        }
      }
      return ctx.answerCallbackQuery();
    });
  }

  /* ----- Relances : messages publiés sur le canal (ex. @storkindustry), modifiables depuis /admin ----- */
  const R = () => shopDb.data.relances;
  const shopLink = () => { const u = username(); return u ? `https://t.me/${u}?startapp=relance` : (webappUrl || ''); };
  const plain = (s, n = 160) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n) + '…' : t; };

  async function postRelance(m, chatId) {
    const link = shopLink();
    const kb = m.button?.enabled && link ? new InlineKeyboard().url(m.button.label || '🛍 Commander', link) : undefined;
    const extra = { reply_markup: kb };
    if (!bot) { console.log(`[bot:off] relance → ${chatId}: ${plain(m.text)}`); return null; }
    if (m.media) {
      const fn = { photo: 'sendPhoto', video: 'sendVideo', animation: 'sendAnimation' }[m.media.type] || 'sendPhoto';
      return bot.api[fn](chatId, m.media.file_id, { caption: m.text || undefined, caption_entities: m.entities?.length ? m.entities : undefined, ...extra });
    }
    if (!m.text) throw new Error('Message vide');
    return bot.api.sendMessage(chatId, m.text, { entities: m.entities?.length ? m.entities : undefined, link_preview_options: { is_disabled: true }, ...extra });
  }
  // Publie sur le canal (supprime l'ancien post si demandé). Renvoie { ok, error }.
  async function publishRelance(m) {
    const ch = R().channel;
    if (!ch) return { ok: false, error: 'Aucun canal configuré (📡 Canal).' };
    try {
      if (m.replace && m.lastPost && bot) { try { await bot.api.deleteMessage(m.lastPost.chat, m.lastPost.id); } catch {} }
      const sent = await postRelance(m, ch);
      m.lastPost = sent ? { chat: sent.chat.id, id: sent.message_id } : null;
      m.lastSentAt = Date.now(); m.sentCount = (m.sentCount || 0) + 1;
      await shopDb.save();
      return { ok: true };
    } catch (e) {
      const d = e.description || e.message || '';
      return { ok: false, error: /not enough rights|need administrator|CHAT_WRITE_FORBIDDEN|not a member|chat not found/i.test(d)
        ? `Le bot ne peut pas publier sur ${ch}. Ajoute-le comme administrateur du canal avec le droit « Publier des messages ». (${d})` : d };
    }
  }
  // Planificateur : appelé toutes les 30 s ; publie les relances dont l'heure est arrivée (une fois par créneau).
  async function relanceTick(date = new Date()) {
    const { day, minutes } = localParts(date);
    const hhmm = String(Math.floor(minutes / 60)).padStart(2, '0') + ':' + String(minutes % 60).padStart(2, '0');
    const done = [];
    for (const m of R().messages) {
      if (!m.active || !m.times?.includes(hhmm)) continue;
      const key = day + ' ' + hhmm;
      if (m.lastRun === key) continue;
      m.lastRun = key;
      const r = await publishRelance(m);
      done.push({ id: m.id, ...r });
      if (!r.ok) await send(ownerChatId, `⚠️ Relance « ${esc(m.name)} » non publiée : ${esc(r.error)}`);
    }
    if (done.length) await shopDb.save();
    return done;
  }

  function listView() {
    const r = R(); const kb = new InlineKeyboard();
    const lines = r.messages.map((m, i) => `${i + 1}. ${m.active && m.times.length ? '⏰ ' + m.times.join(', ') : '✋ manuel'} · <b>${esc(m.name)}</b>${m.media ? ' 🖼' : ''}\n    <i>${esc(plain(m.text, 70)) || '(média seul)'}</i>`);
    r.messages.forEach((m) => kb.text(`${m.active && m.times.length ? '⏰' : '📝'} ${m.name}`.slice(0, 40), `rl:open:${m.id}`).row());
    kb.text('➕ Nouvelle relance', 'rl:new:').text('📡 Canal', 'rl:chan:').row().text('⬅️ Retour', 'ad:home');
    return { text: `📣 <b>Relances</b> — canal : <b>${esc(r.channel || 'non défini')}</b>\n\n${lines.join('\n') || 'Aucune relance pour l\'instant. Crée la première avec ➕.'}\n\n<i>Programmées = publiées automatiquement chaque jour aux heures choisies.</i>`, kb };
  }
  function msgView(m) {
    const kb = new InlineKeyboard()
      .text('📤 Publier maintenant', `rl:send:${m.id}`).text('👁 Aperçu', `rl:prev:${m.id}`).row()
      .text('✏️ Texte / média', `rl:text:${m.id}`).text('🏷 Nom', `rl:name:${m.id}`).row()
      .text(`🔘 Bouton : ${m.button.enabled ? 'ON' : 'OFF'}`, `rl:btn:${m.id}`).text('✏️ Texte du bouton', `rl:blabel:${m.id}`).row()
      .text('⏰ Horaires', `rl:times:${m.id}`).text(`${m.active ? '⏸ Pause' : '▶️ Activer'}`, `rl:act:${m.id}`).row()
      .text(`♻️ Remplacer l'ancien post : ${m.replace ? 'ON' : 'OFF'}`, `rl:repl:${m.id}`).row()
      .text('🗑 Supprimer', `rl:del:${m.id}`).text('⬅️ Relances', 'rl:list:');
    const when = m.times.length ? `tous les jours à ${m.times.join(', ')}${m.active ? '' : ' (en pause)'}` : 'manuelle (bouton 📤)';
    return {
      text: [`📝 <b>${esc(m.name)}</b>`, '',
        `<b>Texte :</b> ${esc(plain(m.text, 300)) || '—'}`,
        `<b>Média :</b> ${m.media ? { photo: '🖼 photo', video: '🎬 vidéo', animation: '🎞 GIF' }[m.media.type] : '—'}`,
        `<b>Bouton :</b> ${m.button.enabled ? `« ${esc(m.button.label)} » → boutique` : 'aucun'}`,
        `<b>Programmation :</b> ${when}`,
        `<b>Remplacer l'ancien post :</b> ${m.replace ? 'oui' : 'non'}`,
        `<b>Dernière publication :</b> ${m.lastSentAt ? new Date(m.lastSentAt).toLocaleString('fr-FR', { timeZone: TZ, dateStyle: 'short', timeStyle: 'short' }) : 'jamais'} · ${m.sentCount || 0} envoi(s)`,
      ].join('\n'), kb,
    };
  }
  const ASK = {
    new: '✍️ Envoie-moi le <b>message de relance</b> tel qu\'il doit apparaître sur le canal.\nTexte, ou photo / vidéo / GIF avec légende. Le gras, l\'italique, les liens et les emojis sont conservés.',
    text: '✍️ Envoie le <b>nouveau contenu</b> (texte, ou photo / vidéo / GIF avec légende).',
    name: '🏷 Envoie le <b>nom</b> de cette relance (pour la retrouver dans la liste).',
    blabel: '🔘 Envoie le <b>texte du bouton</b> (ex. « 🛍 Commander maintenant »).',
    times: '⏰ Envoie les <b>heures de publication</b>, ex. <code>12:00, 18:30</code>.\nEnvoie <code>0</code> pour une relance manuelle uniquement.',
    chan: '📡 Envoie le <b>@nom du canal</b> (ex. <code>@storkindustry</code>), ou <b>transfère-moi un message</b> du canal (utile pour un canal privé).\nLe bot doit être administrateur du canal avec le droit de publier.',
  };

  async function checkChannel(ch) {
    if (!bot || dryRun) return '';
    try {
      const chat = await bot.api.getChat(ch);
      const me = await bot.api.getChatMember(chat.id, bot.botInfo.id);
      const okRights = me.status === 'creator' || (me.status === 'administrator' && me.can_post_messages !== false);
      return okRights ? `✅ Le bot peut publier sur « ${esc(chat.title || ch)} ».` : `⚠️ Le bot n'est pas administrateur de « ${esc(chat.title || ch)} » avec le droit de publier. Ajoute-le dans les administrateurs du canal.`;
    } catch (e) { return `⚠️ Canal introuvable ou bot absent : ${esc(e.description || e.message)}`; }
  }

  if (bot) {
    bot.callbackQuery(/^rl:(\w+):([\w-]*)$/, async (ctx) => {
      if (!isStaff(ctx.from.id, ctx.chat?.id)) return ctx.answerCallbackQuery({ text: 'Réservé au gérant' });
      const [, act, id] = ctx.match;
      const r = R(); const m = r.messages.find((x) => x.id === id);
      const show = async (v) => { try { await ctx.editMessageText(v.text, { parse_mode: 'HTML', reply_markup: v.kb }); } catch {} };
      const ask = async (kind) => {
        const p = { kind, id, chat: ctx.chat.id, msg: ctx.callbackQuery.message?.message_id, at: Date.now() };
        pending.set(String(ctx.from.id), p);
        await ctx.answerCallbackQuery();
        const q = await ctx.reply(ASK[kind] + '\n\n<i>/annuler pour annuler.</i>', { parse_mode: 'HTML' });
        p.prompt = q && q.message_id; return q;
      };
      if (['open', 'send', 'prev', 'text', 'name', 'btn', 'blabel', 'times', 'act', 'repl', 'del', 'delok'].includes(act) && !m) {
        await show(listView()); return ctx.answerCallbackQuery({ text: 'Relance introuvable' });
      }
      switch (act) {
        case 'list': await show(listView()); return ctx.answerCallbackQuery();
        case 'open': await show(msgView(m)); return ctx.answerCallbackQuery();
        case 'new': case 'text': case 'name': case 'blabel': case 'times': case 'chan': return ask(act);
        case 'prev': { await ctx.answerCallbackQuery({ text: 'Aperçu envoyé ici 👇' }); try { await postRelance(m, ctx.chat.id); } catch (e) { await ctx.reply('Aperçu impossible : ' + esc(e.description || e.message)); } return; }
        case 'send': {
          const res = await publishRelance(m);
          await ctx.answerCallbackQuery({ text: res.ok ? `Publié sur ${r.channel} ✅` : 'Échec de la publication', show_alert: !res.ok });
          if (!res.ok) await ctx.reply('❌ ' + esc(res.error), { parse_mode: 'HTML' });
          return show(msgView(m));
        }
        case 'btn': m.button.enabled = !m.button.enabled; break;
        case 'act': m.active = !m.active; break;
        case 'repl': m.replace = !m.replace; break;
        case 'del': await show({ text: `🗑 Supprimer la relance « <b>${esc(m.name)}</b> » ?`, kb: new InlineKeyboard().text('Oui, supprimer', `rl:delok:${m.id}`).text('Non', `rl:open:${m.id}`) }); return ctx.answerCallbackQuery();
        case 'delok': r.messages = r.messages.filter((x) => x.id !== id); await shopDb.save(); await show(listView()); return ctx.answerCallbackQuery({ text: 'Relance supprimée' });
        default: return ctx.answerCallbackQuery();
      }
      await shopDb.save(); await show(msgView(m)); return ctx.answerCallbackQuery({ text: 'Enregistré ✓' });
    });

    // Saisie attendue (nouveau texte, nom, horaires, canal…) : prochain message du gérant.
    bot.on('message', async (ctx, next) => {
      const p = pending.get(String(ctx.from?.id));
      if (!p || ctx.chat.id !== p.chat || !isStaff(ctx.from.id, ctx.chat.id)) return next();
      if (Date.now() - (p.at || 0) > 15 * 60e3) { pending.delete(String(ctx.from.id)); return next(); }
      const rt = ctx.msg.reply_to_message; if (rt && p.prompt && rt.message_id !== p.prompt) return next();
      const msg = ctx.msg; const txt = (msg.text || '').trim();
      if (/^\/annuler|^\/cancel/i.test(txt)) { pending.delete(String(ctx.from.id)); return ctx.reply('Annulé.'); }
      if (txt.startsWith('/')) { pending.delete(String(ctx.from.id)); return next(); }
      const r = R();
      let m = r.messages.find((x) => x.id === p.id);
      const content = () => {
        const media = msg.photo ? { type: 'photo', file_id: msg.photo[msg.photo.length - 1].file_id }
          : msg.video ? { type: 'video', file_id: msg.video.file_id } : msg.animation ? { type: 'animation', file_id: msg.animation.file_id } : null;
        const text = media ? msg.caption || '' : msg.text || '';
        const entities = (media ? msg.caption_entities : msg.entities) || [];
        if (!media && !text) return null;
        if (media && text.length > 1024) return 'long';
        return { media, text, entities };
      };
      switch (p.kind) {
        case 'new': case 'text': {
          const c = content();
          if (!c) return ctx.reply('Envoie un texte, ou une photo / vidéo / GIF.');
          if (c === 'long') return ctx.reply('Légende trop longue (1024 caractères max avec un média).');
          if (p.kind === 'new') {
            m = { id: uid(6), name: plain(c.text, 28) || 'Relance ' + (r.messages.length + 1), active: true, times: [], replace: false, button: { enabled: true, label: '🛍 Commander' }, sentCount: 0, ...c };
            r.messages.push(m);
          } else Object.assign(m, c);
          break;
        }
        case 'name': if (!txt) return ctx.reply('Envoie un nom.'); m.name = txt.slice(0, 40); break;
        case 'blabel': if (!txt) return ctx.reply('Envoie un texte.'); m.button.label = txt.slice(0, 40); m.button.enabled = true; break;
        case 'times': {
          if (txt === '0') { m.times = []; break; }
          const t = [...new Set((txt.match(/\b([01]?\d|2[0-3])[:hH]([0-5]\d)\b/g) || []).map((x) => { const [h, mi] = x.split(/[:hH]/); return h.padStart(2, '0') + ':' + mi; }))].sort();
          if (!t.length) return ctx.reply('Format non reconnu. Exemple : 12:00, 18:30');
          m.times = t.slice(0, 12); m.active = true; break;
        }
        case 'chan': {
          const fwd = msg.forward_origin?.type === 'channel' ? msg.forward_origin.chat : msg.forward_from_chat;
          const ch = fwd ? fwd.id : (/^@?[A-Za-z0-9_]{5,32}$/.test(txt) ? '@' + txt.replace(/^@/, '') : /^-100\d+$/.test(txt) ? txt : '');
          if (!ch) return ctx.reply('Envoie un @nom de canal valide ou transfère un message du canal.');
          r.channel = ch; pending.delete(String(ctx.from.id)); await shopDb.save();
          const check = await checkChannel(ch);
          const v = listView();
          return ctx.reply(`📡 Canal enregistré : <b>${esc(fwd ? (fwd.title || ch) : ch)}</b>\n${check}\n\n${v.text}`, { parse_mode: 'HTML', reply_markup: v.kb });
        }
      }
      pending.delete(String(ctx.from.id));
      await shopDb.save();
      const v = msgView(m);
      return ctx.reply('✅ Enregistré.\n\n' + v.text, { parse_mode: 'HTML', reply_markup: v.kb });
    });
  }

  async function start() {
    if (!bot || dryRun) return;
    try {
      await bot.api.setMyCommands([{ command: 'start', description: 'Ouvrir la boutique' }]);
      // Menu de commandes enrichi pour le(s) gérant(s)
      const staffCmds = [
        { command: 'start', description: 'Ouvrir la boutique' }, { command: 'admin', description: 'Espace gérant' },
        { command: 'orders', description: 'Commandes en cours' }, { command: 'music', description: 'Musique d\'ambiance' },
        { command: 'promo', description: 'Envoyer une promo aux clients' }, { command: 'backup', description: 'Sauvegarder la boutique' }, { command: 'id', description: 'Afficher mon ID' },
      ];
      const ids = new Set([ownerChatId, ...String(adminIds).split(/[\s,;]+/), ...Object.values(usersDb.data).filter((u) => u.isAdmin).map((u) => u.id)].filter(Boolean));
      for (const id of ids) { try { await bot.api.setMyCommands(staffCmds, { scope: { type: 'chat', chat_id: Number(id) } }); } catch {} }
      if (webappUrl) await bot.api.setChatMenuButton({ menu_button: { type: 'web_app', text: (shopDb.data.shop.name || 'Shop').slice(0, 16), web_app: { url: webAppUrl() } } });
    } catch (e) { console.warn('[bot] setup', e.description || e.message); }
    const poll = () => bot.start({ drop_pending_updates: false, onStart: (i) => console.log(`[bot] @${i.username} en ligne`) }).catch((e) => {
      if (e.error_code === 409) console.error('[bot] ⚠️  Le bot tourne aussi ailleurs (ex. sur ton PC) : arrête l\'autre serveur. Nouvel essai dans 20 s…');
      else console.error('[bot] connexion perdue :', e.description || e.message, '— nouvel essai dans 20 s…');
      setTimeout(poll, 20000);
    });
    poll();
    setInterval(() => relanceTick().catch((e) => console.error('[relances]', e.message)), 30000);
  }

  const username = () => { try { return bot ? bot.botInfo.username : ''; } catch { return process.env.BOT_USERNAME || ''; } };
  return { bot, outbox, testFiles, username, stats, pushChat, start, relanceTick, publishRelance, notifyNewOrder, applyStatus, forwardContact, notifyReview, addTrackFromTelegram, sendWelcomeAudio, orderText };
}

module.exports = { createBot };
