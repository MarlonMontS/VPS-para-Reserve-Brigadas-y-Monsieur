// RES · Bot de Telegram: aprobar, descartar o pedir cambios a los borradores.
// Corre todo el tiempo en el servidor como servicio (reserve-bot), escuchando
// a @reservemx_avisos_bot. Solo obedece a TELEGRAM_CHAT_ID.
//
//   Botones de cada post: ✅ Aprobar · ❌ Descartar · ✏️ Pedir cambio · 🖼 Ver fotos
//   Contestar a una foto de "Ver fotos": "quitar" la saca (y de semanas futuras);
//   otra instrucción ("cámbiala por una del salón vacío", "ponla de portada") la
//   interpreta Claude viendo las fotos del venue.
//   Reels: un mensaje por reel con el video; ✅/❌ actúan en las 3 redes.
//   Venues del scouting: ✅ Publicar / ❌ Descartar un borrador de Framer;
//   ✅ Aplicar / 🙈 Ignorar un cambio propuesto a un venue (scripts/scouting.mjs).
//   Comandos: /pendientes (reenvía los borradores) · /venues · /ayuda
//
// Ver qué está haciendo:  sudo journalctl -u reserve-bot -f
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { RAIZ, cargarEnv, env, supabase, telegram, telegramArchivos, claudeAsync, extraerJson, sinPrecios, CAMPO_PRECIO, fotoLigera, dormir } from './lib.mjs';
import { mandarPost, mandarParaRevision, botones, botonesHecho, fechaBonita, mandarReel, mandarVideo, botonesReel, botonesReelHecho, esVideoUrl, botonesSemanaReels, botonesSemanaReelsHecho } from './revision.mjs';
import { publicarBorrador, descartarBorrador, resolverCambio, mandarBorradores, botonesHechoVenue } from './scouting.mjs';
import { llevaDiseno, renderizar, fotosConCalidad, fotosPorSlide, MIN_FOTOS } from './diseno.mjs';

cargarEnv();
const CHAT = String(env('TELEGRAM_CHAT_ID'));
const ARCHIVO = join(RAIZ, 'logs', 'bot-estado.json');

// Estado que sobrevive reinicios: último update leído y el cambio que espera texto.
let estado = { offset: 0, cambio: null, fotos: {} }; // fotos: id del mensaje de cada foto → { id, url, post }
try { estado = { ...estado, ...JSON.parse(readFileSync(ARCHIVO, 'utf8')) }; } catch {}
estado.fotos ??= {};
const guardar = () => {
  mkdirSync(join(RAIZ, 'logs'), { recursive: true });
  writeFileSync(ARCHIVO, JSON.stringify(estado));
};

const log = (...x) => console.log(new Date().toISOString(), ...x);
const decir = (text, extra = {}) => telegram('sendMessage', { chat_id: CHAT, text, ...extra });

async function leerPost(id) {
  const [p] = await supabase(`reserve_posts?id=eq.${encodeURIComponent(id)}&select=*`);
  return p ?? null;
}

// Cambia el estado solo si el post sigue en uno de los estados "desde".
async function moverEstado(id, desde, hacia) {
  const filas = await supabase(
    `reserve_posts?id=eq.${encodeURIComponent(id)}&estado=in.(${desde.join(',')})`,
    { method: 'PATCH', body: { estado: hacia }, prefer: 'return=representation' },
  );
  return filas[0] ?? null;
}

const yaSalio = (p) => ['publicando', 'publicado'].includes(p?.estado);
const VUELTAS = '9am, 11am, 2pm, 5pm u 8pm';

// Las 3 filas de un reel (una por red): comparten el video.
async function filasReel(post) {
  const video = post.media_urls?.find(esVideoUrl);
  if (post.formato !== 'reel' || !video) return [post];
  return supabase(`reserve_posts?formato=eq.reel&media_urls=cs.${encodeURIComponent(`{"${video}"}`)}&select=*&order=red.asc`);
}

