// RES · Scouting de venues: el puente entre la sesión semanal de scouting (en
// la nube, repo MarlonMontS/reserve-scouting) y Framer.
//
// La sesión de scouting deja cada venue en el bucket privado "scouting" de
// Supabase:
//   entregas/<fecha>/<slug>/venue.json   (qué hacer y los campos)
//   entregas/<fecha>/<slug>/vacio-01.jpg … montaje-01.jpg …
// Este script (n8n lo corre cada día) las recibe: los venues nuevos los sube a
// Framer como BORRADOR y te los manda a Telegram con botones; los cambios a
// venues que ya existen solo se aplican si los apruebas. También deja una foto
// del catálogo en estado/catalogo.json para que la siguiente sesión sepa qué hay.
//
//   node scripts/scouting.mjs             # exporta el catálogo y recibe entregas
//   node scripts/scouting.mjs --exportar  # solo exporta el catálogo
//   node scripts/scouting.mjs --prueba    # muestra qué recibiría, sin tocar nada
//   node scripts/scouting.mjs --borradores  # te manda los borradores de Framer
//
// Botones en Telegram (los atiende bot.mjs):
//   P:<id> publica un borrador en reserve.mx   X:<id> lo borra de Framer
//   K:<n>  aplica un cambio propuesto           k:<n> lo ignora
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RAIZ, cargarEnv, env, telegram, telegramArchivos, salir, dormir } from './lib.mjs';

const BUCKET = 'scouting';
const COLECCION = () => (process.env.FRAMER_COLECCION || 'Listing Detail').trim();
const SLOTS = 20; // la página del venue muestra 20 fotos: 1-10 vacío, 11-20 montaje
const CAMBIOS = join(RAIZ, 'logs', 'scouting-cambios.json');
const CAMPOS_TEXTO = [
  'Descripción', 'Precio', 'Lo que incluye:', 'Lo que no incluye:', 'Capacidad', 'Dirección',
  'Espacios', 'Ciudad', 'Tiempo de renta', 'Hora extra:', 'Disponibilidad', 'Fuentes', 'Región Filtro',
];

// ------------------------------------------------------- Supabase Storage
function storage(ruta, { method = 'GET', body, headers = {} } = {}) {
  const key = env('SUPABASE_SERVICE_KEY');
  return fetch(`${env('SUPABASE_URL').replace(/\/$/, '')}/storage/v1/${ruta}`, {
    method,
    body,
    headers: { apikey: key, ...(key.startsWith('eyJ') ? { Authorization: `Bearer ${key}` } : {}), ...headers },
  });
}

async function asegurarBucket() {
  const r = await storage(`bucket/${BUCKET}`);
  if (r.ok) return;
  const c = await storage('bucket', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: BUCKET, name: BUCKET, public: false }),
  });
  if (!c.ok && c.status !== 409) throw new Error(`No pude crear el bucket ${BUCKET}: ${c.status} ${await c.text()}`);
}

