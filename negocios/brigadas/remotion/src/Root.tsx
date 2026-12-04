import React from 'react';
import { Composition } from 'remotion';
import { ALTO, ANCHO, FPS, DatosVideo, duracionDelClip, ejemplo } from './datos';
import { Plantilla1 } from './Plantilla1';
import { Plantilla2 } from './Plantilla2';

export const Root: React.FC = () => (
  <>
    <Composition<any, DatosVideo> id="Plantilla1" component={Plantilla1} width={ANCHO} height={ALTO} fps={FPS}
      durationInFrames={FPS * 10} defaultProps={ejemplo} calculateMetadata={duracionDelClip} />
    <Composition<any, DatosVideo> id="Plantilla2" component={Plantilla2} width={ANCHO} height={ALTO} fps={FPS}
      durationInFrames={FPS * 10} defaultProps={ejemplo} calculateMetadata={duracionDelClip} />
  </>
);
