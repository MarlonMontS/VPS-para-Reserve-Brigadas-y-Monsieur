// RES · Reels de la semana: cada sábado en la noche CODE ART (reels/code-art,
// el repo de Marlon) hace con Claude Code, sin preguntas y uno tras otro, los
// reels de la semana siguiente (lunes a domingo, REELS_HORAS cada día). Cada
// reel queda en reserve_posts como borrador en las tres redes (una fila por
// red, con el mismo video). Al terminar te llegan todos juntos por Telegram,
// cada uno con su video, y al final un botón para aprobar la semana completa.
//
//   node scripts/reels.mjs                      # la semana que empieza el próximo lunes
//   node scripts/reels.mjs --semana 2026-12-14  # la semana que empieza ese lunes
//   node scripts/reels.mjs 2026-12-15           # solo ese día
//   node scripts/reels.mjs --limpiar            # solo borra videos que ya no hacen falta
//
// Se puede volver a correr: salta los reels que ya existen. n8n lo lanza
// aparte (tarda ~35 min por reel, ~8 h la semana) y el propio script te avisa
// por Telegram de lo que salió y de lo que falló.
import { existsSync, readFileSync, writeFileSync, rmSync, statSync, readdirSync, openSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { RAIZ, cargarEnv, env, supabase, telegram, salir } from './lib.mjs';
import { mandarReel, botonesSemanaReels } from './revision.mjs';

cargarEnv();
const CODE_ART = process.env.CODE_ART_DIR || join(RAIZ, 'reels', 'code-art');
const MODELO = process.env.REELS_MODELO || 'claude-sonnet-5-5';
const HORAS = (process.env.REELS_HORAS || '11:00,17:00').split(',').map((h) => h.trim()).filter(Boolean);
const REDES = ['instagram', 'facebook', 'tiktok'];
const OFFSET = '-06:00'; // Ciudad de México
const BUCKET = 'reels';
const MAX_MIN = Number(process.env.REELS_MAX_MIN || 100); // por reel
// Una semana son ~14 videos en el bucket a la vez: se comprimen los de más de 30 MB
// (y Supabase no acepta archivos de más de 50 MB).
const MAX_MB = Number(process.env.REELS_MAX_MB || 30);
const args = process.argv.slice(2);
const CANDADO = join(RAIZ, 'logs', 'reels.candado');

const avisar = (texto) => telegram('sendMessage', { chat_id: env('TELEGRAM_CHAT_ID'), text: texto }).catch(() => {});

// Igual que la fábrica semanal: el próximo lunes (si hoy es lunes, el de la otra semana).
function lunesSiguiente() {
  const hoy = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Mexico_City' }));
  const d = new Date(Date.UTC(hoy.getFullYear(), hoy.getMonth(), hoy.getDate()));
  d.setUTCDate(d.getUTCDate() + (((8 - d.getUTCDay()) % 7) || 7));
  return d.toISOString().slice(0, 10);
}
const masDias = (dia, n) => new Date(Date.parse(`${dia}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

// Si el proceso del candado ya no existe (se cayó o reinició el servidor), no estorba.
function hayOtraCorrida() {
  if (!existsSync(CANDADO)) return false;
  const pid = Number(readFileSync(CANDADO, 'utf8'));
  try { process.kill(pid, 0); return pid !== process.pid; } catch { return false; }
}

// ------------------------------------------------------- Supabase Storage
function storage(ruta, { method = 'GET', body, headers = {} } = {}) {
  const key = env('SUPABASE_SERVICE_KEY');
  return fetch(`${env('SUPABASE_URL').replace(/\/$/, '')}/storage/v1/${ruta}`, {
    method, body,
    headers: { apikey: key, ...(key.startsWith('eyJ') ? { Authorization: `Bearer ${key}` } : {}), ...headers },
  });
}

async function asegurarBucket() {
  const r = await storage(`bucket/${BUCKET}`);
  if (r.ok) return;
  const c = await storage('bucket', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: BUCKET, name: BUCKET, public: true, file_size_limit: 50 * 1024 * 1024, allowed_mime_types: ['video/mp4', 'image/jpeg'] }),
  });
  if (!c.ok) throw new Error(`No pude crear el bucket ${BUCKET}: ${c.status} ${await c.text()}`);
}

async function subir(ruta, archivo, tipo) {
  const r = await storage(`object/${BUCKET}/${ruta}`, {
    method: 'POST', body: readFileSync(archivo), headers: { 'Content-Type': tipo, 'x-upsert': 'true' },
  });
  if (!r.ok) throw new Error(`No pude subir ${ruta}: ${r.status} ${await r.text()}`);
  return `${env('SUPABASE_URL').replace(/\/$/, '')}/storage/v1/object/public/${BUCKET}/${ruta}`;
}

// Borra del bucket los videos cuyos posts ya salieron o se descartaron, y las
// carpetas de salida/ de más de 30 días (el proyecto se queda, el mp4 no).
async function limpiar() {
  const filas = await supabase(`reserve_posts?formato=eq.reel&select=estado,media_urls,fecha_hora&fecha_hora=gte.${encodeURIComponent(new Date(Date.now() - 60 * 864e5).toISOString())}`);
  const porCarpeta = new Map();
  for (const f of filas) {
    const m = /\/reels\/([^/]+)\//.exec(f.media_urls?.[0] ?? '');
    if (!m) continue;
    const vivo = ['borrador', 'aprobado', 'publicando'].includes(f.estado) ||
      (f.estado === 'error' && Date.now() - new Date(f.fecha_hora) < 7 * 864e5);
    porCarpeta.set(m[1], (porCarpeta.get(m[1]) ?? false) || vivo);
  }
  let borradas = 0;
  for (const [carpeta, vivo] of porCarpeta) {
    if (vivo) continue;
    const r = await storage(`object/list/${BUCKET}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prefix: `${carpeta}/`, limit: 100 }) });
    const objetos = r.ok ? await r.json() : [];
    if (!objetos.length) continue;
    await storage(`object/${BUCKET}`, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prefixes: objetos.map((o) => `${carpeta}/${o.name}`) }) });
    borradas++;
  }
  const salida = join(CODE_ART, 'salida');
  let viejas = 0;
  if (existsSync(salida)) {
    for (const d of readdirSync(salida)) {
      const p = join(salida, d);
      if (Date.now() - statSync(p).mtimeMs > 30 * 864e5) { rmSync(p, { recursive: true, force: true }); viejas++; }
    }
  }
  return { videos_borrados: borradas, salidas_viejas: viejas };
}

