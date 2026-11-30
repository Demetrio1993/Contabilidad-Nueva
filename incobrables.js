// Cuentas incobrables: política de la empresa, % por tramo (general y por cliente), provisión requerida
// y asiento de ajuste que confirma el contador. NIIF para las Pymes, Sección 11 (deterioro del valor).
import { db, h, toast, modal, campo, traducirError, dinero, cargando } from './lib.js';
import { confirmar, rpcOk } from './acciones.js';

const TRAMOS = [['hasta_30', 'Hasta 30'], ['d31_60', '31-60'], ['d61_90', '61-90'], ['d91_120', '91-120'],
  ['d121_150', '121-150'], ['d151_180', '151-180'], ['mas_180', 'Más de 180']];

function editorPct(titulo, pcts, alGuardar, extra) {
  const campos = {};
  const cuerpo = h('div', null, ...TRAMOS.map(([k, t]) => {
    campos[k] = h('input', { type: 'number', min: '0', max: '100', step: '0.01', inputmode: 'decimal', value: String(pcts?.[k] ?? 0) });
    return campo(`${t} días (%)`, campos[k]);
  }));
  let cerrar;
  const guardar = h('button', { class: 'btn btn-bloque', type: 'button', onclick: async () => {
    try {
      const o = {}; for (const [k] of TRAMOS) o[k] = Number(campos[k].value || 0);
      await alGuardar(o); cerrar();
    } catch (e) { toast(traducirError(e), 'error'); }
  } }, 'Guardar');
  cerrar = modal(titulo, h('div', null, cuerpo, guardar, extra || null));
}

export function tarjetaIncobrables(empresa, fecha, recargar) {
  const caja = h('div', { class: 'tarjeta' }, h('h3', null, 'Cuentas incobrables'), cargando());
  const puede = empresa.rol === 'admin' || empresa.rol === 'contador';

  async function pintar() {
    const r = await db.rpc('incobrables_calculo', { p_empresa: empresa.id, p_fecha: fecha });
    if (r.error) {
      caja.replaceChildren(h('h3', null, 'Cuentas incobrables'),
        h('p', { class: 'ayuda' }, 'Falta ejecutar el archivo 137 en Supabase para usar esta sección.'));
      return;
    }
    const c = r.data;
    const partes = [h('h3', null, 'Cuentas incobrables')];
    if (!c.estima) {
      partes.push(h('p', { class: 'ayuda' }, 'Política de la empresa: no se estima provisión para cuentas incobrables. La NIIF para las Pymes (Sec. 11.21 a 11.25) pide reconocer la pérdida cuando hay evidencia objetiva de deterioro; el cliente que no paga se revisa caso por caso.'));
      if (c.nota) partes.push(h('p', null, c.nota));
    } else {
      partes.push(h('p', { class: 'ayuda' }, 'Provisión por antigüedad: el % de cada tramo se aplica al saldo del cliente. Un cliente puede tener % propio.'));
      if (c.nota) partes.push(h('p', null, c.nota));
      if (puede) partes.push(h('button', { class: 'btn btn-sec btn-peq', type: 'button',
        onclick: () => editorPct('% generales por tramo', c.generales, async (o) => { await rpcOk(db, 'guardar_incobrables_pct', { p_empresa: empresa.id, p_tercero: null, p_pcts: o }); pintar(); }) }, 'Cambiar % generales'));
      const filas = c.filas || [];
      partes.push(h('div', { class: 'tabla-scroll' }, h('table', { class: 'tabla' },
        h('thead', null, h('tr', null, h('th', null, 'Cliente'), h('th', { class: 'num' }, 'Saldo'), h('th', { class: 'num' }, 'Provisión'), puede ? h('th', null, '') : null)),
        h('tbody', null, ...filas.map((f) => h('tr', null,
          h('td', null, f.nombre + (f.personalizado ? ' (% propio)' : '')),
          h('td', { class: 'num' }, dinero(f.total)), h('td', { class: 'num' }, dinero(f.provision)),
          puede ? h('td', null, h('button', { class: 'btn btn-sec btn-peq', type: 'button', onclick: () => {
            const quitar = f.personalizado ? h('button', { class: 'btn btn-sec btn-bloque', type: 'button', onclick: async (ev) => {
              try { await rpcOk(db, 'quitar_incobrables_cliente', { p_empresa: empresa.id, p_tercero: f.tercero_id }); ev.target.closest('.modal-fondo').remove(); pintar(); } catch (e) { toast(traducirError(e), 'error'); }
            } }, 'Volver al % general') : null;
            editorPct(`% de ${f.nombre}`, f.pcts, async (o) => { await rpcOk(db, 'guardar_incobrables_pct', { p_empresa: empresa.id, p_tercero: f.tercero_id, p_pcts: o }); pintar(); }, quitar);
          } }, '%')) : null))))));
      partes.push(h('p', null, `Provisión requerida: ${dinero(c.requerido)}. Saldo actual de la cuenta 1.1.04.001: ${dinero(c.saldo_actual)}. Ajuste: ${dinero(c.ajuste)}.`));
      if (puede && Number(c.ajuste) !== 0) {
        partes.push(h('button', { class: 'btn btn-bloque', type: 'button', onclick: () => confirmar({
          titulo: 'Registrar el ajuste de la provisión', peligro: false, boton: 'Registrar asiento',
          mensaje: Number(c.ajuste) > 0
            ? `Se debita 6.1.06.003 Gasto por cuentas incobrables y se acredita 1.1.04.001 Provisión por ${dinero(c.ajuste)}, con fecha ${fecha}.`
            : `Se debita 1.1.04.001 Provisión y se acredita 6.1.06.003 Gasto por ${dinero(-Number(c.ajuste))} (disminución), con fecha ${fecha}.`,
          alConfirmar: async () => { await rpcOk(db, 'registrar_provision_incobrables', { p_empresa: empresa.id, p_fecha: fecha }); toast('Asiento registrado'); pintar(); if (recargar) recargar(); }
        }) }, 'Registrar el ajuste en el diario'));
      }
    }
    if (puede) {
      partes.push(h('button', { class: 'btn btn-sec btn-peq', type: 'button', onclick: () => {
        const sel = h('select', null, h('option', { value: 'no' }, 'No se estima'), h('option', { value: 'si' }, 'Se estima por antigüedad'));
        sel.value = c.estima ? 'si' : 'no';
        const nota = h('textarea', { rows: '3' }, c.nota || '');
        let cerrar;
        cerrar = modal('Política de incobrables', h('div', null, campo('Política', sel), campo('Nota de la política (sale en las notas)', nota),
          h('button', { class: 'btn btn-bloque', type: 'button', onclick: async () => {
            try { await rpcOk(db, 'guardar_incobrables_politica', { p_empresa: empresa.id, p_estima: sel.value === 'si', p_nota: nota.value }); cerrar(); pintar(); } catch (e) { toast(traducirError(e), 'error'); }
          } }, 'Guardar')));
      } }, 'Cambiar política'));
    }
    caja.replaceChildren(...partes);
  }
  pintar().catch((e) => caja.replaceChildren(h('h3', null, 'Cuentas incobrables'), h('p', { class: 'error-texto' }, traducirError(e))));
  return caja;
}

// FIN DEL ARCHIVO incobrables.js
