// Plantilla 1: el clip a pantalla completa, fecha y dirección arriba,
// título y texto abajo con una entrada animada.
import React from 'react';
import { AbsoluteFill, OffthreadVideo, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { COLORES, DatosVideo, fechaBonita } from './datos';

export const Plantilla1: React.FC<DatosVideo> = ({ clip, fecha, direccion, titulo, texto }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const entrada = spring({ frame, fps, config: { damping: 200 } });
  const abajo = spring({ frame: frame - 10, fps, config: { damping: 200 } });

  return (
    <AbsoluteFill style={{ backgroundColor: COLORES.oscuro, fontFamily: 'Liberation Sans, Arial, sans-serif' }}>
      <OffthreadVideo src={staticFile(clip)} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
      <AbsoluteFill style={{ background: 'linear-gradient(180deg, rgba(0,0,0,.55) 0%, rgba(0,0,0,0) 30%, rgba(0,0,0,0) 55%, rgba(0,0,0,.8) 100%)' }} />

      <div style={{
        position: 'absolute', top: 120, left: 60, right: 60,
        transform: `translateY(${interpolate(entrada, [0, 1], [-60, 0])}px)`, opacity: entrada,
      }}>
        <div style={{ display: 'inline-block', background: COLORES.principal, color: COLORES.claro, fontSize: 44, fontWeight: 700, padding: '14px 28px', borderRadius: 12 }}>
          {fechaBonita(fecha)}
        </div>
        <div style={{ color: COLORES.claro, fontSize: 46, fontWeight: 600, marginTop: 24, lineHeight: 1.25, textShadow: '0 2px 12px rgba(0,0,0,.6)' }}>
          📍 {direccion}
        </div>
      </div>

      <div style={{
        position: 'absolute', bottom: 200, left: 60, right: 60,
        transform: `translateY(${interpolate(abajo, [0, 1], [80, 0])}px)`, opacity: abajo,
      }}>
        <div style={{ color: COLORES.claro, fontSize: 88, fontWeight: 800, lineHeight: 1.05 }}>{titulo}</div>
        <div style={{ color: COLORES.claro, fontSize: 48, marginTop: 24, lineHeight: 1.3 }}>{texto}</div>
      </div>
    </AbsoluteFill>
  );
};
