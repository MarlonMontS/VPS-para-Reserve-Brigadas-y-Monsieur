# Guía paso a paso

Orden: pasos 1 a 4 una sola vez (un fin de semana), luego Reserve, después
Brigadas y al final Monsieur. Lo marcado con 🖐 se hace en un panel web; lo
demás son comandos que puedes pegar (o pedirle a Claude Code en el servidor
que los corra).

---

## Paso 1: contratar el VPS con n8n ya instalado 🖐

1. hostinger.com → VPS → **KVM 4** (4 núcleos, 16 GB). Si quieres empezar más
   barato, KVM 2 alcanza para n8n y Reserve; subes de plan con los videos.
2. Ubicación: Estados Unidos (la más cercana a México).
3. Sistema operativo: plantilla **n8n** normal (no "queue mode").
4. Contraseña de root larga → a tu gestor de contraseñas.
5. **Agrega tu llave SSH** en el panel (VPS → Settings → SSH keys). La necesitas
   en el paso 2. Si no tienes una, en la Terminal de tu Mac:
   `ssh-keygen -t ed25519` y pega el contenido de `~/.ssh/id_ed25519.pub`.
6. Abre la dirección de n8n del panel y crea tu cuenta de dueño (owner).
7. n8n → Settings → Usage and plan → registra la edición Community gratis
   (desbloquea las carpetas).
8. n8n → Settings → zona horaria **America/Mexico_City**. (Los flujos de este
   repo además traen esa zona en su configuración.)
9. Opcional: apunta `auto.tudominio.com` a la IP del VPS.

## Paso 2 y 4: dejar el servidor seguro y armar /opt/negocios

🖐 Antes: confirma respaldos semanales activos en Hostinger y **toma un snapshot**.

Entra al servidor (todavía como root, por última vez):

```bash
ssh root@IP-DEL-VPS
```

Baja este repo. Es privado, así que inicia sesión en GitHub:

```bash
apt-get update && apt-get install -y gh git && gh auth login
```

```bash
gh repo clone MarlonMontS/VPS-para-Reserve-Brigadas-y-Monsieur /root/vps
```

Corre la instalación (tarda unos minutos):

```bash
bash /root/vps/setup/instalar.sh
```

Qué hace, para que sepas:

- Crea el usuario **marlon** con sudo y le copia tu llave SSH.
- Desactiva entrar como root y con contraseña (solo si tu llave ya está; si
  no, te avisa y no lo hace, para que no te quedes fuera).
- Firewall: solo 22, 80 y 443. fail2ban contra ataques de contraseña.
  Actualizaciones de seguridad automáticas.
- Instala Node 22, rclone y lo que necesita Remotion para renderizar.
- Crea los usuarios `reserve`, `brigadas` y `monsieur`, cada uno dueño de su
  carpeta en `/opt/negocios`, con su `.env` que solo lee ese usuario y tú.
- Instala Claude Code para ti y para cada negocio.

Ponle contraseña a tu usuario (la pide `sudo`):

```bash
passwd marlon
```

**Sin cerrar esta sesión**, abre otra terminal y prueba que entras:

```bash
ssh marlon@IP-DEL-VPS
```

Si entra, ya puedes cerrar la de root. Desde ahora siempre como `marlon`.
Mueve el repo a tu usuario:

```bash
sudo mv /root/vps ~/vps && sudo chown -R marlon:marlon ~/vps
```

🖐 Panel de Hostinger → Firewall: deja abiertos solo 22, 80 y 443 (doble
candado con el del servidor). 🖐 n8n → tu usuario → activa **2FA**.

### Claude Code

```bash
claude
```

Inicia sesión con tu cuenta. Esto es para el trabajo a mano. Lo que corre solo
(n8n → Claude) usa la `ANTHROPIC_API_KEY` del `.env` de cada negocio.

Regla: siempre abre Claude Code **dentro** de la carpeta del negocio
(`cd /opt/negocios/reserve && claude`), así solo lee el `CLAUDE.md` de ese
negocio. Cada carpeta ya trae permisos (`.claude/settings.json`) que le
prohíben leer el `.env` y las carpetas de los otros negocios.

### Cuando cambies algo en el repo

```bash
cd ~/vps && git pull && sudo bash setup/desplegar.sh
```

No toca los `.env`, los clips ni los videos ya hechos.

## Paso 3: organizar n8n por negocio 🖐

