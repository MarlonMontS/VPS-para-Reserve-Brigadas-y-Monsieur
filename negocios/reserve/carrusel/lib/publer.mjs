/**
 * Cliente de la API de Publer.
 *
 * Publer es la capa de publicación: recibe imagen + copy + fecha y se encarga
 * de la cola, de los límites de Meta, del refresco de tokens y de la app
 * auditada de TikTok. Nada de eso lo queremos mantener nosotros.
 *
 * Requiere plan Business. Credenciales en _contenido/.env:
 *   PUBLER_API_KEY=...
 *   PUBLER_WORKSPACE_ID=...
 *   PUBLER_CUENTA_INSTAGRAM=...
 *   PUBLER_CUENTA_TIKTOK=...
 *
 * Docs: https://publer.com/docs
 */
import { readFileSync, existsSync } from "node:fs"
import { fileURLToPath } from "node:url"
import path from "node:path"

const BASE = "https://app.publer.com/api/v1"
const ENV = fileURLToPath(new URL("../.env", import.meta.url))

export function config() {
  const cfg = { ...process.env }
  if (existsSync(ENV)) {
    for (const linea of readFileSync(ENV, "utf8").split("\n")) {
      const m = linea.match(/^([A-Z_]+)=(.*)$/)
      if (m) cfg[m[1]] = m[2].trim()
    }
  }
  const faltan = ["PUBLER_API_KEY", "PUBLER_WORKSPACE_ID"].filter((k) => !cfg[k])
  if (faltan.length) {
    throw new Error(
      `Faltan credenciales de Publer: ${faltan.join(", ")}.\n` +
        `Ponlas en _contenido/.env. La llave se saca en Publer > Settings > Access & Login > API.`
    )
  }
  return cfg
}

function cabeceras(cfg, extra = {}) {
  return {
    Authorization: `Bearer-API ${cfg.PUBLER_API_KEY}`,
    "Publer-Workspace-Id": cfg.PUBLER_WORKSPACE_ID,
    ...extra,
  }
}

async function pedir(cfg, ruta, opciones = {}) {
  const r = await fetch(BASE + ruta, opciones)
  if (!r.ok) {
    const cuerpo = await r.text().catch(() => "")
    throw new Error(`Publer ${opciones.method ?? "GET"} ${ruta} -> ${r.status}\n${cuerpo.slice(0, 400)}`)
  }
  return r.json()
}

/**
 * Workspaces de la cuenta. Ojo: el ID de workspace NO es el ID de usuario ni el
 * de una cuenta social — los tres son ObjectIds de 24 caracteres y se parecen.
 * Si /accounts devuelve 401 "You don't have access on this workspace", casi
 * siempre es que en .env quedó el ID equivocado. Esta llamada lo resuelve.
 */
export async function workspaces(cfg = config()) {
  const r = await fetch(BASE + "/workspaces", {
    headers: { Authorization: `Bearer-API ${cfg.PUBLER_API_KEY}` },
  })
  if (!r.ok) throw new Error(`Publer GET /workspaces -> ${r.status}`)
  return r.json()
}

/** Cuentas sociales conectadas al workspace. Sirve para sacar los IDs del .env. */
export async function cuentas(cfg = config()) {
  return pedir(cfg, "/accounts", { headers: cabeceras(cfg) })
}

/** Espera a que termine un job asíncrono de Publer. */
export async function esperarJob(cfg, jobId, { intentos = 40, esperaMs = 1500 } = {}) {
  for (let i = 0; i < intentos; i++) {
    const r = await pedir(cfg, `/job_status/${jobId}`, { headers: cabeceras(cfg) })
    const estado = r?.data?.status ?? r?.status
    if (estado === "complete" || estado === "completed") return r.data ?? r
    if (estado === "failed") throw new Error(`Job ${jobId} falló: ${JSON.stringify(r).slice(0, 300)}`)
    await new Promise((res) => setTimeout(res, esperaMs))
  }
  throw new Error(`Job ${jobId} no terminó tras ${intentos} intentos.`)
}

/** Sube un archivo local y devuelve su media id. Máx. 200 MB; Meta pide 5-10 MB. */
export async function subirMedia(archivo, cfg = config()) {
  const bytes = readFileSync(archivo)
  const nombre = path.basename(archivo)
  const tipo = nombre.endsWith(".png") ? "image/png" : nombre.endsWith(".mp4") ? "video/mp4" : "image/jpeg"

  const form = new FormData()
  form.append("file", new Blob([bytes], { type: tipo }), nombre)

  const r = await pedir(cfg, "/media", { method: "POST", headers: cabeceras(cfg), body: form })
  if (!r.id) throw new Error(`Publer no devolvió id al subir ${nombre}: ${JSON.stringify(r).slice(0, 300)}`)
  return r.id
}

