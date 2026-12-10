// Crée un fichier de sauvegarde depuis le dossier data/ de CE PC, sans lancer le bot.
// Usage : npm run backup   → puis envoie le fichier créé au bot (en ligne) et appuie sur « Restaurer ».
const fs = require('fs');
const path = require('path');
const { DATA_DIR, shopDb, ordersDb, usersDb, makeBackupForTelegram } = require('../store');

(async () => {
  const b = await makeBackupForTelegram();
  const name = `sauvegarde-boutique-${new Date().toISOString().slice(0, 10)}.gz`;
  const out = path.resolve(process.cwd(), name);
  fs.writeFileSync(out, b.gz);
  console.log(`\n✅ Sauvegarde créée depuis ${DATA_DIR}`);
  console.log(`   Boutique « ${shopDb.data.shop.name} » · ${shopDb.data.products.length} produit(s) · ${ordersDb.data.length} commande(s) · ${Object.keys(usersDb.data).length} client(s) · ${b.n} fichier(s)`);
  if (b.skipped) console.log(`   ⚠️  ${b.skipped} gros média(s) (> 3 Mo) non inclus : renvoie-les depuis l'espace gérant.`);
  console.log(`\n📁 Fichier : ${out}`);
  console.log('👉 Envoie ce fichier à ton bot dans Telegram, puis appuie sur « ✅ Oui, restaurer ».\n');
})();
