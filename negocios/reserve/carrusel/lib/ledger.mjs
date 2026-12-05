import { appendFileSync, readFileSync, existsSync, mkdirSync } from "node:fs"
import { fileURLToPath } from "node:url"
import path from "node:path"

const DATA = fileURLToPath(new URL("../data/", import.meta.url))
const LEDGER = path.join(DATA, "publicado.jsonl")

/**
 * Registro append-only de todo lo que se genera y se publica.
 * Es la memoria del motor: sin esto, en tres semanas se repiten venues,
 * se repiten ángulos, y no hay forma de saber qué funcionó.
 * Nunca se edita a mano ni se reescribe — solo se agregan líneas.
 */

/** @typedef {"borrador"|"programado"|"publicado"|"descartado"} Estado */

export function registrar(entrada) {
  mkdirSync(DATA, { recursive: true })
  const fila = {
    ts: new Date().toISOString(),
    formato: entrada.formato,       // carrusel | post | historia | reel | tiktok | blog
    canal: entrada.canal ?? null,   // instagram | tiktok | blog | null
    estado: entrada.estado,         // ver Estado
    fuente: entrada.fuente,         // venue | tema
    referencia: entrada.referencia, // slug del venue, o id del tema
    angulo: entrada.angulo ?? null, // qué ángulo se usó, para no repetirlo
    programado_para: entrada.programado_para ?? null,
    url: entrada.url ?? null,
    assets: entrada.assets ?? [],
    // `corrige` apunta al ts de una fila anterior que quedó mal escrita.
    corrige: entrada.corrige ?? null,
    nota: entrada.nota ?? null,
  }
  appendFileSync(LEDGER, JSON.stringify(fila) + "\n", "utf8")
  return fila
}

/**
 * El historial YA CORREGIDO. Es el que deben usar todas las consultas.
 *
 * El archivo no se edita nunca, pero leerlo en crudo tampoco vale: una fila
 * equivocada sigue ahí para siempre. Una entrada con `corrige: <ts>` sustituye
 * a la fila de ese ts — la original queda en el archivo como rastro, y fuera
 * del cálculo.
 *
 * Hizo falta el 2026-09-06: se anexaron diez correcciones de formato (historias
 * anotadas como carruseles) y las consultas siguieron viendo las filas
 * originales. Tres venues de Guadalajara constaban con un carrusel que nunca
 * habían tenido, y por poco eso decide mal la rotación. Una corrección que
 * nadie aplica es un comentario, no una corrección.
 */
export function historial() {
  if (!existsSync(LEDGER)) return []
  const filas = readFileSync(LEDGER, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l))

  const corregidas = new Map()
  for (const f of filas) if (f.corrige) corregidas.set(f.corrige, f)
  return filas
    .filter((f) => !corregidas.has(f.ts)) // fuera la original sustituida
    .map((f) => (f.corrige ? { ...f, estado: f.estado === "corrección" ? "borrador" : f.estado } : f))
}

/** El archivo tal cual, sin aplicar correcciones. Para auditar, no para decidir. */
export function historialCrudo() {
  if (!existsSync(LEDGER)) return []
  return readFileSync(LEDGER, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l))
}

/** Días desde la última vez que esta referencia salió en este formato. Infinity si nunca. */
export function diasDesde(referencia, formato = null) {
  const h = historial().filter(
    (r) => r.referencia === referencia && (!formato || r.formato === formato) && r.estado !== "descartado"
  )
  if (!h.length) return Infinity
  const ult = Math.max(...h.map((r) => Date.parse(r.programado_para ?? r.ts)))
  return (Date.now() - ult) / 86_400_000
}

/** Ángulos ya usados para una referencia, para que la siguiente pieza no los repita. */
export function angulosUsados(referencia) {
  return [...new Set(historial().filter((r) => r.referencia === referencia && r.angulo).map((r) => r.angulo))]
}

/**
 * Ordena candidatos por "hace cuánto no salen" — el criterio de rotación por defecto.
 * Devuelve los `n` más olvidados.
 */
export function masOlvidados(referencias, formato = null, n = 10) {
  return [...referencias]
    .map((ref) => ({ ref, dias: diasDesde(ref, formato) }))
    .sort((a, b) => {
      // Los que nunca han salido van primero. Ojo: no se puede restar aquí —
      // Infinity - Infinity es NaN, y un comparador que devuelve NaN deja el
      // orden indefinido. Con 43 venues sin publicar eso es casi todos los
      // empates, y hacía que la rotación eligiera distinto en cada corrida.
      if (a.dias === Infinity && b.dias === Infinity) return a.ref.localeCompare(b.ref)
      if (a.dias === Infinity) return -1
      if (b.dias === Infinity) return 1
      if (a.dias === b.dias) return a.ref.localeCompare(b.ref)
      return b.dias - a.dias
    })
    .slice(0, n)
}
