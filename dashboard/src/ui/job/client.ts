export const client = `
const panel = document.querySelector('#job-panel');
const notice = document.querySelector('#job-notice');
const params = new URLSearchParams(location.search);
const query = new URLSearchParams({daemon:params.get('daemon'),job:params.get('job')}).toString();
let signedOut=false;
let dismissPending=false;
async function refresh() {
  if (signedOut || document.hidden) return;
  try {
    const response=await fetch('/api/job/view?'+query,{cache:'no-store',signal:AbortSignal.timeout(8000)});
    if(response.status===401){signedOut=true;panel.replaceChildren();notice.textContent='Your sign-in expired. Open a new sign-in link.';closeTranscript();return;}
    if(!response.ok)throw new Error('refresh');
    const expanded=[...panel.querySelectorAll('details[open][data-preserve]')].map(d=>d.dataset.preserve);
    const focusStop=document.activeElement?.hasAttribute('data-stop');
    const markup=await response.text();
    panel.innerHTML=markup;
    for(const detail of panel.querySelectorAll('details[data-preserve]'))detail.open=expanded.includes(detail.dataset.preserve);
    if(focusStop)panel.querySelector('[data-stop]')?.focus({preventScroll:true});
    if(dismissPending&&!panel.querySelector('[data-dismiss]'))location.assign('/');
    if(dismissPending){const button=panel.querySelector('[data-dismiss]');if(button)button.disabled=true;}
    if(notice.textContent.startsWith('Stop requested.')&&!panel.querySelector('[data-stop]'))notice.textContent='Job '+panel.querySelector('[data-state]').dataset.state+'.';
    if(notice.textContent.startsWith('Pushing the branch')){if(panel.querySelector('[data-pr]'))notice.textContent='Pull request opened.';else if(panel.querySelector('[data-publish-error]'))notice.textContent='';}
    if(notice.dataset.connection==='lost'){notice.textContent='';delete notice.dataset.connection;}
  } catch {notice.dataset.connection='lost';notice.textContent='Connection lost. Showing last known job details. Retrying…';}
}
async function poll(){await refresh();if(!signedOut)setTimeout(poll,500)}
poll();
const dialog=document.querySelector('#stop-dialog');
panel.addEventListener('click',event=>{if(event.target.closest('[data-stop]'))dialog.showModal()});
dialog.addEventListener('close',async()=>{
  if(dialog.returnValue!=='stop')return;
  notice.textContent='Stopping job…';
  const button=panel.querySelector('[data-stop]');if(button)button.disabled=true;
  try {
    const response=await fetch('/api/job/stop?'+query,{method:'POST',signal:AbortSignal.timeout(8000)});
    const result=await response.json();
    if(!response.ok){notice.textContent=result.error||'Could not stop the job. Try again.';return;}
    notice.textContent=response.status===202?'Stop requested. Waiting for the computer…':'The job has already ended.';
    await refresh();
  }catch{notice.textContent='Could not confirm the stop. Check the job state before trying again.';}
  finally{const button=panel.querySelector('[data-stop]');if(button)button.disabled=false;}
});
panel.addEventListener('click',async event=>{
  const button=event.target.closest('[data-dismiss]');
  if(!button||button.disabled||dismissPending)return;
  dismissPending=true;button.disabled=true;notice.textContent='Dismissing session…';
  try {
    const response=await fetch('/api/job/stop?'+query,{method:'POST',signal:AbortSignal.timeout(8000)});
    const result=await response.json();
    if(!response.ok)throw new Error(result.error);
    if(response.status===200){location.assign('/');return;}
    notice.textContent='Dismiss requested. Waiting for the computer…';
  }catch(error){
    dismissPending=false;
    const current=panel.querySelector('[data-dismiss]');if(current)current.disabled=false;
    notice.textContent=error.message||'Could not dismiss the session. Try again.';
  }
});
panel.addEventListener('click',async event=>{
  const button=event.target.closest('[data-publish]');
  if(!button||button.disabled)return;
  button.disabled=true;notice.textContent='Opening pull request…';
  try {
    const response=await fetch('/api/job/publish?'+query,{method:'POST',signal:AbortSignal.timeout(8000)});
    const result=await response.json();
    if(!response.ok){notice.textContent=result.error||'Could not open the pull request. Try again.';return;}
    notice.textContent=response.status===202?'Pushing the branch and opening the pull request on your computer…':'This job already has a pull request.';
    await refresh();
  }catch{notice.textContent='Could not confirm the request. Check the job before trying again.';}
  finally{if(button.isConnected)button.disabled=false;}
});
let socket;
const output=document.querySelector('#transcript-text');
const streamStatus=document.querySelector('#transcript-status');
const openButton=document.querySelector('#open-transcript');
const closeButton=document.querySelector('#close-transcript');
function closeTranscript(){if(socket){socket.close();socket=undefined;}openButton.hidden=false;closeButton.hidden=true;}
openButton.addEventListener('click',()=>{
  closeTranscript();output.textContent='';streamStatus.textContent='Connecting to the computer…';
  const current=new WebSocket(location.origin.replace(/^http/,'ws')+'/api/job/transcript?'+query);
  socket=current;openButton.hidden=true;closeButton.hidden=false;
  let ended=false;
  current.onopen=()=>{streamStatus.textContent='Live from your computer. This text is not stored by the dashboard.'};
  current.onmessage=event=>{
    if(socket!==current)return;
    let frame;try{frame=JSON.parse(event.data)}catch{return}
    if(frame.type!=='transcript.data'||frame.job!==params.get('job')||typeof frame.text!=='string'||frame.text.length>32768||typeof frame.done!=='boolean')return;
    if(output.textContent.length+frame.text.length>2*1024*1024){streamStatus.textContent='Display limit reached. Reopen to read from the beginning.';ended=true;closeTranscript();return;}
    output.append(document.createTextNode(frame.text));
    if(frame.done){ended=true;streamStatus.textContent=frame.error==='too-large'?'Transcript exceeds the display limit. Read the full session on your computer.':frame.error?'Transcript unavailable. The computer may not have a saved session yet.':'Stream ended.';closeTranscript();}
  };
  current.onclose=()=>{if(socket!==current)return;socket=undefined;openButton.hidden=false;closeButton.hidden=true;if(!ended)streamStatus.textContent='Stream disconnected. Reopen when the computer is online.'};
  current.onerror=()=>{streamStatus.textContent='Cannot connect. Check that your computer is online and you are signed in.'};
});
closeButton.addEventListener('click',()=>{closeTranscript();streamStatus.textContent='Stream closed. Displayed text stays here until you leave or reopen.'});
addEventListener('pagehide',closeTranscript);
`;
