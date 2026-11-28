// Conciliaciones de Cajas: libro de caja del mes, arqueo físico por denominación, partidas no registradas,
// sobrantes y faltantes, alertas de control y cierre del arqueo. Exporta a Excel y PDF.
import {
  db, h, mostrar, toast, modal, campo, texto, traducirError, cargando,
  marcoEmpresa, cargarEmpresa, hoy, redondear, fechaCorta, dinero
} from './lib.js';
import { barraExportar } from './informes.js';
import { tablaSimple } from './fiscal.js';
import { confirmar } from './acciones.js';

const NUM = (v) => Number(v || 0);
const E = { detalle: 'normal', total: 'total', control: 'n1', info: 'normal', subtotal: 'n1' };
const BILLETES = [['100', 'Billete de 100'], ['50', 'Billete de 50'], ['20', 'Billete de 20'], ['10', 'Billete de 10'], ['5', 'Billete de 5'], ['1', 'Billete de 1']];
const MONEDAS = [['1.00', 'Moneda de 1 balboa'], ['0.50', 'Moneda de 0.50'], ['0.25', 'Moneda de 0.25'], ['0.10', 'Moneda de 0.10'], ['0.05', 'Moneda de 0.05'], ['0.01', 'Moneda de 0.01']];
const TIPOS_PARTIDA = {
  cheque: 'Cheque o valor recibido en caja (parte del conteo)',
  vale: 'Vale o comprobante de gasto sin registrar',
  pago_no_registrado: 'Pago hecho desde caja sin registrar',
  deposito_no_registrado: 'Depósito o traslado a banco sin registrar',
  cobro_no_registrado: 'Cobro recibido en caja sin registrar'
};
const ALERTAS = {
  saldo_negativo: 'Saldo negativo',
  sin_documento: 'Sin documento',
  manual: 'Asiento manual',
  sin_factura_fiscal: 'Sin factura fiscal'
};

function finDeMes(mes) {
  const [a, m] = mes.split('-').map(Number);
  return new Date(Date.UTC(a, m, 0)).toISOString().slice(0, 10);
}
const inicioDeMes = (mes) => `${mes}-01`;

function specCuadro(rows, caja, desde, hasta) {
  return {
    titulo: 'Conciliación de caja del mes',
    subtitulo: `${caja} · del ${fechaCorta(desde)} al ${fechaCorta(hasta)}`,
    hoja: 'Cuadro del mes',
    columnas: [{ t: 'Concepto', w: 1 }, { t: 'Monto', num: true }],
    filas: rows.map((r) => ({ c: [r.concepto, NUM(r.monto)], e: E[r.fila] || 'normal' }))
  };
}

function specLibro(rows, caja, desde, hasta) {
  return {
    titulo: 'Libro de caja',
    subtitulo: `${caja} · del ${fechaCorta(desde)} al ${fechaCorta(hasta)}`,
    hoja: 'Libro de caja',
    horizontal: true,
    columnas: [{ t: 'Fecha' }, { t: 'Documento' }, { t: 'Descripción', w: 1 }, { t: 'Categoría' }, { t: 'Entrada', num: true }, { t: 'Salida', num: true }, { t: 'Saldo', num: true }],
    filas: rows.map((r) => ({ c: [fechaCorta(r.fecha), r.documento || '', r.descripcion || '', r.categoria, NUM(r.entrada), NUM(r.salida), NUM(r.saldo)], e: 'normal' }))
  };
}

function specAlertas(rows, caja, desde, hasta) {
  return {
    titulo: 'Alertas de control de caja',
    subtitulo: `${caja} · del ${fechaCorta(desde)} al ${fechaCorta(hasta)}`,
    hoja: 'Alertas',
    horizontal: true,
    columnas: [{ t: 'Alerta' }, { t: 'Fecha' }, { t: 'Documento' }, { t: 'Descripción', w: 1 }, { t: 'Monto', num: true }, { t: 'Detalle', w: 1 }],
    filas: rows.map((r) => ({ c: [ALERTAS[r.tipo] || r.tipo, fechaCorta(r.fecha), r.documento || '', r.descripcion || '', NUM(r.monto), r.detalle || ''], e: 'normal' }))
  };
}

