/** No fetch handler: authenticated pages, job data and transcripts are never cached. */
export const serviceWorker = `
self.addEventListener('install',event=>event.waitUntil(self.skipWaiting()));
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()));
self.addEventListener('push',event=>{
  event.waitUntil((async()=>{
    let raw;try{raw=event.data?.json()}catch{}
    const title=typeof raw?.title==='string'?raw.title.slice(0,100):'Pitwall update';
    const body=typeof raw?.body==='string'?raw.body.slice(0,500):'Open Pitwall to see the latest activity.';
    let target=new URL('/',self.location.origin);
    try{const candidate=new URL(raw?.url||'/',self.location.origin);if(candidate.origin===self.location.origin)target=candidate}catch{}
    const tag=typeof raw?.id==='string'?raw.id.slice(0,300):'pitwall-update';
    const existing=await self.registration.getNotifications({tag});
    if(existing.length)return;
    await self.registration.showNotification(title,{body,tag,renotify:false,icon:'/icons/192.png',badge:'/icons/192.png',data:{url:target.href}});
  })());
});
self.addEventListener('notificationclick',event=>{
  event.notification.close();
  event.waitUntil((async()=>{
    let target=new URL('/',self.location.origin);
    try{const candidate=new URL(event.notification.data?.url||'/',self.location.origin);if(candidate.origin===self.location.origin)target=candidate}catch{}
    const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    for(const client of windows){if(new URL(client.url).origin===self.location.origin){await client.navigate(target.href);await client.focus();return}}
    await self.clients.openWindow(target.href);
  })());
});
`;
