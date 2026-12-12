// RES · Publicar: toma los posts "aprobado" cuya hora ya llegó y los publica
// en su red (Instagram, Facebook o TikTok). Los marca "publicado" con su link,
// o "error" con el motivo. n8n lo corre a las 9am, 11am, 2pm, 5pm y 8pm (11 y 5 son los reels).
// Los carruseles salen con el diseño de Reserve (portada "Wedding Venue" y
// cierre con el nombre del venue): ver diseno.mjs.
//
//   node scripts/publicar.mjs           # publica lo que toca ahora
//   node scripts/publicar.mjs --prueba  # solo dice qué publicaría
import { cargarEnv, env, supabase, graph, publer, publerTrabajo, telegram, fotoLigera, medidasJpg, dormir, salir } from './lib.mjs';
import { llevaDiseno, disenarYSubir } from './diseno.mjs';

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

// Instagram solo acepta fotos de feed entre 4:5 (vertical) y 1.91:1 (horizontal).
// Las que no cumplen (ej. 9:16) se saltan; los videos pasan tal cual.
async function aptasParaInstagram(urls) {
  const aptas = [];
  for (const url of urls) {
    if (esVideo(url)) { aptas.push(url); continue; }
    const r = await fetch(url);
    if (!r.ok) continue;
    const m = medidasJpg(Buffer.from(await r.arrayBuffer()));
    const proporcion = m ? m.ancho / m.alto : 1;
    if (proporcion >= 0.8 && proporcion <= 1.91) aptas.push(url);
  }
  if (!aptas.length) throw new Error('Ninguna foto tiene una proporción que acepte Instagram (de 4:5 a 1.91:1)');
  return aptas;
}

async function publicarInstagram(post) {
  const ig = env('IG_USER_ID');
  const media = await aptasParaInstagram(post.media_urls);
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
    // La portada del reel es el flyer de CODE ART (si lo hay).
    const portada = post.media_urls.find((u) => !esVideo(u));
    ({ id: contenedor } = await graph(`${ig}/media`, {
      media_type: 'REELS', video_url: media.find(esVideo) ?? media[0], caption: post.copy, share_to_feed: 'true',
      ...(portada ? { cover_url: portada } : {}),
    }, 'POST'));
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
// Mientras TikTok no apruebe tu app, se publica a través de Publer (plan Business).
// Video: un solo archivo. Fotos: carrusel de TikTok (hasta 10).
// Publer pide subir cada archivo primero; se descarga de Framer y se sube.
async function subirAPubler(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`No pude descargar ${url}: ${r.status}`);
  const nombre = decodeURIComponent(new URL(url).pathname.split('/').pop() || 'archivo');
  const form = new FormData();
  form.append('file', new Blob([await r.arrayBuffer()], { type: r.headers.get('content-type') || 'application/octet-stream' }), nombre);
  const { id } = await publer('media', { method: 'POST', body: form });
  if (!id) throw new Error('Publer no devolvió el id del archivo');
  return id;
}

async function publicarTiktok(post) {
  const video = post.formato === 'reel' || esVideo(post.media_urls[0]);
  const urls = video ? post.media_urls.slice(0, 1) : post.media_urls.filter((u) => !esVideo(u)).slice(0, 10);
  const media = [];
  for (const url of urls) media.push({ id: await subirAPubler(url), type: video ? 'video' : 'photo' });
  const cuenta = env('PUBLER_TIKTOK_ID');
  const r = await publer('posts/schedule/publish', {
    method: 'POST',
    body: {
      bulk: {
        state: 'scheduled',
        posts: [{
          networks: {
            tiktok: {
              type: video ? 'video' : 'photo',
              text: post.copy,
              media,
              details: { privacy: 'PUBLIC_TO_EVERYONE', comment: true, duet: false, stitch: false, promotional: false, paid: false },
            },
          },
          accounts: [{ id: cuenta }],
        }],
      },
    },
  });
  // Publer lo devuelve suelto ({ job_id }) aunque su documentación diga { data: { job_id } }.
  const jobId = r.job_id ?? r.data?.job_id;
  if (!jobId) throw new Error(`Publer no devolvió job_id: ${JSON.stringify(r).slice(0, 200)}`);
  await publerTrabajo(jobId);
  // El link tarda un poco en existir: buscamos el post más reciente publicado.
  for (let i = 0; i < 6; i++) {
    const r = await publer(`posts?state=published&account_ids[]=${encodeURIComponent(cuenta)}&page=0`).catch(() => ({}));
    const link = (r.posts ?? []).find((p) => p.post_link && String(p.text ?? '').trim() === post.copy.trim())?.post_link;
    if (link) return link;
    await dormir(10_000);
  }
  return `publer:${jobId}`;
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
  let slides = null;
  try {
    if (!post.media_urls?.length) throw new Error('El post no tiene imágenes ni video (media_urls vacío)');
    post.media_urls = post.media_urls.map(fotoLigera); // también para posts viejos
    const publicar = REDES[post.red];
    if (!publicar) throw new Error(`Red desconocida: ${post.red}`);
    if (llevaDiseno(post)) {
      slides = await disenarYSubir(post);
      post.media_urls = slides.urls; // solo para publicar; en Supabase quedan las fotos originales
    }
    const link = await publicar(post);
    await supabase(`reserve_posts?id=eq.${post.id}`, {
      method: 'PATCH', body: { estado: 'publicado', link_publicado: link, publicado_en: new Date().toISOString(), error: null },
    });
    publicados.push({ id: post.id, red: post.red, link });
  } catch (e) {
    await supabase(`reserve_posts?id=eq.${post.id}`, { method: 'PATCH', body: { estado: 'error', error: e.message } });
    errores.push({ id: post.id, red: post.red, venue: post.venue, error: e.message });
  } finally {
    // Las redes ya copiaron las imágenes: el bucket no se va llenando.
    await slides?.borrar();
  }
}
// Aviso de lo publicado (los errores te llegan por RES · Errores).
if (publicados.length && process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID) {
  const texto = `🚀 Publicado:\n${publicados.map((p) => `• ${p.red}: ${p.link}`).join('\n')}`;
  await telegram('sendMessage', { chat_id: process.env.TELEGRAM_CHAT_ID, text: texto, link_preview_options: { is_disabled: true } }).catch(() => {});
}
salir({ ok: errores.length === 0, publicados, errores });
