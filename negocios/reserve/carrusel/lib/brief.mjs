/**
 * EL BRIEF — la bisagra de toda la arquitectura.
 *
 * Todo lo que produce contenido (carrusel, historia, post, reel, blog) consume
 * un brief y NADA MÁS. No conoce venues, no conoce Framer, no conoce temas.
 *
 * Hoy el único productor de briefs es `deVenue()`.
 * En V2, el investigador/curador de temas producirá briefs con la misma forma
 * y toda la tubería de abajo funcionará sin cambiarle una línea.
 *
 * Si algún día una skill de render tiene que preguntar "¿esto es un venue o un
 * tema?", la abstracción se rompió y hay que arreglarla aquí, no allá.
 */
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { disponibles, porId } from "./angulos.mjs"
import { angulosUsados } from "./ledger.mjs"

const DATA = fileURLToPath(new URL("../data/", import.meta.url))

export function cargarVenues() {
  return JSON.parse(readFileSync(DATA + "venues.json", "utf8"))
}

export function venue(slug) {
  const v = cargarVenues().venues.find((x) => x.slug === slug)
  if (!v) throw new Error(`No hay venue publicado con slug "${slug}". Corre sync-venues primero.`)
  return v
}

/**
 * Elige el ángulo menos gastado que el venue soporte de verdad.
 * Preferencia explícita > el que nunca se ha usado > el más antiguo.
 */
export function elegirAngulo(v, preferido = null) {
  const posibles = disponibles(v)
  if (!posibles.length) throw new Error(`${v.slug} no soporta ningún ángulo con los datos que tiene.`)
  if (preferido) {
    const a = posibles.find((x) => x.id === preferido)
    if (!a) {
      throw new Error(
        `${v.slug} no soporta el ángulo "${preferido}" (le faltan los datos). Soporta: ${posibles.map((x) => x.id).join(", ")}`
      )
    }
    return a
  }
  const usados = angulosUsados(v.slug)
  return posibles.find((a) => !usados.includes(a.id)) ?? posibles[0]
}

/**
 * Venue publicado -> brief.
 * `hechos` es la única fuente de verdad para la redacción: si un dato no está
 * aquí, no se escribe. Es la regla anti-invento del motor.
 */
export function deVenue(slug, { angulo = null, formatos = [] } = {}) {
  const v = venue(slug)
  const a = elegirAngulo(v, angulo)

  return {
    id: `venue:${v.slug}:${a.id}`,
    fuente: "venue",
    referencia: v.slug,
    angulo: a.id,
    angulo_titulo: a.titulo,
    pregunta: a.pregunta,

    sujeto: v.titulo,
    ciudad: v.ciudad,
    destino_url: v.url,

    hechos: {
      descripcion: v.descripcion,
      precio: v.precio,
      capacidad: v.capacidad,
      espacios: v.espacios,
      incluye: v.incluye,
      no_incluye: v.noIncluye,
      direccion: v.direccion,
      tiempo_renta: v.tiempoRenta,
      hora_extra: v.horaExtra,
      disponibilidad: v.disponibilidad,
      fuentes_del_dato: v.fuentes,
      ...a.datos(v),
    },

    imagenes: {
      portada: v.imagenes.unicas[0] ?? null,
      vacio: v.imagenes.vacio,
      montaje: v.imagenes.montaje,
      unicas: v.imagenes.unicas,
    },

    formatos,
    generado: new Date().toISOString(),
  }
}

/**
 * V2 — mismo contrato, otra fuente. Aún sin productor: lo llenará la skill de
 * investigación/curación de temas. Se deja escrito para que quede claro que el
 * brief no es "un venue con otro nombre".
 */
export function deTema({ id, titulo, pregunta, angulo, hechos, imagenes, destino_url }) {
  return {
    id: `tema:${id}`,
    fuente: "tema",
    referencia: id,
    angulo,
    angulo_titulo: titulo,
    pregunta,
    sujeto: titulo,
    ciudad: null,
    destino_url,
    hechos,
    imagenes,
    formatos: [],
    generado: new Date().toISOString(),
  }
}

export { disponibles, porId }
