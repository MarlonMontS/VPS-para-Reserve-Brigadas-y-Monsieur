-- RESERVE · Supabase de Reserve → SQL Editor → pegar y "Run".
-- Banco de contenido: la fábrica semanal escribe aquí y "Publicar" lee de aquí.

create table if not exists public.reserve_posts (
  id              uuid primary key default gen_random_uuid(),
  fecha_hora      timestamptz not null,                 -- franja: 9am, 2pm u 8pm (CDMX)
  red             text not null check (red in ('instagram', 'tiktok', 'facebook')),
  formato         text not null check (formato in ('carrusel', 'reel', 'post')),
  venue           text,                                 -- venue de reserve.mx
  hook            text,                                 -- portada / primera frase
  copy            text not null,                        -- texto y hashtags
  idea_visual     text,                                 -- qué necesita el diseño
  media_urls      text[] not null default '{}',         -- links públicos a imágenes o video
  estado          text not null default 'borrador'
                  check (estado in ('borrador', 'aprobado', 'publicando', 'publicado', 'error')),
  link_publicado  text,
  error           text,
  publicado_en    timestamptz,
  creado          timestamptz not null default now(),
  actualizado     timestamptz not null default now()
);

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
