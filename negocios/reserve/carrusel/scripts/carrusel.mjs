/**
 * Arma el spec de un carrusel a partir de venues publicados.
 * NO renderiza: escribe un JSON en cola/carrusel/ para que se revise antes de
 * convertirlo en imágenes.
 *
 *   node scripts/carrusel.mjs <slug>            plantilla A — venue individual
 *   node scripts/carrusel.mjs --top <ciudad>    plantilla B — top de una ciudad
 *
 * Recuento con venues elegidos a mano (plantilla B):
 *   node scripts/carrusel.mjs --top "Guadalajara" --venues "la-gotera,mansion-magnolia,..."
 * El orden de --venues es el orden en que salen. Sin la bandera toma los de la
 * ciudad en el orden del CMS, que no es un criterio editorial.
 *
 * Selección manual de fotos (plantilla A):
 *   node scripts/carrusel.mjs <slug> --fotos "5,4,7,8,11,1,12,10"
 * Los números son la posición en imagenes.unicas del venue. El primero es la
 * portada y el último el cierre. Sin la bandera se toman en el orden del CMS,
 * que casi nunca es el mejor orden narrativo.
 *
 * Después:  node scripts/render.mjs cola/carrusel/<archivo>.json
 *
 * CALIDAD DE FOTO (decisión del 2026-09-03, tras retirar el carrusel de
 * Hacienda El Santuario de Instagram y TikTok): ninguna foto que no pase
 * lib/calidad.mjs entra a un carrusel. El piso es Benavento. No es opcional ni
 * se puede saltar con una bandera: lo que se ve bien en reserve.mx no se ve
 * bien en un feed, y esa diferencia ya costó una publicación.
 *
 * ESTÁNDAR DE CONTENIDO (decisión del 2026-09-01, sustituye al diseño original):
 *   - Máximo 8 slides.
 *   - La capacidad SOLO se muestra en venues de Morelia y Pátzcuaro
 *     (decisión del 2026-09-02). En el resto de las ciudades no aparece.
 *   - La portada siempre dice "Wedding Venue" y la ciudad.
 *   - La única información que entra es: nombre del venue, capacidad, y la
 *     leyenda de cierre. Nada de precio, incluye, no incluye ni políticas.
 */
import { writeFileSync, mkdirSync, existsSync, readFileSync } from "node:fs"
import { cargarVenues, venue } from "../lib/brief.mjs"
import { medir } from "../lib/calidad.mjs"

const MAX_SLIDES = 8

// La capacidad solo se publica en las ciudades donde Reserve tiene el dato más
// firme. Fuera de ahí el slide de cierre lleva únicamente el nombre del venue.
const CIUDADES_CON_CAPACIDAD = ["Morelia", "Pátzcuaro"]
const muestraCapacidad = (ciudad) => CIUDADES_CON_CAPACIDAD.includes(ciudad)
const LEYENDA = "Más información en reserve.mx"

// En el recuento (plantilla B) y en la portada, cada foto llena MEDIA slide:
// 1080x675, no 1080x1350. Medirla contra el lienzo completo la castiga por una
// ampliación que no ocurre: la foto 3 de Quinta María José (1320x878) sale a
// 0.82x en su mitad y el filtro la rechazaba con "1.54x" (2026-10-02). El piso
// de calidad no cambia; cambia el espacio contra el que se mide, que es el que
// de verdad ve el espectador. Una foto sola (slide a sangre) sigue midiéndose
// contra el lienzo completo.
const MITAD = { ancho: 1080, alto: 675 }
const args = process.argv.slice(2)

/**
 * Fotos extraídas del sitio del venue que todavía no están en Framer.
 *
 * Se referencian como `local:3` en --fotos y salen de cola/fotos/<slug>/. Hizo
 * falta cuando el CMS traía la fachada equivocada de Casa Pedro Loza y la buena
 * estaba en el sitio del hotel: sin esto, la única salida era subirla a Framer
 * antes de poder siquiera ver cómo quedaba el carrusel.
 *
 * Pasan exactamente el mismo filtro de calidad que las del CMS.
 */
const rutaLocal = (slug, n) => `cola/fotos/${slug}/${String(n).padStart(2, "0")}.jpg`

