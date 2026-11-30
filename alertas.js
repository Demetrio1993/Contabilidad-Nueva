// Alertas de cumplimiento: meses sin cerrar o sin movimientos (45 días aviso, 60 vencido),
// refrendo del contador (Código de Comercio, art. 95) y plazo de 120 días para los estados financieros.
import { db, h, dinero, fechaCorta } from './lib.js';

const MES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

export async function cargarAlertas(empresaId) {
  const { data, error } = await db.rpc('alertas_cumplimiento', { p_empresa: empresaId });
  return error ? null : data;
}

// Líneas de texto de las alertas. cierre = true en la pantalla de Cierre (siempre muestra el plazo de 120 días).
export function lineasAlertas(a, cierre = false) {
  if (!a) return [];
  const out = [];
  for (const m of a.meses || []) {
    const nombre = `${MES[m.mes - 1]} ${m.anio}`;
    const que = m.sin_cerrar && m.sin_movimientos ? 'sin cerrar y sin movimientos'
      : m.sin_cerrar ? 'sin cerrar' : 'sin movimientos';
    out.push({ nivel: m.estado, texto: `${nombre}: ${que}. ${m.estado === 'vencido' ? `Pasaron ${m.dias} días (el límite es 60).` : `Van ${m.dias} días (el límite es 60).`}` });
  }
  const r = a.refrendo;
  if (r && r.requiere) {
    out.push({ nivel: 'info', texto: `Los estados financieros de ${a.plazo_120.ejercicio} llevan refrendo de contador público autorizado: las ventas de ${r.anio} van en ${dinero(r.ventas)} (límite B/. 50,000) y el capital en ${dinero(r.capital)} (límite B/. 100,000).` });
  }
  const p = a.plazo_120;
  if (p && (cierre || (!p.estados_entregados && p.dias_restantes <= 60 && p.dias_restantes >= -120))) {
    const d = p.dias_restantes;
    const cuando = p.estados_entregados ? 'ya tienen certificación emitida'
      : d < 0 ? `el plazo venció hace ${-d} día${d === -1 ? '' : 's'}` : d === 0 ? 'el plazo vence hoy' : `quedan ${d} día${d === 1 ? '' : 's'}`;
    out.push({ nivel: !p.estados_entregados && d < 0 ? 'vencido' : !p.estados_entregados && d <= 30 ? 'aviso' : 'info',
      texto: `Estados financieros de ${p.ejercicio} (120 días desde el cierre, hasta el ${fechaCorta(p.limite)}): ${cuando}.` });
  }
  return out;
}

export function seccionAlertas(empresa, cierre = false) {
  const caja = h('div', { class: 'tarjeta aviso-respaldo', hidden: true });
  cargarAlertas(empresa.id).then((a) => {
    const l = lineasAlertas(a, cierre);
    if (!l.length) return;
    caja.hidden = false;
    caja.replaceChildren(h('h3', null, 'Plazos y cumplimiento'),
      ...l.map((x) => h('p', { class: x.nivel === 'vencido' ? 'error-texto' : '' }, x.texto)));
  });
  return caja;
}

// FIN DEL ARCHIVO alertas.js
