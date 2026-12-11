/**
 * Detección de marcas de agua de terceros en las fotos del CMS.
 *
 * Por qué existe: el 2026-09-04, al ampliar el slide de Hacienda Benazuza, se
 * vio que sus fotos traen la marca "bodas.com.mx" impresa en el centro. Es un
 * agregador que compite con Reserve. Publicar eso en el feed de Reserve es
 * regalarle presencia a un competidor, y el filtro de calidad no lo detecta:
 * mide nitidez y tamaño, no contenido.
 *
 * Cómo se detecta: la marca es un texto claro semitransparente SIEMPRE en el
 * mismo sitio relativo (centrado) y con la misma forma. Eso la hace ideal para
 * correlación con plantilla:
 *
 *   1. De una foto que sí la tiene se extrae la banda central y se le quita el
 *      fondo con un paso alto (restar su propia versión desenfocada). Queda
 *      casi solo el texto.
 *   2. De cada foto candidata se extrae la MISMA banda relativa, se lleva al
 *      tamaño de la plantilla y se le aplica el mismo paso alto.
 *   3. Correlación cruzada normalizada entre las dos. La normalización es lo
 *      que hace que funcione sobre fondos claros u oscuros por igual: mide
 *      parecido de forma, no de brillo.
 *
 * Se barren varias escalas porque no está garantizado que la marca se aplique
 * en proporción al tamaño de la foto; si se aplicó en píxeles fijos, la escala
 * relativa cambia entre una foto de 1080 y una de 3000 de ancho.
 */
import { chromium } from "playwright-core"
import { existsSync } from "node:fs"
import path from "node:path"

const CHROMES = [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  path.join(process.env.LOCALAPPDATA ?? "", "Google/Chrome/Application/chrome.exe"),
]
const chromePath = () => CHROMES.find((c) => c && existsSync(c))

// La banda donde vive la marca, en fracción del alto y ancho de la foto.
// Medida sobre las fotos 5, 6 y 9 de Benazuza: el logotipo más el texto ocupan
// cerca del 12% del ancho, centrados. Se toma algo más ancho para tolerar
// desalineaciones, pero ceñido: cuanto más fondo entra, más ruido contra el
// que competir.
export const BANDA = { ancho: 0.3, alto: 0.07 }
// Tamaño al que se normaliza todo antes de comparar.
const T = { w: 300, h: 70 }
// Escalas de la banda que se prueban, por si la marca no es proporcional.
// Tres escalas bastan: la marca resultó proporcional al tamaño de la foto, y
// cada escala extra multiplica el tiempo de un barrido de 1,700 fotos.
const ESCALAS = [0.9, 1.0, 1.15]

/** Código que corre dentro de la página. Devuelve la banda ya en paso alto. */
const EXTRAER = `
(async (b64, tipo, banda, T, escala) => {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  const bmp = await createImageBitmap(new Blob([bytes], { type: tipo }))

  const bw = Math.min(bmp.width, Math.round(bmp.width * banda.ancho * escala))
  const bh = Math.min(bmp.height, Math.round(bmp.height * banda.alto * escala))
  const sx = Math.round((bmp.width - bw) / 2)
  const sy = Math.round((bmp.height - bh) / 2)

  const c = new OffscreenCanvas(T.w, T.h)
  const ctx = c.getContext('2d', { willReadFrequently: true })
  ctx.drawImage(bmp, sx, sy, bw, bh, 0, 0, T.w, T.h)
  const { data } = ctx.getImageData(0, 0, T.w, T.h)

  const luma = new Float64Array(T.w * T.h)
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    luma[p] = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]
  }

  // Paso alto: quitar la media local. Un desenfoque de caja separable de radio
  // 6 borra el motivo del fondo y deja los trazos finos del texto.
  const r = 6
  const tmp = new Float64Array(T.w * T.h)
  const alto = new Float64Array(T.w * T.h)
  for (let y = 0; y < T.h; y++) {
    for (let x = 0; x < T.w; x++) {
      let s = 0, n = 0
      for (let k = -r; k <= r; k++) { const xx = x + k; if (xx >= 0 && xx < T.w) { s += luma[y * T.w + xx]; n++ } }
      tmp[y * T.w + x] = s / n
    }
  }
  for (let y = 0; y < T.h; y++) {
    for (let x = 0; x < T.w; x++) {
      let s = 0, n = 0
      for (let k = -r; k <= r; k++) { const yy = y + k; if (yy >= 0 && yy < T.h) { s += tmp[yy * T.w + x]; n++ } }
      alto[y * T.w + x] = luma[y * T.w + x] - s / n
    }
  }

  // Centrar y normalizar a norma 1: así la correlación mide forma, no brillo.
  let m = 0
  for (let i = 0; i < alto.length; i++) m += alto[i]
  m /= alto.length
  let nn = 0
  for (let i = 0; i < alto.length; i++) { alto[i] -= m; nn += alto[i] * alto[i] }
  nn = Math.sqrt(nn)
  if (nn > 0) for (let i = 0; i < alto.length; i++) alto[i] /= nn
  return Array.from(alto)
})
`

