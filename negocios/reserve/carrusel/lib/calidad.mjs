/**
 * Control de calidad de fotos ANTES de que entren a un carrusel.
 *
 * Por qué existe: el carrusel de Hacienda El Santuario (SMA) se programó el
 * 2026-09-02 con fotos que en reserve.mx se ven aceptables y en Instagram se
 * ven borrosas. Marlon tuvo que archivarlo en Instagram y borrarlo de TikTok.
 * La causa no es el render: es que la foto original es más chica que el lienzo
 * de publicación, o está tan comprimida que al ampliarla se deshace.
 *
 * La web perdona y las redes no. En reserve.mx la foto se ve dentro de una
 * tarjeta de ~400px en una pantalla que la reduce; en Instagram se ve a 1080px
 * de ancho, a pantalla completa, en un teléfono con densidad alta. Una foto de
 * 800px se ve bien en el primer caso y se deshace en el segundo.
 *
 * Cómo se mide: no por el peso del archivo ni por la resolución sola, sino
 * dibujando la foto EXACTAMENTE como la va a dibujar el render (recorte
 * "cover" sobre el lienzo real de publicación) y midiendo el detalle que queda
 * a esa escala. Es la única medida que corresponde a lo que ve el ojo en el
 * feed.
 *
 *   nitidez  = varianza del laplaciano sobre la luminancia, ya a 1080px
 *   relativa = esa varianza dividida entre la varianza global de la imagen
 *
 * La relativa es la que decide. La varianza cruda castiga a las fotos oscuras
 * o de poco contraste aunque estén perfectamente enfocadas: una foto nocturna
 * bien tomada tiene poco rango y saca varianza baja. Al dividir entre el
 * contraste propio de la imagen, la medida deja de preguntar "cuánta señal
 * hay" y pregunta "qué parte de esa señal es detalle fino", que es justo la
 * que se pierde al ampliar o al comprimir de más.
 */
import { chromium } from "playwright-core"
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const CHROMES = [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  path.join(process.env.LOCALAPPDATA ?? "", "Google/Chrome/Application/chrome.exe"),
]

function chromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH
  const p = CHROMES.find((c) => c && existsSync(c))
  if (p) return p
  // En el servidor (Linux) se usa el Chromium de Playwright, que instala
  // setup/desplegar.sh con: npx playwright-core install --only-shell chromium
  if (process.platform !== "win32") return undefined
  throw new Error("No encontré Chrome. Instálalo o define la ruta en lib/calidad.mjs")
}

/**
 * Umbrales. Calibrados el 2026-09-03 contra dos conjuntos reales: las fotos de
 * hacienda-el-santuario (el carrusel que hubo que retirar) y las de
 * casadelacultura y hotelvillamontana (los dos que sí se publicaron bien).
 * Los números viven aquí y no dispersos en los scripts.
 */
export const UMBRALES = {
  // El que de verdad decide. Ampliar no inventa detalle, lo interpola: la foto
  // sale blanda y con halos.
  //
  // El piso lo puso Marlon el 2026-09-03 y es Benavento: su peor foto se amplía
  // 1.38x y el carrusel le pareció aceptable. Por debajo de esa calidad no se
  // publica. La referencia de lo inaceptable es Hacienda El Santuario, con
  // fotos que se amplían de 1.88x a 2.11x — ese carrusel hubo que retirarlo de
  // Instagram y TikTok.
  //
  // No es un número teórico: es el peor caso que el dueño de la marca ya vio
  // publicado y dio por bueno.
  escalaMaxima: 1.38,

  // Red de seguridad para la foto grande pero desenfocada o mal escaneada, que
  // el criterio de tamaño no atrapa. El piso está por debajo de la peor foto de
  // los dos carruseles que sí funcionaron (0.0319) y muy por encima de la peor
  // del Santuario (0.0035).
  nitidezRelativa: 0.02,

  // Informativo más que eliminatorio: un JPEG fotográfico normal vive entre
  // 0.10 y 0.40 bytes/pixel, así que este umbral solo caza archivos
  // destrozados por recompresión. Medido el 2026-09-03 sobre 50 fotos reales.
  bppMinimo: 0.05,
}

// El lienzo de publicación, no el de la miniatura. Medir a otra escala es
// medir otra cosa.
export const LIENZO = { ancho: 1080, alto: 1350 }

// Caché en disco. Una foto del CMS no cambia sin cambiar de URL (Framer las
// nombra por hash del contenido), así que la medida es válida para siempre y
// escanear una ciudad entera dos veces no debe costar dos veces.
const CACHE = path.join(fileURLToPath(new URL("../", import.meta.url)), "data/calidad.json")
const cache = existsSync(CACHE) ? JSON.parse(readFileSync(CACHE, "utf8")) : {}
// Las medidas guardadas con otros umbrales siguen sirviendo: se guarda la
// medición cruda y el veredicto se recalcula en cada corrida.
const guardarCache = () => {
  mkdirSync(path.dirname(CACHE), { recursive: true })
  writeFileSync(CACHE, JSON.stringify(cache, null, 0), "utf8")
}