async function moverGrupo(filas, desde, hacia) {
  const ids = filas.filter((f) => desde.includes(f.estado)).map((f) => f.id);
  if (!ids.length) return [];
  return supabase(`reserve_posts?id=in.(${ids.join(',')})&estado=in.(${desde.join(',')})`, {
    method: 'PATCH', body: { estado: hacia }, prefer: 'return=representation',
  });
}

// "Aprobar todos los reels de la semana" (S) y su deshacer (s). Solo toca los
// reels de esa semana que siguen en borrador: los que descartaste se quedan así.
async function alBotonSemana(accion, lunes, responder, ponerBotones) {
  const desde = `${lunes}T00:00:00-06:00`;
  const hasta = new Date(Date.parse(desde) + 7 * 864e5).toISOString();
  const rango = `formato=eq.reel&fecha_hora=gte.${encodeURIComponent(desde)}&fecha_hora=lt.${encodeURIComponent(hasta)}`;
  if (accion === 'S') {
    const filas = await supabase(`reserve_posts?${rango}&estado=eq.borrador`, { method: 'PATCH', body: { estado: 'aprobado' }, prefer: 'return=representation' });
    if (!filas.length) return responder('No quedaba ningún reel de esa semana en borrador.', true);
    const reels = new Set(filas.map((f) => f.media_urls?.[0])).size;
    await ponerBotones(botonesSemanaReelsHecho(lunes, reels));
    return responder(`✅ ${reels} reels aprobados (${filas.length} publicaciones). Salen solos a su hora.`, true);
  }
  // Deshacer: solo los que aún no salen.
  const filas = await supabase(`reserve_posts?${rango}&estado=eq.aprobado`, { method: 'PATCH', body: { estado: 'borrador' }, prefer: 'return=representation' });
  await ponerBotones(botonesSemanaReels(lunes));
  return responder(filas.length ? `↩️ ${filas.length} publicaciones regresaron a borrador.` : 'No había nada que deshacer.', !filas.length);
}

// Botones de un reel (en mayúscula): actúan sobre las 3 redes a la vez.
async function alBotonReel(accion, post, msg, responder, ponerBotones) {
  const filas = await filasReel(post);
  const salieron = filas.filter(yaSalio).map((f) => f.red);
  const nota = salieron.length ? ` (${salieron.join(', ')} ya se publicó)` : '';
  if (accion === 'A') {
    const hechas = await moverGrupo(filas, ['borrador', 'error'], 'aprobado');
    if (!hechas.length) return responder(`No había nada que aprobar${nota}.`, true);
    await ponerBotones(botonesReelHecho(post.id, '✅ Aprobado'));
    const tarde = new Date(post.fecha_hora) < new Date();
    return responder(tarde
      ? `✅ Aprobado en ${hechas.length} redes. Su hora ya pasó: sale en la siguiente vuelta (${VUELTAS}).`
      : `✅ Aprobado en ${hechas.length} redes para ${fechaBonita(post.fecha_hora)}${nota}`, tarde || Boolean(nota));
  }
  if (accion === 'D') {
    const hechas = await moverGrupo(filas, ['borrador', 'aprobado', 'error'], 'descartado');
    if (!hechas.length) return responder(`No había nada que descartar${nota}.`, true);
    await ponerBotones(botonesReelHecho(post.id, '❌ Descartado'));
    return responder(`❌ Descartado${nota}`, Boolean(nota));
  }
  if (accion === 'U') {
    const hechas = await moverGrupo(filas, ['aprobado', 'descartado'], 'borrador');
    if (!hechas.length) return responder(salieron.length ? 'Ya se publicó, no se puede deshacer.' : 'No había nada que deshacer.', true);
    await ponerBotones(botonesReel(post.id));
    return responder(`↩️ Regresó a borrador${nota}`);
  }
  if (accion === 'V') {
    const video = post.media_urls?.find(esVideoUrl);
    if (!video) return responder('Este reel no tiene video.', true);
    await responder('Mandando el video…');
    try {
      await mandarVideo(video, { reply_to: msg.message_id });
    } catch (e) {
      return decir(`No pude mandar el video (${e.message.slice(0, 200)}). Está aquí: ${video}`);
    }
  }
}

