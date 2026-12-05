// RES · Bot de Telegram: aprobar, descartar o pedir cambios a los borradores.
// Corre todo el tiempo en el servidor como servicio (reserve-bot), escuchando
// a @reservemx_avisos_bot. Solo obedece a TELEGRAM_CHAT_ID.
//
//   Botones de cada post: ✅ Aprobar · ❌ Descartar · ✏️ Pedir cambio · 🖼 Ver fotos
//   Contestar "quitar" a una foto de "Ver fotos": la quita del post y de semanas futuras.
//   Comandos: /pendientes (reenvía los borradores) · /ayuda
//
// Ver qué está haciendo:  sudo journalctl -u reserve-bot -f
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { RAIZ, cargarEnv, env, supabase, telegram, telegramArchivos, claudeAsync, sinPrecios, CAMPO_PRECIO, fotoLigera, dormir } from './lib.mjs';
import { mandarPost, mandarParaRevision, botones, botonesHecho, fechaBonita } from './revision.mjs';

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

// ------------------------------------------------------------------ botones
async function alBoton(q) {
  const [accion, id] = String(q.data ?? '').split(':');
  const msg = q.message;
  const responder = (text, alerta = false) => telegram('answerCallbackQuery', { callback_query_id: q.id, text, show_alert: alerta });
  const ponerBotones = (reply_markup) =>
    telegram('editMessageReplyMarkup', { chat_id: CHAT, message_id: msg.message_id, reply_markup }).catch(() => {});

  if (accion === 'x' || !/^[0-9a-f-]{36}$/i.test(id ?? '')) return responder('Este mensaje ya no tiene acciones.');
  const post = await leerPost(id);
  if (!post) return responder('Ese post ya no existe.', true);

  if (accion === 'a') {
    const p = await moverEstado(id, ['borrador', 'error'], 'aprobado');
    if (!p) return responder(yaSalio(post) ? 'Ese post ya se publicó.' : `Está como "${post.estado}".`, true);
    await ponerBotones(botonesHecho(id, '✅ Aprobado'));
    const tarde = new Date(post.fecha_hora) < new Date();
    return responder(tarde ? '✅ Aprobado. Su hora ya pasó: sale en la siguiente vuelta (9am, 2pm u 8pm).' : `✅ Aprobado para ${fechaBonita(post.fecha_hora)}`, tarde);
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
    await ponerBotones(botones(id));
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
      return decir('Para quitar una foto, contéstale a esa foto con "quitar".', { reply_parameters: { message_id: mensajes[0].message_id } });
    } catch (e) {
      return decir(`No pude mandar las fotos: ${e.message}`);
    }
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

// ------------------------------------------------------------ quitar foto
const sinParametros = (url) => String(url).split('?')[0];

async function quitarFoto({ id, url, post: mensajePost }) {
  const post = await leerPost(id);
  if (!post) return decir('Ese post ya no existe.');
  if (yaSalio(post)) return decir('Ese post ya se publicó; no puedo cambiarle las fotos.');
  const base = sinParametros(url);
  let media = post.media_urls.filter((u) => sinParametros(u) !== base);
  if (media.length === post.media_urls.length) return decir('Esa foto ya no está en el post.');

  // No se vuelve a usar en semanas futuras.
  await supabase('fotos_excluidas?on_conflict=url', {
    method: 'POST', body: [{ url: base, venue: post.venue }], prefer: 'resolution=merge-duplicates,return=minimal',
  }).catch((e) => log('no guardé la exclusión', e.message));

  // Si el venue tiene más fotos, pone otra en su lugar para no achicar el carrusel.
  let repuesta = false;
  if (post.formato === 'carrusel' && post.venue) {
    const tabla = process.env.RESERVE_VENUES_TABLE || 'venues';
    const [v] = await supabase(`${tabla}?nombre=eq.${encodeURIComponent(post.venue)}&select=fotos&limit=1`).catch(() => []);
    const fuera = new Set((await supabase('fotos_excluidas?select=url').catch(() => [])).map((x) => x.url));
    const usadas = new Set(media.map(sinParametros));
    const otra = (v?.fotos ?? []).find((u) => /\.jpe?g$/i.test(sinParametros(u)) && !fuera.has(sinParametros(u)) && !usadas.has(sinParametros(u)));
    if (otra) { media.push(fotoLigera(otra)); repuesta = true; }
  }
  if (!media.length) return decir('Era la única foto del post; no la quito. Mejor descarta el post.');

  const [nuevo] = await supabase(`reserve_posts?id=eq.${encodeURIComponent(id)}`, {
    method: 'PATCH', body: { media_urls: media }, prefer: 'return=representation',
  });
  for (const [k, f] of Object.entries(estado.fotos)) if (f.id === id && sinParametros(f.url) === base) delete estado.fotos[k];
  guardar();
  await telegram('editMessageReplyMarkup', {
    chat_id: CHAT, message_id: mensajePost,
    reply_markup: { inline_keyboard: [[{ text: '📸 Fotos cambiadas: ver la versión nueva abajo', callback_data: 'x:0' }]] },
  }).catch(() => {});
  await decir(`🗑 Quité esa foto${repuesta ? ' y puse otra del mismo venue' : ''}. Tampoco la voy a usar en semanas futuras.`);
  await mandarPost(nuevo);
}

// ---------------------------------------------------------------- mensajes
async function alMensaje(m) {
  const texto = String(m.text ?? m.caption ?? '').trim();
  const foto = estado.fotos[m.reply_to_message?.message_id];
  if (foto) {
    if (/\b(no|quita\w*|quíta\w*|elimina\w*|borra\w*|fuera|saca\w*)\b/i.test(texto) || !texto) return quitarFoto(foto);
    return decir('Si quieres quitar esa foto, contéstale con "quitar". Para cambiar el texto usa ✏️ Pedir cambio.');
  }
  if (m.reply_to_message?.photo || m.photo) {
    return decir('No reconozco esa foto (es de antes o ya la quité). Toca 🖼 Ver fotos en el post y contéstale a la foto con "quitar".');
  }
  if (/^\/(start|ayuda|help)\b/.test(texto)) {
    return decir('Soy el bot de Reserve.\n\nCada domingo te mando los posts de la semana con botones:\n✅ Aprobar: se publica solo a su hora.\n❌ Descartar: no se publica.\n✏️ Pedir cambio: me escribes qué cambiar y Claude lo reescribe.\n🖼 Ver fotos: todas las fotos del post. Contéstale \"quitar\" a una foto para sacarla.\n\n/pendientes: te reenvío los borradores que faltan.');
  }
  if (/^\/pendientes\b/.test(texto)) {
    const posts = await supabase(`reserve_posts?estado=eq.borrador&fecha_hora=gte.${encodeURIComponent(new Date().toISOString())}&order=fecha_hora.asc&select=*`);
    if (!posts.length) return decir('No hay borradores pendientes. 🎉');
    return mandarParaRevision(posts, { titulo: `📝 ${posts.length} borradores pendientes:` });
  }
  if (estado.cambio && texto) return aplicarCambio(texto);
  return decir('Usa los botones de cada post, o /pendientes para ver los borradores. /ayuda para más.');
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
