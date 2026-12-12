'use strict';
// Logique métier pure : validation initData, captcha, horaires, calcul de commande, fidélité, roue.
const crypto = require('crypto');

const TZ = process.env.TZ_SHOP || 'Europe/Paris';

/* ---------- Telegram initData (HMAC-SHA256) ---------- */
function validateInitData(initData, botToken, maxAgeSec = 86400) {
  if (!initData || !botToken) return null;
  let params;
  try { params = new URLSearchParams(initData); } catch { return null; }
  const hash = params.get('hash');
  if (!hash || !/^[a-f0-9]{64}$/.test(hash)) return null;
  params.delete('hash');
  const dataCheck = [...params.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  const calc = crypto.createHmac('sha256', secret).update(dataCheck).digest('hex');
  if (!crypto.timingSafeEqual(Buffer.from(calc, 'hex'), Buffer.from(hash, 'hex'))) return null;
  const authDate = Number(params.get('auth_date') || 0);
  if (maxAgeSec && (!authDate || Date.now() / 1000 - authDate > maxAgeSec)) return null;
  try {
    const user = JSON.parse(params.get('user') || 'null');
    if (!user || !user.id) return null;
    return { user, startParam: params.get('start_param') || '' };
  } catch { return null; }
}

// Utilisé par les tests (et utile pour du debug local) : signe un initData comme Telegram.
function signInitData(user, botToken, extra = {}) {
  const params = new URLSearchParams({
    auth_date: String(Math.floor(Date.now() / 1000)),
    query_id: 'AAH' + crypto.randomBytes(6).toString('hex'),
    user: JSON.stringify(user),
    ...extra,
  });
  const dataCheck = [...params.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('\n');
  const secret = crypto.createHmac('sha256', 'WebAppData').update(botToken).digest();
  params.set('hash', crypto.createHmac('sha256', secret).update(dataCheck).digest('hex'));
  return params.toString();
}

/* ---------- Captcha : même PRNG que le front ---------- */
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
// Position du trou (fractions de la largeur/hauteur de la scène), dérivée de la seed.
function captchaTarget(seed) {
  const r = mulberry32(seed ^ 0x5EED);
  return { x: 0.38 + r() * 0.47, y: 0.22 + r() * 0.42 };
}

/* ---------- Horaires (fuseau de la boutique) ---------- */
function localParts(date = new Date()) {
  const f = new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(date).reduce((o, p) => ((o[p.type] = p.value), o), {});
  return { day: `${f.year}-${f.month}-${f.day}`, minutes: (Number(f.hour) % 24) * 60 + Number(f.minute) };
}
const toMin = (hhmm) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};
function openStatus(hours, date = new Date()) {
  const h = hours || {};
  if (h.mode === 'open') return { open: true, label: 'forced' };
  if (h.mode === 'closed') return { open: false, opensAt: null, label: 'forced' };
  if (h.h24) return { open: true, label: '24h' };
  const o = toMin(h.open), c = toMin(h.close);
  if (o == null || c == null) return { open: true };
  const now = localParts(date).minutes;
  const open = o === c ? true : o < c ? now >= o && now < c : now >= o || now < c;
  return { open, opensAt: open ? null : h.open, closesAt: open ? h.close : null };
}
const today = () => localParts().day;

/* ---------- Argent : tout en centimes ---------- */
const cents = (eur) => Math.round(Number(eur || 0) * 100);

function productPrice(p, optIndex) {
  if (p.options && p.options.length) {
    const o = p.options[optIndex | 0];
    return o ? { price: cents(o.price), label: o.label } : null;
  }
  return { price: cents(p.price), label: '' };
}

function activeReward(user) {
  const r = user && user.reward;
  if (!r) return null;
  if (r.exp && r.exp < Date.now()) return null;
  return r;
}

/**
 * Recalcule une commande intégralement côté serveur.
 * input = { items:[{pid,opt,qty}], mode, zoneId, slot, address, postcode, city, phone, note, payment }
 */
function computeOrder(db, user, input, { firstOrder = false } = {}) {
  const S = db.shop;
  const err = (code, extra) => ({ ok: false, error: code, ...extra });
  if (!input || !Array.isArray(input.items) || !input.items.length) return err('empty_cart');
  if (input.items.length > 60) return err('too_many_items');

  const lines = [];
  for (const it of input.items) {
    const p = db.products.find((x) => x.id === it.pid);
    if (!p) return err('unknown_product', { pid: it.pid });
    if (!p.available) return err('unavailable', { pid: p.id, name: p.name });
    const qty = Math.floor(Number(it.qty));
    if (!(qty >= 1 && qty <= 50)) return err('bad_qty', { pid: p.id });
    const pp = productPrice(p, it.opt);
    if (!pp) return err('bad_option', { pid: p.id });
    lines.push({ pid: p.id, name: p.name, opt: p.options?.length ? it.opt | 0 : null, optLabel: pp.label, unit: pp.price, qty, total: pp.price * qty });
  }
  const subtotal = lines.reduce((s, l) => s + l.total, 0);

  const mode = input.mode === 'postal' ? 'postal' : 'delivery';
  if (mode === 'delivery' && !S.delivery.enabled) return err('mode_disabled');
  if (mode === 'postal' && !S.postal.enabled) return err('mode_disabled');

  const phone = String(input.phone || '').trim();
  if (phone && !/^[+0-9 ().-]{6,20}$/.test(phone)) return err('bad_phone'); // facultatif, mais valide s'il est donné
  const address = String(input.address || '').trim().slice(0, 200);
  if (address.length < 4) return err('bad_address');
  const postcode = String(input.postcode || '').trim().slice(0, 12);
  const city = String(input.city || '').trim().slice(0, 60);
  const note = String(input.note || '').trim().slice(0, 300);
  const payment = 'cash'; // paiement en espèces uniquement (la carte n'est plus proposée)

  let fee = 0, zone = null, slot = null;
  if (mode === 'delivery') {
    zone = db.zones.find((z) => z.id === input.zoneId);
    if (!zone) return err('bad_zone');
    if (zone.postcodes?.length && postcode && !zone.postcodes.includes(postcode)) return err('postcode_out_of_zone');
    if (subtotal < cents(zone.min)) return err('min_not_reached', { min: cents(zone.min) });
    fee = cents(zone.fee);
    const free = cents(S.delivery.freeFrom);
    if (free > 0 && subtotal >= free) fee = 0;
    slot = input.slot === 'asap' || !input.slot ? 'asap' : String(input.slot);
    if (slot !== 'asap' && !(S.delivery.slots || []).includes(slot)) return err('bad_slot');
  } else {
    if (!/^[A-Za-z0-9 -]{3,12}$/.test(postcode)) return err('bad_postcode');
    if (city.length < 2) return err('bad_city');
    fee = cents(S.postal.fee);
  }

  // Remises
  let welcome = 0;
  if (firstOrder && S.welcome?.enabled && S.welcome.percent > 0) {
    welcome = Math.round((subtotal * Math.min(90, S.welcome.percent)) / 100);
  }
  // Récompense de la roue : consommée seulement si elle apporte réellement quelque chose.
  let rewardDisc = 0, rewardUsed = false; const reward = activeReward(user);
  if (reward) {
    if (reward.type === 'percent') rewardDisc = Math.round((subtotal * Math.min(90, reward.value)) / 100);
    else if (reward.type === 'amount') rewardDisc = Math.min(subtotal, cents(reward.value));
    else if (reward.type === 'freeship' && fee > 0) { fee = 0; rewardUsed = true; }
    if (rewardDisc > 0) rewardUsed = true;
  }
  const discount = Math.min(subtotal, welcome + rewardDisc);
  let total = subtotal - discount + fee;
  const creditUsed = Math.min(Math.max(0, cents(user?.credit || 0)), total);
  total -= creditUsed;

  return {
    ok: true, lines, subtotal, fee, welcome, rewardDisc, reward: rewardUsed ? reward : null, rewardUsed, discount, creditUsed, total,
    mode, zone: zone ? { id: zone.id, name: zone.name } : null, slot,
    address, postcode, city, phone, note, payment,
  };
}

/* ---------- Fidélité ---------- */
const RANKS = [
  { id: 'copper', min: 0 }, { id: 'bronze', min: 2 }, { id: 'silver', min: 5 },
  { id: 'gold', min: 10 }, { id: 'diamond', min: 20 }, { id: 'platinum', min: 35 },
];

/* ---------- Roue des récompenses ---------- */
function pickReward(rewards, rnd = Math.random) {
  const list = (rewards || []).filter((r) => Number(r.chance) > 0);
  const total = list.reduce((s, r) => s + Number(r.chance), 0);
  if (!total) return -1;
  let x = rnd() * total;
  for (const r of list) {
    x -= Number(r.chance);
    if (x < 0) return rewards.indexOf(r);
  }
  return rewards.indexOf(list[list.length - 1]);
}

module.exports = {
  TZ, validateInitData, signInitData, mulberry32, captchaTarget,
  openStatus, today, localParts, cents, computeOrder, activeReward, RANKS, pickReward, toMin,
};
