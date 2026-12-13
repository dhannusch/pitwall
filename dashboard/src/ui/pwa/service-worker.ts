/** No fetch handler: authenticated pages, job data and transcripts are never cached. */
export const serviceWorker = `
self.addEventListener('install',event=>event.waitUntil(self.skipWaiting()));
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()));
// Keep a clicked destination alive while a suspended or newly opened page resumes.
// Nothing is cached or persisted. A later ordinary app launch must not replay a click.
const notificationTargets=new Set();
function deliverTarget(pending,client,confirmed=false){
  if(pending.clientId&&pending.clientId!==client.id)return;
  if(new URL(client.url).origin!==self.location.origin)return;
  pending.clientId=client.id;
  if(confirmed&&client.url===pending.url){pending.finish();return}
  client.postMessage({type:'pitwall-notification-target',url:pending.url});
}
self.addEventListener('message',event=>{
  if(event.data?.type!=='pitwall-notification-ready'||event.source?.type!=='window')return;
  for(const pending of notificationTargets)deliverTarget(pending,event.source,true);
});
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
    // The most recent tap wins if two notifications are opened in quick succession.
    for(const pending of notificationTargets)pending.finish();
    let target=new URL('/',self.location.origin);
    try{const candidate=new URL(event.notification.data?.url||'/',self.location.origin);if(candidate.origin===self.location.origin)target=candidate}catch{}
    const windows=(await self.clients.matchAll({type:'window',includeUncontrolled:true})).filter(client=>new URL(client.url).origin===self.location.origin);
    const client=windows.find(client=>client.url===target.href)||windows.find(client=>client.focused)||windows.find(client=>client.visibilityState==='visible')||windows[0];
    let finish;
    const delivered=new Promise(resolve=>{finish=resolve});
    const pending={url:target.href,clientId:client?.id,finish:()=>{notificationTargets.delete(pending);clearTimeout(timer);finish()}};
    const timer=setTimeout(pending.finish,10000);
    notificationTargets.add(pending);
    try{
      if(client){
        // Focusing first lets Home Screen apps resume before browser navigation.
        let awake=client;try{awake=await client.focus()||client}catch{}
        try{
          if(awake.url===target.href){pending.finish();return}
          const navigated=await awake.navigate(target.href);
          if(navigated)deliverTarget(pending,navigated);else deliverTarget(pending,awake);
        }catch{deliverTarget(pending,awake)}
      }else{
        const opened=await self.clients.openWindow(target.href);
        if(opened)deliverTarget(pending,opened);
      }
      // The page requests its destination on load, focus and visibility change.
      // waitUntil keeps this handoff alive even if the browser restores an old URL.
      await delivered;
    }finally{pending.finish()}
  })());
});
`;
