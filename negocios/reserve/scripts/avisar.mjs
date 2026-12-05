// RES · Avisar: manda un mensaje a tu Telegram con el bot de Reserve.
// n8n lo usa para los avisos (borradores listos, errores), así el token del bot
// vive solo en el .env del servidor y no en n8n.
//
//   node scripts/avisar.mjs <texto en base64>
//   echo "hola" | node scripts/avisar.mjs
import { cargarEnv, env, salir } from './lib.mjs';

cargarEnv();
let texto = process.argv[2] ? Buffer.from(process.argv[2], 'base64').toString('utf8') : '';
if (!texto && !process.stdin.isTTY) {
  for await (const c of process.stdin) texto += c;
}
texto = texto.trim().slice(0, 4000);
if (!texto) salir({ ok: false, motivo: 'No hay texto que mandar' }, 1);

const r = await fetch(`https://api.telegram.org/bot${env('TELEGRAM_BOT_TOKEN')}/sendMessage`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ chat_id: env('TELEGRAM_CHAT_ID'), text: texto, disable_web_page_preview: true }),
});
const json = await r.json().catch(() => ({}));
if (!json.ok) salir({ ok: false, motivo: `Telegram: ${json.description ?? r.status}` }, 1);
salir({ ok: true });
