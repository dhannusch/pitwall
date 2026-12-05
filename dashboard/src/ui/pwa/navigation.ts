/** Runs on every page, including restored Home Screen windows. */
export const notificationNavigation = `{
if('serviceWorker' in navigator){
  const workers=navigator.serviceWorker;
  const ready=()=>{if(document.visibilityState==='visible')workers.controller?.postMessage({type:'pitwall-notification-ready'})};
  workers.addEventListener('message',event=>{
    if(event.source?.scriptURL!==new URL('/sw.js',location.origin).href||event.data?.type!=='pitwall-notification-target'||typeof event.data.url!=='string')return;
    let target;try{target=new URL(event.data.url)}catch{return}
    if(target.origin!==location.origin)return;
    if(location.href!==target.href)location.assign(target.href);else ready();
  });
  workers.addEventListener('controllerchange',ready);
  addEventListener('pageshow',ready);addEventListener('focus',ready);
  document.addEventListener('visibilitychange',ready);
  workers.register('/sw.js',{scope:'/'}).then(ready).catch(()=>{});
  ready();
}
}`;