/**
 * Lee ancho y alto del encabezado JPEG/PNG sin bajar la foto entera.
 *
 * Es el filtro barato: el criterio que descarta casi todo es el tamaño, y para
 * saber el tamaño bastan los primeros kilobytes. Bajar y decodificar 1,200
 * fotos completas para descubrir que la mitad mide 960x640 es tiempo tirado.
 *
 * @returns {Promise<{ancho,alto,bytes}|null>} null si el encabezado no alcanzó
 */
/** Los bytes de una foto, venga de la red o del disco. */
async function bytesDe(url) {
  if (/^https?:/.test(url)) {
    const res = await fetch(url)
    if (!res.ok) throw new Error(`No pude bajar ${url}: HTTP ${res.status}`)
    return { buf: Buffer.from(await res.arrayBuffer()), tipo: res.headers.get("content-type") ?? "image/jpeg" }
  }
  // Ruta local: las fotos extraídas del sitio de un venue todavía no están en
  // el CMS, pero tienen que pasar el mismo filtro que las que sí están.
  return { buf: readFileSync(url), tipo: url.endsWith(".png") ? "image/png" : "image/jpeg" }
}

async function sondear(url) {
  if (!/^https?:/.test(url)) {
    const { buf } = await bytesDe(url)
    return null // el sondeo por rango no aplica en local; se mide entera
  }
  const res = await fetch(url, { headers: { Range: "bytes=0-65535" } })
  if (!res.ok && res.status !== 206) throw new Error(`No pude sondear ${url}: HTTP ${res.status}`)
  const b = Buffer.from(await res.arrayBuffer())

  // El peso total viene en Content-Range ("bytes 0-65535/220184") cuando el
  // servidor respeta el Range, y en Content-Length cuando devolvió todo.
  const rango = res.headers.get("content-range")
  const bytes = rango ? Number(rango.split("/")[1]) : Number(res.headers.get("content-length") ?? b.length)

  if (b[0] === 0x89 && b[1] === 0x50) return { ancho: b.readUInt32BE(16), alto: b.readUInt32BE(20), bytes }

  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2
    while (i < b.length - 9) {
      if (b[i] !== 0xff) { i++; continue }
      const marca = b[i + 1]
      // SOFn: todos menos DHT(c4), JPGA(c8) y DAC(cc) llevan las dimensiones.
      if (marca >= 0xc0 && marca <= 0xcf && marca !== 0xc4 && marca !== 0xc8 && marca !== 0xcc) {
        return { alto: b.readUInt16BE(i + 5), ancho: b.readUInt16BE(i + 7), bytes }
      }
      i += 2 + b.readUInt16BE(i + 2)
    }
  }
  return null
}

/**
 * Aplica los umbrales a una medición cruda. Separado para poder recalibrar sin
 * volver a medir.
 *
 * Ojo con `soloEncabezado`: esas entradas se descartaron por tamaño sin llegar
 * a decodificarse, así que NO tienen nitidez medida. Darles nitidez 0 sería
 * inventarles un defecto; si el umbral de escala se afloja, hay que volver a
 * medirlas de verdad (de eso se encarga medir(), no esta función).
 */
function juzgar(m) {
  const bpp = m.bytes / (m.ancho * m.alto)
  if (m.soloEncabezado) {
    return { ...m, bpp, relativa: null, ok: false, motivos: [`${m.ancho}x${m.alto}: se amplía ${m.escala.toFixed(2)}x`] }
  }
  const relativa = m.varGlobal > 0 ? m.nitidez / m.varGlobal : 0
  const motivos = []
  if (m.escala > UMBRALES.escalaMaxima) motivos.push(`${m.ancho}x${m.alto}: se amplía ${m.escala.toFixed(2)}x`)
  else if (relativa < UMBRALES.nitidezRelativa) motivos.push(`blanda: nitidez ${relativa.toFixed(4)} (mín ${UMBRALES.nitidezRelativa})`)
  else if (bpp < UMBRALES.bppMinimo) motivos.push(`${bpp.toFixed(2)} bytes/pixel: destrozada por compresión`)
  return { ...m, bpp, relativa, ok: motivos.length === 0, motivos }
}

/**
 * Mide una lista de URLs de imagen.
 *
 * Dos etapas: primero el encabezado, que descarta por tamaño sin bajar nada;
 * después el análisis completo solo sobre las que sobrevivieron.
 *
 * Las fotos que llegan a la segunda etapa se bajan en Node y entran a la
 * página como Blob del mismo origen. Cargarlas por URL directa deja el canvas
 * contaminado y getImageData revienta por CORS.
 *
 * @returns {Promise<Array<{url,ancho,alto,bytes,bpp,escala,nitidez,relativa,ok,motivos}>>}
 */
