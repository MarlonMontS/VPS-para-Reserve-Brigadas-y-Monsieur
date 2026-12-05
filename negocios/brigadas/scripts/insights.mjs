// BRI · Insights cada hora: gasto, resultados y costo por resultado de cada
// anuncio (hoy y ayer) → Supabase, tabla bri_meta_insights. Tu app de Lovable
// solo lee esa tabla.
//
//   node scripts/insights.mjs
import { cargarEnv, env, graph, supabase, salir } from './lib.mjs';

cargarEnv();
const cuenta = env('META_AD_ACCOUNT_ID').replace(/^act_/, '');
// Qué cuenta como "resultado" (separados por coma). Ve los nombres en el
// campo "actions" de Ads Manager → columnas → acción.
const TIPOS = env('BRI_RESULTADO_ACCIONES', 'onsite_conversion.messaging_conversation_started_7d')
  .split(',').map((s) => s.trim()).filter(Boolean);

const sumaAcciones = (lista = []) =>
  lista.filter((a) => TIPOS.includes(a.action_type)).reduce((t, a) => t + Number(a.value || 0), 0);

const filas = [];
let pagina = await graph(`act_${cuenta}/insights`, {
  level: 'ad',
  time_range: { since: ayer(), until: hoy() },
  time_increment: '1',
  fields: 'date_start,campaign_id,campaign_name,adset_id,adset_name,ad_id,ad_name,spend,impressions,reach,clicks,actions',
  limit: '500',
});
while (pagina) {
  for (const d of pagina.data ?? []) {
    const gasto = Number(d.spend || 0);
    const resultados = sumaAcciones(d.actions);
    filas.push({
      fecha: d.date_start,
      campana_id: d.campaign_id,
      campana: d.campaign_name,
      conjunto_id: d.adset_id,
      conjunto: d.adset_name,
      anuncio_id: d.ad_id,
      anuncio: d.ad_name,
      gasto,
      impresiones: Number(d.impressions || 0),
      alcance: Number(d.reach || 0),
      clics: Number(d.clicks || 0),
      resultados,
      costo_por_resultado: resultados > 0 ? Math.round((gasto / resultados) * 100) / 100 : null,
      acciones: d.actions ?? [],
      actualizado: new Date().toISOString(),
    });
  }
  pagina = pagina.paging?.next ? await siguiente(pagina.paging.next) : null;
}

if (filas.length) {
  await supabase('bri_meta_insights?on_conflict=fecha,anuncio_id', {
    method: 'POST', body: filas, prefer: 'resolution=merge-duplicates,return=minimal',
  });
}
const deHoy = filas.filter((f) => f.fecha === hoy());
salir({
  ok: true,
  filas: filas.length,
  hoy: {
    gasto: Math.round(deHoy.reduce((t, f) => t + f.gasto, 0) * 100) / 100,
    resultados: deHoy.reduce((t, f) => t + f.resultados, 0),
  },
});

async function siguiente(url) {
  const json = await (await fetch(url)).json();
  if (json.error) throw new Error(`Meta (paginación): ${json.error.message}`);
  return json;
}

// Fechas en hora de CDMX (la cuenta de anuncios debe estar en esa zona).
function hoy() { return new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' }); }
function ayer() { return new Date(Date.now() - 86_400_000).toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' }); }
