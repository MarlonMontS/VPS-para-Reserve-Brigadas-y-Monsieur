// RES · Publicar: toma los posts "aprobado" cuya hora ya llegó y los publica
// en su red (Instagram, Facebook o TikTok). Los marca "publicado" con su link,
// o "error" con el motivo. n8n lo corre a las 9am, 2pm y 8pm.
//
//   node scripts/publicar.mjs           # publica lo que toca ahora
//   node scripts/publicar.mjs --prueba  # solo dice qué publicaría
import { cargarEnv, env, supabase, graph, dormir, salir } from './lib.mjs';

cargarEnv();
const PRUEBA = process.argv.includes('--prueba');
const MARGEN_MIN = 20; // publica lo que tenga hora hasta 20 min en el futuro
const esVideo = (url) => /\.(mp4|mov|m4v)(\?|$)/i.test(url);

// ------------------------------------------------------------- Instagram
async function esperarContenedor(id) {
  for (let i = 0; i < 60; i++) {
    const { status_code } = await graph(id, { fields: 'status_code' });
    if (status_code === 'FINISHED') return;
    if (status_code === 'ERROR' || status_code === 'EXPIRED') throw new Error(`Instagram no procesó el video (${status_code})`);
    await dormir(5000);
  }
  throw new Error('Instagram tardó más de 5 minutos en procesar el video');
}

async function publicarInstagram(post) {
  const ig = env('IG_USER_ID');
  const media = post.media_urls;
  let contenedor;
  if (post.formato === 'carrusel' && media.length > 1) {
    const hijos = [];
    for (const url of media.slice(0, 10)) {
      const p = esVideo(url)
        ? { media_type: 'VIDEO', video_url: url, is_carousel_item: 'true' }
        : { image_url: url, is_carousel_item: 'true' };
      const { id } = await graph(`${ig}/media`, p, 'POST');
      if (esVideo(url)) await esperarContenedor(id);
      hijos.push(id);
    }
    ({ id: contenedor } = await graph(`${ig}/media`, { media_type: 'CAROUSEL', children: hijos.join(','), caption: post.copy }, 'POST'));
  } else if (post.formato === 'reel' || esVideo(media[0])) {
    ({ id: contenedor } = await graph(`${ig}/media`, { media_type: 'REELS', video_url: media[0], caption: post.copy }, 'POST'));
  } else {
    ({ id: contenedor } = await graph(`${ig}/media`, { image_url: media[0], caption: post.copy }, 'POST'));
  }
  await esperarContenedor(contenedor);
  const { id } = await graph(`${ig}/media_publish`, { creation_id: contenedor }, 'POST');
  const { permalink } = await graph(id, { fields: 'permalink' });
  return permalink;
}

// -------------------------------------------------------------- Facebook
async function publicarFacebook(post) {
  const page = env('FB_PAGE_ID');
  // Para publicar en la página, Meta pide el token de la página, no el del
  // usuario del sistema. Se saca con el META_TOKEN cada vez.
  const { access_token: tp } = await graph(page, { fields: 'access_token' });
  if (!tp) throw new Error('El META_TOKEN no tiene acceso a la página de Facebook');
  const fb = (ruta, params) => graph(ruta, params, 'POST', tp);
  const media = post.media_urls;
  let postId;
  if (post.formato === 'reel' || esVideo(media[0])) {
    const { id } = await fb(`${page}/videos`, { file_url: media[0], description: post.copy });
    return `https://www.facebook.com/${page}/videos/${id}`;
  }
  if (media.length > 1) {
    const fotos = [];
    for (const url of media.slice(0, 10)) {
      const { id } = await fb(`${page}/photos`, { url, published: 'false' });
      fotos.push({ media_fbid: id });
    }
    ({ id: postId } = await fb(`${page}/feed`, { message: post.copy, attached_media: fotos }));
  } else {
    ({ post_id: postId } = await fb(`${page}/photos`, { url: media[0], caption: post.copy }));
  }
  return `https://www.facebook.com/${postId}`;
}

// ---------------------------------------------------------------- TikTok
// Mientras TikTok no apruebe tu app, se publica a través de Ayrshare.
// Video: un solo archivo. Fotos: carrusel de fotos de TikTok (hasta 35).
async function publicarTiktok(post) {
  const video = post.formato === 'reel' || esVideo(post.media_urls[0]);
  const cuerpo = video
    ? { post: post.copy, platforms: ['tiktok'], mediaUrls: post.media_urls.slice(0, 1), isVideo: true }
    : { post: post.copy, platforms: ['tiktok'], mediaUrls: post.media_urls.slice(0, 35) };
  const r = await fetch(`${process.env.AYRSHARE_URL || 'https://api.ayrshare.com'}/api/post`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env('AYRSHARE_API_KEY')}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(cuerpo),
  });
  const json = await r.json();
  if (!r.ok || json.status === 'error') throw new Error(`Ayrshare: ${JSON.stringify(json.errors ?? json).slice(0, 300)}`);
  const tk = (json.postIds ?? []).find((p) => p.platform === 'tiktok');
  return tk?.postUrl ?? `ayrshare:${json.id}`;
}

const REDES = { instagram: publicarInstagram, facebook: publicarFacebook, tiktok: publicarTiktok };

// ---------------------------------------------------------------- flujo
const hasta = new Date(Date.now() + MARGEN_MIN * 60_000).toISOString();
const pendientes = await supabase(
  `reserve_posts?select=*&estado=eq.aprobado&fecha_hora=lte.${encodeURIComponent(hasta)}&order=fecha_hora.asc&limit=10`,
);
if (PRUEBA) salir({ ok: true, prueba: true, publicaria: pendientes.map(({ id, fecha_hora, red, formato }) => ({ id, fecha_hora, red, formato })) });

const publicados = [];
const errores = [];
for (const post of pendientes) {
  // Lo apartamos primero: si dos ejecuciones coinciden, solo una lo publica.
  const apartado = await supabase(`reserve_posts?id=eq.${post.id}&estado=eq.aprobado`, {
    method: 'PATCH', body: { estado: 'publicando' }, prefer: 'return=representation',
  });
  if (!apartado.length) continue;
  try {
    if (!post.media_urls?.length) throw new Error('El post no tiene imágenes ni video (media_urls vacío)');
    const publicar = REDES[post.red];
    if (!publicar) throw new Error(`Red desconocida: ${post.red}`);
    const link = await publicar(post);
    await supabase(`reserve_posts?id=eq.${post.id}`, {
      method: 'PATCH', body: { estado: 'publicado', link_publicado: link, publicado_en: new Date().toISOString(), error: null },
    });
    publicados.push({ id: post.id, red: post.red, link });
  } catch (e) {
    await supabase(`reserve_posts?id=eq.${post.id}`, { method: 'PATCH', body: { estado: 'error', error: e.message } });
    errores.push({ id: post.id, red: post.red, venue: post.venue, error: e.message });
  }
}
salir({ ok: errores.length === 0, publicados, errores });
