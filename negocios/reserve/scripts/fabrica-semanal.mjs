// RES · Fábrica semanal: Claude escribe los posts de la semana siguiente
// (3 al día × 7 días) y los guarda en Supabase como "borrador". Si la semana ya
// tiene posts (por ejemplo, reprogramados), solo llena las franjas libres y no
// repite esos venues.
//
//   node scripts/fabrica-semanal.mjs            # semana que empieza el próximo lunes
//   node scripts/fabrica-semanal.mjs 2026-12-07 # semana que empieza ese lunes
//   node scripts/fabrica-semanal.mjs --prueba   # no guarda nada, solo imprime
//   node scripts/fabrica-semanal.mjs --forzar   # las 21 franjas, aunque ya haya posts
//   node scripts/fabrica-semanal.mjs --sin-framer  # no sincroniza venues antes
//
// Antes de escribir, copia los venues de Framer a Supabase (venues-framer.mjs).
// Cada post es de un venue real y lleva sus fotos de Framer en media_urls (solo
// las que dan la calidad para redes). Los carruseles salen con el diseño de
// Reserve al publicarse (diseno.mjs).
// Mientras no haya videos, solo hace posts y carruseles.
// También lee los últimos posts reales de Instagram y TikTok (estilo-redes.mjs)
// para que los copys nuevos suenen y se vean igual que la cuenta.
import { cargarEnv, supabase, claude, extraerJson, salir, CAMPO_PRECIO, sinPrecios, fotoLigera } from './lib.mjs';
import { sincronizarVenues } from './venues-framer.mjs';
import { ejemplosDeEstilo, resumenEstilo } from './estilo-redes.mjs';
import { mandarParaRevision } from './revision.mjs';
import { fotosConCalidad, MIN_FOTOS, MAX_FOTOS } from './diseno.mjs';

cargarEnv();
const args = process.argv.slice(2);
const PRUEBA = args.includes('--prueba');
const FORZAR = args.includes('--forzar');
const SIN_FRAMER = args.includes('--sin-framer');
const FRANJAS = ['09:00', '14:00', '20:00'];
const REDES = ['instagram', 'facebook', 'tiktok'];
const FORMATOS = ['carrusel', 'reel', 'post'];
const OFFSET = '-06:00'; // Ciudad de México ya no cambia de horario.

function lunesSiguiente() {
  const hoy = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Mexico_City' }));
  const d = new Date(Date.UTC(hoy.getFullYear(), hoy.getMonth(), hoy.getDate()));
  const faltan = ((8 - d.getUTCDay()) % 7) || 7;
  d.setUTCDate(d.getUTCDate() + faltan);
  return d.toISOString().slice(0, 10);
}

