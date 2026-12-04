// BRI · Alertas: revisa las reglas de reglas.json contra los números de hoy y
// te manda cada sugerencia a Telegram con botones "Sí" / "No".
// Este script NO toca dinero: solo sugiere. Ejecuta scripts/accion.mjs cuando
// tú aprietas "Sí".
//
//   node scripts/alertas.mjs
//   node scripts/alertas.mjs --prueba   # solo imprime, no guarda ni avisa
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RAIZ, cargarEnv, env, graph, supabase, telegram, salir } from './lib.mjs';

cargarEnv();
const PRUEBA = process.argv.includes('--prueba');
const { reglas } = JSON.parse(readFileSync(join(RAIZ, 'reglas.json'), 'utf8'));
const hoy = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' });

function cumple(fila, si) {
  const cpr = fila.costo_por_resultado;
  if (si.gasto_min != null && !(fila.gasto >= si.gasto_min)) return false;
  if (si.gasto_max != null && !(fila.gasto <= si.gasto_max)) return false;
  if (si.resultados_min != null && !(fila.resultados >= si.resultados_min)) return false;
  if (si.resultados_max != null && !(fila.resultados <= si.resultados_max)) return false;
  if (si.costo_por_resultado_min != null && !(cpr != null && cpr >= si.costo_por_resultado_min)) return false;
  if (si.costo_por_resultado_max != null && !(cpr != null && cpr <= si.costo_por_resultado_max)) return false;
  return true;
}

const pesos = (n) => `$${Number(n).toLocaleString('es-MX', { maximumFractionDigits: 2 })}`;

const filas = await supabase(`bri_meta_insights?select=*&fecha=eq.${hoy}`);
const candidatas = [];
for (const fila of filas) {
  for (const regla of reglas) {
    if (!cumple(fila, regla.si)) continue;
    const esPausa = regla.accion === 'pausar_anuncio';
    candidatas.push({
      fecha: hoy,
      regla: regla.nombre,
      accion: regla.accion,
      objeto_id: esPausa ? fila.anuncio_id : fila.conjunto_id,
      objeto_nombre: esPausa ? fila.anuncio : fila.conjunto,
      params: { porcentaje: regla.porcentaje ?? null, anuncio_id: fila.anuncio_id },
      detalle: `${fila.campana} › ${fila.anuncio}\nGasto hoy ${pesos(fila.gasto)} · ${fila.resultados} resultados` +
        (fila.costo_por_resultado != null ? ` · ${pesos(fila.costo_por_resultado)} c/u` : ''),
      estado: 'pendiente',
    });
  }
}

// Solo anuncios que siguen activos.
const activas = [];
for (const c of candidatas) {
  const { effective_status } = await graph(c.params.anuncio_id, { fields: 'effective_status' });
  if (effective_status === 'ACTIVE') activas.push(c);
}
if (PRUEBA) salir({ ok: true, prueba: true, sugerencias: activas });

// on_conflict: la misma regla sobre el mismo objeto se sugiere una vez al día.
const nuevas = activas.length
  ? await supabase('bri_sugerencias?on_conflict=fecha,regla,objeto_id', {
      method: 'POST', body: activas, prefer: 'resolution=ignore-duplicates,return=representation',
    })
  : [];

const QUE = {
  pausar_anuncio: () => 'Pausar el anuncio',
  subir_presupuesto: (s) => `Subir ${s.params.porcentaje}% el presupuesto diario de "${s.objeto_nombre}"`,
  bajar_presupuesto: (s) => `Bajar ${s.params.porcentaje}% el presupuesto diario de "${s.objeto_nombre}"`,
};
for (const s of nuevas) {
  await telegram('sendMessage', {
    chat_id: env('TELEGRAM_CHAT_ID'),
    text: `⚠️ BRI · ${s.regla}\n${s.detalle}\n\n¿${(QUE[s.accion] ?? (() => s.accion))(s)}?`,
    reply_markup: { inline_keyboard: [[
      { text: '✅ Sí', callback_data: `si:${s.id}` },
      { text: '❌ No', callback_data: `no:${s.id}` },
    ]] },
  });
}
salir({ ok: true, anuncios_revisados: filas.length, sugerencias_nuevas: nuevas.length });
