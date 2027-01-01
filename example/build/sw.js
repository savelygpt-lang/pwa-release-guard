const version="B",cacheName='shell-'+version;
self.addEventListener('install',e=>e.waitUntil((async()=>{
 const c=await caches.open(cacheName);await c.addAll(['/index.html','/app.js','/style.css']);
 
 
})()));
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
self.addEventListener('message',e=>{
 if(e.data?.type==='PWA_GUARD_IDENTIFY')e.ports[0]?.postMessage({release:version});
});
self.addEventListener('fetch',e=>{
 const u=new URL(e.request.url);if(u.origin!==self.location.origin||!['/index.html','/app.js','/style.css'].includes(u.pathname))return;
 
 e.respondWith((async()=>{const c=await caches.open(cacheName);return (await c.match(e.request))||fetch(e.request)})());
});