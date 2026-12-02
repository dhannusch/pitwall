export const client = `
const theme=document.querySelector('#theme');let saved;try{saved=localStorage.getItem('pitwall-theme')}catch{}
function setTheme(value){document.documentElement.dataset.theme=value;theme.textContent=value==='dark'?'☀':'☾';theme.setAttribute('aria-label',value==='dark'?'Switch to light theme':'Switch to dark theme')}
setTheme(saved==='light'||saved==='dark'?saved:matchMedia('(prefers-color-scheme:dark)').matches?'dark':'light');
theme.addEventListener('click',()=>{const value=document.documentElement.dataset.theme==='dark'?'light':'dark';setTheme(value);try{localStorage.setItem('pitwall-theme',value)}catch{}});
const enable=document.querySelector('#enable'),disable=document.querySelector('#disable'),test=document.querySelector('#test-push'),save=document.querySelector('#save');
const status=document.querySelector('#status'),message=document.querySelector('#message'),form=document.querySelector('#preferences');
let subscription,registration;
const supported='serviceWorker'in navigator&&'PushManager'in window&&'Notification'in window;
async function api(path,body){const response=await fetch('/api/push/'+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});const result=await response.json();if(!response.ok)throw new Error(result.error||'Could not update notifications.');return result}
function preferences(){return Object.fromEntries([...form.querySelectorAll('input')].map(input=>[input.name,input.checked]))}
function show(enabled){enable.hidden=enabled;disable.hidden=!enabled;test.hidden=!enabled;save.disabled=!enabled;status.textContent=enabled?'Notifications are on for this device.':'Notifications are off for this device.'}
async function initialize(){
  if(!supported){enable.disabled=true;save.disabled=true;status.textContent='This browser cannot enable notifications here. On iPhone, add Pitwall to the Home Screen and open it there.';return}
  try{
    registration=await navigator.serviceWorker.register('/sw.js',{scope:'/'});await navigator.serviceWorker.ready;
    subscription=await registration.pushManager.getSubscription();
    if(subscription){const current=await api('status',{endpoint:subscription.endpoint});show(current.enabled);if(current.preferences)for(const input of form.querySelectorAll('input'))input.checked=current.preferences[input.name];if(current.lastStatus!==null&&current.lastStatus!==undefined&&(current.lastStatus===0||current.lastStatus>=400))message.textContent='The last notification could not be delivered. Try turning notifications off and on.';}
    else show(false);
    if(Notification.permission==='denied'){enable.disabled=true;status.textContent='Notifications are blocked. Allow them in your browser or device settings, then reopen Pitwall.';}
  }catch{status.textContent='Could not check notifications. Refresh this page and try again.';}
}
enable.addEventListener('click',async()=>{
  enable.disabled=true;message.textContent='';
  try{
    // Invoke the permission prompt directly from the tap, before any network or registration wait.
    const permission=await Notification.requestPermission();
    if(permission!=='granted'){status.textContent='Notifications were not enabled. You can allow them in device settings.';return}
    registration=registration||await navigator.serviceWorker.register('/sw.js',{scope:'/'});await navigator.serviceWorker.ready;
    const response=await fetch('/api/push/key',{cache:'no-store'});if(!response.ok)throw new Error('Your sign-in may have expired. Reopen your sign-in link.');
    const {publicKey}=await response.json();const bytes=Uint8Array.from(atob(publicKey.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
    subscription=await registration.pushManager.getSubscription()||await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:bytes});
    await api('subscribe',{subscription:subscription.toJSON(),preferences:preferences()});show(true);message.textContent='Choose Send test notification to check delivery.';
  }catch(error){message.textContent=error.message||'Could not enable notifications. Try again.'}finally{enable.disabled=false}
});
disable.addEventListener('click',async()=>{disable.disabled=true;try{if(subscription){await api('unsubscribe',{endpoint:subscription.endpoint});await subscription.unsubscribe();subscription=undefined}show(false);message.textContent='Notifications are off for this device.'}catch(error){message.textContent=error.message}finally{disable.disabled=false}});
form.addEventListener('submit',async event=>{event.preventDefault();save.disabled=true;try{if(!subscription)throw new Error('Enable notifications on this device first.');await api('subscribe',{subscription:subscription.toJSON(),preferences:preferences()});message.textContent='Notification preferences saved.'}catch(error){message.textContent=error.message}finally{save.disabled=!subscription}});
test.addEventListener('click',async()=>{test.disabled=true;try{await api('test',{endpoint:subscription.endpoint});message.textContent='Test queued. A notification should arrive shortly.'}catch(error){message.textContent=error.message}finally{test.disabled=false}});
initialize();
`;
