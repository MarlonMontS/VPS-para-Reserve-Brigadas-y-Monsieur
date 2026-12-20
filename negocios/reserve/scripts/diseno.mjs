// RES · Diseño de carruseles: convierte las fotos de un post en las slides con
// el diseño de Reserve, el mismo de los carruseles que ya están publicados:
//   1. Portada: dos fotos apiladas con "Wedding Venue" y la ciudad.
//   2. Fotos a sangre.
//   3. Cierre: nombre del venue, capacidad (solo Morelia y Pátzcuaro) y
//      "Más información en reserve.mx".
// El render y las plantillas son los de carrusel/ (Chromium de Playwright).
// Instagram 4:5 (1080x1350); TikTok 9:16 (1080x1920, el texto sube para que
// no lo tape la interfaz).
//
// Instagram y Facebook piden un link público a cada imagen: las slides se suben
// a Supabase Storage (bucket "carruseles") y se borran al terminar de publicar.
import { rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RAIZ, env, supabase, fotoLigera } from './lib.mjs';
import { render } from '../carrusel/lib/render.mjs';
import { medir } from '../carrusel/lib/calidad.mjs';

export const MAX_SLIDES = 8;
export const MIN_FOTOS = 4; // portada (2) + al menos una foto + cierre
export const MAX_FOTOS = MAX_SLIDES + 1; // la portada lleva dos fotos
const LEYENDA = 'Más información en reserve.mx';
const BUCKET = 'carruseles';

