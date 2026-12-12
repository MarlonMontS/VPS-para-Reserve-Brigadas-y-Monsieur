// Utilidades compartidas por los scripts de este negocio (sin dependencias).
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { homedir } from 'node:os';

export const RAIZ = join(dirname(fileURLToPath(import.meta.url)), '..');

// Carga el .env de la carpeta del negocio (KEY=valor, # comentarios).
export function cargarEnv() {
  const f = join(RAIZ, '.env');
  if (!existsSync(f)) return;
  for (const linea of readFileSync(f, 'utf8').split('\n')) {
    const m = linea.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m || process.env[m[1]] !== undefined) continue;
    process.env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}

export function env(nombre, porDefecto) {
  const v = process.env[nombre] ?? porDefecto;
  if (v === undefined || v === '') throw new Error(`Falta ${nombre} en el .env`);
  return v;
}

// Llamada a la API REST de Supabase (PostgREST) con la service key.
export async function supabase(ruta, { method = 'GET', body, prefer } = {}) {
  const url = `${env('SUPABASE_URL').replace(/\/$/, '')}/rest/v1/${ruta}`;
  const key = env('SUPABASE_SERVICE_KEY');
  const r = await fetch(url, {
    method,
    headers: {
      apikey: key,
      // Las llaves nuevas (sb_secret_...) van solo en apikey; las viejas (JWT) también en Authorization.
      ...(key.startsWith('eyJ') ? { Authorization: `Bearer ${key}` } : {}),
      'Content-Type': 'application/json',
      ...(prefer ? { Prefer: prefer } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const texto = await r.text();
  if (!r.ok) throw new Error(`Supabase ${method} ${ruta}: ${r.status} ${texto}`);
  return texto ? JSON.parse(texto) : null;
}

// Llamada a la Graph API de Meta. params va como formulario (POST) o query (GET).
// token: opcional, para usar el token de la página en vez de META_TOKEN.
export async function graph(ruta, params = {}, method = 'GET', token = env('META_TOKEN')) {
  const v = env('META_API_VERSION', 'v21.0');
  const base = process.env.META_GRAPH_URL || 'https://graph.facebook.com'; // se cambia solo para pruebas
  const url = new URL(`${base}/${v}/${ruta}`);
  const datos = new URLSearchParams({ access_token: token });
  for (const [k, val] of Object.entries(params)) {
    datos.set(k, typeof val === 'string' ? val : JSON.stringify(val));
  }
  let r;
  if (method === 'GET') {
    url.search = datos.toString();
    r = await fetch(url);
  } else {
    r = await fetch(url, { method, body: datos });
  }
  const json = await r.json();
  if (!r.ok || json.error) {
    throw new Error(`Meta ${ruta}: ${json.error?.message ?? r.status}`);
  }
  return json;
}

// Llamada a la API de Publer (TikTok). body: objeto JSON o FormData (subir archivos).
// Docs: https://publer.com/docs
export async function publer(ruta, { method = 'GET', body } = {}) {
  const base = process.env.PUBLER_URL || 'https://app.publer.com/api/v1'; // se cambia solo para pruebas
  const form = typeof FormData !== 'undefined' && body instanceof FormData;
  const r = await fetch(`${base}/${ruta}`, {
    method,
    headers: {
      Authorization: `Bearer-API ${env('PUBLER_API_KEY')}`,
      'Publer-Workspace-Id': env('PUBLER_WORKSPACE_ID'),
      Accept: 'application/json',
      ...(body && !form ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body === undefined ? undefined : form ? body : JSON.stringify(body),
  });
  const texto = await r.text();
  let json;
  try { json = texto ? JSON.parse(texto) : {}; } catch { json = { texto: texto.slice(0, 200) }; }
  if (!r.ok || json.success === false) throw new Error(`Publer ${ruta}: ${r.status} ${JSON.stringify(json).slice(0, 300)}`);
  return json;
}

// Espera a que termine un trabajo de Publer (publicar, subir de URL).
export async function publerTrabajo(jobId, { intentos = 60, cada = 5000 } = {}) {
  for (let i = 0; i < intentos; i++) {
    // Publer documenta dos formas: { status, payload } y { data: { status, result: { payload } } }.
    const r = await publer(`job_status/${jobId}`);
    const data = r.data ?? r;
    const estado = String(data?.status ?? '').toLowerCase();
    const fallas = data?.result?.payload?.failures ?? data?.payload?.failures;
    if (fallas && Object.keys(fallas).length) throw new Error(`Publer: ${JSON.stringify(fallas).slice(0, 300)}`);
    if (['complete', 'completed', 'done', 'success'].includes(estado)) return data;
    if (['failed', 'error', 'interrupted'].includes(estado)) throw new Error(`Publer: ${JSON.stringify(data).slice(0, 300)}`);
    await dormir(cada);
  }
  throw new Error(`Publer: el trabajo ${jobId} no terminó a tiempo`);
}

// Reserve no publica precios en redes. Esto detecta montos de dinero.
export const PRECIO = /\$\s?\d|\b\d[\d.,]*\s?(k\b|mil\b|mxn\b|pesos?\b|usd\b|dlls?\b|d[oó]lares\b)|\bmxn\b|\bpesos\b/i;
export const CAMPO_PRECIO = /precio|costo|tarifa|price|cost|rate|cotizaci/i;

// Quita las frases que mencionan dinero; deja el resto del texto igual.
export function sinPrecios(texto) {
  return String(texto ?? '')
    .split('\n')
    .map((linea) => linea.split(/(?<=[.!?])\s+/).filter((frase) => !PRECIO.test(frase)).join(' '))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// Fotos de Framer en versión ligera (máx. 2048 px de lado, sigue siendo JPG).
// Las originales llegan a 10 MB y 6000 px: Instagram acepta hasta 8 MB.
export const fotoLigera = (url) =>
  /^https:\/\/framerusercontent\.com\/images\/[^?]+$/.test(url) ? `${url}?scale-down-to=2048` : url;

// Ancho y alto de un JPG (lee el encabezado; sin dependencias).
export function medidasJpg(buf) {
  for (let k = 2; k < buf.length - 9; k++) {
    if (buf[k] === 0xff && buf[k + 1] >= 0xc0 && buf[k + 1] <= 0xc3) {
      return { ancho: buf.readUInt16BE(k + 7), alto: buf.readUInt16BE(k + 5) };
    }
  }
  return null;
}

// Bot de Telegram de Reserve (token y chat en el .env).
export async function telegram(metodo, cuerpo = {}, { espera = 30_000 } = {}) {
  const base = process.env.TELEGRAM_URL || 'https://api.telegram.org'; // se cambia solo para pruebas
  const r = await fetch(`${base}/bot${env('TELEGRAM_BOT_TOKEN')}/${metodo}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(cuerpo),
    signal: AbortSignal.timeout(espera),
  });
  const json = await r.json().catch(() => ({}));
  if (!json.ok) throw new Error(`Telegram ${metodo}: ${json.description ?? r.status}`);
  return json.result;
}

// Igual que telegram(), pero subiendo archivos (FormData).
export async function telegramArchivos(metodo, form, { espera = 120_000 } = {}) {
  const base = process.env.TELEGRAM_URL || 'https://api.telegram.org';
  const r = await fetch(`${base}/bot${env('TELEGRAM_BOT_TOKEN')}/${metodo}`, { method: 'POST', body: form, signal: AbortSignal.timeout(espera) });
  const json = await r.json().catch(() => ({}));
  if (!json.ok) throw new Error(`Telegram ${metodo}: ${json.description ?? r.status}`);
  return json.result;
}

// Corre Claude Code sin intervención dentro de la carpeta del negocio, así
// lee su CLAUDE.md (tono, reglas). Devuelve el texto de la respuesta.
export function claude(prompt) {
  const bin = process.env.CLAUDE_BIN || join(homedir(), '.local/bin/claude');
  const args = ['-p', prompt, '--output-format', 'json'];
  if (process.env.CLAUDE_MODEL) args.push('--model', process.env.CLAUDE_MODEL);
  const r = spawnSync(bin, args, { cwd: RAIZ, encoding: 'utf8', maxBuffer: 50 * 1024 * 1024, timeout: 15 * 60 * 1000 });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`claude terminó con código ${r.status}: ${r.stderr}`);
  const salida = JSON.parse(r.stdout);
  if (salida.is_error) throw new Error(`claude: ${salida.result}`);
  return salida.result;
}

// Igual que claude(), pero sin bloquear (el bot sigue atendiendo botones mientras).
export function claudeAsync(prompt) {
  const bin = process.env.CLAUDE_BIN || join(homedir(), '.local/bin/claude');
  const args = ['-p', prompt, '--output-format', 'json'];
  if (process.env.CLAUDE_MODEL) args.push('--model', process.env.CLAUDE_MODEL);
  return new Promise((resolver, rechazar) => {
    const hijo = spawn(bin, args, { cwd: RAIZ, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const reloj = setTimeout(() => hijo.kill('SIGTERM'), 15 * 60 * 1000);
    hijo.stdout.on('data', (d) => (out += d));
    hijo.stderr.on('data', (d) => (err += d));
    hijo.on('error', (e) => { clearTimeout(reloj); rechazar(e); });
    hijo.on('close', (codigo) => {
      clearTimeout(reloj);
      if (codigo !== 0) return rechazar(new Error(`claude terminó con código ${codigo}: ${err.slice(-500)}`));
      try {
        const salida = JSON.parse(out);
        if (salida.is_error) return rechazar(new Error(`claude: ${salida.result}`));
        resolver(salida.result);
      } catch (e) {
        rechazar(e);
      }
    });
  });
}

// Saca el primer arreglo/objeto JSON de un texto (Claude a veces agrega ```json).
export function extraerJson(texto) {
  const i = Math.min(...['[', '{'].map((c) => texto.indexOf(c)).filter((n) => n >= 0));
  const cierre = texto[i] === '[' ? ']' : '}';
  const j = texto.lastIndexOf(cierre);
  if (!Number.isFinite(i) || j < i) throw new Error('La respuesta no trae JSON');
  return JSON.parse(texto.slice(i, j + 1));
}

export const dormir = (ms) => new Promise((res) => setTimeout(res, ms));

// Imprime el resultado como JSON (n8n lo lee del stdout del nodo SSH).
export function salir(resultado, codigo = 0) {
  process.stdout.write(JSON.stringify(resultado) + '\n');
  process.exit(codigo);
}
