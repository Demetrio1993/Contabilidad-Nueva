// Datos: avisos al celular cuando un auxiliar registra una transacción.
// El aviso llega como notificación del teléfono (con sonido), aunque la app esté cerrada.
// Cada celular o navegador se activa por separado y solo recibe avisos el administrador o el contador.
import { db, h, toast, traducirError } from './lib.js';

const FUNCION = 'notificar-auxiliar';

// Instalación como app (Chrome ofrece instalarla cuando cumple los requisitos)
let ofertaInstalar = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); ofertaInstalar = e; window.dispatchEvent(new Event('oferta-instalar')); });
window.addEventListener('appinstalled', () => { ofertaInstalar = null; });
const esApp = () => window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;

function aBytes(base64url) {
  const pad = '='.repeat((4 - (base64url.length % 4)) % 4);
  const bin = atob((base64url + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
function aBase64(buf) {
  return btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function nombreDispositivo() {
  const ua = navigator.userAgent || '';
  const so = /Android/i.test(ua) ? 'Android' : /iPhone|iPad/i.test(ua) ? 'iPhone/iPad' : /Windows/i.test(ua) ? 'Windows' : /Mac/i.test(ua) ? 'Mac' : 'Dispositivo';
  const nav = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : '';
  return (so + ' ' + nav).trim();
}
async function llamar(cuerpo) {
  const r = await db.functions.invoke(FUNCION, { body: cuerpo });
  if (r.error) {
    const st = r.error.context && r.error.context.status;
    if (!st || st === 404) throw new Error('La función de avisos todavía no está publicada en Supabase.');
    throw new Error(r.error.message || 'No se pudo llamar a la función.');
  }
  return r.data;
}

export function seccionAvisosAuxiliar(empresa) {
  const puede = empresa.rol === 'admin' || empresa.rol === 'contador';
  const caja = h('div', { class: 'tarjeta' },
    h('h2', null, 'Avisos cuando un auxiliar registra'),
    h('p', { class: 'ayuda' }, 'Apenas un auxiliar guarde una transacción, este celular recibe una notificación con sonido, aunque la app esté cerrada. Se activa en cada celular o navegador donde quieras recibirlos.'));
  if (!puede) {
    caja.append(h('p', { class: 'ayuda' }, 'Solo el administrador o el contador reciben estos avisos.'));
    return caja;
  }
  const soporta = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  if (!soporta) {
    caja.append(h('p', { class: 'ayuda' }, 'Este navegador no permite avisos. En iPhone hay que instalar la app en la pantalla de inicio y abrirla desde ahí. En Android usa Chrome.'));
    return caja;
  }
  const estado = h('p', { class: 'ayuda' }, 'Revisando…');
  const botones = h('div', { class: 'acciones' });
  const instalar = h('div', null);
  function pintarInstalar() {
    instalar.replaceChildren();
    if (esApp()) { instalar.append(h('p', { class: 'ayuda' }, '✔ Estás usando la app instalada.')); return; }
    if (ofertaInstalar) {
      instalar.append(
        h('p', { class: 'ayuda' }, 'Ahora está abierta como página de Chrome. Instálala como app para que tenga sus propias notificaciones.'),
        h('button', { class: 'btn btn-bloque', type: 'button', onclick: async () => {
          const o = ofertaInstalar; ofertaInstalar = null; pintarInstalar();
          try { await o.prompt(); await o.userChoice; } catch { /* sin respuesta */ }
        } }, 'Instalar como app'));
    } else {
      instalar.append(h('p', { class: 'ayuda' }, 'Para instalarla como app: menú ⋮ de Chrome > "Instalar aplicación". Si solo aparece "Agregar a la pantalla principal", se crea un acceso directo y no una app.'));
    }
  }
  window.addEventListener('oferta-instalar', pintarInstalar);
  pintarInstalar();
  caja.append(estado, botones, instalar);

  async function suscripcionActual() {
    const reg = await navigator.serviceWorker.ready;
    return { reg, sub: await reg.pushManager.getSubscription() };
  }

  async function pintar() {
    botones.replaceChildren();
    let sub = null;
    try { sub = (await suscripcionActual()).sub; } catch { /* sin service worker */ }
    if (Notification.permission === 'denied') {
      estado.textContent = 'Las notificaciones están bloqueadas para esta app. Actívalas en los ajustes del navegador (permisos del sitio) y vuelve aquí.';
      return;
    }
    if (sub) {
      estado.textContent = '✔ Los avisos están activos en este dispositivo.';
      botones.append(
        h('button', { class: 'btn btn-sec btn-peq', type: 'button', onclick: probar }, 'Mandar aviso de prueba'),
        h('button', { class: 'btn btn-sec btn-peq', type: 'button', onclick: desactivar }, 'Desactivar aquí'));
    } else {
      estado.textContent = 'Los avisos no están activos en este dispositivo.';
      botones.append(h('button', { class: 'btn btn-bloque', type: 'button', onclick: activar }, 'Activar avisos en este dispositivo'));
    }
  }

  async function activar(ev) {
    const b = ev.currentTarget; b.disabled = true;
    try {
      const permiso = await Notification.requestPermission();
      if (permiso !== 'granted') { toast('No se dio permiso para las notificaciones.', 'error'); b.disabled = false; return; }
      const { clave } = await llamar({ accion: 'clave' });
      if (!clave) throw new Error('La función no devolvió la clave de avisos.');
      const { reg } = await suscripcionActual();
      const sub = (await reg.pushManager.getSubscription())
        || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: aBytes(clave) });
      const j = sub.toJSON();
      const r = await db.rpc('guardar_suscripcion_push', {
        p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh || aBase64(sub.getKey('p256dh')), p_auth: j.keys.auth || aBase64(sub.getKey('auth')), p_dispositivo: nombreDispositivo()
      });
      if (r.error) throw r.error;
      toast('Avisos activados en este dispositivo.', 'ok');
    } catch (e) {
      toast(traducirError(e), 'error');
    }
    await pintar();
  }

  async function probar(ev) {
    const b = ev.currentTarget; b.disabled = true;
    try {
      const r = await llamar({ accion: 'prueba' });
      toast(r.enviados > 0 ? 'Aviso enviado. Debe sonar en unos segundos.' : 'No se pudo enviar. Desactiva y vuelve a activar los avisos.', r.enviados > 0 ? 'ok' : 'error');
    } catch (e) { toast(traducirError(e), 'error'); }
    b.disabled = false;
  }

  async function desactivar() {
    try {
      const { sub } = await suscripcionActual();
      if (sub) {
        await db.rpc('quitar_suscripcion_push', { p_endpoint: sub.endpoint });
        await sub.unsubscribe();
      }
      toast('Avisos desactivados en este dispositivo.', 'ok');
    } catch (e) { toast(traducirError(e), 'error'); }
    await pintar();
  }

  pintar();
  return caja;
}
// FIN DEL ARCHIVO avisos.js
