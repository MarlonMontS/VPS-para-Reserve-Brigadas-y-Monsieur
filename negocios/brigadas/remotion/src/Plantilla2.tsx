// Plantilla 2: el clip arriba y un panel de color abajo con los textos.
import React from 'react';
import { AbsoluteFill, OffthreadVideo, interpolate, spring, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { COLORES, DatosVideo, fechaBonita } from './datos';

export const Plantilla2: React.FC<DatosVideo> = ({ clip, fecha, direccion, titulo, texto }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const panel = spring({ frame, fps, config: { damping: 200 } });

  return (
    <AbsoluteFill style={{ backgroundColor: COLORES.principal, fontFamily: 'Liberation Sans, Arial, sans-serif' }}>
      <div style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 1200, overflow: 'hidden' }}>
        <OffthreadVideo src={staticFile(clip)} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
      </div>

      <div style={{
        position: 'absolute', top: 1140, left: 0, right: 0, bottom: 0,
        background: COLORES.principal, borderTopLeftRadius: 48, borderTopRightRadius: 48,
        padding: '70px 64px', transform: `translateY(${interpolate(panel, [0, 1], [400, 0])}px)`,
      }}>
        <div style={{ color: COLORES.claro, fontSize: 80, fontWeight: 800, lineHeight: 1.05 }}>{titulo}</div>
        <div style={{ color: COLORES.claro, fontSize: 44, marginTop: 22, lineHeight: 1.3 }}>{texto}</div>
        <div style={{ position: 'absolute', left: 64, right: 64, bottom: 80, color: COLORES.claro, fontSize: 40, fontWeight: 600, opacity: interpolate(frame, [15, 30], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }) }}>
          {fechaBonita(fecha)} · {direccion}
        </div>
      </div>
    </AbsoluteFill>
  );
};
