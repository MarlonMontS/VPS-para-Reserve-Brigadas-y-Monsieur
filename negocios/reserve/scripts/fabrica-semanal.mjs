// RES · Fábrica semanal: Claude escribe los 21 posts de la semana siguiente
// (3 al día × 7 días) y los guarda en Supabase como "borrador".
//
//   node scripts/fabrica-semanal.mjs            # semana que empieza el próximo lunes
//   node scripts/fabrica-semanal.mjs 2026-12-07 # semana que empieza ese lunes
//   node scripts/fabrica-semanal.mjs --prueba   # no guarda nada, solo imprime
//   node scripts/fabrica-semanal.mjs --forzar   # aunque la semana ya tenga posts
import { cargarEnv, env, supabase, claude, extraerJson, salir } from './lib.mjs';

cargarEnv();
const args = process.argv.slice(2);
const PRUEBA = args.includes('--prueba');
const FORZAR = args.includes('--forzar');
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
    return await supabase(`${tabla}?select=*&limit=200`);
  } catch (e) {
    console.error(`No pude leer la tabla ${tabla}: ${e.message}`);
    return [];
  }
}

function validar(post, fecha_hora) {
  const red = REDES.includes(post.red) ? post.red : 'instagram';
  let formato = FORMATOS.includes(post.formato) ? post.formato : 'post';
  if (red === 'tiktok') formato = 'reel'; // TikTok solo acepta video
  const copy = String(post.copy ?? '').trim();
  if (!copy) throw new Error(`Post sin copy para ${fecha_hora}`);
  return {
    fecha_hora,
    red,
    formato,
    venue: String(post.venue ?? '').trim() || null,
    copy,
    hook: String(post.hook ?? '').trim() || null,
    idea_visual: String(post.idea_visual ?? '').trim() || null,
    media_urls: [],
    estado: 'borrador',
  };
}

const lunes = args.find((a) => /^\d{4}-\d{2}-\d{2}$/.test(a)) ?? lunesSiguiente();
const franjas = franjasDeLaSemana(lunes);
const domingo = franjas.at(-1).slice(0, 10);

if (!PRUEBA && !FORZAR) {
  const ya = await supabase(
    `reserve_posts?select=id&fecha_hora=gte.${encodeURIComponent(franjas[0])}&fecha_hora=lte.${encodeURIComponent(franjas.at(-1))}&limit=1`,
  );
  if (ya.length) salir({ ok: false, motivo: `La semana del ${lunes} ya tiene posts. Usa --forzar.` }, 1);
}

const listaVenues = await venues();
const prompt = `Escribe los posts de redes sociales de Reserve para la semana del ${lunes} al ${domingo}.
Son exactamente ${franjas.length} posts, uno por franja, en este orden:
${franjas.map((f, i) => `${i + 1}. ${f}`).join('\n')}

Venues disponibles (usa solo estos; reparte para no repetir el mismo venue el mismo día):
${JSON.stringify(listaVenues).slice(0, 60000) || '[] (no hay lista: habla de Reserve en general)'}

Reglas:
- Sigue el tono y las reglas de CLAUDE.md.
- Reparte las redes en la semana: instagram, facebook y tiktok. tiktok siempre es "reel".
- formato: "carrusel", "reel" o "post".
- copy: texto final listo para publicar, con hashtags al final.
- hook: la primera frase o el texto de portada (máx. 10 palabras).
- idea_visual: qué imágenes o tomas necesita el diseño, en una o dos frases.

Responde SOLO con un arreglo JSON de ${franjas.length} objetos con las llaves
"fecha_hora", "red", "formato", "venue", "hook", "copy", "idea_visual". Sin texto extra.`;

const respuesta = extraerJson(claude(prompt));
if (!Array.isArray(respuesta) || respuesta.length < franjas.length) {
  salir({ ok: false, motivo: `Claude devolvió ${respuesta?.length ?? 0} posts en vez de ${franjas.length}` }, 1);
}
const posts = franjas.map((f, i) => validar(respuesta[i], f));

if (PRUEBA) salir({ ok: true, prueba: true, semana: lunes, posts });
await supabase('reserve_posts', { method: 'POST', body: posts, prefer: 'return=minimal' });
salir({ ok: true, semana: lunes, creados: posts.length });