/**
 * Hora local de México (UTC-6, sin horario de verano desde 2022) -> ISO 8601.
 * Acepta "2026-09-03 10:00" y devuelve "2026-09-03T10:00:00-06:00".
 * Se escribe el offset explícito para que la hora sea exactamente la que se
 * quiso, sin depender de la zona horaria de la máquina que corra el script.
 */
export function horaMexico(texto) {
  const m = String(texto).trim().match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/)
  if (!m) throw new Error(`Fecha inválida: "${texto}". Usa "YYYY-MM-DD HH:MM" en hora de México.`)
  const [, a, me, d, h, mi] = m
  return `${a}-${me}-${d}T${h}:${mi}:00-06:00`
}

/**
 * Arma el payload de una publicación programada.
 * `red` es "instagram" o "tiktok"; `tipo` lo que espera Publer para esa red.
 */
/**
 * @param estado "scheduled" publica sola a la hora; "draft" la deja en el
 *   calendario de Publer sin publicar, para aprobar desde la app o la web.
 */
export function payload({ red, texto, mediaIds, cuentaId, cuando, detalle = null, estado = "scheduled" }) {
  // Instagram: el tipo es "photo" tanto para una imagen como para un carrusel —
  // Publer decide por el número de medios. Y cada medio va con type "photo",
  // no "image". Mandar "carousel"/"image" hace que Publer falle con
  // "undefined method 'first' for nil", que no dice nada sobre la causa.
  return {
    bulk: {
      state: estado,
      posts: [
        {
          networks: {
            [red]: {
              type: "photo",
              text: texto,
              media: mediaIds.map((id) => ({ id, type: "photo" })),
              // details.type distingue una historia o un reel de un post normal.
              // Sin esto, una historia se publica como post de feed.
              ...(detalle ? { details: { type: detalle } } : {}),
            },
          },
          accounts: [{ id: cuentaId, scheduled_at: cuando }],
        },
      ],
    },
  }
}

/**
 * Envía el payload y verifica que de verdad haya quedado programado.
 *
 * OJO: Publer marca el job como "complete" aunque la publicación haya fallado.
 * El fallo viene en payload.failures, por cuenta. Hay que revisarlo siempre —
 * si no, un fallo se reporta como éxito y solo te enteras cuando el post no sale.
 */
export async function programar(cuerpo, cfg = config()) {
  const r = await pedir(cfg, "/posts/schedule", {
    method: "POST",
    headers: cabeceras(cfg, { "Content-Type": "application/json" }),
    body: JSON.stringify(cuerpo),
  })
  const jobId = r.job_id ?? r.jobId
  if (!jobId) throw new Error(`Publer no devolvió job_id: ${JSON.stringify(r).slice(0, 300)}`)

  const job = await esperarJob(cfg, jobId)

  const fallos = job?.payload?.failures ?? {}
  const mensajes = Object.entries(fallos).flatMap(([post, lista]) =>
    (lista ?? []).map((f) => `${post} / ${f.provider ?? "?"} (${f.account_name ?? f.account_id}): ${f.message}`)
  )
  if (mensajes.length) {
    throw new Error([`Publer aceptó el job pero la publicación FALLÓ. No quedó programada:`, ...mensajes.map((m) => `  ${m}`)].join(String.fromCharCode(10)))
  }
  return job
}

/**
 * Lista posts del workspace, opcionalmente de una sola cuenta y en un rango.
 *
 * Dos cosas que no dice la documentación y costaron una tarde (2026-09-18):
 *   - `page` es base 0. Pedir page=1 devuelve la SEGUNDA página, así que las
 *     publicaciones de la semana "faltaban" y parecía que Publer las perdía.
 *   - Con `from`/`to` devuelve TODO el rango de una vez (sin paginar y con
 *     `total: null`). Es la forma barata de preguntar "¿qué se publicó desde ayer?".
 *
 * Cada post publicado en Instagram trae `post_id`: el id del medio en Instagram
 * (el mismo que usa la Graph API), y `post_link` con el permalink. Con eso se
 * puede pautar el post existente sin volver a subir nada.
 */
export async function listarPosts({ estado = "published", cuentaId = null, desde = null, hasta = null } = {}, cfg = config()) {
  const q = new URLSearchParams({ state: estado })
  if (cuentaId) q.append("account_ids[]", cuentaId)
  if (desde) q.set("from", new Date(desde).toISOString())
  if (hasta) q.set("to", new Date(hasta).toISOString())
  if (desde || hasta) {
    const r = await pedir(cfg, `/posts?${q}`, { headers: cabeceras(cfg) })
    return r.posts ?? []
  }
  const todos = []
  for (let page = 0; page < 20; page++) {
    q.set("page", String(page))
    const r = await pedir(cfg, `/posts?${q}`, { headers: cabeceras(cfg) })
    const lista = r.posts ?? []
    todos.push(...lista)
    if (!lista.length || todos.length >= (r.total ?? Infinity)) break
  }
  return todos
}
