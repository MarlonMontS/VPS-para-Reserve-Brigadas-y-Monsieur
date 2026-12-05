// RES · Venues desde Framer: copia los venues publicados del CMS de Framer
// (colección "Listing Detail") a Supabase, tabla "venues", con los links de
// sus fotos. La fábrica semanal lo corre sola antes de escribir los posts, así
// que lo que subas a Framer entra en la siguiente semana.
//
//   node scripts/venues-framer.mjs           # sincroniza
//   node scripts/venues-framer.mjs --prueba  # solo muestra qué copiaría
//
// Necesita en el .env: FRAMER_PROJECT_URL, FRAMER_API_KEY y (opcional)
// FRAMER_COLECCION.
import { fileURLToPath } from 'node:url';
import { cargarEnv, env, supabase, salir } from './lib.mjs';

const MAX_TEXTO = 400; // caracteres por campo de texto (para no inflar el prompt)

const quitarHtml = (html) =>
  String(html ?? '')
    .replace(/<\/(p|li|h\d|br)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

const recortar = (t) => (t.length > MAX_TEXTO ? `${t.slice(0, MAX_TEXTO - 1)}…` : t);

// Convierte un item del CMS en una fila de "venues". Es pura (sin red) para poder probarla.
export function itemAVenue(item, campos) {
  const porId = new Map(campos.map((c) => [c.id, c]));
  const datos = {};
  const fotos = [];
  const urlDe = (img) => (img && typeof img.url === 'string' ? img.url : null);

  for (const [id, entrada] of Object.entries(item.fieldData ?? {})) {
    if (!entrada) continue;
    const campo = porId.get(id);
    const nombre = campo?.name ?? id;
    const { type, value } = entrada;
    if (type === 'image') {
      const u = urlDe(value);
      if (u) fotos.push(u);
    } else if (type === 'array') {
      for (const fila of value ?? []) {
        for (const sub of Object.values(fila?.fieldData ?? {})) {
          if (sub?.type === 'image') {
            const u = urlDe(sub.value);
            if (u) fotos.push(u);
          }
        }
      }
    } else if (type === 'formattedText') {
      const t = recortar(quitarHtml(value));
      if (t) datos[nombre] = t;
    } else if (type === 'string' || type === 'link') {
      const t = recortar(String(value ?? '').trim());
      if (t) datos[nombre] = t;
    } else if (type === 'number' || type === 'boolean' || type === 'date') {
      if (value !== undefined && value !== null && value !== '') datos[nombre] = value;
    } else if (type === 'enum') {
      const caso = campo?.cases?.find((c) => c.id === value);
      if (value) datos[nombre] = caso?.name ?? value;
    }
    // file, color y referencias a otras colecciones no sirven para los posts.
  }

  const llaveTitulo = Object.keys(datos).find((k) => /^(t[ií]tulo|title|nombre|name)$/i.test(k));
  return {
    id: item.id,
    slug: item.slug || null,
    nombre: (llaveTitulo && String(datos[llaveTitulo])) || item.slug || item.id,
    fotos: [...new Set(fotos)],
    datos,
    activo: true,
    actualizado_framer: item.updatedAt ?? null,
    sincronizado: new Date().toISOString(),
  };
}

// Lee Framer y actualiza Supabase. Devuelve un resumen.
export async function sincronizarVenues({ prueba = false } = {}) {
  const proyecto = env('FRAMER_PROJECT_URL');
  const llave = env('FRAMER_API_KEY');
  const nombreColeccion = (process.env.FRAMER_COLECCION || 'Listing Detail').trim();
  const tabla = process.env.RESERVE_VENUES_TABLE || 'venues';

  const { connect } = await import('framer-api');
  const framer = await connect(proyecto, llave);
  let venues;
  try {
    const colecciones = await framer.getCollections();
    const col = colecciones.find((c) => c.name.trim().toLowerCase() === nombreColeccion.toLowerCase());
    if (!col) {
      throw new Error(`No encontré la colección "${nombreColeccion}" en Framer. Hay: ${colecciones.map((c) => c.name).join(', ')}`);
    }
    const [campos, items] = await Promise.all([col.getFields(), col.getItems()]);
    venues = items.filter((i) => !i.draft).map((i) => itemAVenue(i, campos));
  } finally {
    await framer.disconnect().catch(() => {});
  }

  const extensiones = {};
  for (const v of venues) {
    for (const u of v.fotos) {
      const ext = (u.split('?')[0].match(/\.([a-z0-9]+)$/i)?.[1] ?? 'sin-ext').toLowerCase();
      extensiones[ext] = (extensiones[ext] ?? 0) + 1;
    }
  }
  const resumen = {
    venues: venues.length,
    con_fotos: venues.filter((v) => v.fotos.length).length,
    fotos: venues.reduce((n, v) => n + v.fotos.length, 0),
    extensiones,
  };
  if (prueba) return { ...resumen, ejemplo: venues.slice(0, 2) };
  if (!venues.length) throw new Error('Framer no devolvió ningún venue publicado; no toco la tabla.');

  for (let i = 0; i < venues.length; i += 100) {
    await supabase(`${tabla}?on_conflict=id`, {
      method: 'POST', body: venues.slice(i, i + 100), prefer: 'resolution=merge-duplicates,return=minimal',
    });
  }
  // Lo que ya no está publicado en Framer deja de usarse (no se borra).
  const ids = venues.map((v) => `"${v.id.replace(/"/g, '')}"`).join(',');
  await supabase(`${tabla}?activo=is.true&id=not.in.(${ids})`, {
    method: 'PATCH', body: { activo: false }, prefer: 'return=minimal',
  });
  return resumen;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  cargarEnv();
  const prueba = process.argv.includes('--prueba');
  try {
    salir({ ok: true, prueba, ...(await sincronizarVenues({ prueba })) });
  } catch (e) {
    salir({ ok: false, motivo: e.message }, 1);
  }
}
