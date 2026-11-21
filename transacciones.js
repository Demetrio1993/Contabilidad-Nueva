// Libro de transacciones: ventas, compras, costos, gastos, cobros, pagos y otros
import { db, estado, h, mostrar, toast, modal, campo, texto, dinero, fechaCorta, traducirError, cargando, marco, marcoEmpresa, cargarEmpresa } from './lib.js';
import { abrirTercero } from './terceros.js';
import { panelEscaneo } from './ocr.js';
import { confirmar, pedirMotivo, barraAcciones, rpcOk } from './acciones.js';
import { panelSoportes, subirSoporte } from './soportes.js';
import { bloqueNotasCredito } from './notascredito.js';
import { abrirRecurrentes, abrirPlantillaMes, contarPendientes } from './recurrentes.js';
import { avisoRespaldo } from './respaldo.js';
import { cargarAuxiliares, campoAuxiliar, etiquetaAux } from './auxiliares.js';
import { selectorFechas, selectorCuentas, problemaFechas, primerDiaMes, ultimoDiaMes, enRangoCuenta, hayRangoCuentas, etiquetaCuentas, fechaDMA, idsConMovimiento, soloConMovimiento } from './rangos.js';
import { abrirFacturasDgi, contarFacturasDgi, lecturaDeFila } from './facturasdgi.js';
import { panelComentarios, pendientesAbiertos, contarPendientesEmpresa, abrirPendientes } from './comentarios.js';

const TIPOS_TRX = {
  venta: 'Venta',
  compra_mercancia: 'Compra de mercancía',
  costo: 'Costo',
  gasto: 'Gasto',
  cobro_cliente: 'Cobro a cliente',
  pago_proveedor: 'Pago a proveedor',
  otro: 'Otro movimiento',
  compuesto: 'Asiento compuesto (varias cuentas)'
};
const FACTURAS = ['venta', 'compra_mercancia', 'costo', 'gasto'];
const COMPRAS = ['compra_mercancia', 'costo', 'gasto'];

