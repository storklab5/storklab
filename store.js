'use strict';
// Stockage JSON sur disque : écritures atomiques (fichier temporaire + rename), sérialisées.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
// Données : DATA_DIR, sinon le volume Railway s'il y en a un, sinon ./data
const DATA_DIR = path.resolve(process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || path.join(__dirname, 'data'));
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const uid = (n = 8) => crypto.randomBytes(n).toString('hex').slice(0, n);

function seedShop() {
  const now = Date.now();
  const day = 864e5;
  const p = (id, name, cat, price, extra = {}) => ({
    id, name, cat, price, options: [], desc: '', photo: '', video: '',
    available: true, createdAt: now - day * 30, ...extra,
  });
  return {
    shop: {
      name: 'Maison Brasa',
      slogan: 'Burgers & street food · livraison',
      logo: '',
      wordmark: '',
      video: '',
      bgImage: '',
      accent: '#7C5CFF',
      sav: '',
      owner: '',
      hours: { mode: 'auto', h24: false, open: '11:00', close: '23:00' },
      delivery: {
        enabled: true, eta: '25 à 40 min', freeFrom: 30,
        slots: ['19h – 20h', '20h – 21h', '21h – 22h'],
      },
      postal: { enabled: true, fee: 6.9 },
      welcome: { enabled: true, percent: 10 },
      music: { enabled: false, shuffle: true, volume: 0.6, tracks: [], botWelcome: true },
      wheel: {
        enabled: true,
        rewards: [
          { id: 'w1', label: '-10 %', type: 'percent', value: 10, chance: 20, color: '#7C5CFF' },
          { id: 'w2', label: 'Livraison offerte', type: 'freeship', value: 0, chance: 15, color: '#22C55E' },
          { id: 'w3', label: 'Perdu', type: 'none', value: 0, chance: 30, color: '#3F3F46' },
          { id: 'w4', label: '2 € offerts', type: 'credit', value: 2, chance: 15, color: '#F59E0B' },
          { id: 'w5', label: '-5 €', type: 'amount', value: 5, chance: 5, color: '#EC4899' },
          { id: 'w6', label: 'Retente demain', type: 'none', value: 0, chance: 15, color: '#27272A' },
        ],
      },
    },
    categories: [
      { id: 'burgers', name: 'Burgers' },
      { id: 'sides', name: 'Accompagnements' },
      { id: 'desserts', name: 'Desserts' },
      { id: 'drinks', name: 'Boissons' },
    ],
    products: [
      p('classic', 'Le Classique', 'burgers', 9.5, {
        desc: 'Steak haché frais 150 g, cheddar affiné, oignons confits, pickles, sauce maison, pain brioché toasté.',
        options: [{ label: 'Simple', price: 9.5 }, { label: 'Double', price: 12.5 }, { label: 'Menu', price: 14 }],
        createdAt: now - day * 60,
      }),
      p('smoky', 'Smoky Bacon', 'burgers', 11.9, {
        desc: 'Bœuf, bacon croustillant, cheddar fumé, sauce barbecue fumée, oignons frits.',
        createdAt: now - day * 45,
      }),
      p('veggie', 'Veggie Crispy', 'burgers', 10.5, {
        desc: 'Galette croustillante pois chiches & légumes, avocat, salade, tomate, sauce yaourt-herbes.',
        createdAt: now - day * 3,
      }),
      p('fries', 'Frites maison', 'sides', 3.5, {
        desc: 'Pommes de terre fraîches coupées main, double cuisson, fleur de sel.',
        options: [{ label: 'Moyenne', price: 3.5 }, { label: 'Grande', price: 4.5 }],
        createdAt: now - day * 50,
      }),
      p('cookie', 'Cookie cœur fondant', 'desserts', 3.9, {
        desc: 'Cookie au beurre noisette, cœur chocolat noir coulant. Servi tiède.',
        available: false, createdAt: now - day * 2,
      }),
      p('lemonade', 'Citronnade maison', 'drinks', 3.5, {
        desc: 'Citrons pressés, menthe fraîche, sucre de canne. 50 cl.',
        createdAt: now - day * 40,
      }),
    ],
    zones: [
      { id: 'centre', name: 'Centre-ville', fee: 2.5, min: 15, postcodes: [] },
      { id: 'peri', name: 'Périphérie', fee: 4, min: 20, postcodes: [] },
    ],
    reviews: [],
  };
}

