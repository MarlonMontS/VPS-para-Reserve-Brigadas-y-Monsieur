# Reserve

Esta carpeta es solo de **Reserve** (reserve.mx). No leas ni modifiques nada
fuera de `/opt/negocios/reserve`. Brigadas y Monsieur son otros negocios y no
existen para esta carpeta.

## Qué es Reserve
<!-- TODO Marlon: 3-4 líneas. Qué es reserve.mx, para quién, en qué ciudades. -->
Plataforma de reservas de venues en México (reserve.mx).

## Tono en redes
La referencia principal son los posts reales de Instagram y TikTok de Reserve:
la fábrica te los pasa cada semana (scripts/estilo-redes.mjs). Imita su estilo
exacto en cada red. Si chocan con las reglas de tono de abajo, ganan los posts
reales. Estas reglas aplican cuando no hay ejemplos:
- Español de México, cercano, sin sonar a anuncio.
- Frases cortas. Un emoji como máximo por párrafo.
- Siempre termina con una llamada a reservar en reserve.mx.
- Hashtags: 5 a 8, mezclando ciudad, tipo de venue y #reservemx.

## Reglas
- Nunca menciones precios, costos, tarifas ni montos en redes, aunque estén en
  los datos. Invita a cotizar en reserve.mx.
- Nunca inventes promociones ni horarios de un venue. Si no están en los datos,
  no los menciones.
- No menciones a la competencia.
- No uses el nombre de un venue que no esté en la lista que te pasan.

## Cómo está armado
- `scripts/venues-framer.mjs`: copia los venues publicados de Framer (colección
  "Listing Detail") a la tabla `venues` de Supabase, con sus fotos.
- `scripts/fabrica-semanal.mjs`: sincroniza Framer y genera los 21 posts de la
  semana como borrador. Cada post es de un venue real y lleva sus fotos.
- `scripts/estilo-redes.mjs`: lee los últimos posts reales de Instagram (Meta) y
  TikTok (Publer) para copiar su estilo.
- `scripts/publicar.mjs`: publica los aprobados cuya hora ya llegó y avisa por
  Telegram.
- `scripts/diseno.mjs`: los carruseles salen con el diseño de Reserve (portada
  "Wedding Venue" + ciudad, cierre con nombre, capacidad y "Más información en
  reserve.mx"). Usa el render y las plantillas de `carrusel/`. Solo entran
  fotos que pasan `carrusel/lib/calidad.mjs`.
- `scripts/bot.mjs` + `scripts/revision.mjs`: el bot de Telegram (servicio
  `reserve-bot`). Manda cada borrador con botones: aprobar, descartar, pedir
  cambio (te piden reescribir un copy), ver fotos y ver diseño. Las fotos que Marlon quita
  quedan en la tabla `fotos_excluidas` y la fábrica ya no las usa.
- `scripts/reels.mjs`: cada sábado en la noche hace los 14 reels de la semana
  siguiente (11am y 5pm cada día) con CODE ART (`reels/code-art`, el repo de Marlon, con su METODO.md y
  preferencias.md). Cada reel son 3 filas `formato='reel'` (instagram, facebook,
  tiktok) con el mismo video en el bucket `reels`; en Telegram se aprueban las 3
  de una vez, o toda la semana con un botón.
- `scripts/scouting.mjs`: recibe lo que deja el scouting semanal (repo
  `reserve-scouting`, bucket privado `scouting`): sube venues nuevos a Framer
  como borrador y los manda a Telegram para publicarlos; los cambios a venues
  existentes solo se aplican con el botón de Marlon.
- `scripts/avisar.mjs`: avisos de n8n a Telegram.
- Datos en Supabase, tabla `reserve_posts`. Llaves en `.env` (nunca lo leas ni
  lo copies a otro lado).
- n8n dispara estos scripts por SSH con el usuario `reserve`.