async function specVenue(slug, seleccion = null) {
  const v = venue(slug)
  const todas = v.imagenes.unicas
  const medidas = await medir(todas)
  const apta = new Map(medidas.map((m) => [m.url, m]))
  let fotos

  if (seleccion) {
    // Los números se refieren a la lista COMPLETA del CMS, no a la ya filtrada.
    //
    // OJO: NO son estables en el tiempo. Editar la galería en Framer mueve la
    // numeración — el 2026-09-07 se quitó una foto de Casa Pedro Loza y las
    // posiciones 15, 17 y 20 pasaron a ser 14, 16 y 19. Lo que sí es estable es
    // el spec ya generado, porque guarda URLs. Así que un `--fotos` de hace
    // días puede traer otras fotos hoy: hay que volver a mirar la hoja de
    // contacto después de tocar Framer, no reutilizar los números de memoria.
    // Cada referencia es un número del CMS o `local:N` de cola/fotos/<slug>/.
    const refs = seleccion.split(",").map((t) => t.trim())
    if (new Set(refs).size !== refs.length) throw new Error("Hay fotos repetidas en la selección.")
    if (refs.length > MAX_SLIDES) throw new Error(`${refs.length} fotos; el tope es ${MAX_SLIDES}.`)

    fotos = refs.map((t) => {
      const loc = t.match(/^local:(\d+)$/i)
      if (loc) {
        const ruta = rutaLocal(slug, Number(loc[1]))
        if (!existsSync(ruta)) throw new Error(`No existe ${ruta}. Córrelo antes: node scripts/extraer-fotos.mjs ${slug} <url>`)
        return ruta
      }
      const n = Number(t)
      if (!Number.isInteger(n) || n < 1 || n > todas.length) {
        throw new Error(`Foto fuera de rango: "${t}". ${slug} tiene ${todas.length} en el CMS. Para una extraída usa local:N.`)
      }
      return todas[n - 1]
    })

    // Las locales no están en `apta`; se miden ahora, con el mismo criterio.
    const locales = fotos.filter((f) => !apta.has(f))
    for (const m of locales.length ? await medir(locales) : []) apta.set(m.url, m)

    // Una selección a mano no se filtra en silencio: si pediste una foto que no
    // da la calidad, hay que decírtelo y parar, no cambiártela por otra.
    const flojas = fotos.filter((f) => !apta.get(f).ok)
    if (flojas.length) {
      const detalle = flojas.map((f) => `  ${f.split("/").pop()}: ${apta.get(f).motivos.join("; ")}`).join("\n")
      throw new Error(`Estas fotos no dan la calidad mínima para publicar:\n${detalle}`)
    }
  } else {
    fotos = medidas.filter((m) => m.ok).map((m) => m.url)
    const fuera = todas.length - fotos.length
    if (fuera) console.log(`Calidad: ${fuera} de ${todas.length} fotos descartadas, quedan ${fotos.length}.`)
  }

  if (fotos.length < 4) {
    throw new Error(
      `${slug} solo tiene ${fotos.length} fotos que den la calidad mínima (de ${todas.length}). ` +
        `Mínimo 4. Hay que subir fotos mejores a Framer antes de publicar este venue.`
    )
  }

  const slides = [
    { tipo: "portada", fotos: [fotos[0]], titulo: "Wedding Venue", subtitulo: v.ciudad },
  ]

  // Fotos a sangre en medio. El cierre lleva nombre + capacidad + leyenda.
  const huecos = MAX_SLIDES - 2
  for (const f of fotos.slice(1, 1 + huecos)) slides.push({ tipo: "foto", fotos: [f] })

  slides.push({
    tipo: "item",
    fotos: [fotos[Math.min(1 + huecos, fotos.length - 1)]],
    titulo: v.titulo,
    subtitulo: muestraCapacidad(v.ciudad) ? v.capacidad || "" : "",
    leyenda: LEYENDA,
  })

  return { plantilla: "A", referencia: v.slug, destino_url: v.url, formato: "1080x1350", copy: "", slides }
}

