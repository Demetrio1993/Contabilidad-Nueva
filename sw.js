// Service worker: permite instalar la app y, si no hay internet, abrir la
// última versión guardada. Siempre intenta primero la red para que las
// actualizaciones lleguen. No guarda nada de Supabase ni de otros sitios.
const CACHE = 'contabilidad-v79';
const ARCHIVOS = ['./', 'index.html', 'styles.css', 'app.js', 'lib.js', 'terceros.js',
                  'transacciones.js', 'ocr.js', 'informes.js', 'exportar.js', 'estados.js', 'cierre.js', 'fiscal.js', 'cartera.js', 'activos.js', 'acciones.js', 'analisis.js', 'panel.js', 'facturaxml.js', 'bitacora.js', 'acceso.js', 'conciliacion.js', 'cajas.js', 'inventario.js', 'config.js', 'xlsxleer.js', 'facturasdgi.js', 'formatodgi.js', 'importarlogica.js', 'importar.js', 'graficas.js', 'vencimientos.js', 'alertas.js', 'incobrables.js', 'ajustesingresos.js', 'soportes.js', 'notascredito.js', 'recurrentes.js', 'extracto.js', 'respaldo.js', 'comentarios.js', 'verificacion.js', 'presupuesto.js', 'auxiliares.js', 'rangos.js', 'privacidad.js', 'certsistema.js', 'resumen.js', 'avisos.js', 'docsistema.js', 'estadosrango.js', 'dr.js', 'drsal.js', 'qr.js', 'cierrefiscal.js', 'efpymes.js', 'efpymesdatos.js', 'efpymesnotas.js', 'efpymespdf.js', 'efpymescert.js', 'manifest.json',
                  'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'logo-completo.png', 'logo-marca.png', 'logo-pdf.jpg', 'logo-sublikaf.jpg', 'logo-acse.jpg'];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => Promise.allSettled(ARCHIVOS.map((a) => c.add(a))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  if (new URL(req.url).origin !== self.location.origin) return;
  e.respondWith(
    fetch(req, { cache: 'no-cache' })
      .then((res) => {
        const copia = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copia));
        return res;
      })
      .catch(() => caches.match(req).then((r) => r || caches.match('index.html')))
  );
});

// Avisos al celular (notificación con sonido) cuando un auxiliar registra una transacción
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { texto: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.titulo || 'Nuevo registro', {
    body: d.texto || 'Un auxiliar registró una transacción.',
    icon: 'icon-192.png', badge: 'icon-192.png',
    tag: d.etiqueta || 'aviso', renotify: true, vibrate: [200, 100, 200, 100, 200],
    data: { url: d.url || './' }
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const destino = (e.notification.data && e.notification.data.url) || './';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((ws) => {
    for (const w of ws) { if ('focus' in w) return w.focus(); }
    return self.clients.openWindow(destino);
  }));
});
// FIN DEL ARCHIVO sw.js