// ------------------------------------------------------------------ botones
// Botones de los venues del scouting. Tardan (Framer publica el sitio), así que
// se contesta primero y luego se avisa.
async function alBotonVenue(accion, id, responder, ponerBotones) {
  await responder(accion === 'P' ? 'Publicando en reserve.mx… tarda un minuto.' : 'Un momento…');
  try {
    if (accion === 'P') {
      const r = await publicarBorrador(id);
      if (!r.ok) return decir(r.motivo);
      await ponerBotones(botonesHechoVenue('✅ Publicado en reserve.mx'));
      return decir(`✅ ${r.nombre} ya está publicado en reserve.mx. Entra a los carruseles desde la próxima fábrica.`);
    }
    if (accion === 'X') {
      const r = await descartarBorrador(id);
      if (!r.ok) return decir(r.motivo);
      await ponerBotones(botonesHechoVenue('❌ Descartado (borrado de Framer)'));
      return decir(`❌ Borré ${r.nombre} de Framer.`);
    }
    const r = await resolverCambio(id, accion === 'K');
    if (!r.ok) return decir(r.motivo);
    if (accion === 'k') return ponerBotones(botonesHechoVenue('🙈 Ignorado'));
    await ponerBotones(botonesHechoVenue(r.accion === 'cerrar' ? '⛔ Quitado de reserve.mx' : '✅ Cambio aplicado'));
    return decir(r.accion === 'cerrar' ? `⛔ Quité ${r.slug} de reserve.mx (quedó como borrador en Framer).` : `✅ Cambio aplicado a ${r.slug}.`);
  } catch (e) {
    log('venue', accion, id, e.message);
    return decir(`⚠️ No pude hacerlo en Framer: ${e.message}`);
  }
}

