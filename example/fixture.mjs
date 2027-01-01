import { sha256 } from '../guard.mjs';
export function release(v, mode = 'good') {
  const index =
    '<!doctype html><meta charset="utf-8"><meta name="pwa-release" content="' +
    v +
    '"><link rel="stylesheet" href="/style.css"><title>Release ' +
    v +
    '</title><h1>Release ' +
    v +
    '</h1><p id="app">loading</p>' +
    (mode === 'not-requested' && v === 'B'
      ? ''
      : '<script src="/app.js"></script>');
  const app = 'document.querySelector("#app").textContent="app ' + v + '";';
  const style = ':root{--pwa-release:' + v + ';}';
  const worker = `const version=${JSON.stringify(v)},cacheName='shell-'+version;
self.addEventListener('install',e=>e.waitUntil((async()=>{
 const c=await caches.open(cacheName);await c.addAll(['/index.html','/app.js','/style.css']);
 ${v === 'B' && mode === 'mixed' ? "await c.put('/app.js',new Response('/* wrong cohort */'));" : ''}
 ${v === 'B' && mode === 'cache-hole' ? "await c.delete('/app.js');" : ''}
})()));
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
self.addEventListener('message',e=>{
 if(e.data?.type==='PWA_GUARD_IDENTIFY')e.ports[0]?.postMessage({release:version});
});
self.addEventListener('fetch',e=>{
 const u=new URL(e.request.url);if(u.origin!==self.location.origin||!['/index.html','/app.js','/style.css'].includes(u.pathname))return;
 ${v === 'B' && mode === 'destination-split' ? "if(u.pathname==='/app.js'&&e.request.destination==='script'){e.respondWith(new Response(" + JSON.stringify('document.querySelector("#app").textContent="app A";') + ",{headers:{'Content-Type':'text/javascript'}}));return;}" : ''}
 e.respondWith((async()=>{const c=await caches.open(cacheName);return (await c.match(e.request))||fetch(e.request)})());
});`;
  const files = {
    '/index.html': index,
    '/app.js': app,
    '/style.css': style,
    '/sw.js': worker,
  };
  const manifest = {
    schema: 1,
    release: v,
    cache: 'shell-' + v,
    entry: '/index.html',
    worker: '/sw.js',
    assets: Object.entries(files).map(([path, data]) => ({
      path,
      ...(path === '/sw.js'
        ? {}
        : {
            resourceType:
              path === '/index.html'
                ? 'document'
                : path === '/app.js'
                  ? 'script'
                  : 'stylesheet',
          }),
      sha256: sha256(data),
    })),
  };
  return { files, manifest };
}