// Acta del arqueo: conteo por denominación, partidas, cuadro y firmas
function specActa(aq, partidas, cuadro, caja) {
  const filas = [];
  for (const [k, nombre] of [...BILLETES, ...MONEDAS]) {
    const n = NUM((aq.denominaciones || {})[k]);
    if (n) filas.push({ c: [nombre, n, NUM(k) * n], e: 'normal' });
  }
  const cols = [{ t: 'Denominación', w: 1 }, { t: 'Cantidad', num: true }, { t: 'Monto', num: true }];
  const partidasFilas = partidas.map((p) => ({
    c: [`${TIPOS_PARTIDA[p.tipo]}${p.documento ? ' · ' + p.documento : ''}${p.descripcion ? ' · ' + p.descripcion : ''}`, fechaCorta(p.fecha), NUM(p.monto)], e: 'normal'
  }));
  const cuadroSpec = specCuadro(cuadro, caja, aq.fecha, aq.fecha);
  cuadroSpec.titulo = 'Cuadro del arqueo';
  cuadroSpec.subtitulo = `${caja} · ${fechaCorta(aq.fecha)}`;
  cuadroSpec.hoja = 'Cuadro';
  return [
    {
      titulo: 'Acta de arqueo de caja',
      subtitulo: `${caja} · ${fechaCorta(aq.fecha)}${aq.hora ? ' ' + aq.hora : ''}`,
      hoja: 'Conteo',
      columnas: cols,
      filas: filas.length ? filas : [{ c: ['Sin conteo', 0, 0], e: 'normal' }],
      notas: [`Responsable de la caja: ${aq.responsable || '__________________'}`, `Testigo o supervisor: ${aq.testigo || '__________________'}`,
        aq.observaciones ? `Observaciones: ${aq.observaciones}` : 'Observaciones: ______________________________',
        'Firmas: responsable ____________  testigo ____________  contador ____________']
    },
    ...(partidasFilas.length ? [{
      titulo: 'Partidas del arqueo', subtitulo: `${caja} · ${fechaCorta(aq.fecha)}`, hoja: 'Partidas',
      columnas: [{ t: 'Partida', w: 1 }, { t: 'Fecha' }, { t: 'Monto', num: true }], filas: partidasFilas
    }] : []),
    cuadroSpec
  ];
}