async function alBoton(q) {
  const [accion, id] = String(q.data ?? '').split(':');
  const msg = q.message;
  const responder = (text, alerta = false) => telegram('answerCallbackQuery', { callback_query_id: q.id, text, show_alert: alerta });
  const ponerBotones = (reply_markup) =>
    telegram('editMessageReplyMarkup', { chat_id: CHAT, message_id: msg.message_id, reply_markup }).catch(() => {});

  if (['P', 'X', 'K', 'k'].includes(accion) && /^[\w-]{1,40}$/.test(id ?? '')) return alBotonVenue(accion, id, responder, ponerBotones);
  if ((accion === 'S' || accion === 's') && /^\d{4}-\d{2}-\d{2}$/.test(id ?? '')) return alBotonSemana(accion, id, responder, ponerBotones);
  if (accion === 'x' || !/^[0-9a-f-]{36}$/i.test(id ?? '')) return responder('Este mensaje ya no tiene acciones.');
  const post = await leerPost(id);
  if (!post) return responder('Ese post ya no existe.', true);
  if (['A', 'D', 'U', 'V'].includes(accion)) return alBotonReel(accion, post, msg, responder, ponerBotones);

  if (accion === 'a') {
    const p = await moverEstado(id, ['borrador', 'error'], 'aprobado');
    if (!p) return responder(yaSalio(post) ? 'Ese post ya se publicó.' : `Está como "${post.estado}".`, true);
    await ponerBotones(botonesHecho(id, '✅ Aprobado'));
    const tarde = new Date(post.fecha_hora) < new Date();
    return responder(tarde ? `✅ Aprobado. Su hora ya pasó: sale en la siguiente vuelta (${VUELTAS}).` : `✅ Aprobado para ${fechaBonita(post.fecha_hora)}`, tarde);
  }
  if (accion === 'd') {
    const p = await moverEstado(id, ['borrador', 'aprobado', 'error'], 'descartado');
    if (!p) return responder(yaSalio(post) ? 'Ese post ya se publicó.' : `Está como "${post.estado}".`, true);
    await ponerBotones(botonesHecho(id, '❌ Descartado'));
    return responder('❌ Descartado');
  }
  if (accion === 'u') {
    const p = await moverEstado(id, ['aprobado', 'descartado'], 'borrador');
    if (!p) return responder(yaSalio(post) ? 'Ya se publicó, no se puede deshacer.' : `Está como "${post.estado}".`, true);
    await ponerBotones(botones(id, post));
    return responder('↩️ Regresó a borrador');
  }
  if (accion === 'f') {
    const fotos = (post.media_urls ?? []).filter((u) => !/\.(mp4|mov|m4v)(\?|$)/i.test(u)).slice(0, 10);
    if (!fotos.length) return responder('Este post no tiene fotos.', true);
    await responder('Mandando fotos…');
    // Las bajamos aquí y las subimos: si Telegram las baja de Framer, a veces falla una.
    try {
      const form = new FormData();
      form.append('chat_id', CHAT);
      form.append('reply_parameters', JSON.stringify({ message_id: msg.message_id }));
      const media = [];
      const enviadas = [];
      for (const [i, url] of fotos.entries()) {
        const r = await fetch(fotoLigera(url));
        if (!r.ok) continue;
        form.append(`f${i}`, new Blob([await r.arrayBuffer()], { type: 'image/jpeg' }), `foto${i + 1}.jpg`);
        media.push({ type: 'photo', media: `attach://f${i}` });
        enviadas.push(url);
      }
      if (!media.length) return decir('No pude descargar las fotos de Framer.');
      form.append('media', JSON.stringify(media));
      const mensajes = await telegramArchivos('sendMediaGroup', form);
      // Recordamos qué foto es cada mensaje, para poder quitarla si le contestas.
      mensajes.forEach((m, i) => { if (enviadas[i]) estado.fotos[m.message_id] = { id, url: enviadas[i], post: msg.message_id }; });
      const llaves = Object.keys(estado.fotos);
      for (const k of llaves.slice(0, Math.max(0, llaves.length - 400))) delete estado.fotos[k];
      guardar();
      return decir('Para cambiar una foto, contéstale a esa foto: "quitar", "ponla de portada" o "cámbiala por una del salón vacío".', { reply_parameters: { message_id: mensajes[0].message_id } });
    } catch (e) {
      return decir(`No pude mandar las fotos: ${e.message}`);
    }
  }
  if (accion === 'v') {
    if (!llevaDiseno(post)) {
      return responder(`El diseño (portada y cierre) es para carruseles de ${MIN_FOTOS} fotos o más. Este sale con las fotos tal cual.`, true);
    }
    await responder('Armando el diseño…');
    let hecho;
    try {
      hecho = await renderizar(post);
      const form = new FormData();
      form.append('chat_id', CHAT);
      form.append('reply_parameters', JSON.stringify({ message_id: msg.message_id }));
      const media = hecho.archivos.slice(0, 10).map((archivo, i) => {
        form.append(`s${i}`, new Blob([readFileSync(archivo)], { type: 'image/jpeg' }), `slide${i + 1}.jpg`);
        return { type: 'photo', media: `attach://s${i}` };
      });
      media[0].caption = `🎨 Así sale en ${post.red} (${hecho.formato}). Para cambiar una foto, contéstale a esa imagen: "quitar", "ponla de foto de abajo de la portada", "cámbiala por una del salón vacío".`;
      form.append('media', JSON.stringify(media));
      const mensajes = await telegramArchivos('sendMediaGroup', form);
      // Recordamos qué foto del post sale en cada imagen, para entender lo que le contestes.
      const porSlide = fotosPorSlide(post);
      mensajes.forEach((m, i) => {
        const f = porSlide[i];
        if (f) estado.fotos[m.message_id] = f.length === 1 ? { id, url: f[0], post: msg.message_id } : { id, portada: f, post: msg.message_id };
      });
      const llaves = Object.keys(estado.fotos);
      for (const k of llaves.slice(0, Math.max(0, llaves.length - 400))) delete estado.fotos[k];
      guardar();
    } catch (e) {
      log('ver diseño falló', e.message);
      return decir(`No pude armar el diseño: ${e.message.slice(0, 300)}`);
    } finally {
      hecho?.borrar();
    }
    return;
  }
  if (accion === 'c') {
    if (yaSalio(post)) return responder('Ese post ya se publicó.', true);
    estado.cambio = { id, message_id: msg.message_id };
    guardar();
    await responder('✏️ Escribe el cambio');
    return decir(`✏️ ¿Qué le cambio al post de ${post.venue ?? 'Reserve'} (${post.red}, ${fechaBonita(post.fecha_hora)})?\nEscríbelo en un mensaje, por ejemplo: "más corto", "menciona la capilla", "otro venue".`, {
      reply_markup: { force_reply: true, input_field_placeholder: '¿Qué le cambio?' },
    });
  }
  return responder('No entendí ese botón.');
}

