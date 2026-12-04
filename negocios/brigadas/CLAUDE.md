# Brigadas (Prevención en Movimiento)

Esta carpeta es solo de **Brigadas / Prevención en Movimiento**. No leas ni
modifiques nada fuera de `/opt/negocios/brigadas`. Reserve y Monsieur son
otros negocios y no existen para esta carpeta.

## Qué es
<!-- TODO Marlon: qué hacen las brigadas, dónde, para quién. -->

## Tono de los videos
<!-- TODO Marlon: cómo se escriben los títulos y textos sobre el video. -->
- Español de México, claro y directo.
- Títulos de máximo 5 palabras; texto secundario de máximo 12.

## Reglas
- Nunca cambies presupuestos ni pauses anuncios por tu cuenta. Las acciones
  sobre Meta solo pasan por `scripts/accion.mjs`, cuando Marlon aprieta "Sí"
  en Telegram, y respetan el tope de `reglas.json`.
- Nunca leas ni copies el `.env`.

## Cómo está armado
- `remotion/`: proyecto de Remotion con `Plantilla1` y `Plantilla2`
  (1080×1920, 30 fps). Los textos entran como datos, nunca a mano.
  - Probar: `cd remotion && node render.mjs AAAA-MM-DD`
  - Ver/editar las plantillas en vivo: `cd remotion && npm run estudio`
- `clips/`: clips crudos del día (`AAAA-MM-DD_plantillaN.mp4`).
- `listos/AAAA-MM-DD/`: videos terminados.
- `scripts/videos-dia.sh`: Drive → render → Drive.
- `scripts/insights.mjs`: Meta → Supabase (`bri_meta_insights`), cada hora.
- `scripts/alertas.mjs` + `reglas.json`: sugerencias por Telegram.
- `scripts/accion.mjs`: ejecuta una sugerencia aprobada.