export async function vistaCajas(id) {
  mostrar(marcoEmpresa({ id, razon_social: '…' }, 'cajas', cargando()));
  const empresa = await cargarEmpresa(id);
  const puede = empresa.rol === 'admin' || empresa.rol === 'contador';
  const est = { cuenta: '', mes: hoy().slice(0, 7), cajas: [], todas: [], arqueo: null };
  const filtros = h('div', { class: 'filtros' });
  const zona = h('div');

  try {
    const r = await db.from('cuentas').select('id, numero, nombre').eq('empresa_id', id)
      .eq('acepta_movimientos', true).eq('activa', true).order('numero').range(0, 4999);
    if (r.error) throw r.error;
    est.todas = r.data || [];
    const efectivo = est.todas.filter((c) => c.numero.startsWith('1.1.01'));
    const soloCajas = efectivo.filter((c) => /caja/i.test(c.nombre));
    est.cajas = soloCajas.length ? soloCajas : efectivo;
    est.cuenta = est.cajas.length ? est.cajas[0].id : '';
  } catch (e) { toast(traducirError(e), 'error'); }

  const nombreCuenta = () => {
    const c = est.cajas.find((x) => x.id === est.cuenta);
    return c ? `${c.numero} ${c.nombre}` : '';
  };

  function armar() {
    filtros.replaceChildren(
      h('select', { onchange: (e) => { est.cuenta = e.target.value; est.arqueo = null; pintar(); } },
        est.cajas.length ? est.cajas.map((c) => h('option', { value: c.id, selected: c.id === est.cuenta }, `${c.numero} ${c.nombre}`))
          : [h('option', { value: '' }, 'No hay cuentas de caja')]),
      h('input', { type: 'month', value: est.mes, onchange: (e) => { if (e.target.value) { est.mes = e.target.value; est.arqueo = null; pintar(); } } }));
  }

  // ---------------------------------------------------------------- Partidas del arqueo
  function abrirPartida(aq, alGuardar) {
    let cerrar;
    const tipo = h('select', { onchange: () => { contra.parentElement.style.display = tipo.value === 'cheque' ? 'none' : ''; } },
      Object.entries(TIPOS_PARTIDA).map(([k, v]) => h('option', { value: k }, v)));
    const fecha = h('input', { type: 'date', value: aq.fecha, max: aq.fecha });
    const doc = h('input', { type: 'text', placeholder: 'Ej.: vale N.º 12, cheque 0045, factura 123' });
    const desc = h('input', { type: 'text' });
    const monto = h('input', { type: 'number', step: '0.01', inputmode: 'decimal' });
    const contra = h('select', null, h('option', { value: '' }, '(elige la cuenta)'),
      est.todas.filter((c) => c.id !== aq.cuenta_id).map((c) => h('option', { value: c.id }, `${c.numero} ${c.nombre}`)));
    const guardar = async (ev) => {
      ev.preventDefault();
      const m = Number(monto.value);
      if (!(m > 0)) { toast('Escribe un monto mayor que cero.', 'error'); return; }
      if (tipo.value !== 'cheque' && !contra.value) { toast('Elige la cuenta de contrapartida.', 'error'); return; }
      const r = await db.from('arqueo_partidas').insert({
        arqueo_id: aq.id, empresa_id: id, tipo: tipo.value, fecha: fecha.value || aq.fecha, documento: texto(doc.value),
        descripcion: texto(desc.value), monto: redondear(m), cuenta_contrapartida_id: tipo.value === 'cheque' ? null : contra.value
      });
      if (r.error) { toast(traducirError(r.error), 'error'); return; }
      cerrar(); alGuardar();
    };
    cerrar = modal('Partida del arqueo', h('form', { onsubmit: guardar },
      campo('Tipo', tipo), campo('Fecha del movimiento', fecha), campo('Documento', doc), campo('Descripción', desc),
      campo('Monto', monto), campo('Cuenta de contrapartida', contra, 'La que recibe o da el otro lado del asiento: gasto, cliente, banco, ingreso.'),
      h('button', { class: 'btn btn-bloque', type: 'submit' }, 'Guardar')));
    contra.parentElement.style.display = '';
  }

  // ---------------------------------------------------------------- Editor del arqueo
  async function editor(arqId) {
    zona.replaceChildren(cargando());
    try {
      const [aqR, prR, cuR] = await Promise.all([
        db.from('arqueos_caja').select('*').eq('id', arqId).single(),
        db.from('arqueo_partidas').select('*').eq('arqueo_id', arqId).order('creado_en'),
        db.rpc('arqueo_cuadro', { p_arqueo: arqId })
      ]);
      for (const x of [aqR, prR, cuR]) if (x.error) throw x.error;
      const aq = aqR.data; const partidas = prR.data || []; const cuadro = cuR.data || [];
      const cerrado = aq.estado === 'cerrado';
      const control = cuadro.find((x) => x.fila === 'control');
      const dif = control ? NUM(control.monto) : 0;
      const pendientes = partidas.filter((p) => p.tipo !== 'cheque' && !p.asiento_id);
      const caja = nombreCuenta();

      const fecha = h('input', { type: 'date', value: aq.fecha, disabled: cerrado });
      const hora = h('input', { type: 'time', value: aq.hora || '', disabled: cerrado });
      const fondo = h('input', { type: 'number', step: '0.01', inputmode: 'decimal', value: aq.fondo_fijo ?? '', placeholder: 'Solo si es caja menuda', disabled: cerrado });
      const resp = h('input', { type: 'text', value: aq.responsable || '', placeholder: 'Quien custodia la caja', disabled: cerrado });
      const test = h('input', { type: 'text', value: aq.testigo || '', placeholder: 'Quien presencia el conteo', disabled: cerrado });
      const obs = h('input', { type: 'text', value: aq.observaciones || '', disabled: cerrado });
      const total = h('strong', null, dinero(0));
      const conteo = {};
      const fila = ([k, nombre]) => {
        const sub = h('span', { class: 'ayuda' }, '');
        const inp = h('input', {
          type: 'number', min: '0', step: '1', inputmode: 'numeric', disabled: cerrado, value: (aq.denominaciones || {})[k] ?? '',
          oninput: () => recalcular()
        });
        conteo[k] = { inp, sub };
        return h('div', { class: 'fila-conteo' }, h('span', { class: 'conteo-nombre' }, nombre), inp, sub);
      };
      function recalcular() {
        let t = 0;
        for (const [k, o] of Object.entries(conteo)) {
          const n = Math.max(0, Math.floor(Number(o.inp.value || 0)));
          const s = n * Number(k); t += s;
          o.sub.textContent = n ? dinero(s) : '';
        }
        total.textContent = dinero(t);
      }
      const guardar = async () => {
        const den = {};
        for (const [k, o] of Object.entries(conteo)) {
          const n = Math.max(0, Math.floor(Number(o.inp.value || 0)));
          if (n) den[k] = n;
        }
        const r = await db.from('arqueos_caja').update({
          fecha: fecha.value || aq.fecha, hora: texto(hora.value), fondo_fijo: fondo.value === '' ? null : redondear(Number(fondo.value)),
          denominaciones: den, responsable: texto(resp.value), testigo: texto(test.value), observaciones: texto(obs.value)
        }).eq('id', aq.id);
        if (r.error) { toast(traducirError(r.error), 'error'); return; }
        toast('Arqueo guardado.', 'ok'); editor(aq.id);
      };
      const rpc = async (nombre, args, ok) => {
        const r = await db.rpc(nombre, args);
        if (r.error) { toast(traducirError(r.error), 'error'); return; }
        toast(ok, 'ok'); editor(aq.id);
      };
      const contabilizarDiferencia = () => {
        let cerrarM;
        const otra = h('select', null, h('option', { value: '' }, dif < 0 ? 'Faltantes de caja (1.1.03.005, por cobrar)' : 'Sobrantes de caja (4.2.01.004)'),
          est.todas.filter((c) => c.id !== aq.cuenta_id).map((c) => h('option', { value: c.id }, `${c.numero} ${c.nombre}`)));
        cerrarM = modal(dif < 0 ? 'Registrar el faltante' : 'Registrar el sobrante', h('div', null,
          h('p', { class: 'ayuda' }, `${dif < 0 ? 'Faltante' : 'Sobrante'} de ${dinero(Math.abs(dif))}. Por defecto va a ${dif < 0 ? 'otras cuentas por cobrar (el responsable lo repone)' : 'otros ingresos (4.2.01.004)'}. `
            + (dif < 0 ? 'Si el faltante no se va a recuperar, elige la cuenta de gasto que corresponda.' : 'Si hay que devolverlo a un cliente, elige la cuenta de pasivo que corresponda.')),
          campo('Cuenta de contrapartida', otra),
          h('button', { class: 'btn btn-bloque', type: 'button', onclick: async () => {
            cerrarM(); await rpc('contabilizar_diferencia_arqueo', { p_arqueo: aq.id, p_contrapartida: otra.value || null }, 'Diferencia contabilizada.');
          } }, 'Contabilizar')));
      };

      const bloquePartidas = partidas.map((p) => h('div', { class: 'tarjeta' },
        h('p', null, h('strong', null, TIPOS_PARTIDA[p.tipo]), ` · ${fechaCorta(p.fecha)} · ${dinero(p.monto)}`),
        p.documento || p.descripcion ? h('p', { class: 'ayuda' }, [p.documento, p.descripcion].filter(Boolean).join(' · ')) : null,
        p.tipo === 'cheque' ? null : h('p', { class: 'ayuda' }, p.asiento_id ? '✔ Registrada en libros' : 'Pendiente de registrar en libros'),
        !cerrado && puede ? h('div', { class: 'acciones' },
          p.tipo !== 'cheque' && !p.asiento_id
            ? h('button', { class: 'btn btn-sec btn-peq', type: 'button', onclick: () => rpc('contabilizar_partida_arqueo', { p_partida: p.id }, 'Partida contabilizada.') }, 'Contabilizar') : null,
          p.asiento_id ? h('button', { class: 'btn btn-sec btn-peq', type: 'button', onclick: () => rpc('revertir_partida_arqueo', { p_partida: p.id }, 'Asiento deshecho.') }, 'Deshacer asiento') : null,
          !p.asiento_id ? h('button', { class: 'btn btn-sec btn-peq btn-peligro-borde', type: 'button', onclick: () => confirmar({
            titulo: 'Eliminar partida', mensaje: 'Se borra la partida del arqueo.', boton: 'Eliminar',
            alConfirmar: async () => { const d = await db.from('arqueo_partidas').delete().eq('id', p.id); if (d.error) throw d.error; toast('Partida eliminada.', 'ok'); editor(aq.id); }
          }) }, 'Eliminar') : null) : null));

      zona.replaceChildren(...[
        h('div', { class: 'acciones' }, h('button', { class: 'btn btn-sec btn-peq', type: 'button', onclick: () => { est.arqueo = null; pintar(); } }, '‹ Volver a la conciliación'),
          h('span', { class: 'insignia' + (cerrado ? ' ok' : ' aviso') }, cerrado ? 'Cerrado' : 'Borrador')),
        barraExportar({ empresa, obtener: () => ({ specs: specActa(aq, partidas, cuadro, caja), archivo: `${empresa.razon_social}-arqueo-caja-${aq.fecha}` }) }),
        h('div', { class: 'tarjeta' },
          h('h3', null, 'Datos del arqueo'),
          h('p', { class: 'ayuda' }, `${caja}. Hazlo por sorpresa, con el responsable y un testigo, y sin registrar movimientos mientras cuentas.`),
          campo('Fecha del arqueo', fecha), campo('Hora', hora), campo('Fondo fijo asignado', fondo), campo('Responsable de la caja', resp),
          campo('Testigo o supervisor', test), campo('Observaciones', obs)),
        h('div', { class: 'tarjeta' },
          h('h3', null, 'Conteo de efectivo'),
          h('p', { class: 'ayuda' }, 'Cuántos billetes o monedas hay de cada denominación.'),
          ...BILLETES.map(fila), ...MONEDAS.map(fila),
          h('p', null, 'Total contado: ', total),
          !cerrado && puede ? h('button', { class: 'btn btn-bloque', type: 'button', onclick: guardar }, 'Guardar datos y conteo') : null),
        h('h3', null, 'Cheques, vales y movimientos sin registrar'),
        h('p', { class: 'ayuda' }, 'Lo que no es billete ni moneda pero forma parte de la caja, o lo que ya ocurrió y todavía no está en libros.'),
        ...bloquePartidas,
        !cerrado && puede ? h('div', { class: 'acciones' }, h('button', { class: 'btn btn-sec', type: 'button', onclick: () => abrirPartida(aq, () => editor(aq.id)) }, '+ Agregar partida')) : null,
        h('h3', null, 'Cuadro del arqueo'),
        tablaSimple([{ t: 'Concepto' }, { t: 'Monto', num: true }], cuadro.map((x) => ({ c: [x.concepto, NUM(x.monto)], e: E[x.fila] || 'normal' })), 'estado'),
        Math.abs(dif) < 0.005
          ? h('p', { class: 'ayuda' }, 'El conteo cuadra con los libros.')
          : h('div', { class: 'aviso-lectura' }, h('strong', null, `${dif > 0 ? 'Sobrante' : 'Faltante'} de ${dinero(Math.abs(dif))} sin explicar.`),
            h('p', null, pendientes.length
              ? 'Primero contabiliza las partidas pendientes. Lo que quede se registra como sobrante o faltante.'
              : 'Revisa el conteo y los movimientos del día. Si no hay explicación, regístralo como sobrante o faltante e investiga la causa.')),
        h('p', { class: 'ayuda' }, 'El cuadro se calcula con lo guardado: guarda el conteo antes de revisarlo.'),
        !cerrado && puede ? h('div', { class: 'acciones' },
          Math.abs(dif) >= 0.005 && !pendientes.length && !aq.diferencia_asiento_id
            ? h('button', { class: 'btn btn-sec', type: 'button', onclick: contabilizarDiferencia }, dif < 0 ? 'Registrar el faltante' : 'Registrar el sobrante') : null,
          aq.diferencia_asiento_id ? h('button', { class: 'btn btn-sec', type: 'button', onclick: () => rpc('revertir_diferencia_arqueo', { p_arqueo: aq.id }, 'Diferencia deshecha.') }, 'Deshacer la diferencia') : null,
          h('button', { class: 'btn', type: 'button', onclick: () => rpc('cerrar_arqueo', { p_arqueo: aq.id }, 'Arqueo cerrado.') }, 'Cerrar arqueo'),
          h('button', { class: 'btn btn-sec btn-peligro-borde', type: 'button', onclick: () => confirmar({
            titulo: 'Eliminar arqueo', mensaje: 'Se borra el arqueo y sus partidas. Los asientos ya contabilizados se conservan: deshazlos antes si hace falta.', boton: 'Eliminar',
            alConfirmar: async () => {
              if (partidas.some((p) => p.asiento_id) || aq.diferencia_asiento_id) throw new Error('Primero deshaz los asientos del arqueo.');
              const d = await db.from('arqueos_caja').delete().eq('id', aq.id); if (d.error) throw d.error;
              toast('Arqueo eliminado.', 'ok'); est.arqueo = null; pintar();
            }
          }) }, 'Eliminar arqueo')) : null,
        cerrado && puede ? h('div', { class: 'acciones' }, h('button', { class: 'btn btn-sec', type: 'button', onclick: () => rpc('reabrir_arqueo', { p_arqueo: aq.id }, 'Arqueo reabierto.') }, 'Reabrir arqueo')) : null
      ].filter(Boolean));
      recalcular();
    } catch (e) {
      zona.replaceChildren(h('div', { class: 'tarjeta error' }, h('p', null, traducirError(e))));
    }
  }

  async function nuevoArqueo() {
    const fin = finDeMes(est.mes);
    const r = await db.from('arqueos_caja').insert({ empresa_id: id, cuenta_id: est.cuenta, fecha: fin < hoy() ? fin : hoy() }).select('id').single();
    if (r.error) { toast(traducirError(r.error), 'error'); return; }
    est.arqueo = r.data.id; editor(r.data.id);
  }

  // ---------------------------------------------------------------- Vista del mes
  async function pintar() {
    if (est.arqueo) { editor(est.arqueo); return; }
    if (!est.cuenta) { zona.replaceChildren(h('p', { class: 'ayuda' }, 'Crea una cuenta de caja en el catálogo, dentro de 1.1.01.')); return; }
    zona.replaceChildren(cargando());
    try {
      const desde = inicioDeMes(est.mes); const hasta = finDeMes(est.mes);
      const p = { p_empresa: id, p_cuenta: est.cuenta, p_desde: desde, p_hasta: hasta };
      const [res, lib, ale, arq] = await Promise.all([
        db.rpc('caja_resumen', p), db.rpc('caja_libro', p), db.rpc('caja_alertas', p),
        db.from('arqueos_caja').select('*').eq('empresa_id', id).eq('cuenta_id', est.cuenta).gte('fecha', desde).lte('fecha', hasta).order('fecha')
      ]);
      for (const x of [res, lib, ale, arq]) if (x.error) throw x.error;
      const resumen = res.data || []; const libro = lib.data || []; const alertas = ale.data || []; const arqueos = arq.data || [];
      const caja = nombreCuenta();
      const difMayor = resumen.find((x) => x.orden === 220);
      const cierre = arqueos.find((a) => a.estado === 'cerrado' && a.fecha === hasta);
      const terminado = hasta < hoy();
      const estado = cierre ? ['ok', 'Mes conciliado: arqueo cerrado al ' + fechaCorta(hasta) + '.']
        : [terminado ? 'aviso' : 'gris', terminado ? 'Falta el arqueo cerrado al cierre del mes (' + fechaCorta(hasta) + ').' : 'El mes sigue abierto: el arqueo de cierre se hace el último día.'];

      zona.replaceChildren(...[
        barraExportar({
          empresa, obtener: () => ({
            specs: [specCuadro(resumen, caja, desde, hasta), specLibro(libro, caja, desde, hasta), ...(alertas.length ? [specAlertas(alertas, caja, desde, hasta)] : [])],
            archivo: `${empresa.razon_social}-caja-${est.mes}`
          })
        }),
        h('div', { class: 'tarjeta' }, h('span', { class: 'insignia ' + estado[0] }, estado[1])),
        h('h3', null, 'Cuadro del mes'),
        tablaSimple([{ t: 'Concepto' }, { t: 'Monto', num: true }], resumen.map((x) => ({ c: [x.concepto, NUM(x.monto)], e: E[x.fila] || 'normal' })), 'estado'),
        difMayor && Math.abs(NUM(difMayor.monto)) >= 0.005 ? h('div', { class: 'aviso-lectura' }, h('strong', null, 'El cuadro no coincide con el mayor.'), h('p', null, 'Avisa al soporte: no debería pasar.')) : null,
        h('h3', null, 'Alertas de control'),
        alertas.length
          ? h('div', null, ...alertas.map((a) => h('div', { class: 'tarjeta' },
            h('p', null, h('span', { class: 'insignia aviso' }, ALERTAS[a.tipo] || a.tipo), ` ${fechaCorta(a.fecha)}${a.documento ? ' · ' + a.documento : ''} · ${dinero(a.monto)}`),
            a.descripcion ? h('p', null, a.descripcion) : null, h('p', { class: 'ayuda' }, a.detalle))))
          : h('p', { class: 'ayuda' }, 'Sin alertas este mes.'),
        h('h3', null, 'Arqueos del mes'),
        ...(arqueos.length ? arqueos.map((a) => h('button', { class: 'trx', type: 'button', onclick: () => { est.arqueo = a.id; editor(a.id); } },
          h('div', { class: 'trx-linea' }, h('span', { class: 'insignia' + (a.estado === 'cerrado' ? ' ok' : ' aviso') }, a.estado === 'cerrado' ? 'Cerrado' : 'Borrador'),
            h('span', { class: 'ayuda' }, fechaCorta(a.fecha) + (a.hora ? ' ' + a.hora : ''))),
          h('div', { class: 'trx-nom' }, a.responsable ? 'Responsable: ' + a.responsable : 'Sin responsable'),
          a.diferencia_monto ? h('div', { class: 'trx-montos' }, h('span', { class: 'ayuda' }, a.diferencia_monto > 0 ? 'Sobrante' : 'Faltante'), h('strong', null, dinero(Math.abs(a.diferencia_monto)))) : null))
          : [h('p', { class: 'ayuda' }, 'No hay arqueos este mes.')]),
        puede ? h('div', { class: 'acciones' }, h('button', { class: 'btn', type: 'button', onclick: nuevoArqueo }, '+ Nuevo arqueo')) : null,
        h('details', { class: 'tarjeta' }, h('summary', null, `Libro de caja del mes (${libro.length} movimientos)`),
          libro.length ? tablaSimple([{ t: 'Fecha' }, { t: 'Documento' }, { t: 'Descripción' }, { t: 'Categoría' }, { t: 'Entrada', num: true }, { t: 'Salida', num: true }, { t: 'Saldo', num: true }],
            libro.map((r) => ({ c: [fechaCorta(r.fecha), r.documento || '', r.descripcion || '', r.categoria, NUM(r.entrada), NUM(r.salida), NUM(r.saldo)], e: 'normal' })), 'ancha')
            : h('p', { class: 'ayuda' }, 'No hubo movimientos de caja este mes.')),
        h('details', { class: 'tarjeta' }, h('summary', null, 'Cómo se concilia una caja'),
          h('p', null, '1. Cada mes, el último día, haz un arqueo físico, de preferencia sin avisar, con el responsable de la caja y un testigo. No registres movimientos mientras cuentas.'),
          h('p', null, '2. Cuenta billetes y monedas por denominación y anota los cheques o valores que haya en caja.'),
          h('p', null, '3. Compara el total con el saldo del mayor a esa fecha. Si todo está registrado, coinciden y el saldo no cambia.'),
          h('p', null, '4. Lo que ya ocurrió y falta en libros (vales, pagos, depósitos al banco, cobros) se registra como partida, con su documento. Eso sí cambia el saldo de libros.'),
          h('p', null, '5. Lo que no se pueda explicar es un sobrante o un faltante: el sobrante se registra en 4.2.01.004 Sobrantes de caja y el faltante en 1.1.03.005 por cobrar al responsable; si el faltante no se recupera, se elige una cuenta de gasto. Siempre se investiga.'),
          h('p', null, '6. Cierra el arqueo, descarga el acta y haz que la firmen el responsable y el testigo. Revisa también las alertas: saldos negativos, movimientos sin documento, asientos manuales y ventas sin factura fiscal.'),
          h('p', { class: 'ayuda' }, 'Base: la NIIF para las PYMES define el efectivo (Sección 7) y exige corregir los errores (Sección 10). El arqueo es una práctica de control interno; las NIA son normas del auditor y no fijan un formato para el contador. No encontré una norma panameña que fije el formato del arqueo para empresas privadas.'))
      ].filter(Boolean));
    } catch (e) {
      zona.replaceChildren(h('div', { class: 'tarjeta error' }, h('p', null, traducirError(e) + (/caja_resumen|arqueos_caja|schema cache/i.test(e.message || '') ? ' Falta ejecutar el script 133 en Supabase.' : ''))));
    }
  }

  armar();
  mostrar(marcoEmpresa(empresa, 'cajas', [filtros, zona]));
  pintar();
}

// FIN DEL ARCHIVO cajas.js