// --------------------------------------------------------------- un reel
async function temasUsados() {
  const archivo = join(CODE_ART, 'temas-usados.md');
  const delArchivo = existsSync(archivo) ? readFileSync(archivo, 'utf8').split('\n').filter((l) => l.startsWith('- ')).map((l) => l.slice(2)) : [];
  const deLaBase = (await supabase('reserve_posts?formato=eq.reel&red=eq.instagram&select=hook&order=fecha_hora.desc&limit=200').catch(() => []))
    .map((p) => p.hook).filter(Boolean);
  return [...new Set([...delArchivo, ...deLaBase])];
}

function correrClaude(pedido, log) {
  return new Promise((resolver) => {
    const bin = process.env.CLAUDE_BIN || join(homedir(), '.local/bin/claude');
    const salidaLog = openSync(log, 'w');
    const hijo = spawn(bin, ['-p', pedido, '--model', MODELO, '--output-format', 'json',
      '--allowedTools', 'Bash,Read,Write,Edit,Glob,Grep,WebSearch,WebFetch'], {
      cwd: CODE_ART, stdio: ['ignore', 'pipe', salidaLog],
    });
    let out = '';
    hijo.stdout.on('data', (d) => (out += d));
    const reloj = setTimeout(() => hijo.kill('SIGTERM'), MAX_MIN * 60_000);
    hijo.on('close', (codigo) => {
      clearTimeout(reloj);
      let r = {};
      try { r = JSON.parse(out); } catch { r = { is_error: true, result: `Claude terminó con código ${codigo} sin respuesta (¿más de ${MAX_MIN} min?)` }; }
      resolver(r);
    });
  });
}

// Comprime el video si pasa de MAX_MB (el bucket no acepta más de 50 MB).
function aligerar(mp4) {
  if (statSync(mp4).size <= MAX_MB * 1e6) return mp4;
  const ligero = mp4.replace(/\.mp4$/, '-ligero.mp4');
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', mp4, '-c:v', 'libx264', '-crf', '24', '-preset', 'medium',
    '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', ligero]);
  return ligero;
}