// ------------------------------------------------------------ pedir cambio
async function datosVenue(nombre) {
  if (!nombre) return null;
  const tabla = process.env.RESERVE_VENUES_TABLE || 'venues';
  const [v] = await supabase(`${tabla}?nombre=eq.${encodeURIComponent(nombre)}&select=nombre,datos,fotos&limit=1`).catch(() => []);
  if (!v) return null;
  const datos = Object.fromEntries(
    Object.entries(v.datos ?? {})
      .filter(([k]) => !CAMPO_PRECIO.test(k))
      .map(([k, x]) => [k, typeof x === 'string' ? sinPrecios(x) : x])
      .filter(([, x]) => x !== ''),
  );
  return { nombre: v.nombre, ...datos };
}

async function aplicarCambio(pedido) {
  const { id, message_id } = estado.cambio;
  estado.cambio = null;
  guardar();
  const post = await leerPost(id);
  if (!post || yaSalio(post)) return decir('Ese post ya no se puede cambiar.');
  await decir('⏳ Reescribiendo…');
  const venue = await datosVenue(post.venue);
  const prompt = `Reescribe este post de ${post.red} (${post.formato}) de Reserve según lo que pide Marlon.

Lo que pide: ${pedido}

Copy actual:
${post.copy}

${venue ? `Datos del venue (usa solo estos):\n${JSON.stringify(venue).slice(0, 15000)}\n\n` : ''}Reglas:
- Sigue el tono y las reglas de CLAUDE.md y conserva el estilo del copy actual (largo, saltos de línea, emojis, hashtags), salvo que pida otra cosa.
- NUNCA menciones precios, costos, tarifas ni montos. Invita a cotizar en reserve.mx.
- Si pide otro venue, no lo inventes: dile en una línea que eso se cambia regenerando la semana.

Responde SOLO con el copy nuevo, listo para publicar. Sin comillas ni explicaciones.`;
  let copy;
  try {
    copy = sinPrecios(String(await claudeAsync(prompt)).replace(/^```\w*\n?|```$/g, '').trim());
  } catch (e) {
    log('cambio falló', e.message);
    return decir(`No pude reescribirlo: ${e.message.slice(0, 300)}`);
  }
  if (!copy) return decir('Claude no devolvió texto. Intenta pedirlo de otra forma.');
  const [nuevo] = await supabase(`reserve_posts?id=eq.${encodeURIComponent(id)}`, {
    method: 'PATCH', body: { copy, estado: 'borrador' }, prefer: 'return=representation',
  });
  await telegram('editMessageReplyMarkup', {
    chat_id: CHAT, message_id,
    reply_markup: { inline_keyboard: [[{ text: '✏️ Cambiado: ver la versión nueva abajo', callback_data: 'x:0' }]] },
  }).catch(() => {});
  await mandarPost(nuevo);
}

// ------------------------------------------------------------ fotos del post
const sinParametros = (url) => String(url).split('?')[0];
const esJpgBase = (u) => /\.jpe?g$/i.test(sinParametros(u));

async function excluirFoto(base, venue) {
  await supabase('fotos_excluidas?on_conflict=url', {
    method: 'POST', body: [{ url: base, venue }], prefer: 'resolution=merge-duplicates,return=minimal',
  }).catch((e) => log('no guardé la exclusión', e.message));
}

