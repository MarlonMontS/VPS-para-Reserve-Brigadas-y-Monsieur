/**
 * Spec de reel -> composición HyperFrames (reel/index.html).
 *
 * Reemplaza lo que Marlon hacía a mano en CapCut: unir los clips del avatar,
 * intercalar b-roll, poner titulares, quemar subtítulos y montar la música.
 *
 * Tipos de escena, sacados del análisis fotograma a fotograma de su reel:
 *   avatar      avatar a cuadro completo
 *   avatar-pip  avatar con una foto insertada sobre el torso
 *   broll       1 a 3 fotos apiladas, sin texto
 *   titular     foto(s) + titular en cursiva sobre la costura
 *   lista       foto muy oscurecida + lista con guiones, alineada a la izquierda
 *
 * Reglas del framework (ver reel/CLAUDE.md):
 *   - todo elemento temporizado lleva data-start y duración, y class="clip"
 *   - los videos van muted; el audio vive en <audio> aparte
 *   - la timeline va pausada y registrada en window.__timelines
 *   - nada de Date.now(), Math.random() ni fetch: el render debe ser determinista
 */

const esc = (s) =>
  String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")

const clase = (n) => (n >= 3 ? "tres" : n === 2 ? "dos" : "una")

const fotos = (lista = []) =>
  lista.length
    ? `<div class="fotos ${clase(lista.length)}">${lista.map((f, i) => `<img src="${esc(f)}" data-kb="${i}">`).join("")}</div>`
    : ""

/**
 * El <video> NO puede ir dentro de un contenedor temporizado: el extractor de
 * fotogramas resuelve su tiempo por su propio data-start, ignorando el del
 * padre, y entonces muestra el fotograma equivocado. Así que en las escenas de
 * avatar el propio video es el clip, y la foto insertada va como hermana.
 */
const vid = (e, id) =>
  `<video id="${id}" class="clip avatar" src="${esc(e.clip)}" muted playsinline data-start="${e.inicio}" data-duration="${e.duracion}" data-track-index="1"></video>`

function escena(e, i) {
  const id = `e${i}`
  const marco = (dentro) =>
    `<div id="${id}" class="clip escena" data-start="${e.inicio}" data-duration="${e.duracion}" data-track-index="1">${dentro}</div>`

  switch (e.tipo) {
    case "avatar":
      return vid(e, id)

    case "avatar-pip":
      return (
        vid(e, id) +
        `
      <img id="${id}-pip" class="clip pip" src="${esc(e.foto)}" data-start="${e.inicio}" data-duration="${e.duracion}" data-track-index="1">`
      )

    case "broll":
      return marco(fotos(e.fotos))

    case "titular":
      return marco(
        fotos(e.fotos) +
          `<div class="centro">` +
          (e.linea1 ? `<div class="t1">${esc(e.linea1)}</div>` : "") +
          (e.linea2 ? `<div class="t2">${esc(e.linea2)}</div>` : "") +
          `</div>`
      )

    case "lista":
      return marco(
        fotos(e.fotos) +
          `<div class="velo-lista"></div>` +
          `<ul class="lista">${(e.items ?? []).map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`
      )

    default:
      throw new Error(`Tipo de escena desconocido: "${e.tipo}"`)
  }
}

const subtitulo = (s, i) =>
  `<div id="s${i}" class="clip subtitulo" data-start="${s.inicio}" data-duration="${s.duracion}" data-track-index="2">${esc(s.texto)}</div>`

export function componer(spec) {
  const dur = spec.duracion ?? Math.max(...spec.escenas.map((e) => e.inicio + e.duracion))

  const audio = [
    spec.voz ? `<audio id="voz" src="${esc(spec.voz)}" data-start="0" data-duration="${dur}"></audio>` : "",
    spec.musica
      ? `<audio id="musica" src="${esc(spec.musica)}" data-start="0" data-duration="${dur}" data-volume="${spec.musicaVolumen ?? 0.18}"></audio>`
      : "",
  ].join("\n      ")

  // Ken Burns: acercamiento lento y constante sobre cada foto. Es el recurso que
  // le da vida al b-roll sin inventar movimiento que no estaba en el original.
  const kenBurns = spec.escenas
    .map((e, i) => {
      if (!["broll", "titular", "lista"].includes(e.tipo)) return ""
      return `  tl.fromTo("#e${i} img", { scale: 1 }, { scale: 1.08, duration: ${e.duracion}, ease: "none" }, ${e.inicio});`
    })
    .filter(Boolean)
    .join("\n")

  const entradas = spec.escenas
    .map((e, i) => (e.tipo === "titular" ? `  tl.from("#e${i} .centro > *", { opacity: 0, y: 24, duration: 0.5, stagger: 0.12, ease: "power2.out" }, ${e.inicio + 0.15});` : ""))
    .filter(Boolean)
    .join("\n")

  return `<!doctype html>
<html lang="es" data-resolution="portrait">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=1080, height=1920" />
    <link rel="stylesheet" href="assets/fuentes/fuentes.css" />
    <link rel="stylesheet" href="reel.css" />
    <script src="https://cdn.jsdelivr.net/npm/gsap@3.14.2/dist/gsap.min.js"></script>
  </head>
  <body>
    <div id="root" data-composition-id="main" data-start="0" data-duration="${dur}" data-width="1080" data-height="1920">
      ${spec.escenas.map(escena).join("\n      ")}
      ${(spec.subtitulos ?? []).map(subtitulo).join("\n      ")}
      ${audio}
    </div>
    <script>
      window.__timelines = window.__timelines || {};
      const tl = gsap.timeline({ paused: true });
${kenBurns}
${entradas}
      window.__timelines["main"] = tl;
    </script>
  </body>
</html>
`
}
