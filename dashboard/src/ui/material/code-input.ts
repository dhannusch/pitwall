/** Format both owner-device and worker-computer codes without changing their meaning. */
export const codeInput = `{
for(const input of document.querySelectorAll('[data-code-input]')){
  input.addEventListener('input',()=>{
    const prefix=input.value.slice(0,input.selectionStart??input.value.length).replace(/[^a-z0-9]/gi,'').length;
    const raw=input.value.toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,8);
    input.value=raw.length>4?raw.slice(0,4)+'-'+raw.slice(4):raw;
    const caret=Math.min(input.value.length,prefix+(prefix>4?1:0));
    input.setSelectionRange(caret,caret);
  });
}
}`;