1. Crea las carpetas **Reserve**, **Brigadas** y **Monsieur**.
2. Crea las llaves para que n8n entre al servidor:

   ```bash
   sudo bash ~/vps/setup/llaves-n8n.sh
   ```

   Te imprime los datos de tres credenciales SSH. En n8n → Credentials → New →
   **SSH** (Private Key) crea **RES · SSH**, **BRI · SSH** y **MON · SSH**
   con el Host, usuario y llave que te dio. Cada llave solo sirve desde Docker
   y solo entra como el usuario de su negocio. Después borra las privadas del
   servidor (el script te dice cómo).
3. Importa los flujos: en cada carpeta → *Import from file* → los `.json` de
   `n8n/workflows/` que empiezan con su prefijo (`res-`, `bri-`, `mon-`).
   Primero los de **Errores**.
4. En cada flujo importado (lo dice su nota amarilla):
   - elige la credencial SSH (y la de Telegram, si el flujo la pide) con el
     prefijo correcto;
   - si tiene `TU_CHAT_ID`, cámbialo por tu id de Telegram (te lo da
     @userinfobot). Los flujos de Reserve no lo necesitan: avisan desde el
     servidor con `scripts/avisar.mjs` y el token del `.env`;
   - Settings del flujo → *Error workflow* → el de Errores de su negocio;
   - ponle la etiqueta del negocio.
5. Credenciales: siempre con prefijo. **RES · Telegram**, **BRI · Telegram**,
   **BRI · Google Drive**… Nunca uses una credencial de un negocio en otro.
   Un bot de Telegram por negocio (se crean gratis con @BotFather).
6. Si Marco quiere entrar: créale su usuario. En la versión gratuita solo verá
   lo que él cree.

## Paso 5: Reserve, máquina de contenido 3 veces al día

**Requisitos** 🖐

- Instagram de Reserve como cuenta profesional, ligada a una página de Facebook.
- App en Meta for Developers con permisos `instagram_content_publish`,
  `pages_manage_posts` y `pages_read_engagement`. Token de un **usuario del
  sistema** del Business Manager (no caduca).
- TikTok: mientras TikTok no apruebe tu app, se publica vía **Publer** (plan
  Business, 1 cuenta). Conecta el TikTok de Reserve y crea una API key en
  Settings → Access & Login → API Keys (permisos workspaces, accounts, posts y
  media).

**A. Tabla** 🖐 Supabase de Reserve → SQL Editor → pega `supabase/reserve.sql` → Run.
Para que la fábrica conozca tus venues, ten una tabla `venues` (copia de
Framer) o pon otro nombre en `RESERVE_VENUES_TABLE`.

**Llaves**: llena el `.env`:

```bash
sudo -u reserve nano /opt/negocios/reserve/.env
```

**B. Primero a mano.** Prueba la fábrica sin guardar nada:

```bash
cd /opt/negocios/reserve && sudo -u reserve -H node scripts/fabrica-semanal.mjs --prueba
```

Si te gusta el resultado, ajusta el tono en `CLAUDE.md` y córrela de verdad
(sin `--prueba`). Quedan 21 posts en `reserve_posts` con estado `borrador`.

**C. Tu revisión.** Te llega cada borrador por Telegram con botones: aprobar,
descartar, pedir cambio, ver fotos y, en los carruseles, **🎨 Ver diseño** (las
slides tal como van a salir). Lo que siga en borrador nunca se publica.

Los carruseles salen con el diseño de Reserve: portada de dos fotos con
"Wedding Venue" y la ciudad, fotos a sangre y cierre con el nombre del venue,
la capacidad (solo Morelia y Pátzcuaro) y "Más información en reserve.mx".
4:5 en Instagram y Facebook, 9:16 en TikTok. Solo entran fotos que pasan el
control de calidad de `carrusel/lib/calidad.mjs` (las chicas o borrosas no).

**D. Publicar.** Para ver qué saldría sin publicar nada:

```bash
cd /opt/negocios/reserve && sudo -u reserve -H node scripts/publicar.mjs --prueba
```

Cuando confíes, activa en n8n **RES · Fábrica semanal** (domingo 9pm) y
**RES · Publicar** (9am, 11am, 2pm, 5pm y 8pm). Si un post falla queda en `error` con el
motivo y te llega un Telegram de **RES · Errores**.

**E. Reels de la semana con CODE ART.** Cada sábado a las 11pm **RES · Reels
de la semana** lanza `scripts/reels.mjs`: Claude Code (Sonnet) sigue el método
de tu repo `code-art` y hace los 14 reels de la semana siguiente (lunes a
domingo, 11am y 5pm), uno tras otro, ~35 min cada uno (~8 h). Cada reel queda
en borrador en Instagram, Facebook y TikTok. El domingo en la mañana te llegan
todos por Telegram con su video: descarta los que no te gusten (**❌** en cada
uno) y al final aprueba el resto con **✅ Aprobar todos los reels de la semana**.
Si se acaba el saldo a media noche, se detiene y te avisa; al volver a correrlo
solo hace los que faltan.