// Fotos del venue que no están en el post ni excluidas (candidatas a entrar).
async function fotosLibres(post, media) {
  if (!post.venue) return [];
  const tabla = process.env.RESERVE_VENUES_TABLE || 'venues';
  const [v] = await supabase(`${tabla}?nombre=eq.${encodeURIComponent(post.venue)}&select=fotos&limit=1`).catch(() => []);
  const fuera = new Set((await supabase('fotos_excluidas?select=url').catch(() => [])).map((x) => x.url));
  const usadas = new Set(media.map(sinParametros));
  const libres = (v?.fotos ?? []).filter((u) => esJpgBase(u) && !fuera.has(sinParametros(u)) && !usadas.has(sinParametros(u)));
  // Solo las que dan la calidad para redes (las medidas ya están guardadas casi siempre).
  try {
    const buenas = await fotosConCalidad(libres);
    return libres.filter((u) => buenas.has(sinParametros(u)));
  } catch (e) {
    log('no pude medir la calidad', e.message);
    return libres;
  }
}

// Guarda las fotos nuevas del post y te lo reenvía con sus botones.
async function guardarFotos(post, media, mensajePost, aviso) {
  const [nuevo] = await supabase(`reserve_posts?id=eq.${encodeURIComponent(post.id)}`, {
    method: 'PATCH', body: { media_urls: media }, prefer: 'return=representation',
  });
  await telegram('editMessageReplyMarkup', {
    chat_id: CHAT, message_id: mensajePost,
    reply_markup: { inline_keyboard: [[{ text: '📸 Fotos cambiadas: ver la versión nueva abajo', callback_data: 'x:0' }]] },
  }).catch(() => {});
  const sinDiseno = nuevo.formato === 'carrusel' && !llevaDiseno(nuevo);
  await decir(sinDiseno ? `${aviso}\n⚠️ Con menos de ${MIN_FOTOS} fotos el carrusel sale sin la portada ni el cierre de Reserve.` : aviso);
  await mandarPost(nuevo);
}

// "quitar": la saca, pone otra del venue si hay y no la vuelve a usar.
async function quitarFoto({ id, url, post: mensajePost }) {
  const post = await leerPost(id);
  if (!post) return decir('Ese post ya no existe.');
  if (yaSalio(post)) return decir('Ese post ya se publicó; no puedo cambiarle las fotos.');
  const base = sinParametros(url);
  const media = post.media_urls.filter((u) => sinParametros(u) !== base);
  if (media.length === post.media_urls.length) return decir('Esa foto ya no está en el post.');
  await excluirFoto(base, post.venue);
  const [otra] = post.formato === 'carrusel' ? await fotosLibres(post, media) : [];
  if (otra) media.push(fotoLigera(otra));
  if (!media.length) return decir('Era la única foto del post; no la quito. Mejor descarta el post.');
  return guardarFotos(post, media, mensajePost, `🗑 Quité esa foto${otra ? ' y puse otra del mismo venue' : ''}. Tampoco la voy a usar en semanas futuras.`);
}

