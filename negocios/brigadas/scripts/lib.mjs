// Utilidades compartidas por los scripts de este negocio (sin dependencias).
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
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
export async function graph(ruta, params = {}, method = 'GET') {
  const v = env('META_API_VERSION', 'v21.0');
  const base = process.env.META_GRAPH_URL || 'https://graph.facebook.com'; // se cambia solo para pruebas
  const url = new URL(`${base}/${v}/${ruta}`);
  const datos = new URLSearchParams({ access_token: env('META_TOKEN') });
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

// Telegram: mensajes al bot de este negocio.
export async function telegram(metodo, datos) {
  const r = await fetch(`${process.env.TELEGRAM_API_URL || 'https://api.telegram.org'}/bot${env('TELEGRAM_BOT_TOKEN')}/${metodo}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(datos),
  });
  const json = await r.json();
  if (!json.ok) throw new Error(`Telegram ${metodo}: ${json.description}`);
  return json.result;
}