Una sola vez, en el servidor (como `marlon`):

1. 🖐 Clona CODE ART con una llave de solo lectura (GitHub → code-art →
   Settings → Deploy keys → Add, sin "write access"):

   ```bash
   sudo -u reserve -H ssh-keygen -t ed25519 -N "" -f /home/reserve/.ssh/codeart
   sudo cat /home/reserve/.ssh/codeart.pub
   ```

   ```bash
   sudo -u reserve -H bash -c 'mkdir -p /opt/negocios/reserve/reels && cd /opt/negocios/reserve/reels && GIT_SSH_COMMAND="ssh -i ~/.ssh/codeart -o IdentitiesOnly=yes" git clone git@github.com:MarlonMontS/code-art.git && cd code-art && npm ci'
   ```

2. La llave de ElevenLabs va en el `.env` como `ELEVENLABS_API_KEY` (sin
   mostrarla en pantalla):

   ```bash
   read -rsp "Llave de ElevenLabs: " K && echo && echo "ELEVENLABS_API_KEY=$K" | sudo -u reserve tee -a /opt/negocios/reserve/.env >/dev/null && unset K
   ```

   Cada reel gasta ~700 créditos (~10 mil por semana): necesitas el plan Creator.
3. Prueba uno a mano (tarda ~35 min; te llega por Telegram):

   ```bash
   cd /opt/negocios/reserve && sudo -u reserve -H REELS_HORAS=11:00 node scripts/reels.mjs 2026-12-15
   ```

Opcional en el `.env`: `REELS_MODELO` (por defecto `claude-sonnet-5-5`) y
`REELS_HORAS` (por defecto `11:00,17:00`). Los videos se guardan en el bucket
público `reels` de Supabase y se borran solos cuando sus 3 redes ya salieron o
se descartaron. Bitácora: `logs/reels.log` y `logs/reel-<día>-<hora>.log`.
Para cambiar el estilo de los reels (CTA, voz, colores) edita
`preferencias.md` en el repo `code-art`.

**F. Venues nuevos cada semana (scouting).** Cada sábado una tarea programada de
Claude Code en la nube (con tu plan, no con la llave de Anthropic del servidor)
abre el repo privado `MarlonMontS/reserve-scouting`, sigue su `CLAUDE.md` y sus
`reglas/` y hace el scouting de la semana: 3 venues nuevos de `estado/cola.md`
y la revisión de 5 venues publicados. Deja cada venue en el bucket privado
`scouting` de Supabase. Cada día a las 7pm **RES · Venues del scouting** corre
`scripts/scouting.mjs`, que:
- sube los venues nuevos a Framer **como borrador** y te los manda a Telegram con
  **✅ Publicar en reserve.mx** (lo saca de borrador y publica el sitio) y
  **❌ Descartar** (lo borra de Framer);
- te manda los cambios a venues existentes con **✅ Aplicar** / **🙈 Ignorar** (y
  **⛔ Quitar de reserve.mx** si cerró). Nada cambia en Framer sin tu botón;
- deja `estado/catalogo.json` en el bucket para que la siguiente sesión sepa qué hay.

En Telegram, **/venues** te manda los venues que siguen en borrador en Framer
para publicarlos o descartarlos. Ojo: publicar desde el bot publica el sitio
completo, con cualquier otro cambio que tengas a medias en Framer.

Para cambiar prioridades (qué ciudad sigue, sacar o meter un venue), edita
`estado/cola.md` del repo `reserve-scouting`. Lo que pasó en cada corrida queda
en `estado/bitacora.md`. Probar sin tocar nada:
```bash
cd /opt/negocios/reserve && sudo -u reserve -H node scripts/scouting.mjs --prueba
```

## Paso 6: Brigadas

### A. Videos diarios con Remotion

> Licencia: Remotion es gratis para personas y empresas de hasta 3
> empleados. Si Prevención en Movimiento es más grande, necesita la licencia
> de empresa (remotion.dev/license).

1. Las plantillas ya están en `remotion/src/Plantilla1.tsx` y `Plantilla2.tsx`
   (clip completo con textos encima / clip arriba con panel de color). Cambia
   colores en `remotion/src/datos.ts`, o pídele a Claude Code en
   `/opt/negocios/brigadas` que las ajuste a tus 2 plantillas reales.
