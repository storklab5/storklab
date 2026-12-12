'use strict';
// Test navigateur optionnel (nécessite Playwright : npm i -D playwright && npx playwright install chromium).
// Simule Telegram (initData signé) et parcourt : splash → captcha → roue → panier → commande → statut → avis → gérant.
// Usage : node test/ui.e2e.js [dossier_captures]
const os = require('os');
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');

const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'tgshop-ui-'));
Object.assign(process.env, { DATA_DIR: DATA, BOT_TOKEN: '123456:TEST_TOKEN_abcdefghijklmnopqrstuvw', BOT_DRY_RUN: '1', ADMIN_PASSWORD: 'secret-pass', OWNER_CHAT_ID: '999', WEBAPP_URL: 'https://shop.example.com' });
const { app, botApi } = require('../server');
const core = require('../core');
const { shopDb } = require('../store');
const { chromium } = require('playwright');

const SHOTS = process.argv[2] || path.join(DATA, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
shopDb.data.shop.hours.mode = 'open'; // pour que le test ne dépende pas de l'heure

const stub = (u) => `window.Telegram={WebApp:{initData:${JSON.stringify(core.signInitData(u, process.env.BOT_TOKEN))},initDataUnsafe:{user:${JSON.stringify(u)}},
  ready(){},expand(){},isVersionAtLeast(){return true},setHeaderColor(){},setBackgroundColor(){},setBottomBarColor(){},disableVerticalSwipes(){},onEvent(){},
  BackButton:{show(){},hide(){},onClick(){}},HapticFeedback:{impactOccurred(){},notificationOccurred(){},selectionChanged(){}},
  openTelegramLink(u){(window.__links||(window.__links=[])).push(u)}}};`;

async function page(browser, base, user, q = '') {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, hasTouch: false, locale: 'fr-FR' });
  await ctx.route('https://telegram.org/**', (r) => r.fulfill({ contentType: 'text/javascript', body: user ? stub(user) : '' }));
  await ctx.route('https://fonts.googleapis.com/**', (r) => r.fulfill({ contentType: 'text/css', body: '' }));
  const p = await ctx.newPage();
  p.errors = [];
  p.on('pageerror', (e) => p.errors.push(e.message));
  p.on('console', (m) => { if (m.type() === 'error' && !/favicon/.test(m.text())) p.errors.push(m.text()); });
  await p.goto(base + '/' + q);
  return p;
}
const shot = (p, n) => p.screenshot({ path: path.join(SHOTS, n + '.png') });

