const V="ofy-v12";
self.addEventListener("install",e=>{self.skipWaiting();e.waitUntil(caches.open(V).then(c=>c.addAll(["./","icon-192.png"])).catch(()=>{}))});
self.addEventListener("activate",e=>e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!=V).map(x=>caches.delete(x)))).then(()=>self.clients.claim())));
self.addEventListener("fetch",e=>{const r=e.request;if(r.method!="GET"||new URL(r.url).origin!=location.origin)return;e.respondWith(fetch(r).then(x=>{const c=x.clone();caches.open(V).then(h=>h.put(r,c));return x}).catch(()=>caches.match(r)))});
self.addEventListener("push",e=>{let j={};try{j=e.data?e.data.json():{}}catch(x){}const d=j.data||(j.notification?{title:j.notification.title,body:j.notification.body}:j)||{};
 e.waitUntil(self.registration.showNotification(d.title||"OFY Livraison",{body:d.body||"",icon:"icon-192.png",badge:"icon-192.png",tag:d.tag||undefined,renotify:true,vibrate:[200,100,200],data:{url:d.url||"./"}}))});
self.addEventListener("notificationclick",e=>{e.notification.close();const u=(e.notification.data&&e.notification.data.url)||"./";
 e.waitUntil(clients.matchAll({type:"window",includeUncontrolled:true}).then(L=>{for(const c of L){if(c.url.startsWith(u)&&"focus" in c)return c.focus()}return clients.openWindow(u)}))});