function pad(n) { return String(n).padStart(2, '0'); }
function hoyISO() { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function mesActual() { return hoyISO().slice(0, 7); }
function rangoMes(mes) {
  const [a, m] = mes.split('-').map(Number);
  const sig = m === 12 ? `${a + 1}-01` : `${a}-${pad(m + 1)}`;
  return [`${mes}-01`, `${sig}-01`];
}
function diaSiguiente(f) {
  const [a, m, d] = f.split('-').map(Number);
  const x = new Date(a, m - 1, d + 1);
  return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`;
}
function moverMes(mes, delta) {
  const [a, m] = mes.split('-').map(Number);
  const d = new Date(a, m - 1 + delta, 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

export async function vistaTransacciones(id) {
  mostrar(marco(cargando()));
  const [empresa, rc, rk, rt, auxDatos] = await Promise.all([
    cargarEmpresa(id),
    db.from('cuentas').select('id, numero, nombre, tipo, nivel, acepta_movimientos, activa')
      .eq('empresa_id', id).eq('acepta_movimientos', true).eq('activa', true)
      .order('numero').range(0, 4999),
    db.from('empresa_cuentas_clave').select('clave, cuenta_id').eq('empresa_id', id),
    db.from('terceros').select('id, razon_social, ruc, dv, tipo, activo')
      .eq('empresa_id', id).eq('activo', true).order('razon_social').range(0, 4999),
    cargarAuxiliares(id)
  ]);
  for (const r of [rc, rk, rt]) if (r.error) throw r.error;
  const cuentas = rc.data;
  const nombreCuenta = Object.fromEntries(cuentas.map((c) => [c.id, `${c.numero} · ${c.nombre}`]));
  const clave = Object.fromEntries(rk.data.map((k) => [k.clave, k.cuenta_id]));
  const terceros = rt.data;
  const cuentaPorId = Object.fromEntries(cuentas.map((c) => [c.id, c]));
  const auxPorId = () => Object.fromEntries(auxDatos.lista.map((a) => [a.id, a]));
  const auxDe = (t) => { const m = auxPorId(); return [t.aux_principal_id, t.aux_contra_id].filter(Boolean).map((i) => m[i]).filter(Boolean); };

  const soloRegistra = empresa.rol === 'auxiliar';
  const permisos = empresa.permisos || [];
  const veTodo = true; // el auxiliar ve todas las transacciones de la empresa
  const puedeTerceros = true;
  const miId = estado.userId || null;

  let mes = mesActual();
  // Rango manual: fechas "desde - hasta" y cuentas "desde - hasta" (en vez del mes)
  let rangoOn = false;
  let fDesde = primerDiaMes(hoyISO()); let fHasta = ultimoDiaMes(hoyISO());
  let cDesde = ''; let cHasta = '';
  let filas = [];
  let soloPendientes = false;   // ver las ventas que faltan por facturar en la DGI (todos los meses)
  let hayFiscal = true;         // false si aún no se ejecutó el archivo 62
  let notasMes = [];            // notas de crédito con fecha en el mes (para los totales)
  let notasPorTrx = {};         // notas de crédito vigentes de cada transacción cargada
  let dgiPend = 0;              // facturas de la DGI cargadas que faltan por revisar
  let recurrentesPend = 0;      // movimientos recurrentes que ya tocan
  let pendMapa = {};            // pendientes abiertos por transacción (comentarios)
  let pendTotal = 0;            // pendientes abiertos de toda la empresa
  const puedeMarcar = empresa.rol !== 'lector';
  const resumen = h('div', { class: 'resumen' });
  const lista = h('div', { class: 'lista-cuentas' });
  const selMes = h('input', { type: 'month', value: mes, required: true });

  async function cargarMes() {
    if (rangoOn) {
      const pf = problemaFechas(fDesde, fHasta);
      if (pf) { toast(pf, 'error'); return; }
    }
    const [d, s] = rangoOn ? [fDesde, diaSiguiente(fHasta)] : rangoMes(mes);
    const consulta = (cols) => {
      let q = db.from('transacciones').select(cols).eq('empresa_id', id);
      q = soloPendientes
        ? q.eq('tipo', 'venta').eq('fiscal_emitida', false).eq('anulada', false)
        : q.gte('fecha', d).lt('fecha', s);
      return q.order('fecha').order('creado_en');
    };
    const base = 'id, tipo, fecha, tercero_id, nombre_tercero, ruc, dv, numero_factura, descripcion, monto_bruto, itbms, monto_neto, forma, cuenta_principal_id, cuenta_contrapartida_id, creado_por, multilinea';
    const fiscal = ', fiscal_emitida, fiscal_numero, fiscal_fecha';
    hayFiscal = true;
    let r = await consulta(base + ', anulada, motivo_anulacion' + fiscal + ', retencion_itbms, aux_principal_id, aux_contra_id, aplica_a_id');
    if (r.error) r = await consulta(base + ', anulada, motivo_anulacion' + fiscal + ', retencion_itbms, aux_principal_id, aux_contra_id');   // sin archivo 85
    if (r.error) r = await consulta(base + ', anulada, motivo_anulacion' + fiscal + ', retencion_itbms');   // sin archivo 77
    if (r.error) r = await consulta(base + ', anulada, motivo_anulacion' + fiscal);   // sin archivo 64
    if (r.error && soloPendientes) { soloPendientes = false; toast('Falta ejecutar el archivo 62 en Supabase.', 'error'); r = await consulta(base + ', anulada, motivo_anulacion'); }
    if (r.error) { hayFiscal = false; r = await consulta(base + ', anulada, motivo_anulacion'); } // sin archivo 62
    if (r.error) r = await consulta(base); // si aún no se ejecutó el archivo 53
    if (r.error) { toast(traducirError(r.error), 'error'); return; }
    filas = r.data;
    // Rango de cuentas: se dejan las transacciones cuya cuenta principal o contrapartida está en el rango
    // (las de varias cuentas se mantienen: su detalle está en el asiento)
    if (hayRangoCuentas(cDesde, cHasta)) {
      const num = (cid) => { const c = cuentas.find((x) => x.id === cid); return c ? c.numero : null; };
      filas = filas.filter((t) => t.multilinea || [t.cuenta_principal_id, t.cuenta_contrapartida_id].some((cid) => cid && enRangoCuenta(num(cid), cDesde, cHasta)));
    }
    selMes.value = mes;
    // Notas de crédito: las del mes (para los totales) y las de cada transacción (para la etiqueta)
    notasMes = []; notasPorTrx = {};
    if (!soloPendientes) {
      const nm = await db.from('notas_credito').select('fecha, monto_bruto, itbms, monto_neto, anulada, transacciones(tipo)')
        .eq('empresa_id', id).eq('anulada', false).gte('fecha', d).lt('fecha', s);
      if (!nm.error) notasMes = nm.data || [];
    }
    if (filas.length) {
      const np = await db.from('notas_credito').select('transaccion_id, monto_neto')
        .eq('empresa_id', id).eq('anulada', false).in('transaccion_id', filas.map((t) => t.id));
      if (!np.error) for (const n of np.data || []) notasPorTrx[n.transaccion_id] = (notasPorTrx[n.transaccion_id] || 0) + Number(n.monto_neto);
    }
    recurrentesPend = await contarPendientes(id);
    dgiPend = (await contarFacturasDgi(id)) || 0;
    pendMapa = (await pendientesAbiertos(id, filas.map((t) => t.id))) || {};
    pendTotal = (await contarPendientesEmpresa(id)) || 0;
    pintar();
  }

  function pintar() {
    btnComent.textContent = pendTotal ? `Pendientes (${pendTotal})` : 'Pendientes';
    btnDgi.textContent = dgiPend ? `Facturas de la DGI (${dgiPend} por revisar)` : 'Facturas de la DGI';
    btnPlantilla.textContent = recurrentesPend ? `⏰ Cargar plantilla del mes (${recurrentesPend})` : 'Cargar plantilla del mes';
    btnPlantilla.className = recurrentesPend ? 'btn btn-peq' : 'btn btn-sec btn-peq';
    btnRec.textContent = recurrentesPend ? `⏰ Movimientos recurrentes (${recurrentesPend} por registrar)` : 'Movimientos recurrentes';
    const suma = (tipos, campoN) => filas.filter((t) => !t.anulada && tipos.includes(t.tipo))
      .reduce((s, t) => s + Number(t[campoN]), 0);
    const vigentes = (tipos) => filas.filter((t) => !t.anulada && tipos.includes(t.tipo)).length;
    const chip = (titulo, valor, n) => h('div', { class: 'chip' }, h('span', { class: 'ayuda' }, titulo + (n !== undefined ? ` (${n})` : '')), h('strong', null, dinero(valor)));
    // Las notas de crédito del mes restan de las ventas o de las compras y gastos
    const notas = (tipos, campoN) => notasMes.filter((n) => n.transacciones && tipos.includes(n.transacciones.tipo))
      .reduce((a, n) => a + Number(n[campoN]), 0);
    const ncVentas = notas(['venta'], 'monto_bruto');
    const ncCompras = notas(['compra_mercancia', 'costo'], 'monto_bruto');
    const ncGastos = notas(['gasto'], 'monto_bruto');
    resumen.replaceChildren(...[
      chip(ncVentas ? 'Ventas (menos notas de crédito)' : 'Ventas', suma(['venta'], 'monto_bruto') - ncVentas, vigentes(['venta'])),
      empresa.contribuyente_itbms ? chip('ITBMS cobrado', suma(['venta'], 'itbms') - notas(['venta'], 'itbms')) : null,
      chip('Cobros', suma(['cobro_cliente'], 'monto_neto'), vigentes(['cobro_cliente'])),
      chip(ncCompras ? 'Compras y costos (menos notas)' : 'Compras y costos', suma(['compra_mercancia', 'costo'], 'monto_bruto') - ncCompras, vigentes(['compra_mercancia', 'costo'])),
      chip(ncGastos ? 'Gastos (menos notas)' : 'Gastos', suma(['gasto'], 'monto_bruto') - ncGastos, vigentes(['gasto'])),
      empresa.contribuyente_itbms ? chip('ITBMS pagado', suma(COMPRAS, 'itbms') - notas(COMPRAS, 'itbms')) : null,
      chip('Pagos', suma(['pago_proveedor'], 'monto_neto'), vigentes(['pago_proveedor'])),
      chip('Otros movimientos', suma(['otro'], 'monto_neto'), vigentes(['otro'])),
      vigentes(['compuesto']) ? chip('Asientos compuestos', suma(['compuesto'], 'monto_neto'), vigentes(['compuesto'])) : null,
      hayFiscal && !soloPendientes ? h('div', { class: 'chip' }, h('span', { class: 'ayuda' }, 'Sin factura fiscal DGI'), h('strong', null, String(filas.filter((t) => !t.anulada && t.tipo === 'venta' && !t.fiscal_emitida).length))) : null
    ].filter(Boolean));
    if (filas.length === 0) {
      lista.replaceChildren(h('p', { class: 'cargando' }, soloPendientes ? 'No hay ventas pendientes de factura fiscal.' : 'No hay transacciones en este mes.'));
      return;
    }
    lista.replaceChildren(...filas.map((t) => h('button', { class: 'trx' + (t.anulada ? ' anulada' : ''), type: 'button', onclick: () => detalle(t) },
      h('div', { class: 'trx-linea' },
        h('span', { class: 'insignia' }, TIPOS_TRX[t.tipo]),
        t.anulada ? h('span', { class: 'insignia aviso' }, 'Anulada') : null,
        pendMapa[t.id] ? h('span', { class: 'insignia aviso' }, 'Pendiente') : null,
        h('span', { class: 'ayuda' }, fechaCorta(t.fecha)),
        t.forma === 'credito' ? h('span', { class: 'insignia aviso' }, 'A crédito') : null,
        ...auxDe(t).map((a) => h('span', { class: 'insignia gris' }, etiquetaAux(a))),
        notasPorTrx[t.id] ? h('span', { class: 'insignia gris' }, `Nota de crédito ${dinero(notasPorTrx[t.id])}`) : null,
        Number(t.retencion_itbms) > 0 ? h('span', { class: 'insignia gris' }, `Retención ${dinero(t.retencion_itbms)}`) : null,
        hayFiscal && t.tipo === 'venta' && !t.anulada
          ? (t.fiscal_emitida
            ? h('span', { class: 'insignia' }, '✔ Fiscal' + (t.fiscal_numero ? ' ' + t.fiscal_numero : ''))
            : h('span', { class: 'insignia aviso' }, 'Falta factura fiscal'))
          : null),
      h('div', { class: 'trx-nom' }, t.nombre_tercero || t.descripcion || '—'),
      h('div', { class: 'trx-montos' },
        h('span', { class: 'ayuda' }, [
          t.numero_factura ? `Fact. ${t.numero_factura}` : null,
          Number(t.itbms) > 0 ? `ITBMS ${dinero(t.itbms)}` : null
        ].filter(Boolean).join(' · ')),
        h('strong', null, dinero(t.monto_neto))))));
  }

  function detalle(t) {
    let cerrar;
    const dato = (etq, val) => val ? h('p', null, h('strong', null, etq + ': '), val) : null;
    const recargar = async () => { cerrar(); await cargarMes(); };
    const puedeCorregir = !soloRegistra || (miId && t.creado_por === miId);   // el auxiliar corrige solo las suyas
    const acciones = !puedeCorregir ? null : barraAcciones({
      editar: t.anulada ? null : () => {
        if (notasPorTrx[t.id]) { toast('Esta factura tiene notas de crédito. Elimínalas antes de editarla.', 'error'); return; }
        {
          db.rpc('lineas_transaccion', { p_transaccion: t.id }).then((r) => {
            if (r.error) { toast(traducirError(r.error), 'error'); return; }
            cerrar(); abrirNueva(t, r.data || []);
          });
          return;
        }
      },
      anular: t.anulada ? null : () => pedirMotivo({
        titulo: 'Anular transacción',
        mensaje: 'Se conserva el registro, pero deja de contar. Se crea un asiento contrario con la misma fecha. Solo se puede si el mes está abierto.',
        alConfirmar: async (motivo) => {
          await rpcOk(db, 'anular_transaccion', { p_transaccion: t.id, p_motivo: motivo });
          toast('Transacción anulada.', 'ok');
          await recargar();
        }
      }),
      eliminar: () => confirmar({
        titulo: 'Eliminar transacción',
        mensaje: 'Se borra la transacción y su asiento contable (y el de anulación, si lo tiene). Solo se puede si el mes está abierto.',
        boton: 'Eliminar',
        alConfirmar: async () => {
          await rpcOk(db, 'eliminar_transaccion', { p_transaccion: t.id });
          toast('Transacción eliminada.', 'ok');
          await recargar();
        }
      })
    });
    const cajaLineas = h('div');
    const cajaAplica = h('div');
    const multi = t.tipo === 'compuesto' || !!t.multilinea;
    if (multi) {
      db.rpc('lineas_transaccion', { p_transaccion: t.id }).then((r) => {
        if (r.error) return;
        cajaLineas.replaceChildren(h('div', { class: 'tabla-scroll' }, h('table', { class: 'tabla estado' },
          h('thead', null, h('tr', null, h('th', null, 'Cuenta'), h('th', null, 'Documento'), h('th', { class: 'num' }, 'Débito'), h('th', { class: 'num' }, 'Crédito'))),
          h('tbody', null, (r.data || []).map((l) => h('tr', null,
            h('td', null, (nombreCuenta[l.cuenta_id] || '') + (l.auxiliar_id && auxPorId()[l.auxiliar_id] ? ' · ' + etiquetaAux(auxPorId()[l.auxiliar_id]) : '')),
            h('td', null, l.documento || ''),
            h('td', { class: 'num' }, Number(l.debito) ? dinero(l.debito) : ''),
            h('td', { class: 'num' }, Number(l.credito) ? dinero(l.credito) : '')))))));
      });
    }
    if (t.aplica_a_id && ['cobro_cliente', 'pago_proveedor'].includes(t.tipo)) {
      db.from('transacciones').select('numero_factura, fecha, descripcion').eq('id', t.aplica_a_id).maybeSingle().then((r) => {
        if (r.data) cajaAplica.replaceChildren(h('p', null, h('strong', null, 'Asignado a la factura: '),
          `${r.data.numero_factura || 'sin número'} del ${fechaCorta(r.data.fecha)}`));
      });
    }
    cerrar = modal(TIPOS_TRX[t.tipo] + (t.anulada ? ' (anulada)' : ''), h('div', null,
      t.anulada ? h('p', { class: 'ayuda' }, 'Anulada' + (t.motivo_anulacion ? ': ' + t.motivo_anulacion : '') + '. No cuenta en informes.') : null,
      dato('Fecha', fechaCorta(t.fecha)),
      dato('Cliente o proveedor', t.nombre_tercero),
      dato('RUC', t.ruc ? `${t.ruc}${t.dv ? ' DV ' + t.dv : ''}` : null),
      dato('Factura', t.numero_factura),
      dato('Descripción', t.descripcion),
      dato('Monto bruto', dinero(t.monto_bruto)),
      Number(t.itbms) > 0 ? dato('ITBMS', dinero(t.itbms)) : null,
      Number(t.retencion_itbms) > 0 ? dato('ITBMS retenido', dinero(t.retencion_itbms)) : null,
      dato('Total', dinero(t.monto_neto)),
      t.tipo === 'compuesto' ? null : dato('Forma de pago', t.forma === 'credito' ? 'A crédito' : 'Al contado'),
      cajaLineas,
      cajaAplica,
      bloqueFiscal(t, recargar),
      bloqueNotasCredito({ t, empresa, miId, puedeRegistrar: puedeMarcar, alCambiar: recargar }),
      panelSoportes({
        empresaId: id, transaccionId: t.id, puedeSubir: puedeMarcar,
        puedeQuitar: (x) => !soloRegistra || (miId && x.creado_por === miId)
      }),
      panelComentarios({ empresaId: id, transaccionId: t.id, rol: empresa.rol, miId, alCambiar: cargarMes }),
      multi ? null : dato('Cuenta principal', nombreCuenta[t.cuenta_principal_id]),
      multi ? null : dato('Auxiliar de la cuenta principal', etiquetaAux(auxPorId()[t.aux_principal_id])),
      multi ? null : dato('Contrapartida', nombreCuenta[t.cuenta_contrapartida_id]),
      multi ? null : dato('Auxiliar de la contrapartida', etiquetaAux(auxPorId()[t.aux_contra_id])),
      acciones));
  }

  // Factura fiscal electrónica de la DGI: marca (ganchito) y número, para ventas
  function bloqueFiscal(t, recargar) {
    if (!hayFiscal || t.tipo !== 'venta' || t.anulada) return null;
    if (t.fiscal_emitida) {
      return h('div', { class: 'bloque-fiscal' },
        h('p', null, h('strong', null, '✔ Factura fiscal DGI emitida'),
          t.fiscal_numero ? ' · N.° ' + t.fiscal_numero : ' · sin número anotado',
          t.fiscal_fecha ? ' · ' + fechaCorta(t.fiscal_fecha) : ''),
        puedeMarcar ? h('div', { class: 'acciones' },
          h('button', { class: 'btn btn-sec btn-peq', type: 'button', onclick: () => formularioFiscal(t, recargar) }, 'Cambiar número'),
          h('button', { class: 'btn btn-sec btn-peq', type: 'button', onclick: () => confirmar({
            titulo: 'Quitar la marca fiscal',
            mensaje: 'La venta volverá a quedar como pendiente de factura fiscal y se borra el número anotado.',
            boton: 'Quitar marca', peligro: false,
            alConfirmar: async () => { await rpcOk(db, 'marcar_fiscal', { p_transaccion: t.id, p_emitida: false, p_numero: null, p_fecha: null }); toast('Marca quitada.', 'ok'); await recargar(); }
          }) }, 'Quitar marca')) : null);
    }
    return h('div', { class: 'bloque-fiscal' },
      h('p', null, h('strong', null, 'Falta la factura fiscal de la DGI'),
        ' Cuando la emitas en el sistema de la DGI, márcala aquí.'),
      puedeMarcar ? h('button', { class: 'btn btn-bloque', type: 'button', onclick: () => formularioFiscal(t, recargar) }, '✔ Ya la emití en la DGI') : null);
  }

  function formularioFiscal(t, recargar) {
    let cerrar;
    const num = h('input', { type: 'text', placeholder: 'Ej.: 0000000123', value: t.fiscal_numero || '' });
    const fec = h('input', { type: 'date', value: t.fiscal_fecha || hoyISO() });
    const ok = h('button', { class: 'btn btn-bloque', type: 'button', onclick: async () => {
      ok.disabled = true;
      try {
        await rpcOk(db, 'marcar_fiscal', { p_transaccion: t.id, p_emitida: true, p_numero: num.value.trim() || null, p_fecha: fec.value || null });
        toast('Factura fiscal marcada.', 'ok');
        cerrar();
        await recargar();
      } catch (e) { ok.disabled = false; toast(traducirError(e), 'error'); }
    } }, 'Guardar');
    cerrar = modal('Factura fiscal de la DGI', h('div', null,
      h('p', { class: 'ayuda' }, 'Anota el número que te dio la DGI. Puedes dejarlo vacío y completarlo después.'),
      campo('Número de factura fiscal', num),
      campo('Fecha de emisión', fec),
      ok,
      h('button', { class: 'btn btn-sec btn-bloque', type: 'button', onclick: () => cerrar() }, 'Cancelar')));
  }

  function abrirNueva(editando, lineasIni, previa) {
    const st = {
      tipo: 'gasto', fecha: hoyISO(), tercero: '', factura: '', descripcion: '', bruto: '',
      modoItbms: '7', itbmsManual: '', forma: 'contado', principal: '', contra: '', todas: false,
      lectura: null, nuevoTercero: null, duplicada: null, retencion: '', soporte: null,
      auxP: '', auxC: '', aplicaA: '', aplicaTxt: '', lineas: [], multi: false
    };
    const cuerpo = h('div');
    let cerrar;
    let totalEl; let itbmsEl;

    const esMulti = () => st.tipo === 'compuesto' || st.multi;
    const esFactura = () => FACTURAS.includes(st.tipo);
    const llevaItbms = () => !!empresa.contribuyente_itbms && esFactura();
    const esCredito = () => esFactura() && st.forma === 'credito';
    // Retención del ITBMS: solo empresas contribuyentes; en ventas y compras a crédito se anota al cobrar o pagar
    const llevaRetencion = () => !!empresa.contribuyente_itbms && st.tipo !== 'otro' && !esCredito();

    function nuevaLinea() { return { cuenta: '', aux: '', documento: '', debito: '', credito: '' }; }

    function porDefecto() {
      st.multi = false;
      st.lectura = null;
      st.duplicada = null;
      st.nuevoTercero = null;
      st.retencion = '';
      st.forma = 'contado';
      st.tercero = '';
      st.principal = '';
      st.auxP = '';
      st.auxC = '';
      st.aplicaA = '';
      st.aplicaTxt = '';
      st.lineas = [nuevaLinea(), nuevaLinea()];
      st.contra = clave.caja || '';
      st.modoItbms = '7';
      if (st.tipo === 'compra_mercancia') st.principal = clave.inventario || '';
      if (st.tipo === 'cobro_cliente') st.principal = clave.cxc || '';
      if (st.tipo === 'pago_proveedor') st.principal = clave.cxp || '';
      if (st.tipo === 'otro') st.contra = '';
    }
    porDefecto();
    if (previa) { st.tipo = previa.tipo; porDefecto(); }
    if (editando) {
      st.tipo = editando.tipo; st.fecha = editando.fecha;
      porDefecto();
      st.tercero = editando.tercero_id || '';
      if (st.tercero && !terceros.some((x) => x.id === st.tercero)) {
        terceros.push({ id: st.tercero, razon_social: editando.nombre_tercero || '(inactivo)', ruc: editando.ruc, dv: editando.dv, tipo: 'ambos', activo: false });
      }
      st.factura = editando.numero_factura || '';
      st.descripcion = editando.descripcion || '';
      st.bruto = String(editando.monto_bruto);
      st.forma = editando.forma;
      st.principal = editando.cuenta_principal_id;
      st.contra = (editando.forma === 'credito' && FACTURAS.includes(editando.tipo)) ? '' : editando.cuenta_contrapartida_id;
      if (Number(editando.itbms) > 0) { st.modoItbms = 'm'; st.itbmsManual = String(editando.itbms); } else st.modoItbms = '0';
      st.retencion = Number(editando.retencion_itbms) > 0 ? String(editando.retencion_itbms) : '';
      st.auxP = editando.aux_principal_id || '';
      st.auxC = editando.aux_contra_id || '';
      st.todas = true;
      st.aplicaA = editando.aplica_a_id || '';
      if (st.aplicaA) st.aplicaTxt = 'factura asignada';
      st.multi = editando.tipo !== 'compuesto' && !!editando.multilinea;
      if (lineasIni && lineasIni.length) {
        st.lineas = lineasIni.map((l) => ({
          cuenta: l.cuenta_id, aux: l.auxiliar_id || '', documento: l.documento || '',
          debito: Number(l.debito) > 0 ? String(l.debito) : '', credito: Number(l.credito) > 0 ? String(l.credito) : ''
        }));
      }
    }

    function principales() {
      if (st.todas || st.tipo === 'otro' || esMulti()) return cuentas;
      const filtros = {
        venta: (c) => c.tipo === 'ingreso',
        compra_mercancia: (c) => c.numero.startsWith('1.1.05.') || c.tipo === 'costo',
        costo: (c) => c.tipo === 'costo',
        gasto: (c) => c.tipo === 'gasto' || c.tipo === 'extraordinario',
        cobro_cliente: (c) => c.numero.startsWith('1.1.02.'),
        pago_proveedor: (c) => c.numero.startsWith('2.1.01.')
      };
      return cuentas.filter(filtros[st.tipo]);
    }
    function contrapartidas() {
      if (st.todas || st.tipo === 'otro' || esMulti()) return cuentas;
      return cuentas.filter((c) => c.numero.startsWith('1.1.01.'));
    }
    // Cuenta de la contrapartida: la elegida o, si es a crédito, clientes o proveedores
    function cuentaContra() {
      if (esCredito()) return cuentaPorId[st.tipo === 'venta' ? clave.cxc : clave.cxp] || null;
      return cuentaPorId[st.contra] || null;
    }
    function tercerosVisibles() {
      if (esMulti()) return terceros;
      const quiere = ['venta', 'cobro_cliente'].includes(st.tipo) ? 'cliente' : 'proveedor';
      return terceros.filter((t) => t.tipo === quiere || t.tipo === 'ambos');
    }

    function itbmsValor() {
      if (!llevaItbms()) return 0;
      if (st.modoItbms === 'm') return Math.max(0, Number(st.itbmsManual) || 0);
      const b = Number(st.bruto) || 0;
      return Math.round(b * Number(st.modoItbms)) / 100;
    }
    function actualizarTotales() {
      if (!totalEl) return;
      const b = Number(st.bruto) || 0;
      const i = itbmsValor();
      if (itbmsEl && st.modoItbms !== 'm') itbmsEl.value = i.toFixed(2);
      totalEl.textContent = dinero(b + i);
    }

    // Pasa lo leído de la factura al formulario; el usuario lo revisa antes de registrar
    // Averigua si una de las partes de la factura es la propia empresa (por RUC o por nombre)
    const normR = (v) => String(v || '').replace(/[\s.\-]/g, '').toUpperCase();
    const normN = (v) => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/[^A-Za-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim().toUpperCase();
    // Si la transacción nació de la bandeja de la DGI, la fila sale de pendientes y queda ligada a lo registrado
    async function cerrarFacturaDgi(transaccionId) {
      if (!previa || editando || !transaccionId) return;
      const r = await db.rpc('marcar_factura_dgi', { p_id: previa.f.id, p_estado: 'registrada', p_transaccion: transaccionId, p_nota: null });
      if (r.error) toast('Se registró, pero la factura no salió de pendientes: ' + traducirError(r.error), 'error');
    }

    function esLaEmpresa(p) {
      if (!p) return false;
      if (empresa.ruc && p.ruc && normR(empresa.ruc) === normR(p.ruc)) return true;
      const a = normN(empresa.razon_social), b = normN(p.nombre);
      return a.length >= 6 && b.length >= 6 && (a === b || a.includes(b) || b.includes(a));
    }

    function aplicarLectura(d) {
      // La parte que se captura la decide el tipo de transacción elegido:
      //  - venta y cobro a cliente: el CLIENTE de la factura (receptor)
      //  - gasto, compra de mercancía, costo y pago a proveedor: el EMISOR
      //  - otro movimiento: la otra parte distinta de la propia empresa
      let avisoRol = '';
      const eE = esLaEmpresa(d.emisor), eR = esLaEmpresa(d.receptor);
      let usarReceptor;
      if (['venta', 'cobro_cliente'].includes(st.tipo)) usarReceptor = true;
      else if (st.tipo === 'otro') usarReceptor = eE && !eR;
      else usarReceptor = false;
      const otra = usarReceptor ? d.receptor : d.emisor;
      if (usarReceptor && eR && !eE) avisoRol = 'Ojo: según la factura, tu empresa es el cliente (receptor). Si es una compra o un gasto, cambia el tipo de transacción y vuelve a leer la factura.';
      if (!usarReceptor && eE && !eR && st.tipo !== 'otro') avisoRol = 'Ojo: según la factura, tu empresa es la que emitió. Si es una venta o un cobro, cambia el tipo de transacción y vuelve a leer la factura.';
      if (d.fecha) st.fecha = d.fecha;
      if (d.numero_factura) st.factura = d.numero_factura;
      if (d.descripcion) st.descripcion = d.descripcion;

      const itbms = Number(d.itbms) || 0;
      if (llevaItbms()) {
        let sub = d.subtotal;
        if (sub === null && d.total !== null) sub = Math.round((d.total - itbms) * 100) / 100;
        if (sub !== null) st.bruto = String(sub);
        if (itbms > 0) { st.modoItbms = 'm'; st.itbmsManual = itbms.toFixed(2); } else { st.modoItbms = '0'; }
      } else if (d.total !== null) {
        st.bruto = String(d.total);
      } else if (d.subtotal !== null) {
        st.bruto = String(Math.round((d.subtotal + itbms) * 100) / 100);
      }

      st.nuevoTercero = null;
      if (otra && (otra.ruc || otra.nombre)) {
        const norm = (v) => String(v || '').replace(/[\s.]/g, '').toUpperCase();
        const hallado = (st.tipo === 'otro' ? terceros : tercerosVisibles()).find((t) => t.ruc && otra.ruc && norm(t.ruc) === norm(otra.ruc) &&
          (!t.dv || !otra.dv || norm(t.dv) === norm(otra.dv)));
        if (hallado) st.tercero = hallado.id;
        else st.nuevoTercero = otra;
      }
      if (d.cuenta_sugerida) {
        const c = principales().find((x) => x.numero === d.cuenta_sugerida);
        if (c) st.principal = c.id;
      }
      if (d.forma === 'credito' && esFactura()) st.forma = 'credito';
      st.lectura = d;
      st.duplicada = null;
      pintarForm();
      if (avisoRol) toast(avisoRol, 'info');
      if (d.cufe && !editando) {
        db.rpc('cufe_existe', { p_empresa: id, p_cufe: d.cufe }).then((r) => {
          if (!r.error && r.data && st.lectura === d) { st.duplicada = r.data; pintarForm(); }
        });
      }
    }

    function bloqueLectura() {
      if (!st.lectura) return null;
      const d = st.lectura;
      const rolTercero = ['venta', 'cobro_cliente'].includes(st.tipo) ? 'cliente' : 'proveedor';
      return h('div', { class: 'aviso-lectura' },
        h('strong', null, 'Datos leídos de la factura. Revísalos antes de registrar.'),
        st.duplicada ? h('p', { class: 'error-texto' }, `Esta factura electrónica ya está registrada: ${st.duplicada}. No se puede registrar dos veces.`) : null,
        d.confianza !== 'alta' ? h('p', null, `Confianza de la lectura: ${d.confianza}.`) : null,
        d.observaciones ? h('p', null, d.observaciones) : null,
        st.nuevoTercero && !puedeTerceros ? h('p', { class: 'ayuda' }, `${st.nuevoTercero.nombre || 'Este contacto'} no está en la lista. Pídele al administrador que lo agregue, o registra sin contacto.`) : null,
        st.nuevoTercero && puedeTerceros ? h('div', null,
          h('p', null, `No encontré a ${st.nuevoTercero.nombre || 'este contacto'}${st.nuevoTercero.ruc ? ' (RUC ' + st.nuevoTercero.ruc + ')' : ''} entre tus clientes y proveedores.`),
          h('button', {
            class: 'btn btn-peq', type: 'button',
            onclick: () => abrirTercero(id, null, rolTercero, (fila) => {
              terceros.push(fila);
              st.tercero = fila.id;
              st.nuevoTercero = null;
              pintarForm();
            }, { razon_social: st.nuevoTercero.nombre, ruc: st.nuevoTercero.ruc, dv: st.nuevoTercero.dv, direccion: st.nuevoTercero.direccion })
          }, 'Crear con los datos de la factura')) : null,
        d.items && d.items.length ? h('p', { class: 'ayuda' }, `La factura tiene ${d.items.length} renglón(es) de detalle.`) : null);
    }

    const opcionesCuentas = (lista, vacio) => [
      h('option', { value: '' }, vacio),
      ...lista.map((c) => h('option', { value: c.id }, `${c.numero} · ${c.nombre}`))
    ];

    async function guardar(ev) {
      ev.preventDefault();
      if (esMulti()) return guardarCompuesto();
      const bruto = Number(st.bruto);
      if (!(bruto > 0)) { toast('Escribe un monto mayor que cero.', 'error'); return; }
      if (!st.principal) { toast('Elige la cuenta principal.', 'error'); return; }
      if (!esCredito() && !st.contra) { toast('Elige la cuenta de caja, banco o contrapartida.', 'error'); return; }
      if ((esCredito() || ['cobro_cliente', 'pago_proveedor'].includes(st.tipo)) && !st.tercero) {
        toast('Elige el cliente o proveedor.', 'error');
        return;
      }
      if (st.duplicada && !editando) { toast('Esta factura electrónica ya está registrada.', 'error'); return; }
      boton.disabled = true;
      const { data: nuevoId, error } = await db.rpc(editando ? 'editar_transaccion' : 'registrar_transaccion', {
        ...(editando ? { p_transaccion: editando.id } : { p_empresa: id }),
        p_tipo: st.tipo,
        p_fecha: st.fecha,
        p_tercero_id: st.tercero || null,
        p_numero_factura: texto(st.factura),
        p_descripcion: texto(st.descripcion),
        p_monto_bruto: bruto,
        p_itbms: itbmsValor(),
        p_cuenta_principal: st.principal,
        p_cuenta_contrapartida: esCredito() ? null : (st.contra || null),
        p_forma: esFactura() ? st.forma : 'contado',
        p_retencion: llevaRetencion() ? Math.max(0, Number(st.retencion) || 0) : 0
      });
      boton.disabled = false;
      if (error) { toast(traducirError(error), 'error'); return; }
      if (nuevoId && !auxDatos.falta && (st.auxP || st.auxC || editando)) {
        const fa = await db.rpc('fijar_auxiliares', { p_transaccion: nuevoId, p_aux_principal: st.auxP || null, p_aux_contra: st.auxC || null });
        if (fa.error) toast('Se registró, pero no se pudo guardar el auxiliar: ' + traducirError(fa.error), 'error');
      }
      if (nuevoId && ['cobro_cliente', 'pago_proveedor'].includes(st.tipo) && (st.aplicaA || (editando && editando.aplica_a_id))) {
        const ap = await db.rpc('fijar_aplicacion', { p_transaccion: nuevoId, p_factura: st.aplicaA || null });
        if (ap.error) toast('Se registró, pero no se pudo asignar a la factura: ' + traducirError(ap.error), 'error');
      }
      if (!editando && st.lectura && st.lectura.cufe && nuevoId) {
        const c = await db.rpc('asignar_cufe', { p_transaccion: nuevoId, p_cufe: st.lectura.cufe });
        if (c.error) toast('Se registró, pero no se pudo guardar el código de la factura electrónica: ' + traducirError(c.error), 'error');
      }
      if (!editando && st.soporte && nuevoId) {
        try { await subirSoporte({ empresaId: id, transaccionId: nuevoId, archivo: st.soporte }); }
        catch (e) { toast('Se registró, pero no se pudo guardar el archivo adjunto: ' + traducirError(e), 'error'); }
      }
      toast(editando ? 'Cambios guardados.' : 'Transacción registrada con su asiento contable.', 'ok');
      await cerrarFacturaDgi(nuevoId);
      cerrar();
      mes = st.fecha.slice(0, 7);
      await cargarMes();
      if (previa) abrirBandeja();
    }

    // ----- Varias cuentas: cualquier tipo de transacción puede llevar más de dos líneas -----
    function lineasDesdeSimple() {
      const b = Math.round((Number(st.bruto) || 0) * 100) / 100;
      if (!(b > 0) || !st.principal) return null;
      const i = itbmsValor();
      const contra = esCredito() ? (st.tipo === 'venta' ? clave.cxc : clave.cxp) : st.contra;
      if (!contra) return null;
      const L = (cuenta, debito, credito, aux) => ({ cuenta, aux: aux || '', debito: debito ? String(debito) : '', credito: credito ? String(credito) : '' });
      const t = Math.round((b + i) * 100) / 100;
      if (st.tipo === 'venta') return [L(contra, t, 0, st.auxC), L(st.principal, 0, b, st.auxP), ...(i > 0 && clave.itbms_cobrado ? [L(clave.itbms_cobrado, 0, i)] : [])];
      if (['compra_mercancia', 'costo', 'gasto'].includes(st.tipo)) return [L(st.principal, b, 0, st.auxP), ...(i > 0 && clave.itbms_pagado ? [L(clave.itbms_pagado, i, 0)] : []), L(contra, 0, t, st.auxC)];
      return [L(st.principal, b, 0, st.auxP), L(contra, 0, b, st.auxC)];
    }
    function switchMulti() {
      return h('label', { class: 'check' },
        h('input', {
          type: 'checkbox', checked: !!st.multi,
          onchange: (e) => {
            st.multi = e.target.checked;
            if (st.multi && !lineasUsadas().length) {
              const ini = lineasDesdeSimple();
              if (ini) st.lineas = ini;
            }
            pintarForm();
          }
        }),
        ' Usar varias cuentas (más de dos líneas)');
    }

    // ----- Asiento compuesto: tantas cuentas como haga falta -----
    function lineasUsadas() { return st.lineas.filter((l) => l.cuenta || l.debito || l.credito); }
    function sumasCompuesto() {
      let d = 0; let c = 0;
      lineasUsadas().forEach((l) => { d += Number(l.debito || 0); c += Number(l.credito || 0); });
      return [Math.round(d * 100) / 100, Math.round(c * 100) / 100];
    }
    async function guardarCompuesto() {
      const us = lineasUsadas();
      if (us.length < 2) { toast('Un asiento necesita al menos dos líneas.', 'error'); return; }
      for (const l of us) {
        const d = Number(l.debito || 0); const c = Number(l.credito || 0);
        if (!l.cuenta) { toast('Hay una línea sin cuenta.', 'error'); return; }
        if ((d > 0) === (c > 0)) { toast('Cada línea lleva débito o crédito, no los dos ni ninguno.', 'error'); return; }
      }
      const [d, c] = sumasCompuesto();
      if (d !== c) { toast(`El asiento no cuadra: débitos ${dinero(d)} y créditos ${dinero(c)}.`, 'error'); return; }
      boton.disabled = true;
      const lineas = us.map((l) => ({ cuenta_id: l.cuenta, auxiliar_id: l.aux || null, documento: (l.documento || '').trim() || null, debito: Number(l.debito || 0), credito: Number(l.credito || 0) }));
      const comunes = { p_fecha: st.fecha, p_tercero_id: st.tercero || null, p_numero: texto(st.factura), p_descripcion: texto(st.descripcion), p_lineas: lineas, p_tipo: st.tipo };
      const { data: nuevoId, error } = await db.rpc(editando ? 'editar_transaccion_compuesta' : 'registrar_transaccion_compuesta',
        editando ? { p_transaccion: editando.id, ...comunes } : { p_empresa: id, ...comunes });
      boton.disabled = false;
      if (error) { toast(traducirError(error), 'error'); return; }
      if (!editando && st.soporte && nuevoId) {
        try { await subirSoporte({ empresaId: id, transaccionId: nuevoId, archivo: st.soporte }); }
        catch (e) { toast('Se registró, pero no se pudo guardar el archivo adjunto: ' + traducirError(e), 'error'); }
      }
      if (!editando && st.lectura && st.lectura.cufe && nuevoId) {
        const c = await db.rpc('asignar_cufe', { p_transaccion: nuevoId, p_cufe: st.lectura.cufe });
        if (c.error) toast('Se registró, pero no se pudo guardar el código de la factura electrónica: ' + traducirError(c.error), 'error');
      }
      toast(editando ? 'Cambios guardados.' : (st.tipo === 'compuesto' ? 'Asiento compuesto registrado.' : 'Registrado.'), 'ok');
      await cerrarFacturaDgi(nuevoId);
      cerrar();
      mes = st.fecha.slice(0, 7);
      await cargarMes();
      if (previa) abrirBandeja();
    }

    function pintarCompuesto() {
      totalEl = null; itbmsEl = null;
      const tipoSel = h('select', { value: st.tipo, onchange: (e) => { if (st.tipo === 'compuesto') st.multi = true; st.tipo = e.target.value; if (st.tipo === 'compuesto') st.multi = false; pintarForm(); } },
        Object.entries(TIPOS_TRX).map(([v, n]) => h('option', { value: v }, n)));
      const tot = h('p', { class: 'total-neto' });
      const pintarTot = () => {
        const [d, c] = sumasCompuesto();
        const dif = Math.round((d - c) * 100) / 100;
        tot.textContent = `Débitos ${dinero(d)} · Créditos ${dinero(c)}` + (dif === 0 ? (d > 0 ? ' · Cuadrado' : '') : ` · Diferencia ${dinero(Math.abs(dif))}`);
      };
      const monto = (clase, ph, l) => h('input', {
        type: 'number', step: '0.01', min: '0', inputmode: 'decimal', placeholder: ph, value: l[clase],
        oninput: (e) => { l[clase] = e.target.value; pintarTot(); }
      });
      const cajas = st.lineas.map((l, i) => h('div', { class: 'linea-ajuste' },
        h('select', { value: l.cuenta, onchange: (e) => { l.cuenta = e.target.value; l.aux = ''; pintarForm(); } },
          opcionesCuentas(cuentas, 'Elegir cuenta…')),
        campoAuxiliar({
          empresaId: id, rol: empresa.rol, etiqueta: 'Auxiliar (opcional)', cuenta: cuentaPorId[l.cuenta],
          datos: auxDatos, valor: l.aux, alCambiar: (v) => { l.aux = v; }, redibujar: pintarForm
        }),
        h('div', { class: 'par-montos' }, monto('debito', 'Débito', l), monto('credito', 'Crédito', l)),
        h('input', { type: 'text', placeholder: 'N.º de documento de esta línea (opcional)', value: l.documento || '', oninput: (e) => { l.documento = e.target.value; } }),
        h('button', {
          class: 'btn btn-sec btn-peq', type: 'button',
          onclick: () => {
            if (st.lineas.length <= 2) { toast('Un asiento necesita al menos dos líneas.', 'error'); return; }
            st.lineas.splice(i, 1); pintarForm();
          }
        }, 'Quitar línea')));
      boton = h('button', { class: 'btn btn-bloque', type: 'submit' }, editando ? 'Guardar cambios' : 'Registrar');
      cuerpo.replaceChildren(h('form', { onsubmit: (ev) => { ev.preventDefault(); guardarCompuesto(); } },
        campo('Tipo de transacción', tipoSel),
        st.tipo === 'compuesto' ? null : switchMulti(),
        h('p', { class: 'ayuda' }, st.tipo === 'compuesto'
          ? 'Para operaciones que tocan más de dos cuentas sin ser una venta, compra o gasto. Los débitos deben ser iguales a los créditos.'
          : 'Armas el asiento línea por línea, pero la transacción sigue siendo ' + (TIPOS_TRX[st.tipo] || '').toLowerCase() + ': conserva su tipo, su ITBMS y su lugar en los informes. Los débitos deben ser iguales a los créditos.'),
        campo('Fecha', h('input', { type: 'date', required: true, value: st.fecha, onchange: (e) => { st.fecha = e.target.value; } })),
        campo('Cliente o proveedor (opcional)', h('select', { value: st.tercero, onchange: (e) => { st.tercero = e.target.value; } },
          h('option', { value: '' }, '(sin registrar)'),
          terceros.map((t) => h('option', { value: t.id }, `${t.razon_social}${t.ruc ? ' · ' + t.ruc : ''}`))),
        'Se anota en las líneas de clientes y de proveedores.'),
        campo('Número de documento general', h('input', { type: 'text', value: st.factura, oninput: (e) => { st.factura = e.target.value; } }),
          'Lo usan las líneas que no tengan su propio número.'),
        campo('Descripción breve', h('input', { type: 'text', value: st.descripcion, oninput: (e) => { st.descripcion = e.target.value; } })),
        h('div', { class: 'grupo' }, h('h3', null, 'Líneas'),
          h('p', { class: 'ayuda' }, 'Cada línea puede llevar su número de documento. Si cobraste una parte en efectivo y el resto queda por cobrar, pon en Caja el número de la factura fiscal y en Clientes una referencia provisional (por ejemplo REF-001). Cuando emitas la factura fiscal del saldo, edita el asiento y cambia la referencia por el número real. Por cobrar y el Estado de cuenta muestran el número de la línea de Clientes.'), ...cajas,
          h('button', { class: 'btn btn-sec btn-peq', type: 'button', onclick: () => { st.lineas.push(nuevaLinea()); pintarForm(); } }, '+ Agregar línea')),
        tot,
        boton));
      pintarTot();
    }

    // ----- Lupa: elegir la factura a la que se asigna el cobro o el pago -----
    async function abrirLupa() {
      if (!st.tercero) { toast('Primero elige el ' + (st.tipo === 'cobro_cliente' ? 'cliente.' : 'proveedor.'), 'error'); return; }
      const r = await db.rpc('cartera_detalle', { p_empresa: id, p_tipo: st.tipo === 'cobro_cliente' ? 'cliente' : 'proveedor', p_fecha: st.fecha || hoyISO() });
      if (r.error) { toast(traducirError(r.error), 'error'); return; }
      const lista = (r.data || []).filter((x) => x.tercero_id === st.tercero)
        .sort((a, b) => (a.fecha < b.fecha ? -1 : a.fecha > b.fecha ? 1 : 0));
      let cerrarLupa;
      const cuerpoLupa = lista.length
        ? h('div', null,
          h('p', { class: 'ayuda' }, 'Facturas pendientes desde la más antigua. Toca la que recibirá este ' + (st.tipo === 'cobro_cliente' ? 'cobro.' : 'pago.')),
          ...lista.map((x) => h('button', {
            class: 'trx', type: 'button',
            onclick: () => {
              st.factura = x.numero_factura || st.factura;
              st.aplicaA = x.transaccion_id;
              st.aplicaTxt = `${x.numero_factura || 'sin número'} (saldo ${dinero(x.saldo)})`;
              cerrarLupa(); pintarForm();
            }
          },
          h('div', { class: 'trx-linea' }, h('span', { class: 'insignia' }, x.numero_factura || 'Sin número'),
            h('span', { class: 'ayuda' }, fechaCorta(x.fecha)), h('span', { class: 'ayuda' }, `${x.dias} días`)),
          h('div', { class: 'trx-montos' }, h('span', { class: 'ayuda' }, `Original ${dinero(x.monto_original)}`), h('strong', null, 'Saldo ' + dinero(x.saldo))))))
        : h('p', { class: 'ayuda' }, 'Este ' + (st.tipo === 'cobro_cliente' ? 'cliente' : 'proveedor') + ' no tiene facturas pendientes a crédito.');
      cerrarLupa = modal('Facturas pendientes', cuerpoLupa);
    }

    let boton;
    function pintarForm() {
      const lp = principales();
      if (st.principal && !lp.some((c) => c.id === st.principal)) st.principal = '';
      const lc = contrapartidas();
      if (st.contra && !lc.some((c) => c.id === st.contra) && st.tipo !== 'otro') st.contra = '';
      const lt = tercerosVisibles();
      if (st.tercero && !lt.some((t) => t.id === st.tercero)) st.tercero = '';
      // El auxiliar debe ser de la cuenta que está elegida
      const cCon = cuentaContra();
      const auxOk = (idAux, cta) => !idAux || (cta && auxDatos.lista.some((a) => a.id === idAux && a.cuenta_id === cta.id));
      if (!auxOk(st.auxP, cuentaPorId[st.principal])) st.auxP = '';
      if (!auxOk(st.auxC, cCon)) st.auxC = '';
      if (esMulti()) { pintarCompuesto(); return; }

      const etqPrincipal = {
        venta: 'Cuenta de ingreso', compra_mercancia: 'Cuenta de inventario o compras',
        costo: 'Cuenta de costo', gasto: 'Cuenta de gasto',
        cobro_cliente: 'Cuenta por cobrar (clientes)', pago_proveedor: 'Cuenta por pagar (proveedores)',
        otro: 'Cuenta del DEBE'
      }[st.tipo];
      const etqContra = st.tipo === 'otro' ? 'Cuenta del HABER'
        : ['venta', 'cobro_cliente'].includes(st.tipo) ? 'Cuenta donde se cobra (caja o banco)'
        : 'Cuenta de donde se paga (caja o banco)';

      const tipoSel = h('select', {
        value: st.tipo,
        onchange: (e) => { st.tipo = e.target.value; porDefecto(); if (previa) aplicarLectura(previa.d); else pintarForm(); }
      }, Object.entries(TIPOS_TRX).map(([v, n]) => h('option', { value: v }, n)));

      const brutoIn = h('input', {
        type: 'number', inputmode: 'decimal', step: '0.01', min: '0', required: true,
        value: st.bruto, placeholder: '0.00',
        oninput: (e) => { st.bruto = e.target.value; actualizarTotales(); }
      });

      itbmsEl = null;
      let bloqueItbms = null;
      if (llevaItbms()) {
        const modo = h('select', {
          value: st.modoItbms,
          onchange: (e) => { st.modoItbms = e.target.value; pintarForm(); }
        },
          h('option', { value: '7' }, 'Gravable 7%'),
          h('option', { value: '10' }, 'Gravable 10%'),
          h('option', { value: '15' }, 'Gravable 15%'),
          h('option', { value: '0' }, 'Exento'),
          h('option', { value: 'm' }, 'Monto manual'));
        itbmsEl = h('input', {
          type: 'number', inputmode: 'decimal', step: '0.01', min: '0',
          value: st.modoItbms === 'm' ? st.itbmsManual : itbmsValor().toFixed(2),
          readonly: st.modoItbms !== 'm',
          oninput: (e) => { st.itbmsManual = e.target.value; actualizarTotales(); }
        });
        bloqueItbms = h('div', { class: 'grupo' },
          h('h3', null, 'ITBMS'),
          campo('¿Se cobra o se paga ITBMS?', modo, 'Elige exento si la operación no lleva impuesto.'),
          campo('Monto del ITBMS', itbmsEl));
      } else if (esFactura()) {
        bloqueItbms = h('p', { class: 'ayuda' },
          'Esta empresa no es contribuyente del ITBMS: escribe el monto total de la factura.');
      }

      const etqRetencion = {
        venta: 'ITBMS que tu cliente te retuvo', compra_mercancia: 'ITBMS que tú retienes al proveedor',
        costo: 'ITBMS que tú retienes al proveedor', gasto: 'ITBMS que tú retienes al proveedor',
        cobro_cliente: 'ITBMS que el cliente te retuvo en este cobro', pago_proveedor: 'ITBMS que retienes en este pago'
      }[st.tipo];
      const bloqueRetencion = llevaRetencion() ? campo(etqRetencion + ' (opcional)',
        h('input', {
          type: 'number', inputmode: 'decimal', step: '0.01', min: '0', placeholder: '0.00', value: st.retencion,
          oninput: (e) => { st.retencion = e.target.value; }
        }),
        'Solo si hubo retención del impuesto. No puede pasar del ITBMS de la factura.') : null;

      totalEl = h('strong', null, '0.00');
      boton = h('button', { class: 'btn btn-bloque', type: 'submit' }, editando ? 'Guardar cambios' : 'Registrar');

      const formaSel = esFactura() ? h('select', {
        value: st.forma,
        onchange: (e) => { st.forma = e.target.value; pintarForm(); }
      }, h('option', { value: 'contado' }, 'Al contado'), h('option', { value: 'credito' }, 'A crédito')) : null;

      const terceroSel = st.tipo === 'otro' ? null : h('div', null,
        campo(['venta', 'cobro_cliente'].includes(st.tipo) ? 'Cliente' : 'Proveedor',
          h('select', { value: st.tercero, onchange: (e) => { st.tercero = e.target.value; } },
            h('option', { value: '' }, '(sin registrar)'),
            lt.map((t) => h('option', { value: t.id }, `${t.razon_social}${t.ruc ? ' · ' + t.ruc : ''}`)))),
        !puedeTerceros ? null : h('button', {
          class: 'enlace', type: 'button',
          onclick: () => abrirTercero(id, null, ['venta', 'cobro_cliente'].includes(st.tipo) ? 'cliente' : 'proveedor', (fila) => {
            terceros.push(fila);
            st.tercero = fila.id;
            pintarForm();
          })
        }, '+ Agregar cliente o proveedor'));

      cuerpo.replaceChildren(h('form', { onsubmit: guardar },
        campo('Tipo de transacción', tipoSel),
        st.tipo === 'otro' ? null : switchMulti(),
        esFactura() ? panelEscaneo({
          alArchivo: (a) => { if (!editando && /^(image\/|application\/pdf)/.test(a.type || '')) st.soporte = a; },
          obtenerContexto: () => ({
            rol: ['venta', 'cobro_cliente'].includes(st.tipo) ? 'cliente' : 'proveedor',
            contribuyente: !!empresa.contribuyente_itbms,
            cuentas: principales().filter((c) => c.acepta_movimientos !== false).slice(0, 150)
              .map((c) => `${c.numero} ${c.nombre}`)
          }),
          obtenerEmpresa: () => ({ ruc: empresa.ruc, dv: empresa.dv, razon_social: empresa.razon_social }),
          alLeer: aplicarLectura
        }) : null,
        bloqueLectura(),
        campo('Fecha', h('input', { type: 'date', required: true, value: st.fecha, onchange: (e) => { st.fecha = e.target.value; } })),
        terceroSel,
        esFactura() || st.tipo === 'cobro_cliente' || st.tipo === 'pago_proveedor'
          ? (['cobro_cliente', 'pago_proveedor'].includes(st.tipo)
            ? h('div', null,
              campo('Número de factura o documento',
                h('div', { class: 'par-lupa' },
                  h('input', { type: 'text', value: st.factura, oninput: (e) => { st.factura = e.target.value; } }),
                  h('button', { class: 'btn btn-sec btn-peq', type: 'button', 'aria-label': 'Buscar factura', onclick: abrirLupa }, '🔍')),
                'Toca la lupa para ver las facturas pendientes y escoger la que recibe este ' + (st.tipo === 'cobro_cliente' ? 'cobro.' : 'pago.')),
              st.aplicaA ? h('p', { class: 'ayuda' }, `Asignado a la factura ${st.aplicaTxt}. `,
                h('button', { class: 'enlace', type: 'button', onclick: () => { st.aplicaA = ''; st.aplicaTxt = ''; pintarForm(); } }, 'Quitar asignación'))
                : h('p', { class: 'ayuda' }, 'Sin asignar: se aplica a las facturas más antiguas.'))
            : campo('Número de factura o documento', h('input', { type: 'text', value: st.factura, oninput: (e) => { st.factura = e.target.value; } })))
          : null,
        campo('Descripción breve', h('input', { type: 'text', value: st.descripcion, oninput: (e) => { st.descripcion = e.target.value; } })),
        campo(llevaItbms() ? 'Monto bruto (sin ITBMS)' : 'Monto', brutoIn),
        bloqueItbms,
        bloqueRetencion,
        h('p', { class: 'total-linea' }, 'Total: ', totalEl),
        formaSel ? campo('Forma de pago', formaSel) : null,
        campo(etqPrincipal, h('select', { value: st.principal, onchange: (e) => { st.principal = e.target.value; st.auxP = ''; pintarForm(); } },
          opcionesCuentas(lp, 'Elige una cuenta'))),
        campoAuxiliar({
          empresaId: id, rol: empresa.rol, etiqueta: 'Auxiliar de la cuenta principal', cuenta: cuentaPorId[st.principal],
          datos: auxDatos, valor: st.auxP, alCambiar: (v) => { st.auxP = v; }, redibujar: pintarForm
        }),
        esCredito()
          ? h('p', { class: 'ayuda' }, 'A crédito: se registra en clientes o proveedores automáticamente.')
          : campo(etqContra, h('select', { value: st.contra, onchange: (e) => { st.contra = e.target.value; st.auxC = ''; pintarForm(); } },
            opcionesCuentas(lc, 'Elige una cuenta'))),
        campoAuxiliar({
          empresaId: id, rol: empresa.rol,
          etiqueta: esCredito() ? (st.tipo === 'venta' ? 'Auxiliar de Clientes (a quién se le vende)' : 'Auxiliar de Proveedores (a quién se le compra)') : 'Auxiliar de la contrapartida',
          cuenta: cuentaContra(), datos: auxDatos, valor: st.auxC, alCambiar: (v) => { st.auxC = v; }, redibujar: pintarForm
        }),
        st.tipo === 'otro' ? null : h('label', { class: 'fila-check' },
          h('input', { type: 'checkbox', checked: st.todas, onchange: (e) => { st.todas = e.target.checked; pintarForm(); } }),
          h('span', null, 'Mostrar todas las cuentas del catálogo')),
        editando ? null : h('div', { class: 'grupo' },
          h('p', null, h('strong', null, 'Soporte de la factura (opcional)')),
          st.soporte
            ? h('p', { class: 'ayuda' }, `Se guardará con la transacción: ${st.soporte.name || 'archivo'}. `,
              h('button', { class: 'enlace', type: 'button', onclick: () => { st.soporte = null; pintarForm(); } }, 'Quitar'))
            : h('p', { class: 'ayuda' }, 'La foto o el PDF que leas con la IA se guardan solos. También puedes adjuntar uno ahora:'),
          h('input', {
            type: 'file', accept: 'image/*,application/pdf',
            onchange: (e) => { const a = e.target.files && e.target.files[0]; if (a) { st.soporte = a; pintarForm(); } }
          })),
        boton));
      actualizarTotales();
    }

    cerrar = modal(editando ? 'Editar transacción' : (previa ? 'Registrar factura de la DGI' : 'Nueva transacción'), cuerpo);
    pintarForm();
    if (previa) aplicarLectura(previa.d);
  }

  selMes.addEventListener('change', async () => { if (selMes.value) { mes = selMes.value; await cargarMes(); } });
  const anterior = h('button', { class: 'btn btn-sec btn-peq', type: 'button', onclick: () => { mes = moverMes(mes, -1); cargarMes(); } }, '‹');
  const siguiente = h('button', { class: 'btn btn-sec btn-peq', type: 'button', onclick: () => { mes = moverMes(mes, 1); cargarMes(); } }, '›');

  // Rango manual de fechas y de cuentas
  const panelRango = h('div', { class: 'tarjeta' });
  const barraMes = h('div', { class: 'selector-mes' }, anterior, selMes, siguiente);
  const btnRango = h('button', { class: 'btn btn-sec btn-peq', type: 'button', onclick: () => { rangoOn = !rangoOn; armarRango(); cargarMes(); } }, 'Rango de fechas y cuentas');
  function armarRango() {
    btnRango.textContent = rangoOn ? '‹ Volver al mes' : 'Rango de fechas y cuentas';
    barraMes.hidden = rangoOn;
    panelRango.hidden = !rangoOn;
    if (!rangoOn) return;
    panelRango.replaceChildren(
      h('h3', null, 'Rango de fechas'),
      selectorFechas({ desde: fDesde, hasta: fHasta, alCambiar: (d, a) => { fDesde = d; fHasta = a; cargarMes(); } }),
      h('h3', null, 'Rango de cuentas (opcional)'),
      selectorCuentas({
        cuentas: soloConMovimiento(cuentas, idsMov).sort((x, y) => String(x.numero).localeCompare(String(y.numero), undefined, { numeric: true })),
        desde: cDesde, hasta: cHasta, alCambiar: (d, a) => { cDesde = d; cHasta = a; cargarMes(); }
      }),
      h('p', { class: 'ayuda' }, 'Se muestran las transacciones del rango de fechas cuya cuenta principal o contrapartida está en el rango de cuentas. Las de varias cuentas siempre aparecen.'));
  }
  const idsMov = await idsConMovimiento(id);
  armarRango();

  const btnPlantilla = h('button', {
    class: 'btn btn-sec btn-peq', type: 'button',
    onclick: () => abrirPlantillaMes({ empresa, terceros, alCambiar: cargarMes })
  }, 'Cargar plantilla del mes');
  const btnRec = h('button', {
    class: 'btn btn-sec btn-peq', type: 'button',
    onclick: () => abrirRecurrentes({ empresa, cuentas, terceros, clave, alCambiar: cargarMes, auxDatos })
  }, 'Movimientos recurrentes');
  function abrirBandeja() {
    abrirFacturasDgi({
      empresa, terceros, alCambiar: cargarMes,
      alRegistrar: (f) => abrirNueva(null, null, { f, tipo: f.sentido === 'emitida' ? 'venta' : 'gasto', d: lecturaDeFila(f, empresa) })
    });
  }
  const btnDgi = h('button', { class: 'btn btn-sec btn-peq', type: 'button', onclick: abrirBandeja }, 'Facturas de la DGI');
  const btnComent = h('button', {
    class: 'btn btn-sec btn-peq', type: 'button',
    onclick: () => abrirPendientes({
      empresa, alCambiar: cargarMes,
      abrirTransaccion: async (tid) => {
        let t = filas.find((x) => x.id === tid);
        if (!t) {
          const r = await db.from('transacciones').select('*').eq('id', tid).maybeSingle();
          if (r.error || !r.data) { toast('No se pudo abrir la transacción.', 'error'); return; }
          t = r.data;
        }
        detalle(t);
      }
    })
  }, 'Pendientes');
  const btnPend = h('button', { class: 'btn btn-sec btn-peq', type: 'button', onclick: async () => {
    soloPendientes = !soloPendientes;
    btnPend.textContent = soloPendientes ? '‹ Volver al mes' : 'Ver ventas sin factura fiscal DGI';
    await cargarMes();
  } }, 'Ver ventas sin factura fiscal DGI');

  mostrar(marcoEmpresa(empresa, 'transacciones', [
    avisoRespaldo(empresa),
    soloRegistra ? h('p', { class: 'ayuda' }, 'Con tu perfil de auxiliar ves todas las transacciones y los totales del mes; solo puedes corregir (editar, anular o eliminar) las que tú registraste.') : null,
    barraMes,
    panelRango,
    resumen,
    h('div', { class: 'acciones' }, empresa.rol === 'lector' ? null : btnPlantilla, btnDgi, btnComent, btnPend, btnRec, btnRango),
    lista,
    h('div', { class: 'acciones' },
      h('button', { class: 'btn', type: 'button', onclick: () => abrirNueva() }, '+ Nueva transacción'))
  ]));
  await cargarMes();
}
// FIN DEL ARCHIVO transacciones.js