/**
 * Recuento de varios venues de una ciudad ("9 lugares para Boda en Morelia").
 *
 * Los venues se eligen a mano, en el orden en que se quieren mostrar; no se
 * toman "los primeros de la ciudad", que era lo que hacía antes y no
 * corresponde a ningún criterio editorial. El conteo del titular sale de
 * cuántos entraron de verdad, nunca de un número escrito aparte, para que no
 * pueda decir "9 lugares" y traer 7.
 */
async function specTop(ciudad, slugs, portadaPedida = null) {
  const { venues } = cargarVenues()
  const dela = venues.filter((v) => v.ciudad.toLowerCase() === ciudad.toLowerCase())
  if (!dela.length) {
    const hay = [...new Set(venues.map((v) => v.ciudad))].join(", ")
    throw new Error(`No hay venues publicados en "${ciudad}". Ciudades con venues: ${hay}`)
  }

  const pedidos = slugs?.length ? slugs : dela.map((s) => ({ slug: s.slug, fotos: null }))
  const elegidos = []
  const rechazados = []

  for (const { slug, fotos: pedidas } of pedidos) {
    const v = dela.find((x) => x.slug === slug)
    if (!v) throw new Error(`"${slug}" no es un venue publicado de ${dela[0].ciudad}.`)
    const m = await medir(v.imagenes.unicas)
    const buenas = m.filter((x) => x.ok).map((x) => x.url)
    // Las mismas fotos medidas contra media slide, para los slides de dos fotos y la portada.
    const mMitad = await medir(v.imagenes.unicas, MITAD)

    if (pedidas) {
      // Numeración sobre la lista COMPLETA del CMS, igual que --fotos en la
      // plantilla A, para que los dos comandos se lean igual.
      // Las locales (`local:N`) se resuelven a su ruta y se miden aquí mismo,
      // con el mismo criterio que las del CMS; las del CMS se validan contra
      // la numeración completa de la galería.
      const locales = pedidas.filter((f) => f.local)
      for (const f of locales) {
        f.ruta = rutaLocal(slug, f.n)
        if (!existsSync(f.ruta)) throw new Error(`${slug}: no existe ${f.ruta}. Genera la carpeta con scripts/contacto-local.mjs o scripts/extraer-fotos.mjs.`)
      }
      const aMitad = pedidas.length === 2
      const medLocal = new Map((locales.length ? await medir(locales.map((f) => f.ruta), aMitad ? MITAD : undefined) : []).map((x) => [x.url, x]))
      const medida = (f) => (f.local ? medLocal.get(f.ruta) : (aMitad ? mMitad : m)[f.n - 1])

      const malas = pedidas.filter((f) => !f.local && (!Number.isInteger(f.n) || f.n < 1 || f.n > m.length))
      if (malas.length) throw new Error(`${slug}: fotos fuera de rango (${malas.map((f) => f.n).join(", ")}). Tiene ${m.length}.`)
      const flojas = pedidas.filter((f) => !medida(f).ok)
      if (flojas.length) {
        const detalle = flojas.map((f) => `  ${f.local ? "local:" : ""}${f.n}. ${medida(f).motivos.join("; ")}`).join("\n")
        throw new Error(`${slug}: estas fotos no dan la calidad:\n${detalle}\n  Aptas del CMS: ${m.map((x, i) => (x.ok ? i + 1 : null)).filter(Boolean).join(", ")}`)
      }
      // Dos fotos es lo normal; una vale y sale a sangre, como el cierre de la
      // plantilla A. Más de dos no cabe en el slide.
      if (pedidas.length < 1 || pedidas.length > 2) {
        throw new Error(`${slug}: cada venue del recuento lleva 1 o 2 fotos, pediste ${pedidas.length}.`)
      }
      // Solo se escribe `y` cuando se pidió encuadre: así el spec de una foto
      // sin ajustar sigue siendo una URL suelta y se lee de un vistazo.
      const conFoco = pedidas.map((f) => (f.y == null ? medida(f).url : { url: medida(f).url, y: f.y }))
      elegidos.push({ v, fotos: conFoco, medidas: m, medidasMitad: mMitad })
    } else {
      // Dos fotos por slide. Con una sola el slide se ve distinto al resto, así
      // que un venue que no llega a dos aptas se queda fuera del recuento.
      if (buenas.length < 2) {
        rechazados.push(`${v.titulo}: solo ${buenas.length} de ${m.length} fotos dan la calidad`)
        continue
      }
      elegidos.push({ v, fotos: buenas.slice(0, 2), medidas: m, medidasMitad: mMitad })
    }
    if (elegidos.length === MAX_SLIDES - 1) break
  }

  if (rechazados.length) {
    console.log("Fuera por calidad de foto:")
    for (const r of rechazados) console.log(`  ${r}`)
    console.log("")
  }
  if (elegidos.length < 3) throw new Error(`Solo ${elegidos.length} venues pasaron la calidad. Un recuento con menos de 3 no tiene sentido.`)

  // La portada NO puede reusar fotos de los slides: tomaba la primera foto del
  // primer venue, y el slide 2 la repetía de inmediato. El carrusel se abría
  // enseñando dos veces la misma imagen.
  // Una foto ya puede venir como { url, y }, así que el conjunto se arma con
  // la URL y no con el objeto: dos objetos distintos con la misma URL son la
  // misma foto.
  const usadas = new Set(elegidos.flatMap((e) => e.fotos.map((f) => (typeof f === "string" ? f : f.url))))
  const libres = (e) => e.medidas.filter((x) => x.ok && !usadas.has(x.url)).map((x) => x.url)
  const portada = []

  // Portada elegida a mano: --portada "slug:5;slug:3". Es el primer slide del
  // carrusel, el que decide si alguien se detiene; dejarla al azar de "la
  // primera apta que sobre" es dejar al azar lo único que se ve en el feed.
  if (portadaPedida?.length) {
    for (const { slug, fotos } of portadaPedida) {
      const e = elegidos.find((x) => x.v.slug === slug)
      if (!e) throw new Error(`--portada: "${slug}" no está entre los venues del recuento.`)
      if (!fotos || fotos.length !== 1) throw new Error(`--portada: cada venue aporta una sola foto (${slug}).`)
      // También admite local:N, medida al vuelo con el mismo filtro.
      // La portada siempre lleva dos fotos: cada una se mide contra su mitad.
      const m = fotos[0].local ? (await medir([rutaLocal(slug, fotos[0].n)], MITAD))[0] : e.medidasMitad[fotos[0].n - 1]
      if (!m) throw new Error(`--portada: ${slug} no tiene foto ${fotos[0].local ? "local:" : ""}${fotos[0].n}.`)
      if (!m.ok) throw new Error(`--portada: la foto ${fotos[0].n} de ${slug} no da la calidad: ${m.motivos.join("; ")}`)
      portada.push(fotos[0].y == null ? m.url : { url: m.url, y: fotos[0].y })
    }
    if (portada.length !== 2) throw new Error(`--portada lleva exactamente 2 fotos, recibí ${portada.length}.`)
  }

  for (const e of elegidos) {
    if (portada.length === 2) break
    const l = libres(e)
    if (l.length) {
      portada.push(l[0])
      usadas.add(l[0])
    }
    if (portada.length === 2) break
  }
  if (portada.length < 2) {
    // Solo puede pasar si casi ningún venue tiene una tercera foto apta.
    console.log(`Aviso: la portada repite fotos de los slides; faltan aptas sin usar.`)
    while (portada.length < 2) portada.push(elegidos[portada.length].fotos[0])
  }

  const slides = [
    {
      tipo: "portada",
      fotos: portada,
      titulo: `${elegidos.length} lugares para Boda`,
      subtitulo: `en ${dela[0].ciudad}`,
    },
  ]

  elegidos.forEach(({ v, fotos }, i) => {
    slides.push({
      tipo: "item",
      fotos,
      titulo: v.titulo,
      subtitulo: muestraCapacidad(v.ciudad) ? v.capacidad || "" : "",
      ...(i === elegidos.length - 1 ? { leyenda: LEYENDA } : {}),
    })
  })

  return {
    plantilla: "B",
    referencia: `top:${dela[0].ciudad.toLowerCase().replace(/\s+/g, "-")}`,
    destino_url: "https://reserve.mx/listings",
    formato: "1080x1350",
    copy: "",
    slides,
  }
}

