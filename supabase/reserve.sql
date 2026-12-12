-- RESERVE · Supabase de Reserve → SQL Editor → pegar y "Run".
-- Banco de contenido: la fábrica semanal escribe aquí y "Publicar" lee de aquí.

create table if not exists public.reserve_posts (
  id              uuid primary key default gen_random_uuid(),
  fecha_hora      timestamptz not null,                 -- franja: 9am, 2pm u 8pm (CDMX); reels 11am y 5pm
  red             text not null check (red in ('instagram', 'tiktok', 'facebook')),
  formato         text not null check (formato in ('carrusel', 'reel', 'post')),
  venue           text,                                 -- venue de reserve.mx
  hook            text,                                 -- portada / primera frase
  copy            text not null,                        -- texto y hashtags
  idea_visual     text,                                 -- qué necesita el diseño
  media_urls      text[] not null default '{}',         -- links públicos a imágenes o video
  estado          text not null default 'borrador'
                  check (estado in ('borrador', 'aprobado', 'descartado', 'publicando', 'publicado', 'error')),
  link_publicado  text,
  error           text,
  publicado_en    timestamptz,
  creado          timestamptz not null default now(),
  actualizado     timestamptz not null default now()
);

-- Para tablas ya creadas: "descartado" (lo usa el bot de Telegram al descartar).
alter table public.reserve_posts drop constraint if exists reserve_posts_estado_check;
alter table public.reserve_posts add constraint reserve_posts_estado_check
  check (estado in ('borrador', 'aprobado', 'descartado', 'publicando', 'publicado', 'error'));

create index if not exists reserve_posts_cola on public.reserve_posts (estado, fecha_hora);

create or replace function public.tocar_actualizado() returns trigger
language plpgsql as $$ begin new.actualizado = now(); return new; end $$;

drop trigger if exists reserve_posts_actualizado on public.reserve_posts;
create trigger reserve_posts_actualizado before update on public.reserve_posts
  for each row execute function public.tocar_actualizado();

-- Nadie entra con la llave pública; el servidor usa la service_role key.
-- Si tu app de Lovable (con login) necesita aprobar posts, agrega una política
-- para usuarios autenticados, por ejemplo:
--   create policy "equipo aprueba" on public.reserve_posts
--     for all to authenticated using (true) with check (true);
alter table public.reserve_posts enable row level security;

-- Permisos explícitos (los proyectos nuevos de Supabase ya no los dan solos):
-- el servidor escribe con la service_role key; nadie más.
revoke all on public.reserve_posts from anon, authenticated;
grant usage on schema public to service_role;
grant select, insert, update, delete on public.reserve_posts to service_role;

-- Venues: copia de la colección "Listing Detail" de Framer. La llena
-- scripts/venues-framer.mjs (la fábrica lo corre cada semana). No la edites a
-- mano: lo que cambies aquí se pisa en la siguiente sincronización.
create table if not exists public.venues (
  id                  text primary key,                    -- id del item en Framer
  slug                text,
  nombre              text not null,
  fotos               text[] not null default '{}',        -- links públicos de Framer
  datos               jsonb not null default '{}',         -- descripción, ciudad, etc.
  activo              boolean not null default true,       -- false si ya no está publicado
  actualizado_framer  timestamptz,
  sincronizado        timestamptz not null default now()
);

alter table public.venues enable row level security;
revoke all on public.venues from anon, authenticated;
grant select, insert, update, delete on public.venues to service_role;

-- Fotos que Marlon quitó desde Telegram: la fábrica ya no las usa.
create table if not exists public.fotos_excluidas (
  url     text primary key,             -- link de Framer sin parámetros (?scale-down-to=...)
  venue   text,
  creado  timestamptz not null default now()
);
alter table public.fotos_excluidas enable row level security;
revoke all on public.fotos_excluidas from anon, authenticated;
grant select, insert, update, delete on public.fotos_excluidas to service_role;

-- Slides de los carruseles con diseño (scripts/diseno.mjs). Público porque
-- Instagram y Facebook bajan las imágenes de un link. Solo viven mientras se
-- publica: el script las borra al terminar. Solo el servidor (service_role) sube.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('carruseles', 'carruseles', true, 8388608, array['image/jpeg'])
on conflict (id) do update set public = true, file_size_limit = 8388608, allowed_mime_types = array['image/jpeg'];

-- Videos de los reels de CODE ART (scripts/reels.mjs) y su flyer de portada.
-- Público porque las redes bajan el video de un link. El script crea el bucket
-- si no existe y borra cada reel cuando sus 3 redes ya salieron o se descartaron.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('reels', 'reels', true, 52428800, array['video/mp4', 'image/jpeg'])
on conflict (id) do update set public = true, file_size_limit = 52428800, allowed_mime_types = array['video/mp4', 'image/jpeg'];