// Cualquier otra instrucción sobre una foto ("cámbiala por una del salón vacío",
// "ponla de foto de abajo de la portada"): Claude ve la foto y las del venue que quedan, y decide.
async function instruccionFoto({ id, url, post: mensajePost }, pedido) {
  const post = await leerPost(id);
  if (!post) return decir('Ese post ya no existe.');
  if (yaSalio(post)) return decir('Ese post ya se publicó; no puedo cambiarle las fotos.');
  const base = sinParametros(url);
  const pos = post.media_urls.findIndex((u) => sinParametros(u) === base);
  if (pos < 0) return decir('Esa foto ya no está en el post.');
  await decir('⏳ Viendo las fotos del venue…');

  const libres = (await fotosLibres(post, post.media_urls)).slice(0, 20);
  const dir = join(RAIZ, 'logs', `fotos-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  const bajar = async (u, nombre) => {
    const r = await fetch(`${sinParametros(u)}?scale-down-to=768`);
    if (!r.ok) return false;
    writeFileSync(join(dir, nombre), Buffer.from(await r.arrayBuffer()));
    return true;
  };
  try {
    await bajar(url, 'actual.jpg');
    const opciones = [];
    for (const [i, u] of libres.entries()) if (await bajar(u, `opcion-${i + 1}.jpg`)) opciones.push({ archivo: `opcion-${i + 1}.jpg`, url: u });
    const prompt = `Marlon está revisando un post de ${post.red} (${post.formato}) del venue ${post.venue ?? 'Reserve'}.
Le contestó a una de sus fotos con esta instrucción: "${pedido}"

La foto a la que le contestó está en logs/${dir.split('/').pop()}/actual.jpg (es la número ${pos + 1} de ${post.media_urls.length}).
${llevaDiseno(post)
    ? `Así se arma el carrusel: las fotos 1 y 2 van juntas en la portada (la 1 arriba, la 2 abajo), de la 3 a la ${post.media_urls.length - 1} va una por slide y la ${post.media_urls.length} es el cierre con el nombre del venue.`
    : 'La foto 1 es la portada.'}
${opciones.length ? `Fotos del mismo venue que NO están en el post y puede usar:\n${opciones.map((o) => `- logs/${dir.split('/').pop()}/${o.archivo}`).join('\n')}` : 'No hay más fotos del venue disponibles.'}

Abre y mira las fotos que necesites con la herramienta Read. Luego responde SOLO un JSON, sin texto extra:
{"accion": "cambiar" | "quitar" | "mover" | "nada", "opcion": "<archivo de la opción elegida, solo si accion es cambiar>", "posicion": <número de 1 a ${post.media_urls.length}, solo si accion es mover>, "respuesta": "<una frase corta para Marlon diciendo qué hiciste o por qué no>"}
- cambiar: reemplazarla por la opción que mejor cumpla lo que pide.
- quitar: sacarla sin poner otra.
- mover: ponerla en otro lugar (posicion). "De portada" o "arriba de la portada" es 1; "abajo de la portada" es 2; "al final" o "de cierre" es la última.
- nada: si no hay ninguna opción que cumpla lo que pide (explícalo en "respuesta").`;
    const decision = extraerJson(await claudeAsync(prompt));
    let media = [...post.media_urls];
    if (decision.accion === 'cambiar') {
      const elegida = opciones.find((o) => o.archivo === String(decision.opcion ?? '').split('/').pop());
      if (!elegida) return decir('No encontré una foto del venue que cumpla eso; no cambié nada.');
      media[pos] = fotoLigera(elegida.url);
    } else if (decision.accion === 'quitar') {
      if (media.length < 2) return decir('Era la única foto del post; no la quito. Mejor descarta el post.');
      media.splice(pos, 1);
      await excluirFoto(base, post.venue);
    } else if (decision.accion === 'mover' || decision.accion === 'portada') {
      const destino = decision.accion === 'portada' ? 0 : Math.min(Math.max(Number(decision.posicion) - 1, 0), media.length - 1);
      if (!Number.isInteger(destino)) return decir('No entendí a qué lugar moverla; dime "de portada", "abajo de la portada" o "al final".');
      const [movida] = media.splice(pos, 1);
      media.splice(destino, 0, movida);
    } else {
      return decir(decision.respuesta || 'No le cambié nada a las fotos.');
    }
    return guardarFotos(post, media, mensajePost, `📸 ${decision.respuesta || 'Listo, cambié las fotos.'}`);
  } catch (e) {
    log('instrucción de foto falló', e.message);
    return decir(`No pude hacer ese cambio: ${e.message.slice(0, 300)}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- mensajes
async function alMensaje(m) {
  const texto = String(m.text ?? m.caption ?? '').trim();
  const foto = estado.fotos[m.reply_to_message?.message_id];
  if (foto?.portada) {
    return decir('Esa es la portada y lleva dos fotos (arriba y abajo). Para cambiar una, toca 🖼 Ver fotos en el post y contéstale a esa foto. Para poner otra en la portada, contéstale a su imagen: "ponla de foto de abajo de la portada".');
  }
  if (foto) {
    // "quitar" / "esta no" va directo; lo demás lo interpreta Claude viendo las fotos.
    const corto = texto.split(/\s+/).length <= 3;
    if (!texto || (corto && /\b(no|quita\w*|quíta\w*|elimina\w*|borra\w*|fuera|saca\w*)\b/i.test(texto))) return quitarFoto(foto);
    return instruccionFoto(foto, texto);
  }
  if (m.reply_to_message?.photo || m.photo) {
    return decir('No reconozco esa foto (es de antes de una actualización del bot o ya la quité). Toca 🖼 Ver fotos o 🎨 Ver diseño otra vez y contéstale a la imagen.');
  }
  if (/^\/(start|ayuda|help)\b/.test(texto)) {
    return decir('Soy el bot de Reserve.\n\nCada domingo te mando los posts de la semana con botones:\n✅ Aprobar: se publica solo a su hora.\n❌ Descartar: no se publica.\n✏️ Pedir cambio: me escribes qué cambiar y Claude lo reescribe.\n🖼 Ver fotos y 🎨 Ver diseño: contéstale a una foto o imagen para quitarla, cambiarla por otra o moverla (por ejemplo "ponla de foto de abajo de la portada").\n\nCada domingo en la mañana te llegan los reels de la semana (11am y 5pm cada día), cada uno con su video. Descarta los que no te gusten y al final aprueba todos con un botón (sale en Instagram, Facebook y TikTok).\n\nVenues: cada semana el scouting sube venues nuevos a Framer como borrador y te los manda aquí. ✅ Publicar los pone en reserve.mx; ❌ Descartar los borra. Si propone cambios a un venue que ya existe, solo se aplican si tocas ✅ Aplicar.\n\n/pendientes: te reenvío los borradores que faltan.\n/venues: te mando los venues que siguen en borrador en Framer.');
  }
  if (/^\/venues\b/.test(texto)) {
    await decir('Buscando los borradores en Framer…');
    try { await mandarBorradores(); } catch (e) { await decir(`⚠️ No pude leer Framer: ${e.message}`); }
    return;
  }
  if (/^\/pendientes\b/.test(texto)) {
    const posts = await supabase(`reserve_posts?estado=eq.borrador&fecha_hora=gte.${encodeURIComponent(new Date().toISOString())}&order=fecha_hora.asc&select=*`);
    if (!posts.length) return decir('No hay borradores pendientes. 🎉');
    // Los reels van juntos (sus 3 redes en un solo mensaje, con el video).
    const reels = new Map();
    const sueltos = [];
    for (const p of posts) {
      const video = p.formato === 'reel' && p.media_urls?.find(esVideoUrl);
      if (video) reels.set(video, [...(reels.get(video) ?? []), p]);
      else sueltos.push(p);
    }
    const total = sueltos.length + reels.size;
    await decir(`📝 ${total} ${total === 1 ? 'borrador pendiente' : 'borradores pendientes'}${reels.size ? ` (${reels.size} ${reels.size === 1 ? 'reel' : 'reels'})` : ''}:`);
    await mandarParaRevision(sueltos);
    for (const filas of reels.values()) { await mandarReel(filas); await dormir(1200); }
    return;
  }
  if (estado.cambio && texto) return aplicarCambio(texto);
  return decir('Usa los botones de cada post, o /pendientes para ver los borradores (/venues para los venues). /ayuda para más.');
}

// -------------------------------------------------------------------- ciclo
log('bot de Reserve escuchando');
let ultimoError = 0;
for (;;) {
  try {
    const updates = await telegram('getUpdates', {
      offset: estado.offset, timeout: 50, allowed_updates: ['message', 'callback_query'],
    }, { espera: 65_000 });
    for (const u of updates) {
      estado.offset = u.update_id + 1;
      guardar();
      try {
        if (u.callback_query) {
          if (String(u.callback_query.message?.chat?.id) !== CHAT) continue;
          await alBoton(u.callback_query);
        } else if (u.message) {
          if (String(u.message.chat?.id) !== CHAT) continue; // nadie más le da órdenes
          await alMensaje(u.message);
        }
      } catch (e) {
        log('error atendiendo', u.update_id, e.message);
        await decir(`⚠️ Algo falló: ${e.message.slice(0, 300)}`).catch(() => {});
      }
    }
  } catch (e) {
    if (Date.now() - ultimoError > 60_000) log('error leyendo Telegram', e.message);
    ultimoError = Date.now();
    await dormir(5000);
  }
}