const i = args.indexOf("--top")
const f = args.indexOf("--fotos")
const g = args.indexOf("--venues")
const pt = args.indexOf("--portada")
/**
 * Lee la lista de --venues. Dos formas:
 *   "slug,slug,slug"                    fotos automáticas (las 2 primeras aptas)
 *   "slug:3+8;slug;slug:5+9"            fotos elegidas a mano, por venue
 * El punto y coma separa venues cuando hay números de foto, porque la coma ya
 * está ocupada separando los números.
 */
/**
 * Un número de foto puede llevar encuadre: "6@25" recorta mirando al 25% del
 * alto en vez de al centro. 0 es el borde de arriba, 100 el de abajo.
 */
function leerFoto(t) {
  let [n, y] = String(t).trim().split("@")
  // `local:N` = foto N de cola/fotos/<slug>/ (extraída del sitio del venue o
  // copiada de la carpeta raw del vault), en vez de la N del CMS. Hizo falta
  // el 2026-09-16: los mejores originales de Los Arcángeles estaban en la
  // carpeta del proyecto a 1536-1920 px y en Framer solo había versiones
  // chicas, así que el filtro elegía "las peores" sin poder ver las buenas.
  const local = /^local:(\d+)$/i.exec(n)
  if (local) n = local[1]
  const foto = { n: Number(n), local: !!local }
  if (y !== undefined) {
    foto.y = Number(y)
    if (!Number.isFinite(foto.y) || foto.y < 0 || foto.y > 100) {
      throw new Error(`Encuadre fuera de rango en "${t}": va de 0 (arriba) a 100 (abajo).`)
    }
  }
  return foto
}

