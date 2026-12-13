import { createInterface } from 'node:readline';
if (process.env.MODE === 'old') {
  console.log('https://claude.ai/oauth/authorize?code=true');
  setInterval(()=>{},1000);
} else {
  if (process.env.CLAUDE_CODE_OAUTH_TOKEN) process.exit(9);
  process.stdout.write('https://claude.ai/oauth/authorize?code=true\nPaste code here if prompted > ');
  createInterface({input:process.stdin}).on('line',line=>{
    if(line==='PITWALL_APPROVAL_PROBE#PITWALL_STATE_PROBE'){
      console.log('Login successful');process.exit(0);
    }
    console.log("That doesn't look like the full code. Paste code here if prompted > ");
  });
}
