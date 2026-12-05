-- BRIGADAS · Supabase de tu app de Lovable → SQL Editor → pegar y "Run".

-- Números de Meta por anuncio y día (BRI · Insights cada hora).
create table if not exists public.bri_meta_insights (
  fecha                date not null,
  anuncio_id           text not null,
  anuncio              text,
  conjunto_id          text,
  conjunto             text,
  campana_id           text,
  campana              text,
  gasto                numeric(12, 2) not null default 0,   -- en la moneda de la cuenta
  impresiones          integer not null default 0,
  alcance              integer not null default 0,
  clics                integer not null default 0,
  resultados           numeric(12, 2) not null default 0,
  costo_por_resultado  numeric(12, 2),
  acciones             jsonb not null default '[]',
  actualizado          timestamptz not null default now(),
  primary key (fecha, anuncio_id)
);
create index if not exists bri_meta_insights_campana on public.bri_meta_insights (campana_id, fecha);

-- Resumen por campaña y día, listo para la app.
create or replace view public.bri_campanas_dia with (security_invoker = true) as
select fecha, campana_id, campana,
       sum(gasto) as gasto,
       sum(resultados) as resultados,
       case when sum(resultados) > 0 then round(sum(gasto) / sum(resultados), 2) end as costo_por_resultado,
       sum(impresiones) as impresiones,
       sum(clics) as clics,
       max(actualizado) as actualizado
from public.bri_meta_insights
group by fecha, campana_id, campana;

-- Sugerencias de BRI · Alertas y lo que respondiste en Telegram.
create table if not exists public.bri_sugerencias (
  id             uuid primary key default gen_random_uuid(),
  fecha          date not null,
  regla          text not null,
  accion         text not null check (accion in ('pausar_anuncio', 'subir_presupuesto', 'bajar_presupuesto')),
  objeto_id      text not null,          -- anuncio (pausar) o conjunto (presupuesto)
  objeto_nombre  text,
  params         jsonb not null default '{}',
  detalle        text,
  estado         text not null default 'pendiente'
                 check (estado in ('pendiente', 'procesando', 'ejecutada', 'rechazada', 'vencida', 'error')),
  resultado      text,
  creado         timestamptz not null default now(),
  resuelta_en    timestamptz,
  unique (fecha, regla, objeto_id)
);

alter table public.bri_meta_insights enable row level security;
alter table public.bri_sugerencias  enable row level security;

-- Tu app de Lovable lee con usuarios con sesión iniciada:
drop policy if exists "app lee insights" on public.bri_meta_insights;
create policy "app lee insights" on public.bri_meta_insights for select to authenticated using (true);
drop policy if exists "app lee sugerencias" on public.bri_sugerencias;
create policy "app lee sugerencias" on public.bri_sugerencias for select to authenticated using (true);

-- Permisos explícitos (los proyectos nuevos de Supabase ya no los dan solos):
-- el servidor escribe con la service_role key; la app solo lee con sesión.
revoke all on public.bri_meta_insights, public.bri_sugerencias, public.bri_campanas_dia from anon, authenticated;
grant usage on schema public to service_role, authenticated;
grant select, insert, update, delete on public.bri_meta_insights, public.bri_sugerencias to service_role;
grant select on public.bri_campanas_dia to service_role, authenticated;
grant select on public.bri_meta_insights, public.bri_sugerencias to authenticated;