async function hacerReel(dia, hora, usados) {
  const pedido = `Hazme un video para el proyecto Reserve, en español mexicano y estilo CODE ART.
Elige tú el tema: historia, tradiciones o curiosidades de las bodas, o algo útil para quien organiza su boda.
No repitas ninguno de estos temas (ni uno muy parecido):
${usados.map((t) => `- ${t}`).join('\n') || '- (ninguno)'}

Igual que con los videos de Reserve que ya hiciste de jalón: no me preguntes ni me pidas aprobar nada, confío en tu
criterio. Sigue METODO.md completo, revisando tú cada escena, y termina con el render final en calidad completa,
flyer.jpg y descripciones.md en salida/. Nunca menciones precios ni montos. Apunta el tema en temas-usados.md.
Además, en la misma carpeta de salida/, escribe publicar.json con este formato exacto:
{"titulo": "<el tema en una línea>", "instagram": "<texto listo para Instagram>", "facebook": "<texto listo para Facebook>", "tiktok": "<texto listo para TikTok>"}
Cada texto es el de descripciones.md para esa red, sin títulos ni markdown, con sus hashtags (en TikTok, sin el comentario fijado).
No uses git ni publiques nada. Al final responde solo con la ruta de la carpeta de salida/.`;
  const log = join(RAIZ, 'logs', `reel-${dia}-${hora.replace(':', '')}.log`);
  const inicio = Date.now();
  const r = await correrClaude(pedido, log);
  const minutos = Math.round((Date.now() - inicio) / 60000);
  if (r.is_error) throw new Error(`${String(r.result ?? '').slice(0, 300)} (${minutos} min, ${(r.total_cost_usd ?? 0).toFixed(2)} USD)`);

  const carpeta = String(r.result ?? '').trim().split('\n').map((l) => l.trim()).reverse().find((l) => l.includes('salida/'))
    ?.replace(/[`"'*]/g, '').replace(/\/$/, '');
  const dir = carpeta?.startsWith('/') ? carpeta : join(CODE_ART, carpeta ?? '');
  if (!carpeta || !existsSync(dir)) throw new Error(`No encontré la carpeta de salida en la respuesta: ${String(r.result).slice(-200)}`);
  const nombre = dir.split('/').pop();
  const archivos = readdirSync(dir);
  const mp4 = archivos.find((f) => f.endsWith('.mp4') && !f.endsWith('-ligero.mp4'));
  if (!mp4) throw new Error(`${nombre}: no hay video en salida/`);
  if (!archivos.includes('publicar.json')) throw new Error(`${nombre}: falta publicar.json`);
  const textos = JSON.parse(readFileSync(join(dir, 'publicar.json'), 'utf8'));
  for (const red of REDES) if (!String(textos[red] ?? '').trim()) throw new Error(`${nombre}: publicar.json no trae el texto de ${red}`);

  const video = await subir(`${nombre}/${nombre}.mp4`, aligerar(join(dir, mp4)), 'video/mp4');
  const flyer = archivos.includes('flyer.jpg') ? await subir(`${nombre}/flyer.jpg`, join(dir, 'flyer.jpg'), 'image/jpeg') : null;
  const filas = REDES.map((red) => ({
    fecha_hora: `${dia}T${hora}:00${OFFSET}`,
    red,
    formato: 'reel',
    venue: null,
    hook: String(textos.titulo ?? nombre).trim(),
    copy: String(textos[red]).trim(),
    idea_visual: `CODE ART · ${nombre}`,
    media_urls: flyer ? [video, flyer] : [video],
    estado: 'borrador',
  }));
  const creados = await supabase('reserve_posts', { method: 'POST', body: filas, prefer: 'return=representation' });
  return { filas: creados, tema: filas[0].hook, carpeta: nombre, minutos, costo_usd: Number((r.total_cost_usd ?? 0).toFixed(2)) };
}

// ------------------------------------------------------------------ flujo
if (args.includes('--limpiar')) salir({ ok: true, ...(await limpiar()) });

if (hayOtraCorrida()) salir({ ok: false, motivo: 'Ya hay una corrida de reels en curso.' }, 1);
mkdirSync(join(RAIZ, 'logs'), { recursive: true });
writeFileSync(CANDADO, String(process.pid));
// salir() corta el proceso al momento: el candado se quita antes.
const terminar = (r, codigo = 0) => { rmSync(CANDADO, { force: true }); salir(r, codigo); };
const soloDia = args.find((a) => /^\d{4}-\d{2}-\d{2}$/.test(a) && args[args.indexOf(a) - 1] !== '--semana');
const lunes = args.includes('--semana') && /^\d{4}-\d{2}-\d{2}$/.test(args[args.indexOf('--semana') + 1] ?? '')
  ? args[args.indexOf('--semana') + 1] : lunesSiguiente();
const dias = soloDia ? [soloDia] : Array.from({ length: 7 }, (_, i) => masDias(lunes, i));
const periodo = soloDia ? `del ${soloDia}` : `de la semana del ${lunes}`;
const hechos = [];
const errores = [];
try {
  if (!existsSync(join(CODE_ART, 'METODO.md'))) throw new Error(`No está CODE ART en ${CODE_ART} (ver docs/GUIA.md).`);
  if (!process.env.ELEVENLABS_API_KEY) throw new Error('Falta ELEVENLABS_API_KEY en el .env');
  await asegurarBucket();
  const limpieza = await limpiar().catch((e) => ({ error: e.message }));
  const ya = await supabase(`reserve_posts?formato=eq.reel&red=eq.instagram&select=fecha_hora&fecha_hora=gte.${dias[0]}T00:00:00${encodeURIComponent(OFFSET)}&fecha_hora=lte.${dias.at(-1)}T23:59:59${encodeURIComponent(OFFSET)}`);
  const ocupadas = new Set(ya.map((p) => new Date(p.fecha_hora).getTime()));
  const listos = [];
  for (const dia of dias) {
    for (const hora of HORAS) {
      if (ocupadas.has(new Date(`${dia}T${hora}:00${OFFSET}`).getTime())) continue; // ya hecho
      try {
        const { filas, ...r } = await hacerReel(dia, hora, await temasUsados());
        listos.push(filas);
        hechos.push({ dia, hora, ...r });
      } catch (e) {
        errores.push({ dia, hora, error: e.message });
        // Si se acabó el saldo o el límite de gasto, los demás también fallarían.
        if (/credit balance|usage limits|quota|insufficient/i.test(e.message)) {
          errores.push({ error: 'Me detuve: se acabó el saldo o el límite de gasto.' });
          break;
        }
      }
    }
    if (errores.at(-1)?.error?.startsWith('Me detuve')) break;
  }

  // Todo junto al final (nada de mensajes en la madrugada).
  if (listos.length) {
    await avisar(`🎬 Reserve: ${listos.length} ${listos.length === 1 ? 'reel listo' : 'reels listos'} ${periodo}. Velos y descarta los que no te gusten; al final viene el botón para aprobar todos.`);
    for (const filas of listos) await mandarReel(filas).catch((e) => errores.push({ telegram: e.message }));
    if (!soloDia) {
      await telegram('sendMessage', {
        chat_id: env('TELEGRAM_CHAT_ID'),
        text: `Reels de la semana del ${lunes}: ¿apruebo todos los que siguen en borrador (Instagram, Facebook y TikTok)?`,
        reply_markup: botonesSemanaReels(lunes),
      }).catch((e) => errores.push({ telegram: e.message }));
    }
  }
  const fallas = errores.filter((e) => e.dia);
  const detenido = errores.some((e) => e.error?.startsWith('Me detuve'));
  if (fallas.length) {
    await avisar(`⚠️ Reserve: ${fallas.length === 1 ? 'un reel' : `${fallas.length} reels`} ${periodo} no ${fallas.length === 1 ? 'salió' : 'salieron'}:\n${fallas.map((e) => `• ${e.dia} ${e.hora}: ${e.error.slice(0, 200)}`).join('\n')}${detenido ? '\n\nMe detuve ahí: se acabó el saldo o el límite de gasto. Los que siguen tampoco se hicieron.' : ''}\n\nPara hacer solo los que faltan: node scripts/reels.mjs${soloDia ? ` ${soloDia}` : ` --semana ${lunes}`}`);
  }
  terminar({ ok: errores.length === 0, periodo, hechos, errores, limpieza }, errores.length && !hechos.length ? 1 : 0);
} catch (e) {
  await avisar(`⚠️ Reserve: los reels ${periodo} no se pudieron hacer.\n${e.message.slice(0, 600)}`);
  terminar({ ok: false, motivo: e.message, hechos, errores }, 1);
}
