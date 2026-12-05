/**
 * Pauta de "visitas al perfil de Instagram" sobre un post ya publicado.
 *
 * Es la pieza que cierra el flujo de contenido: el carrusel sale por Publer,
 * Publer confirma que se publicó (y da el id del medio en Instagram), y con ese
 * id se crea en Meta una campaña de Tráfico con destino "perfil de Instagram"
 * cuyo anuncio ES el post existente. No se sube nada, no se reescribe el copy:
 * la pauta empuja exactamente lo que ya está en el feed.
 *
 * Solo Instagram. TikTok se queda en orgánico por decisión de Marlon
 * (2026-09-18): ahí le funciona mejor sin pauta.
 *
 * Este módulo es puro: no habla con Publer ni con Meta. Arma los objetos y
 * decide qué piezas son elegibles. El script scripts/pautar.mjs es quien llama.
 *
 * Lo que Meta espera (docs, verificado 2026-09-18):
 *   campaña   objective OUTCOME_TRAFFIC
 *   conjunto  destination_type INSTAGRAM_PROFILE + optimization_goal PROFILE_VISIT
 *             (el CTA "Visitar perfil de Instagram" lo fija Meta; no se cambia)
 *   anuncio   creative { object_id: página, instagram_user_id, source_instagram_media_id }
 * Lo que NO está documentado: qué `promoted_object` pide el conjunto con ese
 * destino. Por eso el campo vive en la configuración y `--probar` recorre
 * los candidatos con validate_only hasta dar con el que Meta acepta.
 */
import { appendFileSync, readFileSync, existsSync, mkdirSync } from "node:fs"
import { fileURLToPath } from "node:url"
import path from "node:path"

const DATA = fileURLToPath(new URL("../data/", import.meta.url))
export const RUTA_CONFIG = path.join(DATA, "pauta-perfil.json")
export const RUTA_LEDGER = path.join(DATA, "pautas.jsonl")

/** Prefijo de nombre: así se reconocen las campañas de este flujo en Ads Manager. */
export const PREFIJO = "Reserve | perfil"

/** Candidatos de promoted_object para destino INSTAGRAM_PROFILE, en orden de prueba. */
export const CANDIDATOS_PROMOTED_OBJECT = [
  { instagram_profile_id: "$INSTAGRAM" },
  { page_id: "$PAGINA", instagram_profile_id: "$INSTAGRAM" },
  { page_id: "$PAGINA" },
]

/** Metas de optimización a probar, en orden. PROFILE_VISIT es la actual; la otra es la heredada. */
export const CANDIDATOS_OPTIMIZACION = ["PROFILE_VISIT", "VISIT_INSTAGRAM_PROFILE"]

// ---------- configuración ----------

export function leerConfig(ruta = RUTA_CONFIG) {
  if (!existsSync(ruta)) throw new Error(`Falta ${ruta}. Es la configuración de la pauta (presupuesto, días, público).`)
  return JSON.parse(readFileSync(ruta, "utf8"))
}

/** Errores de configuración, en español. Vacío si todo está bien. */
export function revisarConfig(cfg) {
  const e = []
  if (!(cfg.presupuesto_diario > 0)) e.push("presupuesto_diario: número mayor a 0, en MXN, por pieza.")
  if (!(Number.isInteger(cfg.dias) && cfg.dias >= 1)) e.push("dias: entero ≥ 1 (cuántos días corre cada pauta).")
  if (!Array.isArray(cfg.edad) || cfg.edad.length !== 2 || !(cfg.edad[0] >= 18) || !(cfg.edad[1] >= cfg.edad[0])) {
    e.push("edad: [min, max] con min ≥ 18.")
  }
  const g = cfg.geo || {}
  if (!(g.paises?.length || g.ciudades?.length || g.regiones?.length)) e.push("geo: necesita paises, ciudades o regiones.")
  if (!cfg.promoted_object || typeof cfg.promoted_object !== "object") e.push("promoted_object: objeto (ver CANDIDATOS_PROMOTED_OBJECT).")
  if (!(cfg.espera_minutos >= 0)) e.push("espera_minutos: minutos a esperar tras publicar (≥ 0).")
  if (!(cfg.ventana_horas > 0)) e.push("ventana_horas: cuánto atrás se buscan publicaciones.")
  if (!Array.isArray(cfg.formatos) || !cfg.formatos.length) e.push("formatos: lista, p. ej. [\"carrusel\"].")
  return e
}