2. **Textos del día** en una hoja de Google con estas columnas, una fila por
   video (8 filas = 8 videos):

   | fecha | plantilla | clip | direccion | titulo | texto |
   |---|---|---|---|---|---|
   | 2026-12-05 | 1 | | Av. Insurgentes 123, CDMX | Brigada de prevención | De 9 a 14 h, sin costo |

   `clip` vacío = `2026-12-05_plantilla1.mp4`. Varias filas pueden usar el
   mismo clip con textos distintos. 🖐 Archivo → Compartir → *Publicar en la
   web* → CSV → copia el link a `BRI_TEXTOS_CSV_URL` en el `.env`.
3. **Drive**: crea las carpetas `Brigadas/Clips` y `Brigadas/Listos`. Conecta
   rclone una vez (como el usuario brigadas):

   ```bash
   sudo -u brigadas -H rclone config
   ```

   New remote → nombre `drive` → tipo `drive` → scope `drive` → cuando
   pregunte *Use web browser to automatically authenticate?* contesta **n** y
   sigue las instrucciones: en tu Mac corre el `rclone authorize "drive" …`
   que te muestra y pega el resultado.
4. **Primero a mano**: sube los clips de hoy a `Brigadas/Clips` y corre:

   ```bash
   cd /opt/negocios/brigadas && sudo -u brigadas -H scripts/videos-dia.sh 2026-12-05
   ```

   Si falta algún clip te dice cuál y no hace nada. Si están todos, renderiza
   y sube a `Brigadas/Listos/2026-12-05`.
5. Activa **BRI · Videos diarios**: revisa Drive cada 5 minutos y cuando ya
   están todos los clips del día, renderiza y te avisa.

### B. Datos de Meta para tu app de Lovable

1. 🖐 Business Manager de Prevención en Movimiento → Usuarios del sistema →
   crea uno, asígnale la cuenta publicitaria y genera token con `ads_read` y
   `ads_management`. Va en `META_TOKEN`.
2. 🖐 Supabase de tu app → SQL Editor → `supabase/brigadas.sql`.
3. `BRI_RESULTADO_ACCIONES`: qué cuenta como resultado (por defecto
   conversaciones de WhatsApp/Messenger iniciadas). Pruébalo:

   ```bash
   cd /opt/negocios/brigadas && sudo -u brigadas -H node scripts/insights.mjs
   ```

4. Activa **BRI · Insights cada hora**. Tu app lee `bri_meta_insights` (por
   anuncio) o la vista `bri_campanas_dia` (por campaña).

### C. Alertas de pautas (sin tocar dinero solo)

1. Ajusta `reglas.json`: las reglas y el **tope de presupuesto diario** que
   ningún flujo puede rebasar.
2. Mira qué sugeriría hoy, sin mandar nada:

   ```bash
   cd /opt/negocios/brigadas && sudo -u brigadas -H node scripts/alertas.mjs --prueba
   ```

3. Activa **BRI · Alertas** (cada 2 h, 8am a 10pm) y **BRI · Alertas
   respuestas** (recibe tus botones). Las dos usan el bot de BRI.

Candados de `accion.mjs`: solo obedece a tu id de Telegram, cada sugerencia
se ejecuta una vez, vence a las 6 h y una subida de presupuesto nunca deja
el total diario activo de la cuenta arriba del tope.

## Paso 7: Monsieur (Marco)

1. Ya existen la carpeta `/opt/negocios/monsieur` (con su `CLAUDE.md` y
   `.env`), su usuario de Linux, **MON · SSH** y **MON · Errores**.
2. Accesos: que Marco te agregue como socio/administrador en su Business
   Manager. Nunca sus contraseñas.
3. Costos: si Monsieur usa mucho (renders, API de Claude), usa una API key de
   Anthropic aparte en su `.env` para ver su gasto por separado.
4. Pendiente: definir con Marco qué automatizar primero.

## Mantenimiento

- Mensual: 🖐 snapshot y luego `sudo bash ~/vps/setup/actualizar-n8n.sh`.
- Logs de cada negocio: `/opt/negocios/<negocio>/logs/`.
- Ejecuciones y errores de n8n: menú *Executions* de cada flujo.

## Checklist

- [ ] Contratar VPS KVM 4 con plantilla de n8n
- [ ] Registrar n8n gratis, zona horaria America/Mexico_City y las 3 carpetas
- [ ] `instalar.sh`: usuario propio, llave SSH, firewall · 🖐 respaldos, 2FA
- [ ] Claude Code con sesión iniciada · `llaves-n8n.sh` · flujos importados
- [ ] Reserve: tabla, `.env`, fábrica a mano, publicar a mano, activar flujos
- [ ] Brigadas: Remotion funcionando a mano
- [ ] Brigadas: videos automáticos desde Drive
- [ ] Brigadas: insights de Meta a Supabase y alertas
- [ ] Monsieur: definir con Marco qué automatizar
