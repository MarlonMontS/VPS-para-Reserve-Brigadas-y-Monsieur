# Servidor de automatización: Reserve, Brigadas y Monsieur

Todo lo que corre en el VPS de Hostinger (KVM 4, n8n + Claude Code + Remotion)
para los tres negocios, separados en tres capas: carpeta en n8n, carpeta en el
servidor y credenciales propias.

**Empieza aquí → [docs/GUIA.md](docs/GUIA.md)** (paso a paso, en orden).

## Qué hay en este repo

```
setup/                     Scripts del servidor (se corren con sudo)
  instalar.sh              Paso 2 + 4: usuario marlon, SSH con llave, firewall,
                           fail2ban, actualizaciones, Node, Claude Code,
                           un usuario de Linux por negocio y /opt/negocios
  desplegar.sh             Copia negocios/ a /opt/negocios sin tocar .env ni videos
  llaves-n8n.sh            Una llave SSH por negocio para que n8n entre al servidor
  actualizar-n8n.sh        Actualización mensual de n8n (después del snapshot)

negocios/                  Lo que termina en /opt/negocios/<negocio>
  reserve/                 CLAUDE.md, .env.example, scripts/
    scripts/venues-framer.mjs     venues y fotos de Framer → tabla venues
    scripts/estilo-redes.mjs      últimos posts reales de IG y TikTok (estilo a copiar)
    scripts/fabrica-semanal.mjs   21 posts de la semana (venues reales + fotos) → borrador
    scripts/publicar.mjs          publica los aprobados (IG, FB, TikTok vía Publer)
    scripts/diseno.mjs            carruseles con el diseño de Reserve (portada y cierre)
    scripts/bot.mjs               bot de Telegram para revisar y aprobar borradores
    scripts/reels.mjs             14 reels de la semana con CODE ART (repo code-art) → borrador
    scripts/scouting.mjs          venues del scouting semanal (repo reserve-scouting) → Framer como borrador
    carrusel/                     generador de carruseles (plantillas, fuentes, render, calidad)
  brigadas/                CLAUDE.md, .env.example, reglas.json, remotion/, clips/, listos/
    remotion/              Plantilla1 y Plantilla2 (1080×1920), render.mjs
    scripts/videos-dia.sh         Drive → render → Drive
    scripts/insights.mjs          Meta → Supabase cada hora
    scripts/alertas.mjs           reglas → sugerencias a Telegram (no toca dinero)
    scripts/accion.mjs            ejecuta una sugerencia que aprobaste, con tope
  monsieur/                CLAUDE.md, .env.example (pendiente: qué automatizar con Marco)

supabase/
  reserve.sql              tablas reserve_posts, venues, fotos_excluidas y bucket carruseles
  brigadas.sql             tablas bri_meta_insights, bri_sugerencias y vista bri_campanas_dia

n8n/workflows/             Flujos listos para importar (RES · / BRI · / MON ·)
```

## Cómo se separan los negocios

| Capa | Reserve | Brigadas | Monsieur |
|---|---|---|---|
| Carpeta en n8n | Reserve | Brigadas | Monsieur |
| Prefijo de flujos y credenciales | `RES ·` | `BRI ·` | `MON ·` |
| Carpeta en el servidor | `/opt/negocios/reserve` | `/opt/negocios/brigadas` | `/opt/negocios/monsieur` |
| Usuario de Linux | `reserve` | `brigadas` | `monsieur` |
| Credencial SSH de n8n | `RES · SSH` | `BRI · SSH` | `MON · SSH` |

Además de lo que pedía el plan, cada negocio corre con **su propio usuario de
Linux**: n8n entra por SSH como `reserve`, `brigadas` o `monsieur`, y ese
usuario no puede leer las carpetas ni el `.env` de los otros. Tú (`marlon`)
estás en los tres grupos y ves todo.

## Reglas de oro

- Un negocio, una carpeta, un prefijo y sus propias credenciales.
- Crear y publicar van en flujos separados.
- Nada que mueva dinero sin tu aprobación, y siempre con tope (`reglas.json`).
- Snapshot antes de cada cambio grande.
- Primero a mano, luego automatizado: cada script se puede correr solo y
  casi todos tienen `--prueba`.