async function banda(pagina, buf, tipo, escala) {
  return pagina.evaluate(
    ({ b64, tipo, banda, T, escala, src }) => eval(src)(b64, tipo, banda, T, escala),
    { b64: buf.toString("base64"), tipo, banda: BANDA, T, escala, src: EXTRAER }
  )
}

/**
 * Detección SIN plantilla, por parecido entre fotos del mismo venue.
 *
 * La idea: una marca de agua es la misma forma, en el mismo sitio, en todas las
 * fotos que la llevan. Dos fotos marcadas del mismo venue comparten por tanto
 * una señal idéntica en su banda central; dos fotos limpias no comparten nada,
 * porque sus fondos no tienen ninguna razón para parecerse.
 *
 * Así que no hace falta saber cómo es la marca, ni tener un ejemplo, ni acertar
 * con un umbral de plantilla: basta correlacionar cada foto con las demás del
 * venue y ver cuáles se parecen entre sí más de lo que el azar explica. Detecta
 * cualquier marca, no solo la de bodas.com.mx.
 *
 * Su límite: una foto marcada SUELTA en un venue donde ninguna otra lo esté
 * pasa desapercibida. En la práctica las marcas vienen por lotes de importación
 * y aparecen en grupo, que es justo lo que este método aprovecha.
 *
 * @returns {Promise<Array<{n:number,url:string,maxCorr:number,pareja:number}>>}
 */
export async function porParecido(urls) {
  const navegador = await chromium.launch({ executablePath: chromePath() })
  const pagina = await navegador.newPage()
  const vs = []
  try {
    for (const u of urls) {
      const res = await fetch(u)
      if (!res.ok) throw new Error(`HTTP ${res.status} en ${u}`)
      const buf = Buffer.from(await res.arrayBuffer())
      vs.push(await banda(pagina, buf, res.headers.get("content-type") ?? "image/jpeg", 1.0))
      process.stdout.write(".")
    }
  } finally {
    await navegador.close()
  }

  return vs.map((v, i) => {
    let mejor = 0
    let pareja = -1
    for (let j = 0; j < vs.length; j++) {
      if (i === j) continue
      let s = 0
      for (let k = 0; k < v.length; k++) s += v[k] * vs[j][k]
      if (s > mejor) { mejor = s; pareja = j }
    }
    return { n: i + 1, url: urls[i], maxCorr: mejor, pareja: pareja + 1 }
  })
}

/** Abre Chrome y devuelve un detector listo para usar. */
export async function detector(urlsPlantilla) {
  const navegador = await chromium.launch({ executablePath: chromePath() })
  const pagina = await navegador.newPage()

  // La plantilla NO es el promedio de las fotos marcadas. Promediar deja pasar
  // el fondo de cada una: con dos o tres ejemplos los fondos no se cancelan,
  // solo se atenúan, y acaban dominando la señal — probado el 2026-09-04, una
  // foto marcada puntuaba igual que una limpia.
  //
  // Se usa el MÍNIMO punto a punto de la parte positiva. La marca aclara el
  // pixel y está en todas las fotos de la plantilla, así que sobrevive al
  // mínimo. Una hoja o un reflejo está en una sola, así que el mínimo lo
  // aniquila. Con tres ejemplos ya queda casi solo el texto.
  const acum = new Float64Array(T.w * T.h).fill(Infinity)
  for (const u of urlsPlantilla) {
    const res = await fetch(u)
    const buf = Buffer.from(await res.arrayBuffer())
    const v = await banda(pagina, buf, res.headers.get("content-type") ?? "image/jpeg", 1.0)
    for (let i = 0; i < acum.length; i++) acum[i] = Math.min(acum[i], Math.max(0, v[i]))
  }
  let m = 0
  for (let i = 0; i < acum.length; i++) m += acum[i]
  m /= acum.length
  let n = 0
  for (let i = 0; i < acum.length; i++) { acum[i] -= m; n += acum[i] * acum[i] }
  n = Math.sqrt(n)
  if (n > 0) for (let i = 0; i < acum.length; i++) acum[i] /= n

  return {
    /** @returns {Promise<number>} 0 = nada que ver, ~0.3+ = marca presente */
    async puntuar(url) {
      const res = await fetch(url)
      if (!res.ok) throw new Error(`HTTP ${res.status} en ${url}`)
      const buf = Buffer.from(await res.arrayBuffer())
      const tipo = res.headers.get("content-type") ?? "image/jpeg"
      let mejor = 0
      for (const e of ESCALAS) {
        const v = await banda(pagina, buf, tipo, e)
        let s = 0
        for (let i = 0; i < acum.length; i++) s += acum[i] * v[i]
        if (s > mejor) mejor = s
      }
      return mejor
    },
    cerrar: () => navegador.close(),
  }
}
