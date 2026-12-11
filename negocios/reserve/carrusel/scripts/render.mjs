/**
 * Renderiza un spec de carrusel a PNGs.
 *   node scripts/render.mjs cola/carrusel/<archivo>.json [--destino <dir>] [--formato 9:16]
 *
 * 4:5 (1080x1350) es el formato de Instagram y el default.
 * 9:16 (1080x1920) es el de TikTok: mismo diseño y mismas fotos, pero el texto
 * sube para no quedar debajo de la interfaz de TikTok. Las dos versiones se
 * renderizan a carpetas distintas para que no se pisen.
 */
import { readFileSync } from "node:fs"
import path from "node:path"
import { render } from "../lib/render.mjs"
import { registrar } from "../lib/ledger.mjs"

const args = process.argv.slice(2)
const archivo = args.find((a) => !a.startsWith("--"))
if (!archivo) { console.error("Falta el archivo de spec."); process.exit(1) }

const spec = JSON.parse(readFileSync(archivo, "utf8"))
const f = args.indexOf("--formato")
const formato = f >= 0 ? args[f + 1] : "4:5"
const sufijo = formato === "4:5" ? "" : "-" + formato.replace(":", "x")

const i = args.indexOf("--destino")
const destino = i >= 0 ? args[i + 1] : path.join(path.dirname(archivo), path.basename(archivo, ".json") + sufijo)

console.log(`Renderizando ${spec.slides.length} slides de la plantilla ${spec.plantilla} en ${formato}...`)
const salidas = await render(spec, destino, formato)

// El formato sale del render, NO se escribe "carrusel" a secas: hasta el
// 2026-09-04 toda historia renderizada quedaba anotada en el ledger como
// carrusel, así que un venue que solo había salido en historias parecía haber
// tenido ya un carrusel. Eso ensucia la rotación y cualquier consulta de "qué
// ha salido ya de este venue".
const formatoLedger = formato === "historia" ? "historia" : "carrusel"

registrar({
  formato: formatoLedger,
  canal: "instagram",
  estado: "borrador",
  fuente: spec.referencia.startsWith("top:") ? "tema" : "venue",
  referencia: spec.referencia,
  url: spec.destino_url,
  assets: salidas,
  nota: `plantilla ${spec.plantilla}, ${salidas.length} slides, ${formato}`,
})

console.log(`\n${destino}`)
console.log("Revisa las imágenes antes de programar nada.")