async function listar(prefijo) {
  const r = await storage(`object/list/${BUCKET}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prefix: prefijo, limit: 1000, sortBy: { column: 'name', order: 'asc' } }),
  });
  if (!r.ok) throw new Error(`No pude listar ${prefijo}: ${r.status} ${await r.text()}`);
  return r.json();
}

async function bajar(ruta) {
  const r = await storage(`object/${BUCKET}/${ruta}`);
  if (!r.ok) throw new Error(`No pude bajar ${ruta}: ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}

async function subir(ruta, contenido, tipo = 'application/json') {
  const r = await storage(`object/${BUCKET}/${ruta}`, {
    method: 'POST', body: contenido, headers: { 'Content-Type': tipo, 'x-upsert': 'true' },
  });
  if (!r.ok) throw new Error(`No pude subir ${ruta}: ${r.status} ${await r.text()}`);
}

// ------------------------------------------------------------------ Framer
async function conFramer(fn) {
  const { connect } = await import('framer-api');
  const framer = await connect(env('FRAMER_PROJECT_URL'), env('FRAMER_API_KEY'));
  try {
    const col = (await framer.getCollections()).find((c) => c.name.trim().toLowerCase() === COLECCION().toLowerCase());
    if (!col) throw new Error(`No encontré la colección "${COLECCION()}" en Framer`);
    const campos = await col.getFields();
    const porNombre = new Map(campos.map((c) => [c.name.trim().toLowerCase(), c]));
    const campo = (nombre) => porNombre.get(nombre.trim().toLowerCase());
    const imagenes = campos.filter((c) => c.type === 'image')
      .sort((a, b) => Number(a.name.match(/\d+/)?.[0] ?? 0) - Number(b.name.match(/\d+/)?.[0] ?? 0));
    return await fn({ framer, col, campos, campo, imagenes });
  } finally {
    await framer.disconnect().catch(() => {});
  }
}

const textoDe = (item, campo) => (campo && item.fieldData?.[campo.id]?.value != null ? String(item.fieldData[campo.id].value) : '');
const fotosDe = (item, imagenes) => imagenes.map((c) => item.fieldData?.[c.id]?.value?.url).filter(Boolean);

// Publica el sitio con lo que haya en Framer (incluye otros cambios sin publicar).
async function publicarSitio(framer) {
  const r = await framer.publish();
  await framer.deploy(r.deployment.id);
  return r.hostnames?.map((h) => h.hostname ?? h).filter(Boolean) ?? [];
}

// Llena los 20 lugares: primero vacío (1-10) y montaje (11-20); si una categoría
// no llega a 10, toma las que sobran de la otra; si aún falta, repite.
export function llenarSlots(vacio, montaje) {
  const v = [...vacio], m = [...montaje];
  const faltaV = Math.max(0, 10 - v.length), faltaM = Math.max(0, 10 - m.length);
  v.push(...m.slice(10, 10 + faltaV));
  m.push(...vacio.slice(10, 10 + faltaM));
  const diez = (arr, otra) => {
    const base = arr.length ? arr : otra;
    const out = [...arr];
    for (let i = 0; out.length < 10 && base.length; i++) out.push(base[i % base.length]);
    return out.slice(0, 10);
  };
  return [...diez(v, m), ...diez(m, v)].slice(0, SLOTS);
}

function fieldData({ campo }, datos) {
  const fd = {};
  for (const [nombre, valor] of Object.entries(datos)) {
    const c = campo(nombre);
    if (!c) throw new Error(`Framer no tiene el campo "${nombre}"`);
    if (c.type !== 'string' && c.type !== 'formattedText') throw new Error(`El campo "${nombre}" no es de texto`);
    fd[c.id] = { type: c.type, value: String(valor ?? '') };
  }
  return fd;
}

// --------------------------------------------------------------- catálogo
export async function exportarCatalogo() {
  const catalogo = await conFramer(async ({ col, campo, imagenes }) => {
    const items = await col.getItems();
    return items.map((i) => ({
      id: i.id,
      slug: i.slug,
      borrador: Boolean(i.draft),
      nombre: textoDe(i, campo('Título')),
      campos: Object.fromEntries(CAMPOS_TEXTO.map((n) => [n, textoDe(i, campo(n))])),
      fotos: fotosDe(i, imagenes),
    }));
  });
  await asegurarBucket();
  await subir('estado/catalogo.json', JSON.stringify({ fecha: new Date().toISOString(), venues: catalogo }, null, 1));
  return { venues: catalogo.length, borradores: catalogo.filter((v) => v.borrador).length };
}

// ----------------------------------------------------------- Telegram
const CHAT = () => String(env('TELEGRAM_CHAT_ID'));
const recortar = (t, n) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

export const botonesBorrador = (id) => ({
  inline_keyboard: [[
    { text: '✅ Publicar en reserve.mx', callback_data: `P:${id}` },
    { text: '❌ Descartar', callback_data: `X:${id}` },
  ]],
});
export const botonesCambio = (n, cerrar = false) => ({
  inline_keyboard: [[
    { text: cerrar ? '⛔ Quitar de reserve.mx' : '✅ Aplicar cambio', callback_data: `K:${n}` },
    { text: '🙈 Ignorar', callback_data: `k:${n}` },
  ]],
});
export const botonesHechoVenue = (etiqueta) => ({ inline_keyboard: [[{ text: etiqueta, callback_data: 'x:0' }]] });

async function mandarTarjeta({ foto, texto, reply_markup }) {
  if (foto) {
    try {
      const form = new FormData();
      form.append('chat_id', CHAT());
      form.append('photo', new Blob([foto], { type: 'image/jpeg' }), 'portada.jpg');
      form.append('caption', recortar(texto, 1000));
      form.append('reply_markup', JSON.stringify(reply_markup));
      return await telegramArchivos('sendPhoto', form);
    } catch {}
  }
  return telegram('sendMessage', { chat_id: CHAT(), text: recortar(texto, 4000), reply_markup });
}

function textoVenue(nombre, campos, { titulo, resumen, dudas } = {}) {
  const linea = (n) => (campos[n] ? `${n.replace(/:$/, '')}: ${recortar(campos[n].replace(/\s+/g, ' '), 160)}\n` : '');
  return `${titulo}\n${nombre}${campos.Ciudad ? ` · ${campos.Ciudad}` : ''}\n\n`
    + (resumen ? `${resumen}\n\n` : '')
    + linea('Capacidad') + linea('Espacios') + linea('Dirección')
    + (dudas?.length ? `\n⚠️ Revisa:\n${dudas.map((d) => `• ${d}`).join('\n')}\n` : '');
}

// Manda a Telegram los borradores que ya están en Framer (comando /venues).
export async function mandarBorradores() {
  const borradores = await conFramer(async ({ col, campo, imagenes }) =>
    (await col.getItems()).filter((i) => i.draft).map((i) => ({
      id: i.id,
      nombre: textoDe(i, campo('Título')) || i.slug,
      campos: Object.fromEntries(CAMPOS_TEXTO.map((n) => [n, textoDe(i, campo(n))])),
      portada: fotosDe(i, imagenes)[0],
    })));
  if (!borradores.length) {
    await telegram('sendMessage', { chat_id: CHAT(), text: 'No hay venues en borrador en Framer. 🎉' });
    return 0;
  }
  await telegram('sendMessage', { chat_id: CHAT(), text: `🏛 ${borradores.length} venues en borrador en Framer (no salen en reserve.mx hasta que los publiques):` });
  for (const b of borradores) {
    let foto = null;
    if (b.portada) {
      const r = await fetch(`${b.portada.split('?')[0]}?scale-down-to=1024`).catch(() => null);
      if (r?.ok) foto = Buffer.from(await r.arrayBuffer());
    }
    await mandarTarjeta({ foto, texto: textoVenue(b.nombre, b.campos, { titulo: '📝 Borrador en Framer' }), reply_markup: botonesBorrador(b.id) });
    await dormir(1200);
  }
  return borradores.length;
}

// ------------------------------------------------- cambios por aprobar
const leerCambios = () => { try { return JSON.parse(readFileSync(CAMBIOS, 'utf8')); } catch { return { siguiente: 1, pendientes: {} }; } };
const guardarCambios = (c) => { mkdirSync(join(RAIZ, 'logs'), { recursive: true }); writeFileSync(CAMBIOS, JSON.stringify(c, null, 1)); };

// ------------------------------------------------------------- entregas
async function entregasNuevas() {
  const nuevas = [];
  for (const fecha of await listar('entregas/')) {
    if (fecha.id) continue; // solo carpetas
    for (const venue of await listar(`entregas/${fecha.name}/`)) {
      if (venue.id) continue;
      const base = `entregas/${fecha.name}/${venue.name}`;
      const archivos = (await listar(`${base}/`)).filter((a) => a.id).map((a) => a.name);
      if (!archivos.includes('venue.json') || archivos.includes('recibido.json')) continue;
      nuevas.push({ base, archivos });
    }
  }
  return nuevas;
}

async function recibirNuevo(ctx, entrega, venue) {
  const { framer, col, imagenes } = ctx;
  const items = await col.getItems();
  if (items.some((i) => i.slug === venue.slug)) throw new Error(`ya existe un venue con el slug "${venue.slug}" en Framer`);
  const vacio = venue.fotos?.vacio ?? [], montaje = venue.fotos?.montaje ?? [];
  if (vacio.length + montaje.length < 10) throw new Error(`trae ${vacio.length + montaje.length} fotos y el mínimo es 10`);
  const faltan = [...vacio, ...montaje].filter((f) => !entrega.archivos.includes(f));
  if (faltan.length) throw new Error(`faltan fotos en el bucket: ${faltan.join(', ')}`);

  const urls = new Map();
  let portada = null;
  for (const f of [...new Set([...vacio, ...montaje])]) {
    const bytes = await bajar(`${entrega.base}/${f}`);
    portada ??= bytes;
    const tipo = /\.png$/i.test(f) ? 'image/png' : /\.webp$/i.test(f) ? 'image/webp' : 'image/jpeg';
    const asset = await framer.uploadImage({ image: { bytes, mimeType: tipo }, name: `${venue.slug}-${f}` });
    urls.set(f, asset.url);
  }
  const datos = { 'Título': venue.nombre, ...venue.campos, Ciudad: venue.ciudad ?? venue.campos?.Ciudad ?? '' };
  if (!String(datos.Precio ?? '').trim()) datos.Precio = '*Solicitar Cotización';
  const fd = fieldData(ctx, datos);
  llenarSlots(vacio, montaje).forEach((f, i) => { if (imagenes[i]) fd[imagenes[i].id] = { type: 'image', value: urls.get(f) }; });
  await col.addItems([{ slug: venue.slug, draft: true, fieldData: fd }]);
  const creado = (await col.getItems()).find((i) => i.slug === venue.slug);
  if (!creado) throw new Error('Framer no devolvió el venue recién creado');
  if (!creado.draft) await creado.setAttributes({ draft: true });
  const m = await mandarTarjeta({
    foto: portada,
    texto: textoVenue(venue.nombre, datos, { titulo: '🆕 Venue nuevo (ya está en Framer como borrador)', resumen: venue.resumen, dudas: venue.dudas }),
    reply_markup: botonesBorrador(creado.id),
  });
  return { id: creado.id, fotos: urls.size, mensaje: m?.message_id };
}

async function recibirCambio(ctx, entrega, venue) {
  const { col, campo } = ctx;
  const item = (await col.getItems()).find((i) => i.slug === venue.slug);
  if (!item) throw new Error(`no encontré "${venue.slug}" en Framer`);
  const cerrar = venue.accion === 'cerrar';
  const cambios = leerCambios();
  const n = cambios.siguiente++;
  cambios.pendientes[n] = { slug: venue.slug, id: item.id, accion: venue.accion, campos: venue.campos ?? {}, base: entrega.base, fotos: venue.fotos ?? null };
  guardarCambios(cambios);
  const nombre = textoDe(item, campo('Título')) || venue.slug;
  const lineas = cerrar
    ? [`⛔ ${nombre} parece cerrado o ya no hace bodas.`]
    : [`✏️ Cambios propuestos para ${nombre}${item.draft ? ' (borrador)' : ''}:`,
      ...Object.entries(venue.campos ?? {}).map(([c, nuevo]) =>
        `\n• ${c.replace(/:$/, '')}\n  Antes: ${recortar(textoDe(item, campo(c)) || '(vacío)', 300)}\n  Ahora: ${recortar(String(nuevo), 300)}`),
      ...(venue.fotos ? [`\n• Fotos nuevas: ${(venue.fotos.vacio?.length ?? 0) + (venue.fotos.montaje?.length ?? 0)}`] : [])];
  const texto = [...lineas, venue.resumen ? `\n${venue.resumen}` : '', venue.dudas?.length ? `\n⚠️ ${venue.dudas.join('\n⚠️ ')}` : ''].join('\n');
  const m = await telegram('sendMessage', { chat_id: CHAT(), text: recortar(texto, 4000), reply_markup: botonesCambio(n, cerrar) });
  return { cambio: n, mensaje: m?.message_id };
}

export async function recibirEntregas({ prueba = false } = {}) {
  await asegurarBucket();
  const entregas = await entregasNuevas();
  if (prueba || !entregas.length) return { entregas: entregas.map((e) => e.base) };
  const resultado = [];
  await conFramer(async (ctx) => {
    for (const entrega of entregas) {
      let venue;
      try {
        venue = JSON.parse((await bajar(`${entrega.base}/venue.json`)).toString('utf8'));
        const hecho = venue.accion === 'nuevo' ? await recibirNuevo(ctx, entrega, venue) : await recibirCambio(ctx, entrega, venue);
        await subir(`${entrega.base}/recibido.json`, JSON.stringify({ fecha: new Date().toISOString(), ok: true, ...hecho }));
        resultado.push({ venue: venue.slug, accion: venue.accion, ok: true, ...hecho });
      } catch (e) {
        // Queda marcado para no repetirlo cada día; el aviso dice qué pasó.
        await subir(`${entrega.base}/recibido.json`, JSON.stringify({ fecha: new Date().toISOString(), ok: false, error: e.message }));
        await telegram('sendMessage', { chat_id: CHAT(), text: `⚠️ No pude recibir ${venue?.nombre ?? entrega.base} del scouting: ${e.message}` }).catch(() => {});
        resultado.push({ venue: venue?.slug ?? entrega.base, ok: false, error: e.message });
      }
      await dormir(1200);
    }
  });
  return { entregas: resultado };
}

// --------------------------------------------- acciones de los botones
export async function publicarBorrador(id) {
  return conFramer(async ({ framer, col, campo }) => {
    const item = (await col.getItems()).find((i) => i.id === id);
    if (!item) return { ok: false, motivo: 'Ese venue ya no está en Framer.' };
    if (item.draft) await item.setAttributes({ draft: false });
    await publicarSitio(framer);
    return { ok: true, nombre: textoDe(item, campo('Título')) || item.slug };
  });
}

export async function descartarBorrador(id) {
  return conFramer(async ({ col, campo }) => {
    const item = (await col.getItems()).find((i) => i.id === id);
    if (!item) return { ok: false, motivo: 'Ese venue ya no está en Framer.' };
    if (!item.draft) return { ok: false, motivo: 'Ese venue ya está publicado; no lo borro desde aquí.' };
    await col.removeItems([item.id]);
    return { ok: true, nombre: textoDe(item, campo('Título')) || item.slug };
  });
}

export async function resolverCambio(n, aplicar) {
  const cambios = leerCambios();
  const c = cambios.pendientes[n];
  if (!c) return { ok: false, motivo: 'Ese cambio ya se resolvió.' };
  if (aplicar) {
    await conFramer(async (ctx) => {
      const { framer, col, imagenes } = ctx;
      const item = (await col.getItems()).find((i) => i.id === c.id);
      if (!item) throw new Error('Ese venue ya no está en Framer.');
      if (c.accion === 'cerrar') {
        await item.setAttributes({ draft: true });
      } else {
        const fd = fieldData(ctx, c.campos);
        if (c.fotos) {
          const urls = new Map();
          for (const f of [...new Set([...(c.fotos.vacio ?? []), ...(c.fotos.montaje ?? [])])]) {
            const asset = await framer.uploadImage({ image: { bytes: await bajar(`${c.base}/${f}`), mimeType: 'image/jpeg' }, name: `${c.slug}-${f}` });
            urls.set(f, asset.url);
          }
          llenarSlots(c.fotos.vacio ?? [], c.fotos.montaje ?? []).forEach((f, i) => { if (imagenes[i]) fd[imagenes[i].id] = { type: 'image', value: urls.get(f) }; });
        }
        // Framer quita el borrador si no se lo repites.
        await item.setAttributes({ fieldData: fd, draft: item.draft });
      }
      if (!item.draft || c.accion === 'cerrar') await publicarSitio(framer);
    });
  }
  delete cambios.pendientes[n];
  guardarCambios(cambios);
  return { ok: true, slug: c.slug, accion: c.accion };
}

// ------------------------------------------------------------------- main
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  cargarEnv();
  const arg = (a) => process.argv.includes(a);
  try {
    if (arg('--borradores')) salir({ ok: true, borradores: await mandarBorradores() });
    if (arg('--prueba')) salir({ ok: true, prueba: true, ...(await recibirEntregas({ prueba: true })) });
    const catalogo = await exportarCatalogo();
    if (arg('--exportar')) salir({ ok: true, catalogo });
    const recibidas = await recibirEntregas();
    // Si entró algo, la foto del catálogo ya va con eso.
    if (recibidas.entregas.some((e) => e.ok)) await exportarCatalogo();
    salir({ ok: true, catalogo, ...recibidas });
  } catch (e) {
    salir({ ok: false, motivo: e.message }, 1);
  }
}