/** true si Marlon ya autorizó por escrito en la configuración. */
export function autorizada(cfg) {
  return typeof cfg.autorizacion === "string" && cfg.autorizacion.trim().length > 0
}

// ---------- ledger propio (dinero, aparte del de contenido) ----------

export function registrarPauta(entrada, ruta = RUTA_LEDGER) {
  mkdirSync(path.dirname(ruta), { recursive: true })
  const fila = { ts: new Date().toISOString(), ...entrada }
  appendFileSync(ruta, JSON.stringify(fila) + "\n", "utf8")
  return fila
}

export function pautasHechas(ruta = RUTA_LEDGER) {
  if (!existsSync(ruta)) return []
  return readFileSync(ruta, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))
}

/** Ids de Instagram que ya tienen campaña creada (no cuentan ensayos, pruebas ni omisiones). */
export function yaPautados(filas = pautasHechas()) {
  return new Set(filas.filter((f) => f.accion === "crear" && f.post_id).map((f) => String(f.post_id)))
}

// ---------- emparejar Publer con el ledger de contenido ----------

export function shortcode(permalink = "") {
  return String(permalink).match(/instagram\.com\/(?:p|reel)\/([A-Za-z0-9_-]+)/)?.[1] ?? null
}

/** Fecha y hora de México (UTC-6, sin horario de verano) como "AAAA-MM-DD HH:MM". */
export function fechaMexico(iso) {
  return new Date(Date.parse(iso) - 6 * 3_600_000).toISOString().slice(0, 16).replace("T", " ")
}

/**
 * Une cada post publicado de Publer con la fila del ledger que lo programó.
 * Solo entran las piezas que produjo el flujo (carrusel en Instagram, estado
 * programado): lo que Marlon publique a mano no se pauta solo.
 * El emparejamiento es por hora: Publer guarda la hora real de publicación
 * (08:31:20) y el ledger la pedida (08:30), de ahí la tolerancia.
 */
export function emparejar(posts, filasLedger, { formatos = ["carrusel"], toleranciaMin = 15 } = {}) {
  const candidatas = filasLedger.filter(
    (f) => f.canal === "instagram" && formatos.includes(f.formato) && f.estado === "programado" && f.programado_para
  )
  const piezas = []
  for (const post of posts) {
    if (!post.scheduled_at) continue
    if (post.details?.type === "story") continue
    const t = Date.parse(post.scheduled_at)
    let mejor = null
    for (const f of candidatas) {
      const d = Math.abs(Date.parse(f.programado_para) - t) / 60_000
      if (d <= toleranciaMin && (!mejor || d < mejor.d)) mejor = { f, d }
    }
    if (!mejor) continue
    // Publer tarda hasta un día en anotar `post_id` (el id del medio en
    // Instagram): las publicaciones del mismo día llegan sin él. Se deja en
    // null y el script lo resuelve por shortcode con la Graph API de Instagram.
    piezas.push({
      post_id: post.post_id ? String(post.post_id) : null,
      publer_id: post.id,
      permalink: post.post_link,
      shortcode: shortcode(post.post_link),
      publicado: post.scheduled_at,
      referencia: mejor.f.referencia,
      destino_url: mejor.f.url,
      medios: post.media?.length ?? 0,
    })
  }
  return piezas
}

/**
 * Filtra las piezas que toca pautar en esta corrida. Devuelve también las
 * omitidas con su motivo, porque en una tarea que corre sola el "por qué no"
 * es lo único que permite entender qué pasó.
 */
export function elegibles(piezas, { ahora = Date.now(), cfg, pautados = new Set(), nombresExistentes = new Set(), soloPost = null } = {}) {
  const listas = []
  const omitidas = []
  const tope = cfg.max_por_corrida ?? 3
  const ordenadas = [...piezas].sort((a, b) => Date.parse(a.publicado) - Date.parse(b.publicado))
  for (const p of ordenadas) {
    const nombre = nombreCampana(p)
    const min = (ahora - Date.parse(p.publicado)) / 60_000
    let motivo = null
    if (soloPost && p.post_id !== soloPost && p.shortcode !== soloPost) motivo = "no es la publicación pedida"
    else if (!p.post_id) motivo = "sin id de Instagram todavía (Publer no lo anota aún y la Graph API no lo resolvió)"
    else if (pautados.has(p.post_id)) motivo = "ya tiene pauta (ledger)"
    else if (nombresExistentes.has(nombre)) motivo = "ya existe una campaña con ese nombre en Meta"
    else if (min < cfg.espera_minutos) motivo = `publicada hace ${Math.round(min)} min; se espera ${cfg.espera_minutos}`
    else if (!soloPost && min > cfg.ventana_horas * 60) motivo = `publicada hace ${Math.round(min / 60)} h; fuera de la ventana de ${cfg.ventana_horas} h`
    else if (listas.length >= tope) motivo = `tope de ${tope} pautas por corrida`
    if (motivo) omitidas.push({ pieza: p, motivo })
    else listas.push(p)
  }
  return { listas, omitidas }
}

