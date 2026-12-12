// RES · Reels diarios: cada madrugada CODE ART (reels/code-art, el repo de
// Marlon) hace los reels de MAÑANA con Claude Code, sin preguntas. Cada reel
// queda en reserve_posts como borrador en las tres redes (una fila por red, con
// el mismo video) y te llega por Telegram para aprobarlo de una vez.
//
//   node scripts/reels.mjs              # los reels de mañana (REELS_HORAS)
//   node scripts/reels.mjs 2026-12-15   # los de ese día
//   node scripts/reels.mjs --limpiar    # solo borra videos que ya no hacen falta
//
// n8n lo lanza aparte (tarda ~35 min por reel) y el propio script te avisa por
// Telegram de lo que salió y de lo que falló.
import { existsSync, readFileSync, writeFileSync, rmSync, statSync, readdirSync, openSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { RAIZ, cargarEnv, env, supabase, telegram, salir } from './lib.mjs';
import { mandarReel } from './revision.mjs';

cargarEnv();
const CODE_ART = process.env.CODE_ART_DIR || join(RAIZ, 'reels', 'code-art');
const MODELO = process.env.REELS_MODELO || 'claude-sonnet-5-5';
const HORAS = (process.env.REELS_HORAS || '11:00,17:00').split(',').map((h) => h.trim()).filter(Boolean);
const REDES = ['instagram', 'facebook', 'tiktok'];
const OFFSET = '-06:00'; // Ciudad de México
const BUCKET = 'reels';
const MAX_MIN = Number(process.env.REELS_MAX_MIN || 100); // por reel
const MAX_MB = 45; // Supabase (plan gratis) no acepta archivos de más de 50 MB
const args = process.argv.slice(2);
const CANDADO = join(RAIZ, 'logs', 'reels.candado');

const avisar = (texto) => telegram('sendMessage', { chat_id: env('TELEGRAM_CHAT_ID'), text: texto }).catch(() => {});

function manana() {
  const hoy = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Mexico_City' }));
  const d = new Date(Date.UTC(hoy.getFullYear(), hoy.getMonth(), hoy.getDate() + 1));
  return d.toISOString().slice(0, 10);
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
  await mandarReel(creados);
  return { tema: filas[0].hook, carpeta: nombre, minutos, costo_usd: Number((r.total_cost_usd ?? 0).toFixed(2)) };
}

// ------------------------------------------------------------------ flujo
if (args.includes('--limpiar')) salir({ ok: true, ...(await limpiar()) });

if (existsSync(CANDADO) && Date.now() - statSync(CANDADO).mtimeMs < 6 * 3600e3) {
  salir({ ok: false, motivo: 'Ya hay una corrida de reels en curso.' }, 1);
}
mkdirSync(join(RAIZ, 'logs'), { recursive: true });
writeFileSync(CANDADO, String(process.pid));
// salir() corta el proceso al momento: el candado se quita antes.
const terminar = (r, codigo = 0) => { rmSync(CANDADO, { force: true }); salir(r, codigo); };
const hechos = [];
const errores = [];
try {
  if (!existsSync(join(CODE_ART, 'METODO.md'))) throw new Error(`No está CODE ART en ${CODE_ART} (ver docs/GUIA.md).`);
  if (!process.env.ELEVENLABS_API_KEY) throw new Error('Falta ELEVENLABS_API_KEY en el .env');
  await asegurarBucket();
  const limpieza = await limpiar().catch((e) => ({ error: e.message }));
  const dia = args.find((a) => /^\d{4}-\d{2}-\d{2}$/.test(a)) ?? manana();
  const ya = await supabase(`reserve_posts?formato=eq.reel&red=eq.instagram&select=fecha_hora&fecha_hora=gte.${dia}T00:00:00${encodeURIComponent(OFFSET)}&fecha_hora=lte.${dia}T23:59:59${encodeURIComponent(OFFSET)}`);
  const ocupadas = new Set(ya.map((p) => new Date(p.fecha_hora).getTime()));
  for (const hora of HORAS) {
    if (ocupadas.has(new Date(`${dia}T${hora}:00${OFFSET}`).getTime())) continue; // ya hecho (se puede volver a correr)
    try {
      hechos.push({ hora, ...(await hacerReel(dia, hora, await temasUsados())) });
    } catch (e) {
      errores.push({ hora, error: e.message });
      await avisar(`⚠️ Reserve: no salió el reel de las ${hora} del ${dia}.\n${e.message.slice(0, 600)}`);
    }
  }
  terminar({ ok: errores.length === 0, dia, hechos, errores, limpieza }, errores.length && !hechos.length ? 1 : 0);
} catch (e) {
  await avisar(`⚠️ Reserve: los reels de mañana no se pudieron hacer.\n${e.message.slice(0, 600)}`);
  terminar({ ok: false, motivo: e.message, hechos, errores }, 1);
}