export async function medir(urls, lienzo = LIENZO) {
  const salida = new Array(urls.length)
  const pendientes = []
  // La clave lleva el lienzo. La medida NO es una propiedad de la foto sola:
  // la escala de ampliación y la nitidez se miden contra un lienzo concreto, y
  // una foto apaisada que en 4:5 se amplia 1.05x en 9:16 se amplia 1.87x.
  // Con la clave solo por URL, el pase de reel reutilizaba las cifras del
  // carrusel y daba por buenas fotos que en vertical no lo son.
  const clave = (u) => u + "@" + lienzo.ancho + "x" + lienzo.alto

  for (const [i, url] of urls.entries()) {
    const guardada = cache[clave(url)]
    // Una entrada de solo encabezado vale mientras el umbral de escala siga
    // descartándola. Si el umbral se afloja, hay que medirla en serio.
    if (guardada && !(guardada.soloEncabezado && guardada.escala <= UMBRALES.escalaMaxima)) {
      salida[i] = juzgar(guardada)
      process.stdout.write(salida[i].ok ? "." : "x")
      continue
    }
    if (!guardada) {
      const s = await sondear(url)
      if (s) {
        const escala = Math.max(lienzo.ancho / s.ancho, lienzo.alto / s.alto)
        if (escala > UMBRALES.escalaMaxima) {
          // Descartada por tamaño. No hace falta decodificarla para saber que
          // se va a ver blanda; se guarda marcada para no repetir el sondeo.
          const m = { url, ...s, escala, soloEncabezado: true }
          cache[clave(url)] = m
          salida[i] = juzgar(m)
          process.stdout.write("x")
          continue
        }
      }
    }
    pendientes.push(i)
  }

  if (!pendientes.length) {
    guardarCache()
    process.stdout.write("\n")
    return salida
  }

  const navegador = await chromium.launch({ executablePath: chromePath() })
  const pagina = await navegador.newPage()

  try {
    for (const i of pendientes) {
      const url = urls[i]
      const { buf, tipo } = await bytesDe(url)

      const m = await pagina.evaluate(
        async ({ b64, tipo, lienzo }) => {
          const bin = atob(b64)
          const bytes = new Uint8Array(bin.length)
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
          const bitmap = await createImageBitmap(new Blob([bytes], { type: tipo }))

          // Recorte "cover" idéntico al del render: la foto llena el lienzo y
          // lo que sobra se recorta por el centro.
          const escala = Math.max(lienzo.ancho / bitmap.width, lienzo.alto / bitmap.height)
          const w = Math.round(bitmap.width * escala)
          const h = Math.round(bitmap.height * escala)
          const lienzoC = new OffscreenCanvas(lienzo.ancho, lienzo.alto)
          const ctx = lienzoC.getContext("2d", { willReadFrequently: true })
          ctx.drawImage(bitmap, (lienzo.ancho - w) / 2, (lienzo.alto - h) / 2, w, h)

          const { data } = ctx.getImageData(0, 0, lienzo.ancho, lienzo.alto)
          const W = lienzo.ancho
          const H = lienzo.alto
          const luma = new Float64Array(W * H)
          for (let i = 0, p = 0; i < data.length; i += 4, p++) {
            luma[p] = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]
          }

          let suma = 0
          for (let i = 0; i < luma.length; i++) suma += luma[i]
          const media = suma / luma.length
          let varGlobal = 0
          for (let i = 0; i < luma.length; i++) varGlobal += (luma[i] - media) ** 2
          varGlobal /= luma.length

          // Laplaciano de 4 vecinos. Responde al detalle fino, que es
          // exactamente lo que desaparece al ampliar una foto chica.
          let sumaL = 0
          let sumaL2 = 0
          let n = 0
          for (let y = 1; y < H - 1; y++) {
            for (let x = 1; x < W - 1; x++) {
              const p = y * W + x
              const l = luma[p - 1] + luma[p + 1] + luma[p - W] + luma[p + W] - 4 * luma[p]
              sumaL += l
              sumaL2 += l * l
              n++
            }
          }
          const mediaL = sumaL / n
          const nitidez = sumaL2 / n - mediaL * mediaL

          return { ancho: bitmap.width, alto: bitmap.height, escala, nitidez, varGlobal }
        },
        { b64: buf.toString("base64"), tipo, lienzo }
      )

      const crudo = { url, ...m, bytes: buf.length }
      cache[clave(url)] = crudo
      salida[i] = juzgar(crudo)
      process.stdout.write(salida[i].ok ? "." : "x")
    }
  } finally {
    await navegador.close()
    guardarCache()
  }
  process.stdout.write("\n")
  return salida
}

/** Se queda solo con las que pasan, conservando el orden. */
export async function filtrar(urls, lienzo = LIENZO) {
  const m = await medir(urls, lienzo)
  return { buenas: m.filter((x) => x.ok).map((x) => x.url), medidas: m }
}