/**
 * Completa los `post_id` que Publer aún no anota, con la lista de medios de la
 * cuenta de Instagram (Graph API: /<ig-user-id>/media?fields=id,shortcode).
 * `medios` es esa lista; se empareja por shortcode del permalink. Devuelve
 * cuántas piezas quedaron resueltas.
 */
export function resolverIds(piezas, medios = []) {
  const porShortcode = new Map(medios.filter((m) => m.shortcode && m.id).map((m) => [m.shortcode, String(m.id)]))
  let n = 0
  for (const p of piezas) {
    if (p.post_id || !p.shortcode) continue
    const id = porShortcode.get(p.shortcode)
    if (id) { p.post_id = id; p.id_via = "graph"; n++ }
  }
  return n
}

// ---------- objetos para Meta ----------

export function nombreCampana(pieza) {
  return `${PREFIJO} | ${pieza.referencia} | ${fechaMexico(pieza.publicado)} | ${pieza.shortcode ?? pieza.post_id}`
}

export function construirCampana(pieza, cfg) {
  return {
    name: nombreCampana(pieza),
    objective: cfg.objetivo ?? "OUTCOME_TRAFFIC",
    status: "PAUSED",
    special_ad_categories: [],
    buying_type: "AUCTION",
  }
}

function geoLocations(geo = {}) {
  const out = {}
  if (geo.paises?.length) out.countries = geo.paises
  if (geo.regiones?.length) out.regions = geo.regiones.map((r) => ({ key: String(r.key) }))
  if (geo.ciudades?.length) {
    out.cities = geo.ciudades.map((c) => ({
      key: String(c.key),
      ...(c.radio_km ? { radius: Number(c.radio_km), distance_unit: "kilometer" } : {}),
    }))
  }
  return out
}

/** Sustituye $INSTAGRAM y $PAGINA en el promoted_object de la configuración. */
export function promotedObject(plantilla, cred) {
  const out = {}
  for (const [k, v] of Object.entries(plantilla)) {
    out[k] = String(v).replace("$INSTAGRAM", cred.instagram).replace("$PAGINA", cred.pagina)
  }
  return out
}

export function construirConjunto(pieza, cfg, cred, campaignId, { ahora = Date.now(), promoted = cfg.promoted_object, optimizacion = cfg.optimizacion } = {}) {
  const inicio = new Date(ahora)
  const fin = new Date(ahora + cfg.dias * 86_400_000)
  const targeting = {
    geo_locations: geoLocations(cfg.geo),
    age_min: cfg.edad[0],
    age_max: cfg.edad[1],
    targeting_automation: { advantage_audience: 1 },
  }
  if (cfg.genero === "mujeres") targeting.genders = [2]
  if (cfg.genero === "hombres") targeting.genders = [1]
  return {
    name: `${nombreCampana(pieza)} | visitas al perfil`,
    campaign_id: campaignId,
    status: "PAUSED",
    daily_budget: Math.round(Number(cfg.presupuesto_diario) * 100), // MXN: centavos
    billing_event: "IMPRESSIONS",
    optimization_goal: optimizacion ?? "PROFILE_VISIT",
    bid_strategy: "LOWEST_COST_WITHOUT_CAP",
    destination_type: cfg.destino ?? "INSTAGRAM_PROFILE",
    promoted_object: promotedObject(promoted, cred),
    targeting,
    start_time: inicio.toISOString(),
    end_time: fin.toISOString(),
  }
}

/** El anuncio ES el post existente: el creativo va en línea, sin subir nada. */
export function construirAnuncio(pieza, cred, adsetId) {
  return {
    name: `${nombreCampana(pieza)} | post existente`,
    adset_id: adsetId,
    status: "PAUSED",
    creative: {
      object_id: String(cred.pagina),
      instagram_user_id: String(cred.instagram),
      source_instagram_media_id: pieza.post_id,
    },
  }
}
