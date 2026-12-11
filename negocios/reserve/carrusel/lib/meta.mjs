/**
 * Conexión a la Marketing API de Meta para la cuenta publicitaria de RESERVE.
 *
 * Reusa el cliente de `_pauta/lib/graph.mjs` (errores en español, modo ensayo,
 * paginación): es el mismo negocio —wedding-planners— y no tiene sentido
 * mantener dos clientes. Lo que cambia es la cuenta: aquí no se pauta por un
 * planner sino por Reserve mismo, y las credenciales viven en _contenido/.env:
 *
 *   META_ACCESS_TOKEN   token de usuario del sistema del Business Manager de Reserve
 *                       (ads_management, ads_read, pages_read_engagement, business_management,
 *                        instagram_basic para leer los ids de los posts recién publicados)
 *   META_CUENTA         cuenta publicitaria, act_…
 *   META_PAGINA         id de la página de Facebook vinculada a @reserve.mx
 *   META_INSTAGRAM      id de la cuenta profesional de Instagram (@reserve.mx)
 *
 * OJO: la cuenta del negocio familiar (remotion-brigada) NO sirve aquí. Su token
 * solo llega a "Prevención en Movimiento" (verificado el 2026-09-18) y, además,
 * los dos negocios no se mezclan.
 */
import { readFileSync, existsSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { crearCliente } from "../../_pauta/lib/graph.mjs"

const ENV = fileURLToPath(new URL("../.env", import.meta.url))
export const VERSION_API = "v23.0"
const CLAVES = ["META_ACCESS_TOKEN", "META_CUENTA", "META_PAGINA", "META_INSTAGRAM"]

function leerEnv() {
  const cfg = { ...process.env }
  if (existsSync(ENV)) {
    for (const linea of readFileSync(ENV, "utf8").split("\n")) {
      const m = linea.match(/^([A-Z_]+)=(.*)$/)
      if (m) cfg[m[1]] = m[2].trim()
    }
  }
  return cfg
}

/**
 * Credenciales de Meta. `faltan` lista los nombres de las variables vacías.
 * El token no se imprime nunca: ni en el chat ni en los logs.
 */
export function credenciales() {
  const env = leerEnv()
  const cuenta = env.META_CUENTA || ""
  return {
    token: env.META_ACCESS_TOKEN || "",
    cuenta: cuenta && !cuenta.startsWith("act_") ? "act_" + cuenta : cuenta,
    pagina: env.META_PAGINA || "",
    instagram: env.META_INSTAGRAM || "",
    faltan: CLAVES.filter((k) => !env[k]),
  }
}

/**
 * Cliente Graph. Con `ensayo: true` nunca manda POST (los imprime y devuelve
 * ids ficticios); si hay token, sí lee de Meta. `soloToken` es para
 * --descubrir, que corre antes de tener los ids.
 */
export function cliente({ ensayo = false, soloToken = false, log = () => {} } = {}) {
  const cred = credenciales()
  const faltan = soloToken ? cred.faltan.filter((k) => k === "META_ACCESS_TOKEN") : cred.faltan
  if (!ensayo && faltan.length) {
    throw new Error(
      `Faltan credenciales de Meta en _contenido/.env: ${faltan.join(", ")}.\n` +
        `El token se genera en el Business Manager de Reserve (usuario del sistema) y se pega en .env, nunca en el chat.\n` +
        `Los ids se sacan con: node scripts/pautar.mjs --descubrir`
    )
  }
  const graph = crearCliente({ token: cred.token, version: VERSION_API, dryRun: ensayo, log })
  return { graph, cred }
}
