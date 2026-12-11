// RES · Revisión por Telegram: arma el mensaje de cada borrador (foto, datos,
// copy y botones) y lo manda a tu chat. Lo usan la fábrica (al terminar) y el
// bot (/pendientes y "Pedir cambio").
import { env, telegram, dormir } from './lib.mjs';

const ICONO = { instagram: '📸 Instagram', facebook: '👍 Facebook', tiktok: '🎵 TikTok' };

export const fechaBonita = (iso) =>
  new Date(iso).toLocaleString('es-MX', {
    timeZone: 'America/Mexico_City', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit',
  });

export function textoPost(post) {
  const fotos = post.media_urls?.length ?? 0;
  const cabeza = [
    `${ICONO[post.red] ?? post.red} · ${post.formato}${fotos ? ` · ${fotos} ${fotos === 1 ? 'foto' : 'fotos'}` : ' · ⚠️ sin fotos'}`,
    `🗓 ${fechaBonita(post.fecha_hora)}`,
    post.venue ? `📍 ${post.venue}` : null,
  ].filter(Boolean).join('\n');
  return `${cabeza}\n\n${post.copy}`.slice(0, 4000);
}

// post: para saber si es carrusel (esos llevan además "Ver diseño").
export const botones = (id, post) => ({
  inline_keyboard: [
    [{ text: '✅ Aprobar', callback_data: `a:${id}` }, { text: '❌ Descartar', callback_data: `d:${id}` }],
    [{ text: '✏️ Pedir cambio', callback_data: `c:${id}` }, { text: '🖼 Ver fotos', callback_data: `f:${id}` }],
    ...(post?.formato === 'carrusel' ? [[{ text: '🎨 Ver diseño', callback_data: `v:${id}` }]] : []),
  ],
});

export const botonesHecho = (id, etiqueta) => ({
  inline_keyboard: [[{ text: `${etiqueta} · ↩️ Deshacer`, callback_data: `u:${id}` }]],
});

// Manda un borrador con sus botones. La primera foto va como vista previa arriba.
export async function mandarPost(post) {
  const foto = post.media_urls?.find((u) => !/\.(mp4|mov|m4v)(\?|$)/i.test(u));
  return telegram('sendMessage', {
    chat_id: env('TELEGRAM_CHAT_ID'),
    text: textoPost(post),
    reply_markup: botones(post.id, post),
    link_preview_options: foto
      ? { url: foto, prefer_large_media: true, show_above_text: true }
      : { is_disabled: true },
  });
}

// Manda varios borradores en orden, con una pausa para no topar el límite de Telegram.
export async function mandarParaRevision(posts, { titulo } = {}) {
  if (titulo) await telegram('sendMessage', { chat_id: env('TELEGRAM_CHAT_ID'), text: titulo });
  let enviados = 0;
  for (const p of posts) {
    await mandarPost(p);
    enviados++;
    await dormir(1200);
  }
  return enviados;
}