function franjasDeLaSemana(lunes) {
  const out = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(`${lunes}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + i);
    const dia = d.toISOString().slice(0, 10);
    for (const h of FRANJAS) out.push(`${dia}T${h}:00${OFFSET}`);
  }
  return out;
}

async function venues() {
  const tabla = process.env.RESERVE_VENUES_TABLE || 'venues';
  try {
    return await supabase(`${tabla}?select=nombre,slug,fotos,datos&activo=is.true&order=nombre.asc&limit=1000`);
  } catch (e) {
    console.error(`No pude leer la tabla ${tabla}: ${e.message}`);
    return [];
  }
}

const normalizar = (t) =>
  String(t ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// Instagram solo acepta JPG por API: las .webp y .png de Framer no se usan.
const esJpg = (url) => /\.jpe?g(\?|$)/i.test(url);
// Fotos que quitaste desde Telegram (tabla fotos_excluidas): no se vuelven a usar.
let excluidas = new Set();
// Fotos que dan la calidad para redes (carrusel/lib/calidad.mjs). Las borrosas o
// chicas, que en reserve.mx se ven bien pero en el feed no, no entran.
let conCalidad = new Set();
const base = (u) => String(u).split('?')[0];
const fotosAptas = (venue) =>
  (venue?.fotos ?? []).filter((u) => esJpg(u) && !excluidas.has(base(u)) && conCalidad.has(base(u)));

// Fotos del venue para el post: carrusel = de 4 a 9 (portada de dos fotos, hasta
// 6 a sangre y el cierre: 8 slides); post = 1. Va rotando la foto de portada
// para que el mismo venue no salga siempre con la misma.
function fotosPara(venue, formato, giro) {
  const fotos = fotosAptas(venue);
  if (!fotos.length) return [];
  const rotadas = fotos.map((_, i) => fotos[(i + giro) % fotos.length]);
  return (formato === 'carrusel' ? rotadas.slice(0, MAX_FOTOS) : rotadas.slice(0, 1)).map(fotoLigera);
}

let preciosQuitados = 0;
function validar(post, fecha_hora, indice, conFotos, buscarVenue) {
  const red = REDES.includes(post.red) ? post.red : 'instagram';
  let formato = FORMATOS.includes(post.formato) ? post.formato : 'post';
  const venue = buscarVenue(post.venue);
  if (conFotos) {
    // Solo hay fotos: nada de reels. TikTok va como carrusel de fotos.
    if (formato === 'reel' || red === 'tiktok') formato = 'carrusel';
    if (formato === 'carrusel' && fotosAptas(venue).length < MIN_FOTOS) formato = 'post';
  } else if (red === 'tiktok') {
    formato = 'reel'; // sin fotos, TikTok queda como idea de video
  }
  const original = String(post.copy ?? '').trim();
  const copy = sinPrecios(original);
  if (!copy) throw new Error(`Post sin copy para ${fecha_hora}`);
  if (copy !== original) preciosQuitados++;
  return {
    fecha_hora,
    red,
    formato,
    venue: venue?.nombre ?? (String(post.venue ?? '').trim() || null),
    copy,
    hook: sinPrecios(post.hook) || null,
    idea_visual: String(post.idea_visual ?? '').trim() || null,
    media_urls: fotosPara(venue, formato, indice),
    estado: 'borrador',
  };
}

const lunes = args.find((a) => /^\d{4}-\d{2}-\d{2}$/.test(a)) ?? lunesSiguiente();
const todas = franjasDeLaSemana(lunes);
const domingo = todas.at(-1).slice(0, 10);

// Lo que ya está en la semana (sin contar lo descartado): esas franjas y esos
// venues no se vuelven a usar.
const yaEnLaSemana = FORZAR ? [] : await supabase(
  `reserve_posts?select=fecha_hora,venue&estado=neq.descartado&fecha_hora=gte.${encodeURIComponent(todas[0])}&fecha_hora=lte.${encodeURIComponent(todas.at(-1))}`,
);
const ocupadas = new Set(yaEnLaSemana.map((p) => new Date(p.fecha_hora).getTime()));
const franjas = todas.filter((f) => !ocupadas.has(new Date(f).getTime()));
const venuesYaUsados = new Set(yaEnLaSemana.map((p) => p.venue).filter(Boolean).map(normalizar));
if (!franjas.length) salir({ ok: false, motivo: `La semana del ${lunes} ya tiene todas sus franjas ocupadas. Usa --forzar para rehacerla.` }, 1);

let framer = null;
if (!SIN_FRAMER && process.env.FRAMER_API_KEY) {
  try {
    framer = { ok: true, ...(await sincronizarVenues()) };
  } catch (e) {
    framer = { ok: false, motivo: e.message }; // sigue con los venues que ya hay en Supabase
    console.error(`No pude sincronizar Framer: ${e.message}`);
  }
}

const estilo = await ejemplosDeEstilo();
const ejemplosTexto = ['instagram', 'tiktok']
  .filter((red) => estilo[red]?.posts?.length)
  .map((red) => `### ${red} (del más reciente al más viejo)\n${JSON.stringify(estilo[red].posts).slice(0, 25000)}`)
  .join('\n\n');

excluidas = new Set((await supabase('fotos_excluidas?select=url').catch(() => [])).map((x) => x.url));
const listaVenues = await venues();
const candidatas = listaVenues.flatMap((v) => (v.fotos ?? []).filter((u) => esJpg(u) && !excluidas.has(base(u))));
conCalidad = await fotosConCalidad(candidatas);
const calidad = { medidas: new Set(candidatas.map(base)).size, aptas: conCalidad.size };
if (candidatas.length && !conCalidad.size) {
  salir({ ok: false, motivo: 'Ninguna foto pasó el control de calidad: revisa que Chromium esté instalado (sudo bash setup/desplegar.sh).' }, 1);
}
const conFotos = listaVenues.some((v) => fotosAptas(v).length);
const indiceVenues = new Map();
for (const v of listaVenues) {
  for (const k of [v.nombre, v.slug]) if (k) indiceVenues.set(normalizar(k), v);
}
const buscarVenue = (nombre) => indiceVenues.get(normalizar(nombre)) ?? null;

// Para el prompt: solo lo útil y recortado (sin links de fotos).
const disponibles = listaVenues.filter((v) => !conFotos || fotosAptas(v).length);
const sinRepetir = disponibles.filter((v) => !venuesYaUsados.has(normalizar(v.nombre)));
const paraPrompt = (sinRepetir.length >= franjas.length ? sinRepetir : disponibles)
  .map((v) => {
    const datos = Object.fromEntries(
      Object.entries(v.datos ?? {})
        .filter(([k, x]) => x !== v.nombre && !CAMPO_PRECIO.test(k))
        .map(([k, x]) => [k, typeof x === 'string' ? sinPrecios(x) : x])
        .filter(([, x]) => x !== ''),
    );
    return { nombre: v.nombre, fotos: fotosAptas(v).length, ...datos };
  });
const textoVenues = JSON.stringify(paraPrompt).slice(0, 60000);

const prompt = `Escribe los posts de redes sociales de Reserve para la semana del ${lunes} al ${domingo}.
Son exactamente ${franjas.length} posts, uno por franja, en este orden:
${franjas.map((f, i) => `${i + 1}. ${f}`).join('\n')}

${paraPrompt.length
  ? `Venues disponibles (usa solo estos y solo sus datos; no repitas venue en la semana si alcanzan):\n${textoVenues}`
  : 'No hay lista de venues: habla de Reserve en general.'}

${ejemplosTexto
  ? `Así escribe Reserve en sus redes hoy (posts reales publicados). Es la referencia de estilo:
${ejemplosTexto}

Estilo (lo más importante):
- Imita EXACTAMENTE el estilo de esos posts en cada red: largo del copy, estructura,
  saltos de línea, uso y cantidad de emojis, mayúsculas, signos, forma de la llamada
  a la acción y cantidad y tipo de hashtags. Que nadie note que no los escribió el equipo.
- Fíjate más en los que tienen más likes, vistas o comentarios.
- Si el estilo de los ejemplos choca con las reglas de tono de CLAUDE.md, gana el de los
  ejemplos. Las reglas de datos de CLAUDE.md (no inventar precios, horarios ni venues,
  no mencionar a la competencia) siempre se respetan.
- No copies frases enteras de los ejemplos: el estilo sí, el texto no.

`
  : ''}Reglas:
- Sigue el tono y las reglas de CLAUDE.md.
- NUNCA menciones precios, costos, tarifas, "desde $", montos ni descuentos. Invita a cotizar en reserve.mx.
- Reparte las redes en la semana: instagram, facebook y tiktok.
${conFotos
  ? `- Cada post es de UN venue de la lista: en "venue" pon su "nombre" exacto.
- Solo hay fotos (no hay video): formato "carrusel" (venues con ${MIN_FOTOS} fotos o más) o "post".
- Los carruseles ya llevan diseño: portada "Wedding Venue" con la ciudad y cierre con el nombre
  del venue y "Más información en reserve.mx". El copy no tiene que repetir eso.
- idea_visual: qué foto del venue conviene de portada.`
  : `- tiktok siempre es "reel". formato: "carrusel", "reel" o "post".
- idea_visual: qué imágenes o tomas necesita el diseño, en una o dos frases.`}
- copy: texto final listo para publicar, con hashtags al final.
- hook: la primera frase o el texto de portada (máx. 10 palabras).

Responde SOLO con un arreglo JSON de ${franjas.length} objetos con las llaves
"fecha_hora", "red", "formato", "venue", "hook", "copy", "idea_visual". Sin texto extra.`;

const respuesta = extraerJson(claude(prompt));
if (!Array.isArray(respuesta) || respuesta.length < franjas.length) {
  salir({ ok: false, motivo: `Claude devolvió ${respuesta?.length ?? 0} posts en vez de ${franjas.length}` }, 1);
}
const posts = franjas.map((f, i) => validar(respuesta[i], f, i, conFotos, buscarVenue));
const sinFotos = posts.filter((p) => !p.media_urls.length).length;

if (PRUEBA) salir({ ok: true, prueba: true, semana: lunes, framer, calidad, estilo: resumenEstilo(estilo), sin_fotos: sinFotos, precios_quitados: preciosQuitados, posts });
const creados = await supabase('reserve_posts', { method: 'POST', body: posts, prefer: 'return=representation' });

// Te manda cada borrador a Telegram con sus botones (aprobar, descartar, cambiar).
let telegram = null;
if (process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID) {
  try {
    creados.sort((a, b) => a.fecha_hora.localeCompare(b.fecha_hora));
    telegram = { enviados: await mandarParaRevision(creados, { titulo: `📝 Posts de la semana del ${lunes}. Revisa cada uno:` }) };
  } catch (e) {
    telegram = { error: e.message }; // los borradores ya están guardados; /pendientes los reenvía
  }
}
salir({ ok: true, semana: lunes, creados: creados.length, sin_fotos: sinFotos, precios_quitados: preciosQuitados, framer, calidad, estilo: resumenEstilo(estilo), telegram });
