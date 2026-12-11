/**
 * Copys de las publicaciones.
 *
 * El texto lo escribe el modelo leyendo el brief — aquí solo vive lo
 * determinista: los hashtags, los límites de plataforma y la validación.
 */
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

const DATA = fileURLToPath(new URL("../data/", import.meta.url))

/**
 * Cierre obligatorio de todo copy (decisión del 2026-09-02).
 * Antes era una línea larga que enumeraba lo que trae la ficha; se acortó.
 * No se improvisa ni se adorna: es esta frase, textual, al final.
 */
export const CTA = "Ficha completa en reserve.mx"

// Límites reales de las plataformas.
export const LIMITES = {
  instagram: { texto: 2200, hashtags: 30, mediaCarrusel: 10 },
  tiktok: { texto: 2200 },
}

export function hashtags(ciudad) {
  const h = JSON.parse(readFileSync(DATA + "hashtags.json", "utf8"))
  const lista = [...(h.porCiudad[ciudad] ?? []), ...h.base]
  return [...new Set(lista)].slice(0, h.maximo)
}

/**
 * Revisa un copy antes de que salga. Devuelve los problemas encontrados.
 * Es la última red antes de una publicación programada, así que es estricta.
 */
export function revisar(texto, { red = "instagram", destino = null } = {}) {
  const problemas = []
  const lim = LIMITES[red]
  if (!lim) problemas.push(`Red desconocida: ${red}`)

  if (!texto || !texto.trim()) {
    problemas.push("El copy está vacío.")
    return problemas
  }
  if (lim && texto.length > lim.texto) {
    problemas.push(`El copy mide ${texto.length} caracteres; el máximo de ${red} es ${lim.texto}.`)
  }

  const tags = texto.match(/#[\p{L}\p{N}_]+/gu) ?? []
  if (lim?.hashtags && tags.length > lim.hashtags) {
    problemas.push(`${tags.length} hashtags; el máximo de ${red} es ${lim.hashtags}.`)
  }
  if (!tags.length) problemas.push("El copy no trae hashtags.")

  if (destino && !texto.includes("reserve.mx")) {
    problemas.push("El copy no menciona reserve.mx. Toda pieza tiene que mandar a la ficha.")
  }
  if (destino && !texto.includes(CTA)) {
    problemas.push(`El copy no cierra con el CTA exacto: "${CTA}".`)
  }

  // Patrón de corrupción de importes documentado en el vault.
  const roto = texto.match(/(^|[\s(])[,.]\d{3}\b/)
  if (roto) problemas.push(`Importe corrupto: "${roto[0].trim()}". Se comió el primer dígito.`)

  // Promesas que Reserve no puede hacer: es agregador, no opera los venues.
  if (/\b(garantiza|garantizamos|apartamos|reservamos tu fecha)\b/i.test(texto)) {
    problemas.push("El copy promete algo que Reserve no puede garantizar. Ver MARCA.md.")
  }
  if (/últim[oa]s? (lugares|fechas)|quedan pocas fechas/i.test(texto)) {
    problemas.push("El copy afirma disponibilidad. Reserve nunca promete disponibilidad. Ver MARCA.md.")
  }

  // La regla de "nada de precio ni de qué incluye la renta" estaba escrita solo
  // para las imágenes, y por eso se coló en el copy del recuento de Guadalajara
  // una línea que enumeraba banquete, DJ, decoración y fuegos artificiales
  // (2026-09-04; lo cazó Marlon, no el validador). Esa información vive en la
  // ficha: el copy manda tráfico hacia allá, no la duplica. Y además envejece
  // mal, porque los paquetes cambian y una publicación ya hecha no.
  const incluye = texto.match(/\b(el paquete incluye|incluye el paquete|paquete incluye|incluye:|todo incluido)\b/i)
  if (incluye) {
    problemas.push(`El copy enumera qué incluye la renta ("${incluye[0]}"). Eso vive en la ficha, no en la publicación.`)
  }
  const precio = texto.match(/\bdesde \$|\$\s?\d|\b\d+\s?(mil|MXN|pesos)\b|\bprecio (desde|por persona)\b/i)
  if (precio) {
    problemas.push(`El copy trae precio ("${precio[0].trim()}"). Los importes no se publican; van en la ficha.`)
  }

  return problemas
}
