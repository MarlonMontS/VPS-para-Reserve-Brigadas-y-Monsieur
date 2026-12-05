// RES · Estilo de redes: lee los últimos posts publicados en el Instagram y el
// TikTok de Reserve para que la fábrica copie su estilo (largo, estructura,
// saltos de línea, emojis, hashtags, llamada a la acción). La fábrica lo corre
// sola cada semana; también puedes verlo a mano:
//
//   node scripts/estilo-redes.mjs
//
// Instagram: Graph API (META_TOKEN + IG_USER_ID).
// TikTok: posts publicados en Publer (PUBLER_API_KEY + PUBLER_TIKTOK_ID).
// Si una red no está conectada todavía, la salta sin fallar.
import { fileURLToPath } from 'node:url';
import { cargarEnv, graph, publer, salir } from './lib.mjs';

const CUANTOS = 20;

async function deInstagram() {
  const ig = process.env.IG_USER_ID;
  if (!ig || !process.env.META_TOKEN) return { omitida: 'Falta META_TOKEN o IG_USER_ID en el .env' };
  const r = await graph(`${ig}/media`, {
    fields: 'caption,media_type,media_product_type,timestamp,like_count,comments_count',
    limit: '40',
  });
  const posts = (r.data ?? [])
    .filter((p) => String(p.caption ?? '').trim())
    .slice(0, CUANTOS)
    .map((p) => ({
      fecha: p.timestamp?.slice(0, 10),
      tipo: p.media_product_type === 'REELS' ? 'reel' : p.media_type === 'CAROUSEL_ALBUM' ? 'carrusel' : 'post',
      likes: p.like_count ?? null,
      comentarios: p.comments_count ?? null,
      copy: p.caption.trim(),
    }));
  return { posts };
}

async function deTiktok() {
  const cuenta = process.env.PUBLER_TIKTOK_ID;
  if (!process.env.PUBLER_API_KEY || !cuenta) return { omitida: 'Falta PUBLER_API_KEY o PUBLER_TIKTOK_ID en el .env' };
  const lista = [];
  for (let page = 0; page < 3 && lista.length < CUANTOS; page++) {
    const r = await publer(`posts?state=published&account_ids[]=${encodeURIComponent(cuenta)}&page=${page}`);
    lista.push(...(r.posts ?? []));
    if (!r.total_pages || page + 1 >= r.total_pages) break;
  }
  const posts = lista
    .map((p) => ({ fecha: String(p.scheduled_at ?? '').slice(0, 10) || null, tipo: p.type ?? null, copy: String(p.text ?? '').trim() }))
    .filter((p) => p.copy)
    .slice(0, CUANTOS);
  return { posts };
}

// Devuelve { instagram, tiktok } con los posts o el motivo por el que no hay.
export async function ejemplosDeEstilo() {
  const out = {};
  for (const [red, leer] of [['instagram', deInstagram], ['tiktok', deTiktok]]) {
    try {
      out[red] = await leer();
    } catch (e) {
      out[red] = { error: e.message };
    }
  }
  return out;
}

// Resumen corto para el resultado de la fábrica (sin los copys).
export const resumenEstilo = (e) =>
  Object.fromEntries(Object.entries(e).map(([red, x]) => [red, x.posts ? `${x.posts.length} posts` : x.omitida ?? x.error]));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  cargarEnv();
  const e = await ejemplosDeEstilo();
  salir({ ok: true, resumen: resumenEstilo(e), ...e });
}