(async () => {
  const srv = app.listen(0); await new Promise((r) => srv.once('listening', r));
  const base = 'http://127.0.0.1:' + srv.address().port;
  const browser = await chromium.launch();
  try {
    /* ---- Mode démo (hors Telegram) ---- */
    const d = await page(browser, base, null);
    await d.waitForTimeout(900); await shot(d, '00-splash');
    await d.click('#spEnter.in', { timeout: 15000 }); await d.waitForSelector('#splash', { state: 'detached', timeout: 8000 });
    await d.waitForTimeout(1200);
    assert.ok(await d.isVisible('.demo'), 'bandeau démo');
    if (await d.isVisible('#wheelModal.on')) { await shot(d, '01-demo-wheel'); await d.click('#wheelModal .xbtn'); }
    await d.waitForTimeout(500); await shot(d, '02-demo-shop');
    await d.click('#tab-profile'); await d.waitForTimeout(800); await shot(d, '03-demo-profile');
    assert.ok((await d.textContent('#v-profile')).includes('Or'), 'rang Or en démo');
    await d.click('#tab-history'); await d.waitForTimeout(800); await shot(d, '04-demo-history');
    assert.equal(d.errors.length, 0, d.errors.join('\n'));
    await d.context().close();

    /* ---- Vrai mode : client Alice ---- */
    const U = { id: 4242, first_name: 'Alice', username: 'alice', language_code: 'fr' };
    const p = await page(browser, base, U);
    let seed = null;
    p.on('response', async (r) => { if (r.url().endsWith('/api/captcha/new')) seed = (await r.json()).seed; });
    await p.click('#spEnter.in', { timeout: 15000 }); await p.waitForSelector('#splash', { state: 'detached', timeout: 8000 });
    await p.waitForSelector('#capModal.on'); await p.waitForTimeout(600);
    await shot(p, '10-captcha');
    // Résolution du puzzle : on glisse la poignée jusqu'à la position cible
    const tx = core.captchaTarget(seed).x;
    const h = await p.$('#capSlider .hdl'); const hb = await h.boundingBox(); const sb = await (await p.$('#capSlider')).boundingBox();
    const max = sb.width - hb.width; const ratio = tx / ((300 - 44) / 300);
    await p.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2); await p.mouse.down();
    for (let i = 1; i <= 20; i++) await p.mouse.move(hb.x + hb.width / 2 + (ratio * max * i) / 20, hb.y + hb.height / 2 + (i % 3));
    await shot(p, '11-captcha-drag');
    await p.mouse.up();
    await p.waitForSelector('#capModal.on', { state: 'detached' }).catch(() => {});
    await p.waitForFunction(() => !document.querySelector('#capModal.on'), null, { timeout: 5000 });
    // Roue du jour
    await p.waitForSelector('#wheelModal.on', { timeout: 4000 }); await p.waitForTimeout(500);
    await shot(p, '12-wheel');
    await p.click('#wBtn'); await p.waitForTimeout(2500); await shot(p, '13-wheel-spinning');
    await p.waitForFunction(() => document.querySelector('#wBtn').dataset.act === 'wheel-close', null, { timeout: 9000 });
    await p.waitForTimeout(300); await shot(p, '14-wheel-result');
    await p.click('#wBtn'); await p.waitForTimeout(400);
    await shot(p, '15-shop');
    // Recherche live + chips
    await p.fill('#q', 'frite'); await p.waitForTimeout(300);
    assert.equal(await p.locator('#grid .pc').count(), 1);
    await p.fill('#q', ''); await p.click('#chips [data-id="burgers"]'); await p.waitForTimeout(300);
    assert.equal(await p.locator('#grid .pc').count(), 3);
    await p.click('#chips [data-id="all"]');
    // Ajout rapide (produit sans option)
    await p.click('#grid .pc[data-id="smoky"] .plus'); await p.waitForTimeout(900);
    await shot(p, '16-added');
    // Fiche produit avec options
    await p.click('#grid .pc[data-id="classic"] h3'); await p.waitForTimeout(700);
    await p.click('#pOpts .opt:nth-child(3)'); await p.click('[data-act="pqty"][data-d="1"]');
    await shot(p, '17-product');
    assert.match(await p.textContent('#dock'), /28,00/);
    await p.click('#dock .btn'); await p.waitForTimeout(1000);
    assert.equal(await p.textContent('#cartCnt'), '3');
    // Tri + filtres
    await p.click('[data-act="sort"]'); await p.waitForTimeout(400); await shot(p, '18-sort');
    await p.click('[data-act="set-sort"][data-v="asc"]'); await p.waitForTimeout(400);
    await p.click('[data-act="filters"]'); await p.waitForTimeout(400); await shot(p, '19-filters');
    await p.click('[data-f="apply"]'); await p.waitForTimeout(300);
    // Panier
    await p.click('#tab-cart'); await p.waitForTimeout(700);
    await p.click('[data-act="zone"][data-id="centre"]'); await p.waitForTimeout(200);
    await p.click('[data-act="slot"][data-v="20h – 21h"]');
    await p.click('#orderBtn'); await p.waitForTimeout(400); // adresse manquante → erreur
    assert.ok(await p.$('.inp.err'), 'champs en erreur');
    assert.ok(await p.$('[data-info="address"].err') && !(await p.$('[data-info="phone"].err')), 'téléphone facultatif');
    await p.fill('[data-info="address"]', '12 rue des Lilas, 3e étage');
    await p.fill('[data-info="phone"]', '06 12 34 56 78');
    await p.fill('[data-info="note"]', 'Digicode 1234');
    assert.equal(await p.$('[data-act="pay"][data-v="card"]'), null, 'paiement par carte retiré');
    await shot(p, '20-cart'); await p.evaluate(() => window.scrollTo(0, 99999)); await p.waitForTimeout(300); await shot(p, '21-cart-bottom');
    await p.click('#orderBtn'); await p.waitForSelector('.confirm'); await p.waitForTimeout(900);
    await shot(p, '22-confirm');
    const notif = [...botApi.outbox].reverse().find((m) => m.payload.chat_id === '999' || m.payload.chat_id === 999);
    assert.match(notif.payload.text, /Commande #1001/);
    console.log('  notif gérant :\n' + notif.payload.text.replace(/<[^>]+>/g, '').split('\n').map((l) => '    | ' + l).join('\n'));
    // Le gérant fait avancer la commande depuis le bot
    const { ordersDb } = require('../store');
    const oid = ordersDb.data[0].id;
    await botApi.applyStatus(oid, 'accepted', 999); await botApi.applyStatus(oid, 'enroute', 999);
    await p.click('[data-act="tab"][data-tab="history"]'); await p.waitForTimeout(900);
    await shot(p, '23-history-enroute');
    await botApi.applyStatus(oid, 'delivered', 999);
    await p.click('#tab-shop'); await p.click('#tab-history'); await p.waitForTimeout(900);
    await shot(p, '24-history-delivered');
    await p.click('[data-act="rate"][data-p="classic"]'); await p.waitForTimeout(500);
    await p.click('[data-act="rstar"][data-v="4"]'); await p.fill('#rText', 'Super burger, livré chaud !');
    await shot(p, '25-rate');
    await p.click('#rSend'); await p.waitForTimeout(800);
    assert.ok((await p.textContent('#v-history')).includes('noté ✓'));
    // Contact
    await p.click('#tab-contact'); await p.waitForTimeout(500);
    await p.fill('#cMsg', 'Bonjour, vous avez des sauces à part ?'); await p.click('[data-act="csend"]'); await p.waitForTimeout(800);
    await shot(p, '26-contact');
    const fw = [...botApi.outbox].reverse().find((m) => String(m.payload.chat_id) === '999');
    assert.match(fw.payload.text, /sauces/);
    // Le gérant répond dans Telegram → la réponse apparaît dans la mini-app
    await botApi.bot.handleUpdate({ update_id: 90001, message: { message_id: 901, date: Math.floor(Date.now() / 1000), chat: { id: 999, type: 'private' }, from: { id: 999, is_bot: false, first_name: 'Patron' }, text: 'Oui ! Sauce maison à 1€ 🙂', reply_to_message: { message_id: 5, date: 0, chat: { id: 999, type: 'private' }, text: fw.payload.text.replace(/<[^>]+>/g, '') } } });
    await p.waitForFunction(() => document.querySelector('#chat').textContent.includes('Sauce maison'), null, { timeout: 9000 });
    await p.waitForTimeout(600); await shot(p, '26b-contact-reply');
    // Profil + langue arabe (RTL)
    await p.click('#tab-profile'); await p.waitForTimeout(700); await shot(p, '27-profile');
    await p.click('#v-profile [data-act="lang"]'); await p.waitForTimeout(400); await p.click('[data-act="set-lang"][data-v="ar"]'); await p.waitForTimeout(700);
    assert.equal(await p.getAttribute('html', 'dir'), 'rtl');
    await p.click('#tab-shop'); await p.waitForTimeout(700); await shot(p, '28-shop-ar');
    await p.click('[data-act="lang"]'); await p.waitForTimeout(400); await p.click('[data-act="set-lang"][data-v="fr"]'); await p.waitForTimeout(300);
    assert.equal(p.errors.length, 0, p.errors.join('\n'));
    await p.context().close();

    /* ---- Gérant ---- */
    const O = { id: 999, first_name: 'Patron', username: 'patron', language_code: 'fr' };
    const { usersDb } = require('../store'); usersDb.data['999'] = { ...(usersDb.data['999'] || {}), id: '999', verified: true, favs: [], notif: {}, wheel: { last: core.today() } };
    const a = await page(browser, base, O, '?admin=1');
    await a.click('#spEnter.in', { timeout: 15000 }); await a.waitForSelector('#splash', { state: 'detached', timeout: 8000 });
    // Gérant reconnu par son ID Telegram : entrée directe, sans mot de passe
    await a.waitForSelector('body.admin'); await a.waitForTimeout(900);
    await shot(a, '30-admin-shop');
    // Écran Commandes : passer la commande #1001 (livrée) n'est plus possible, on vérifie la liste + stats
    await a.click('#abar [data-act="admin-orders"]'); await a.waitForSelector('#editor .kpis'); await a.waitForTimeout(500);
    await a.click('#editor [data-act="ao-filter"][data-v="all"]'); await a.waitForTimeout(600);
    await shot(a, '29-admin-orders');
    assert.ok((await a.textContent('#editor')).includes('#1001'));
    // Supprimer une commande livrée : 1er appui = confirmation, 2e = suppression
    const nDel = await a.$$eval('#editor [data-act="ao-delete"]', (x) => x.length);
    assert.ok(nDel >= 1, 'bouton supprimer sur les commandes terminées');
    await a.click('#editor [data-act="ao-delete"]'); await a.waitForTimeout(250);
    assert.match(await a.textContent('#editor [data-act="ao-delete"]'), /Confirmer/);
    await shot(a, '29b-admin-order-delete');
    await a.click('#editor [data-act="ao-delete"]'); await a.waitForTimeout(900);
    assert.equal(await a.$$eval('#editor [data-act="ao-delete"]', (x) => x.length), nDel - 1);
    await a.click('#editor [data-act="ed-close"]'); await a.waitForTimeout(400);
    await a.click('.pc[data-id="veggie"] .edit-pen'); await a.waitForTimeout(700); await shot(a, '31-admin-product');
    await a.fill('#editor [data-k="p.name"]', 'Veggie Crispy XL');
    await a.click('#editor .ed-head [data-act="p-save"]'); await a.waitForTimeout(900);
    assert.ok((await a.textContent('#grid')).includes('Veggie Crispy XL'));
    await a.click('#abar [data-act="settings"]'); await a.waitForTimeout(700); await shot(a, '32-admin-settings');
    await a.click('#editor .presets button:nth-child(5)'); await a.waitForTimeout(200);
    await a.click('details[data-sec="identity"] summary');
    await a.click('details[data-sec="wheel"] summary'); await a.waitForTimeout(300);
    await a.fill('[data-k="shop.wheel.rewards.2.chance"]', '10'); await a.dispatchEvent('[data-k="shop.wheel.rewards.2.chance"]', 'change'); await a.waitForTimeout(300);
    await a.$eval('details[data-sec="wheel"]', (e) => e.scrollIntoView());
    await shot(a, '33-admin-wheel');
    await a.click('details[data-sec="wheel"] summary');
    await a.click('details[data-sec="music"] summary'); await a.waitForTimeout(300);
    await a.$eval('details[data-sec="music"]', (e) => e.scrollIntoView()); await shot(a, '34-admin-music');
    await a.click('#editor .ed-head [data-act="s-save"]'); await a.waitForTimeout(900);
    assert.equal(shopDb.data.shop.accent, '#F59E0B');
    assert.equal(shopDb.data.shop.wheel.rewards[2].chance, 10);
    await shot(a, '35-admin-after');
    assert.equal(a.errors.filter((e) => !/403/.test(e)).length, 0, a.errors.join('\n'));
    console.log('UI OK — captures dans', SHOTS);
  } catch (e) { console.error('UI FAIL', e); process.exitCode = 1; }
  finally { await browser.close(); srv.close(); }
})();
