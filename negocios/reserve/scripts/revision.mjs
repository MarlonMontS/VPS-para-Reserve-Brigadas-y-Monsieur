// RES · Revisión por Telegram: arma el mensaje de cada borrador (foto, datos,
// copy y botones) y lo manda a tu chat. Lo usan la fábrica (al terminar) y el
// bot (/pendientes y "Pedir cambio").
import { env, telegram, telegramArchivos, dormir } from './lib.mjs';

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

// ------------------------------------------------------------------ reels
// Un reel son 3 filas (instagram, facebook, tiktok) con el mismo video
// (media_urls[0]). Se revisa de una vez: los botones en MAYÚSCULA actúan sobre
// las tres.
export const esVideoUrl = (u) => /\.(mp4|mov|m4v)(\?|$)/i.test(String(u));

export const botonesReel = (id) => ({
  inline_keyboard: [
    [{ text: '✅ Aprobar las 3 redes', callback_data: `A:${id}` }, { text: '❌ Descartar', callback_data: `D:${id}` }],
    [{ text: '🎬 Ver el video otra vez', callback_data: `V:${id}` }],
  ],
});

export const botonesReelHecho = (id, etiqueta) => ({
  inline_keyboard: [[{ text: `${etiqueta} · ↩️ Deshacer`, callback_data: `U:${id}` }]],
});

export function textoReel(filas) {
  const por = Object.fromEntries(filas.map((f) => [f.red, f]));
  const una = por.instagram ?? filas[0];
  const redes = ['instagram', 'facebook', 'tiktok'].filter((r) => por[r]).map((r) => ICONO[r]).join(' · ');
  return [
    `🎬 Reel · ${una.hook ?? 'CODE ART'}`,
    `🗓 ${fechaBonita(una.fecha_hora)}`,
    `📤 ${redes}`,
    '',
    una.copy,
  ].join('\n').slice(0, 4000);
}

// Sube el video a Telegram (por URL Telegram solo baja hasta 20 MB).
export async function mandarVideo(url, { caption, reply_to } = {}) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`No pude bajar el video: ${r.status}`);
  const form = new FormData();
  form.append('chat_id', String(env('TELEGRAM_CHAT_ID')));
  if (caption) form.append('caption', caption.slice(0, 1000));
  if (reply_to) form.append('reply_parameters', JSON.stringify({ message_id: reply_to }));
  form.append('supports_streaming', 'true');
  form.append('video', new Blob([await r.arrayBuffer()], { type: 'video/mp4' }), 'reel.mp4');
  return telegramArchivos('sendVideo', form, { espera: 300_000 });
}

// Manda el reel: primero el video, y contestándole el texto con los botones.
export async function mandarReel(filas) {
  const una = filas.find((f) => f.red === 'instagram') ?? filas[0];
  const video = una.media_urls?.find(esVideoUrl);
  let videoMsg = null;
  if (video) {
    try {
      videoMsg = await mandarVideo(video, { caption: `🎬 ${una.hook ?? 'Reel'}` });
    } catch (e) {
      await telegram('sendMessage', { chat_id: env('TELEGRAM_CHAT_ID'), text: `⚠️ No pude mandarte el video (${e.message.slice(0, 200)}). Está aquí: ${video}` });
    }
  }
  return telegram('sendMessage', {
    chat_id: env('TELEGRAM_CHAT_ID'),
    text: textoReel(filas),
    reply_markup: botonesReel(una.id),
    link_preview_options: { is_disabled: true },
    ...(videoMsg ? { reply_parameters: { message_id: videoMsg.message_id } } : {}),
  });
}

// Botón al final de los reels de la semana: aprueba (o regresa) todos a la vez.
export const botonesSemanaReels = (lunes) => ({
  inline_keyboard: [[{ text: '✅ Aprobar todos los reels de la semana', callback_data: `S:${lunes}` }]],
});
export const botonesSemanaReelsHecho = (lunes, n) => ({
  inline_keyboard: [[{ text: `✅ ${n} reels aprobados · ↩️ Deshacer`, callback_data: `s:${lunes}` }]],
});
