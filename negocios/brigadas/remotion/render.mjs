// Renderiza los videos de un día con las plantillas de Remotion.
//
//   node render.mjs 2026-12-05
//   node render.mjs 2026-12-05 --si-completo   # si falta algún clip, no hace nada
//
// Textos: datos/2026-12-05.json si existe; si no, la hoja publicada como CSV
// en BRI_TEXTOS_CSV_URL (columnas: fecha,plantilla,clip,direccion,titulo,texto).
// Cada fila es un video. Clips: ../clips/<clip> (por defecto <fecha>_plantilla<N>.mp4).
// Salida: ../listos/<fecha>/NN_plantillaN.mp4
import { bundle } from '@remotion/bundler';
import { renderMedia, selectComposition } from '@remotion/renderer';
import { existsSync, mkdirSync, readFileSync, rmSync, linkSync, copyFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cargarEnv } from '../scripts/lib.mjs';

cargarEnv();
const AQUI = dirname(fileURLToPath(import.meta.url));
const CLIPS = join(AQUI, '..', 'clips');
const LISTOS = join(AQUI, '..', 'listos');
const PUBLICO = join(AQUI, 'public', 'clips');

const fecha = process.argv[2];
const SI_COMPLETO = process.argv.includes('--si-completo');
if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha ?? '')) {
  console.error('Uso: node render.mjs AAAA-MM-DD');
  process.exit(1);
}

// CSV sencillo con comillas dobles ("a, b" y "" dentro de comillas).
export function leerCsv(texto) {
  const filas = [];
  let fila = [], campo = '', comillas = false;
  for (let i = 0; i < texto.length; i++) {
    const c = texto[i];
    if (comillas) {
      if (c === '"' && texto[i + 1] === '"') { campo += '"'; i++; }
      else if (c === '"') comillas = false;
      else campo += c;
    } else if (c === '"') comillas = true;
    else if (c === ',') { fila.push(campo); campo = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && texto[i + 1] === '\n') i++;
      fila.push(campo); filas.push(fila); fila = []; campo = '';
    } else campo += c;
  }
  if (campo || fila.length) { fila.push(campo); filas.push(fila); }
  const [cab, ...resto] = filas.filter((f) => f.some((x) => x.trim()));
  const llaves = cab.map((h) => h.trim().toLowerCase());
  return resto.map((f) => Object.fromEntries(llaves.map((k, i) => [k, (f[i] ?? '').trim()])));
}

async function textosDelDia() {
  const local = join(AQUI, 'datos', `${fecha}.json`);
  if (existsSync(local)) return JSON.parse(readFileSync(local, 'utf8'));
  const url = process.env.BRI_TEXTOS_CSV_URL;
  if (!url) throw new Error(`No hay datos/${fecha}.json ni BRI_TEXTOS_CSV_URL en el .env`);
  const r = await fetch(url);
  if (!r.ok) throw new Error(`No pude bajar la hoja de textos: ${r.status}`);
  return leerCsv(await r.text()).filter((f) => f.fecha === fecha);
}

const filas = await textosDelDia();
if (!filas.length) throw new Error(`La hoja no tiene filas para ${fecha}`);

mkdirSync(PUBLICO, { recursive: true });
const salida = join(LISTOS, fecha);
mkdirSync(salida, { recursive: true });

const clipDe = (f) => f.clip || `${fecha}_plantilla${String(f.plantilla || '1').replace(/\D/g, '') || '1'}.mp4`;
const faltan = [...new Set(filas.map(clipDe))].filter((c) => !existsSync(join(CLIPS, c)));
if (faltan.length && SI_COMPLETO) {
  process.stdout.write(JSON.stringify({ ok: true, fecha, completo: false, faltan }) + '\n');
  process.exit(0);
}
if (faltan.length) throw new Error(`Faltan clips en clips/: ${faltan.join(', ')}`);

console.error(`Preparando ${filas.length} videos para ${fecha}…`);

// 1) Los clips del día van a public/ ANTES de empaquetar (el bundle copia public/).
const trabajos = filas.map((f, i) => {
  const plantilla = String(f.plantilla || '1').replace(/\D/g, '') || '1';
  const archivo = clipDe(f);
  if (!/^[\w.-]+$/.test(archivo)) throw new Error(`Nombre de clip no válido: ${archivo}`);
  const origen = join(CLIPS, archivo);
  const destino = join(PUBLICO, archivo);
  if (!existsSync(destino)) {
    try { linkSync(origen, destino); } catch { copyFileSync(origen, destino); }
  }
  return {
    id: `Plantilla${plantilla}`,
    out: join(salida, `${String(i + 1).padStart(2, '0')}_plantilla${plantilla}.mp4`),
    inputProps: { clip: `clips/${archivo}`, fecha, direccion: f.direccion ?? '', titulo: f.titulo ?? '', texto: f.texto ?? '' },
  };
});

// 2) Empaquetar una vez y renderizar cada video.
const hechos = [];
try {
  const serveUrl = await bundle({ entryPoint: join(AQUI, 'src', 'index.ts') });
  for (const [i, t] of trabajos.entries()) {
    const composition = await selectComposition({ serveUrl, id: t.id, inputProps: t.inputProps });
    console.error(`  [${i + 1}/${trabajos.length}] ${t.out}`);
    await renderMedia({ composition, serveUrl, codec: 'h264', outputLocation: t.out, inputProps: t.inputProps });
    hechos.push(t.out);
  }
} finally {
  rmSync(PUBLICO, { recursive: true, force: true });
}

process.stdout.write(JSON.stringify({ ok: true, fecha, completo: true, videos: hechos }) + '\n');