function leerVenues(texto) {
  const trozos = texto.includes(";") ? texto.split(";") : texto.split(",")
  return trozos
    .map((t) => t.trim())
    .filter(Boolean)
    .map((t) => {
      // Solo el PRIMER ":" separa slug de fotos: "slug:local:2+local:14" lleva
      // más dos puntos dentro de la lista de fotos.
      const i = t.indexOf(":")
      const slug = i < 0 ? t : t.slice(0, i)
      const fotos = i < 0 ? null : t.slice(i + 1)
      return { slug: slug.trim(), fotos: fotos ? fotos.split("+").map(leerFoto) : null }
    })
}

const spec =
  i >= 0
    ? await specTop(args[i + 1], g >= 0 ? leerVenues(args[g + 1]) : null, pt >= 0 ? leerVenues(args[pt + 1]) : null)
    : await specVenue(args[0], f >= 0 ? args[f + 1] : null)

if (spec.slides.length > MAX_SLIDES) throw new Error(`Se generaron ${spec.slides.length} slides; el tope es ${MAX_SLIDES}.`)

mkdirSync("cola/carrusel", { recursive: true })
const nombre = `cola/carrusel/${spec.referencia.replace(/:/g, "-")}.json`

// El copy vive aparte, en cola/copy/<ref>.txt, y se vuelve a montar en cada
// rearmado. Antes vivía solo dentro del spec: cambiar una foto y volver a
// correr el generador borraba el texto ya escrito y revisado.
const archivoCopy = `cola/copy/${spec.referencia.replace(/:/g, "-")}.txt`
if (existsSync(archivoCopy)) {
  spec.copy = readFileSync(archivoCopy, "utf8").trim()
  console.log(`Copy recuperado de ${archivoCopy}`)
}
writeFileSync(nombre, JSON.stringify(spec, null, 2), "utf8")

console.log(`Plantilla ${spec.plantilla} — ${spec.slides.length} slides -> ${nombre}`)
if (!spec.copy) {
  console.log('')
  console.log('Falta el copy. Se escribe en el campo copy del spec, leyendo el brief.')
}
for (const [n, s] of spec.slides.entries()) {
  const t = s.titulo ? ` — ${s.titulo}${s.subtitulo ? " / " + s.subtitulo : ""}` : ""
  console.log(`  ${String(n + 1).padStart(2)}. ${s.tipo}${t}${s.leyenda ? "  [leyenda]" : ""}`)
}
