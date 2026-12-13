/** Included verbatim in the nonce-protected page and exercised by the crypto regression tests. */
export const encryptCompletionScript = `async function encryptCompletion(publicKey,flow,code){
  const decode=s=>Uint8Array.from(atob(s.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
  const encode=b=>btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\\+/g,'-').replace(/\\//g,'_').replace(/=+$/,'');
  const keys=await crypto.subtle.generateKey({name:'ECDH',namedCurve:'P-256'},true,['deriveKey']);
  const peer=await crypto.subtle.importKey('raw',decode(publicKey),{name:'ECDH',namedCurve:'P-256'},false,[]);
  const key=await crypto.subtle.deriveKey({name:'ECDH',public:peer},keys.privateKey,{name:'AES-GCM',length:256},false,['encrypt']);
  const iv=crypto.getRandomValues(new Uint8Array(12)),bytes=new TextEncoder().encode(code);
  try{
    const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:new TextEncoder().encode('pitwall-claude-login:'+flow)},key,bytes);
    return {request:crypto.randomUUID(),publicKey:encode(await crypto.subtle.exportKey('raw',keys.publicKey)),iv:encode(iv),ciphertext:encode(ciphertext)};
  }finally{bytes.fill(0)}
}`;