const normalizar = (t) => String(t ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
// La capacidad solo se publica donde Reserve tiene el dato más firme.
const CIUDADES_CON_CAPACIDAD = ['morelia', 'patzcuaro'];
const esVideo = (url) => /\.(mp4|mov|m4v)(\?|$)/i.test(url);
const soloFotos = (urls) => (urls ?? []).filter((u) => !esVideo(u));
export const formatoDe = (red) => (red === 'tiktok' ? '9:16' : '4:5');

// carrusel/ escribe puntitos de avance en stdout, y la salida de los scripts es
// JSON para n8n: mientras corre, lo mandamos a stderr.
async function callado(fn) {
  const original = process.stdout.write;
  process.stdout.write = (...a) => process.stderr.write(...a);
  try {
    return await fn();
  } finally {
    process.stdout.write = original;
  }
}

/** ¿Este post sale con el diseño de Reserve? (carrusel con 4 fotos o más) */
export const llevaDiseno = (post) => post.formato === 'carrusel' && soloFotos(post.media_urls).length >= MIN_FOTOS;

export async function venuePorNombre(nombre) {
  if (!nombre) return null;
  const tabla = process.env.RESERVE_VENUES_TABLE || 'venues';
  const [v] = await supabase(`${tabla}?nombre=eq.${encodeURIComponent(nombre)}&select=nombre,datos&limit=1`).catch(() => []);
  return v ?? null;
}

export function specCarrusel(post, venue) {
  const fotos = soloFotos(post.media_urls).map(fotoLigera).slice(0, MAX_FOTOS);
  if (fotos.length < MIN_FOTOS) throw new Error(`El carrusel necesita ${MIN_FOTOS} fotos y tiene ${fotos.length}`);
  const datos = venue?.datos ?? {};
  const ciudad = String(datos.Ciudad ?? '').trim();
  const capacidad = CIUDADES_CON_CAPACIDAD.includes(normalizar(ciudad)) ? String(datos.Capacidad ?? '').trim() : '';
  const [p1, p2, ...resto] = fotos;
  const cierre = resto.pop();
  return {
    referencia: post.venue ?? 'reserve',
    slides: [
      { tipo: 'portada', fotos: [p1, p2], titulo: 'Wedding Venue', subtitulo: ciudad },
      ...resto.map((f) => ({ tipo: 'foto', fotos: [f] })),
      { tipo: 'item', fotos: [cierre], titulo: venue?.nombre ?? post.venue ?? 'Reserve', subtitulo: capacidad, leyenda: LEYENDA },
    ],
  };
}

// Qué fotos del post (tal como están en media_urls) salen en cada slide, en el
// mismo orden que specCarrusel: portada (1 arriba, 2 abajo), una por slide y la
// última en el cierre.
export function fotosPorSlide(post) {
  const fotos = soloFotos(post.media_urls).slice(0, MAX_FOTOS);
  if (fotos.length < MIN_FOTOS) return [];
  return [[fotos[0], fotos[1]], ...fotos.slice(2).map((u) => [u])];
}

/**
 * Renderiza las slides de un post a JPG en logs/. Devuelve las rutas y una
 * función para borrarlas.
 */
export async function renderizar(post, formato = formatoDe(post.red)) {
  const spec = specCarrusel(post, await venuePorNombre(post.venue));
  const dir = join(RAIZ, 'logs', `render-${post.id ?? 'prueba'}-${formato.replace(':', 'x')}-${Date.now()}`);
  const archivos = await callado(() => render(spec, dir, formato));
  return { archivos, formato, borrar: () => rmSync(dir, { recursive: true, force: true }) };
}

// ------------------------------------------------------- Supabase Storage
function storage(ruta, { method = 'GET', body, headers = {} } = {}) {
  const key = env('SUPABASE_SERVICE_KEY');
  return fetch(`${env('SUPABASE_URL').replace(/\/$/, '')}/storage/v1/${ruta}`, {
    method,
    body,
    headers: { apikey: key, ...(key.startsWith('eyJ') ? { Authorization: `Bearer ${key}` } : {}), ...headers },
  });
}

/**
 * Renderiza el carrusel de un post y sube las slides. Devuelve los links
 * públicos y `borrar()` para quitarlos del bucket después de publicar.
 */
export async function disenarYSubir(post) {
  const { archivos, borrar: borrarLocal } = await renderizar(post);
  const carpeta = `${post.id ?? 'prueba'}-${Date.now()}`;
  const rutas = [];
  try {
    for (const [i, archivo] of archivos.entries()) {
      const ruta = `${carpeta}/${String(i + 1).padStart(2, '0')}.jpg`;
      const r = await storage(`object/${BUCKET}/${ruta}`, {
        method: 'POST', body: readFileSync(archivo), headers: { 'Content-Type': 'image/jpeg', 'x-upsert': 'true' },
      });
      if (!r.ok) throw new Error(`No pude subir la slide ${i + 1} a Supabase Storage: ${r.status} ${await r.text()}`);
      rutas.push(ruta);
    }
  } catch (e) {
    await borrarDelBucket(rutas);
    throw e;
  } finally {
    borrarLocal();
  }
  const base = `${env('SUPABASE_URL').replace(/\/$/, '')}/storage/v1/object/public/${BUCKET}`;
  return { urls: rutas.map((r) => `${base}/${r}`), borrar: () => borrarDelBucket(rutas) };
}

async function borrarDelBucket(rutas) {
  if (!rutas.length) return;
  await storage(`object/${BUCKET}`, {
    method: 'DELETE', body: JSON.stringify({ prefixes: rutas }), headers: { 'Content-Type': 'application/json' },
  }).catch(() => {});
}

// ------------------------------------------------------- calidad de foto
/**
 * Fotos que dan la calidad mínima para un carrusel (carrusel/lib/calidad.mjs:
 * el piso es Benavento; lo que se ve bien en reserve.mx no siempre se ve bien
 * en el feed). Se mide la versión que de verdad se publica (fotoLigera).
 * Devuelve un Set con las URLs base (sin parámetros) que pasan. Las medidas se
 * guardan en carrusel/data/calidad.json: la segunda vez es instantáneo.
 */
export async function fotosConCalidad(urls) {
  const base = (u) => String(u).split('?')[0];
  const unicas = [...new Set(urls.map(base))];
  const buenas = new Set();
  const medirUna = async (lista) => {
    const medidas = await callado(() => medir(lista.map(fotoLigera)));
    medidas.forEach((m, i) => { if (m?.ok) buenas.add(lista[i]); });
  };
  // Por tandas, y si una tanda falla (una foto que ya no existe en Framer), una por una.
  for (let i = 0; i < unicas.length; i += 25) {
    const tanda = unicas.slice(i, i + 25);
    try {
      await medirUna(tanda);
    } catch {
      for (const u of tanda) await medirUna([u]).catch(() => {});
    }
  }
  return buenas;
}
