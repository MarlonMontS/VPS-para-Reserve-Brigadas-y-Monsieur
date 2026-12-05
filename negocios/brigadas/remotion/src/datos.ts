import { CalculateMetadataFunction, staticFile } from 'remotion';
import { parseMedia } from '@remotion/media-parser';

// Lo que cambia cada día. Llega desde render.mjs (hoja de textos), nunca a mano.
export type DatosVideo = {
  clip: string;        // archivo dentro de public/, ej. "clips/2026-12-05_plantilla1.mp4"
  fecha: string;       // "2026-12-05"
  direccion: string;   // "Av. Insurgentes 123, CDMX"
  titulo: string;      // texto grande
  texto: string;       // texto secundario
};

export const FPS = 30;
export const ANCHO = 1080;
export const ALTO = 1920;

// Colores de la marca. TODO: cambia por los de Prevención en Movimiento.
export const COLORES = {
  principal: '#E30613',
  oscuro: '#111111',
  claro: '#FFFFFF',
};

export const ejemplo: DatosVideo = {
  clip: 'clips/ejemplo.mp4',
  fecha: '2026-12-05',
  direccion: 'Av. Insurgentes Sur 123, CDMX',
  titulo: 'Brigada de prevención',
  texto: 'Te esperamos de 9 a 14 h. Sin costo.',
};

// El video dura lo mismo que el clip del día.
export const duracionDelClip: CalculateMetadataFunction<DatosVideo> = async ({ props }) => {
  const { slowDurationInSeconds } = await parseMedia({
    src: staticFile(props.clip),
    fields: { slowDurationInSeconds: true },
    acknowledgeRemotionLicense: true,
  });
  return { durationInFrames: Math.max(1, Math.floor(slowDurationInSeconds * FPS)) };
};

export function fechaBonita(iso: string): string {
  const d = new Date(`${iso}T12:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  const t = d.toLocaleDateString('es-MX', { weekday: 'long', day: 'numeric', month: 'long' });
  return t.charAt(0).toUpperCase() + t.slice(1); // "Sábado, 5 de diciembre"
}
