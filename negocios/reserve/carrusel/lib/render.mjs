/**
 * Render de slides: spec JSON -> PNG de 1080x1350.
 *
 * Usa el Chrome ya instalado en la máquina (playwright-core, sin descargar
 * navegador). El HTML se escribe junto a fuentes/ para que las @font-face
 * relativas resuelvan; sin eso el render sale con la fuente de sistema y se ve
 * mal sin avisar.
 *
 * Sale en JPEG, no PNG: la Content Publishing API de Instagram acepta
 * ÚNICAMENTE JPEG. Un PNG hace fallar la publicación entera con
 * "Error al crear el contenido multimedia", sin decir por qué. Comprobado en
 * producción el 2026-09-02 — TikTok sí aceptó los mismos PNG, Instagram no.
 *
 * Tipos de slide: portada | foto | placa | item.
 * Cualquiera admite `leyenda`, el pie que cierra el carrusel.
 */
import { chromium } from "playwright-core"
import { writeFileSync, mkdirSync, rmSync, existsSync } from "node:fs"
import { fileURLToPath, pathToFileURL } from "node:url"
import path from "node:path"

const RAIZ = fileURLToPath(new URL("../", import.meta.url))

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
  throw new Error("No encontré Chrome. Instálalo o define la ruta en lib/render.mjs")
}

const esc = (s) =>
  String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")

const clase = (n) => (n >= 3 ? "tres" : n === 2 ? "dos" : "una")

/**
 * Una foto del spec es una URL suelta o `{ url, y }`, donde `y` es el punto de
 * la foto que queda centrado en el marco: 0 el borde de arriba, 50 el centro
 * (lo de siempre), 100 el de abajo.
 *
 * Hace falta porque `object-fit: cover` recorta por el centro y eso no siempre
 * es donde está el tema. Una foto vertical de un edificio con jardín delante
 * entra a una franja de 1080x675 conservando solo la mitad del alto: centrada
 * se queda con el jardín y decapita el edificio. Sin esto, la única salida era
 * descartar la foto.
 */
const url = (f) => (typeof f === "string" ? f : f.url)

function fotos(lista = []) {
  if (!lista.length) return ""
  const img = (f) => {
    const y = typeof f === "string" ? null : f.y
    const estilo = y == null ? "" : ` style="object-position:50% ${Number(y)}%"`
    return `<img src="${esc(url(f))}"${estilo}>`
  }
  return `<div class="fotos ${clase(lista.length)}">${lista.map(img).join("")}</div>`
}

const pie = (s) => (s.leyenda ? `<div class="leyenda">${esc(s.leyenda)}</div>` : "")

function bloque(s, modo) {
  return `<div class="centro ${modo}">
    <div class="linea-1">${esc(s.titulo)}</div>
    ${s.subtitulo ? `<div class="linea-2">${esc(s.subtitulo)}</div>` : ""}
  </div>`
}

export function slideHTML(s) {
  switch (s.tipo) {
    case "portada":
      return `<div class="slide">${fotos(s.fotos)}${bloque(s, "portada")}${pie(s)}</div>`
    case "foto":
      return `<div class="slide">${fotos(s.fotos)}${pie(s)}</div>`
    case "placa":
      return `<div class="slide">${fotos(s.fotos)}${bloque(s, "placa")}${pie(s)}</div>`
    case "item":
      return `<div class="slide">${fotos(s.fotos)}${bloque(s, "item")}${pie(s)}</div>`
    default:
      throw new Error(`Tipo de slide desconocido: "${s.tipo}"`)
  }
}

export const FORMATOS = {
  "4:5": { ancho: 1080, alto: 1350, attr: "" },
  "9:16": { ancho: 1080, alto: 1920, attr: ' data-formato="vertical"' },
  historia: { ancho: 1080, alto: 1920, attr: ' data-formato="historia"' },
}

function documento(slide, fmt) {
  return `<!doctype html><html lang="es"><head><meta charset="utf-8">
<link rel="stylesheet" href="./fuentes/fuentes.css">
<link rel="stylesheet" href="./plantillas/carrusel.css">
</head><body${fmt.attr}>${slideHTML(slide)}</body></html>`
}

/**
 * Renderiza un spec completo a PNGs numerados.
 * @returns {Promise<string[]>} rutas de los archivos generados
 */
export async function render(spec, destino, formato = "4:5") {
  const fmt = FORMATOS[formato]
  if (!fmt) throw new Error(`Formato desconocido: ${formato}. Hay: ${Object.keys(FORMATOS).join(", ")}`)
  mkdirSync(destino, { recursive: true })
  // Un archivo por corrida: el bot y la publicación pueden renderizar a la vez.
  const tmp = path.join(RAIZ, `._render-${process.pid}-${Date.now()}.html`)

  const navegador = await chromium.launch({ executablePath: chromePath() })
  const pagina = await navegador.newPage({ viewport: { width: fmt.ancho, height: fmt.alto }, deviceScaleFactor: 1 })

  const salidas = []
  try {
    for (const [i, slide] of spec.slides.entries()) {
      writeFileSync(tmp, documento(slide, fmt), "utf8")
      await pagina.goto(pathToFileURL(tmp).href, { waitUntil: "networkidle" })
      // Sin esto un render puede salir con la fuente de respaldo, en silencio.
      await pagina.evaluate(() => document.fonts.ready)

      const faltantes = await pagina.evaluate(() =>
        [...document.images].filter((im) => !im.complete || im.naturalWidth === 0).map((im) => im.src)
      )
      if (faltantes.length) throw new Error(`No cargaron imágenes en el slide ${i + 1}:\n  ${faltantes.join("\n  ")}`)

      // Cargar no es lo mismo que verse. Un fallo de maquetación puede empujar
      // una foto fuera del lienzo y el render sale bien a los ojos del script:
      // pasó el 2026-09-04 con dos fotos verticales apiladas, donde la segunda
      // quedaba en y=1350 de un slide de 1350 y desaparecía sin avisar.
      const fuera = await pagina.evaluate((alto) =>
        [...document.images]
          .map((im) => ({ src: im.src, r: im.getBoundingClientRect() }))
          .filter(({ r }) => r.top >= alto || r.bottom <= 0 || r.height < 1)
          .map(({ src, r }) => `${src.slice(-30)} (top ${Math.round(r.top)}, alto ${Math.round(r.height)})`)
      , fmt.alto)
      if (fuera.length) {
        throw new Error(
          `Slide ${i + 1}: ${fuera.length} foto(s) quedaron fuera del lienzo de ${fmt.alto}px y no se verían:\n  ${fuera.join("\n  ")}`
        )
      }

      const archivo = path.join(destino, `${String(i + 1).padStart(2, "0")}.jpg`)
      await pagina.screenshot({ path: archivo, type: "jpeg", quality: 92 })
      salidas.push(archivo)
      process.stdout.write(".")
    }
  } finally {
    await navegador.close()
    rmSync(tmp, { force: true })
  }

  console.log(` ${salidas.length} slides ${fmt.ancho}x${fmt.alto}`)
  return salidas
}