class JsonFile {
  constructor(name, seed) {
    this.file = path.join(DATA_DIR, name);
    this.queue = Promise.resolve();
    if (!fs.existsSync(this.file)) {
      this.data = typeof seed === 'function' ? seed() : seed;
      fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2));
    } else {
      this.data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    }
  }
  save() {
    const snapshot = JSON.stringify(this.data, null, 2);
    this.queue = this.queue.then(async () => {
      const tmp = this.file + '.' + uid(4) + '.tmp';
      await fs.promises.writeFile(tmp, snapshot);
      await fs.promises.rename(tmp, this.file);
    }).catch((e) => console.error('[store] write error', this.file, e));
    return this.queue;
  }
}

const shopDb = new JsonFile('shop.json', seedShop);
const ordersDb = new JsonFile('orders.json', []);
const usersDb = new JsonFile('users.json', {});

// Migrations douces (si un ancien shop.json n'a pas certaines clés)
function migrate() {
  const seed = seedShop();
  const s = shopDb.data;
  s.shop = { ...seed.shop, ...s.shop };
  for (const k of ['hours', 'delivery', 'postal', 'welcome', 'music', 'wheel']) {
    s.shop[k] = { ...seed.shop[k], ...(s.shop[k] || {}) };
  }
  s.categories ||= []; s.products ||= []; s.zones ||= []; s.reviews ||= [];
  // Relances publiées sur un canal Telegram (gérées depuis /admin dans le bot)
  s.relances ||= { channel: process.env.CHANNEL_ID || '', messages: [] };
  if (!s.relances.channel && process.env.CHANNEL_ID) s.relances.channel = process.env.CHANNEL_ID;
  // Le support s'appelle désormais @storkindustrysupport : on corrige l'ancien @staff des messages du /start
  for (const k of ['startMsg', 'startMsgEn']) if (s.shop[k]) s.shop[k] = s.shop[k].replace(/@staff\b/gi, '@storkindustrysupport');
}
migrate();

// Sauvegarde complète (boutique, commandes, clients, fichiers envoyés) en un seul fichier .gz
async function makeBackup(maxFile = Infinity) {
  const zlib = require('zlib');
  const files = {}; let skipped = 0;
  for (const f of await fs.promises.readdir(UPLOAD_DIR).catch(() => [])) {
    const st = await fs.promises.stat(path.join(UPLOAD_DIR, f)).catch(() => null);
    if (!st || !st.isFile()) continue;
    if (st.size > maxFile) { skipped++; continue; }
    files[f] = (await fs.promises.readFile(path.join(UPLOAD_DIR, f))).toString('base64');
  }
  const json = JSON.stringify({ kind: 'tgshop-backup', v: 1, at: Date.now(), shop: shopDb.data, orders: ordersDb.data, users: usersDb.data, files });
  return { gz: zlib.gzipSync(json), skipped, n: Object.keys(files).length };
}
// Telegram : un bot ne relit que des fichiers ≤ 20 Mo → on retire les gros médias si besoin
async function makeBackupForTelegram() {
  let b = await makeBackup();
  if (b.gz.length > 19 * 1024 * 1024) b = await makeBackup(3 * 1024 * 1024);
  return b;
}

module.exports = { DATA_DIR, UPLOAD_DIR, shopDb, ordersDb, usersDb, uid, seedShop, migrate, makeBackupForTelegram };
