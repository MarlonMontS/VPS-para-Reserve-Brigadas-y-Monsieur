import { readFileSync, existsSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { connect } from "framer-api"

export const PROJECT_URL = "https://framer.com/projects/reserve-mx--hzeTtanzjFI04XAfjOJ7"
export const SITE_URL = "https://reserve.mx"

export const COLECCIONES = {
  venues: "Listing Detail",
  blog: "Blog Detail",
  agentes: "Agent Detail",
}

// Rutas públicas del sitio, para armar la URL de destino de cada pieza de contenido.
export const RUTAS = {
  venues: (slug) => `${SITE_URL}/listings/${slug}`,
  blog: (slug) => `${SITE_URL}/blog/${slug}`,
}

// La llave vive en UN solo lugar: el .env que ya usa _framer-api/.
// Este paquete no duplica el secreto; solo lo lee.
const ENV_CANDIDATOS = [
  new URL("../.env", import.meta.url),
  new URL("../../raw/reserve-venues/_framer-api/.env", import.meta.url),
]

export function apiKey() {
  if (process.env.FRAMER_API_KEY) return process.env.FRAMER_API_KEY.trim()
  for (const u of ENV_CANDIDATOS) {
    const p = fileURLToPath(u)
    if (!existsSync(p)) continue
    const m = readFileSync(p, "utf8").match(/^FRAMER_API_KEY=(.+)$/m)
    if (m) return m[1].trim()
  }
  throw new Error(
    "No encontré FRAMER_API_KEY. Debe estar en raw/reserve-venues/_framer-api/.env o en la variable de entorno."
  )
}

export async function conectar() {
  return connect(PROJECT_URL, apiKey())
}

/** Devuelve { coleccion, campos, porNombre } de una colección del CMS. */
export async function abrir(framer, nombre) {
  const cols = await framer.getCollections()
  const col = cols.find((c) => c.name === nombre)
  if (!col) throw new Error(`No existe la colección "${nombre}". Hay: ${cols.map((c) => c.name).join(", ")}`)
  const campos = await col.getFields()
  const porNombre = new Map(campos.map((f) => [f.name, f]))
  return { coleccion: col, campos, porNombre }
}

/**
 * Lee un campo por NOMBRE, no por id.
 * Los ids de Framer son opacos y se rompen callados si el CMS cambia;
 * los nombres son visibles en el editor y fallan ruidosamente.
 */
export function leer(item, porNombre, nombre) {
  const f = porNombre.get(nombre)
  if (!f) return undefined
  return item.fieldData?.[f.id]?.value
}

/** Arma un fieldData a partir de un objeto { "Nombre del campo": valor }. */
export function armar(porNombre, valores) {
  const fieldData = {}
  for (const [nombre, value] of Object.entries(valores)) {
    if (value === undefined || value === null) continue
    const f = porNombre.get(nombre)
    if (!f) throw new Error(`Campo desconocido en el CMS: "${nombre}"`)
    fieldData[f.id] = { type: f.type, value }
  }
  return fieldData
}
