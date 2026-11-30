// Ajustes de ingresos del período: devengados no facturados, anticipos e ingresos diferidos.
// NIIF para las Pymes, Sec. 2 (devengo) y Sec. 23 (ingresos). Cada ajuste es un asiento que confirma el contador.
import { db, h, toast, modal, campo, traducirError, hoy } from './lib.js';
import { rpcOk } from './acciones.js';

const TIPOS = [
  ['devengar', 'Registrar ingreso devengado no facturado', 'Servicio ya prestado que todavía no se factura. Débito 1.1.02.004, crédito al ingreso.'],
  ['revertir_devengado', 'Revertir el devengado al facturar', 'Cuando ya se emitió la factura (que registra el ingreso completo), se quita el devengado. Débito al ingreso, crédito 1.1.02.004.'],
  ['diferir', 'Diferir ingreso cobrado por adelantado', 'Ingreso registrado que corresponde a períodos futuros. Débito al ingreso, crédito 2.1.05.005.'],
  ['reconocer', 'Reconocer ingreso diferido', 'Parte del diferido que ya se ganó. Débito 2.1.05.005, crédito al ingreso.']
];

export function tarjetaAjustesIngresos(empresa) {
  if (!(empresa.rol === 'admin' || empresa.rol === 'contador')) return null;
  function abrir(tipo, titulo, ayuda) {
    const fecha = h('input', { type: 'date', value: hoy() });
    const monto = h('input', { type: 'number', min: '0', step: '0.01', inputmode: 'decimal' });
    const desc = h('input', { type: 'text', maxlength: '120' });
    const sel = h('select', null, h('option', { value: '' }, 'Cargando cuentas…'));
    db.from('cuentas').select('id, numero, nombre').eq('empresa_id', empresa.id).eq('tipo', 'ingreso')
      .eq('acepta_movimientos', true).eq('activa', true).order('numero').then((r) => {
        sel.replaceChildren(...(r.data || []).map((c) => h('option', { value: c.id }, `${c.numero} ${c.nombre}`)));
      });
    let cerrar;
    cerrar = modal(titulo, h('div', null, h('p', { class: 'ayuda' }, ayuda),
      campo('Fecha del asiento', fecha), campo('Cuenta de ingreso', sel), campo('Monto (B/.)', monto), campo('Detalle (cliente, contrato…)', desc),
      h('button', { class: 'btn btn-bloque', type: 'button', onclick: async (ev) => {
        ev.target.disabled = true;
        try {
          await rpcOk(db, 'registrar_ajuste_ingresos', { p_empresa: empresa.id, p_tipo: tipo, p_fecha: fecha.value, p_monto: Number(monto.value), p_cuenta_ingreso: sel.value, p_descripcion: desc.value });
          toast('Asiento registrado'); cerrar();
        } catch (e) { ev.target.disabled = false; toast(traducirError(e), 'error'); }
      } }, 'Registrar asiento')));
  }
  return h('div', { class: 'tarjeta' }, h('h3', null, 'Ajustes de ingresos del período'),
    h('p', { class: 'ayuda' }, 'Para el cierre del mes: ingresos ganados y no facturados, y cobros por adelantado. Cada botón genera un asiento de ajuste en el diario.'),
    ...TIPOS.map(([t, titulo, ayuda]) => h('button', { class: 'btn btn-sec btn-bloque', type: 'button', onclick: () => abrir(t, titulo, ayuda) }, titulo)));
}

// FIN DEL ARCHIVO ajustesingresos.js
