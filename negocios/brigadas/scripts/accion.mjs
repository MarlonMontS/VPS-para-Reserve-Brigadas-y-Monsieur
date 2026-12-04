// Ejecuta (o descarta) una sugerencia de BRI · Alertas cuando aprietas un
// botón en Telegram. n8n lo llama desde "BRI · Alertas respuestas":
//
//   node scripts/accion.mjs <si|no> <id-sugerencia> <tu-id-telegram> <chat-id> <message-id> <callback-id>
//
// Candados:
//   - Solo obedece al dueño (TELEGRAM_CHAT_ID).
//   - Cada sugerencia se ejecuta una sola vez y vence a las N horas.
//   - Ninguna subida de presupuesto puede dejar el total diario activo de la
//     cuenta arriba de "tope_presupuesto_diario" (reglas.json).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { RAIZ, cargarEnv, env, graph, supabase, telegram, salir } from './lib.mjs';

cargarEnv();
const [respuesta, id, deQuien, chatId, mensajeId, callbackId] = process.argv.slice(2);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
if (!['si', 'no'].includes(respuesta) || !UUID.test(id ?? '') || ![deQuien, chatId, mensajeId].every((x) => /^-?\d+$/.test(x ?? ''))) {
  salir({ ok: false, motivo: 'Argumentos inválidos' }, 1);
}
const { tope_presupuesto_diario, horas_para_vencer = 6 } = JSON.parse(readFileSync(join(RAIZ, 'reglas.json'), 'utf8'));
const cuenta = env('META_AD_ACCOUNT_ID').replace(/^act_/, '');

async function responder(texto, final) {
  if (callbackId) await telegram('answerCallbackQuery', { callback_query_id: callbackId, text: texto.slice(0, 190) }).catch(() => {});
  if (final) {
    await telegram('editMessageReplyMarkup', { chat_id: chatId, message_id: Number(mensajeId), reply_markup: { inline_keyboard: [] } }).catch(() => {});
    await telegram('sendMessage', { chat_id: chatId, text: texto, reply_to_message_id: Number(mensajeId) }).catch(() => {});
  }
}

if (String(deQuien) !== String(env('TELEGRAM_CHAT_ID'))) {
  await responder('No autorizado.', false);
  salir({ ok: false, motivo: `Usuario ${deQuien} no autorizado` });
}

// Tomamos la sugerencia de forma atómica: pendiente → procesando.
const [sug] = await supabase(`bri_sugerencias?id=eq.${id}&estado=eq.pendiente`, {
  method: 'PATCH', body: { estado: 'procesando' }, prefer: 'return=representation',
});
if (!sug) {
  await responder('Esta sugerencia ya se resolvió antes.', false);
  salir({ ok: true, motivo: 'ya resuelta' });
}
const cerrar = (estado, resultado) =>
  supabase(`bri_sugerencias?id=eq.${id}`, { method: 'PATCH', body: { estado, resultado, resuelta_en: new Date().toISOString() } });

if (Date.now() - new Date(sug.creado).getTime() > horas_para_vencer * 3_600_000) {
  await cerrar('vencida', `Más de ${horas_para_vencer} h; los números ya cambiaron.`);
  await responder(`⌛ Venció (más de ${horas_para_vencer} h). Espera la siguiente alerta.`, true);
  salir({ ok: true, estado: 'vencida' });
}
if (respuesta === 'no') {
  await cerrar('rechazada', 'Dijiste que no.');
  await responder('👍 Ok, no hice nada.', true);
  salir({ ok: true, estado: 'rechazada' });
}

// ----------------------------------------------------------- ejecutar
async function presupuestoActivoTotal() {
  // Suma de presupuestos diarios activos (campañas con CBO + conjuntos), en centavos.
  let total = 0;
  for (const tipo of ['campaigns', 'adsets']) {
    const r = await graph(`act_${cuenta}/${tipo}`, { fields: 'daily_budget', effective_status: ['ACTIVE'], limit: '500' });
    for (const x of r.data ?? []) total += Number(x.daily_budget || 0);
  }
  return total;
}

async function cambiarPresupuesto(conjuntoId, porcentaje) {
  // El presupuesto vive en el conjunto o, si usa CBO, en la campaña.
  const conjunto = await graph(conjuntoId, { fields: 'daily_budget,campaign_id,name' });
  let objetivo = { id: conjuntoId, tipo: 'del conjunto', actual: Number(conjunto.daily_budget || 0) };
  if (!objetivo.actual) {
    const camp = await graph(conjunto.campaign_id, { fields: 'daily_budget,name' });
    objetivo = { id: conjunto.campaign_id, tipo: 'de la campaña', actual: Number(camp.daily_budget || 0) };
  }
  if (!objetivo.actual) throw new Error('No tiene presupuesto diario (¿es de por vida?). Ajústalo a mano.');
  const nuevo = Math.round(objetivo.actual * (1 + porcentaje / 100));
  if (nuevo > objetivo.actual) {
    const total = (await presupuestoActivoTotal()) - objetivo.actual + nuevo;
    if (total > tope_presupuesto_diario * 100) {
      throw new Error(`Rebasaría el tope diario de $${tope_presupuesto_diario} (quedaría en $${(total / 100).toFixed(2)}).`);
    }
  }
  await graph(objetivo.id, { daily_budget: String(nuevo) }, 'POST');
  return `Presupuesto diario ${objetivo.tipo}: $${(objetivo.actual / 100).toFixed(2)} → $${(nuevo / 100).toFixed(2)}`;
}

try {
  let resultado;
  if (sug.accion === 'pausar_anuncio') {
    await graph(sug.objeto_id, { status: 'PAUSED' }, 'POST');
    resultado = `Anuncio "${sug.objeto_nombre}" pausado.`;
  } else if (sug.accion === 'subir_presupuesto') {
    resultado = await cambiarPresupuesto(sug.objeto_id, Math.abs(Number(sug.params?.porcentaje || 0)));
  } else if (sug.accion === 'bajar_presupuesto') {
    resultado = await cambiarPresupuesto(sug.objeto_id, -Math.abs(Number(sug.params?.porcentaje || 0)));
  } else {
    throw new Error(`Acción desconocida: ${sug.accion}`);
  }
  await cerrar('ejecutada', resultado);
  await responder(`✅ ${resultado}`, true);
  salir({ ok: true, estado: 'ejecutada', resultado });
} catch (e) {
  await cerrar('error', e.message);
  await responder(`❌ No se hizo: ${e.message}`, true);
  salir({ ok: false, estado: 'error', motivo: e.message });
}
