// Local adapter for the portable connector installer. Tokens stay in the environment.
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, lstat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';
const { installPitwall } = createRequire(import.meta.url)('./install.cjs');
const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
const token = process.env.CLOUDFLARE_API_TOKEN;
const workerName = process.env.PITWALL_WORKER_NAME || 'pitwall';
if (!/^[a-f\d]{32}$/i.test(accountId ?? '') || !token || !/^[a-z][a-z\d-]{1,61}[a-z\d]$/.test(workerName)) {
  throw new Error('Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN privately. PITWALL_WORKER_NAME is optional.');
}
const home = resolve(process.env.PITWALL_HOME || join(homedir(), '.pitwall'));
const dir = join(home, 'install', accountId);
await mkdir(dir, { recursive: true, mode: 0o700 });
const stateFile = join(dir, `${workerName}.json`);
let state;
try {
  const info = await lstat(stateFile);
  if (!info.isFile() || info.isSymbolicLink() || (info.mode & 0o077)) throw new Error('Install state must be a private regular file.');
  state = JSON.parse(await readFile(stateFile, 'utf8'));
  if (state.accountId !== accountId || state.workerName !== workerName || typeof state.adminKey !== 'string' || state.adminKey.length < 32) throw new Error('Invalid saved install state. Do not replace or discard its admin key.');
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
  state = { accountId, workerName, adminKey: randomBytes(32).toString('hex') };
  // Persist before any account mutation. Retries always reuse the same key.
  await writeFile(stateFile, JSON.stringify(state) + '\n', { flag: 'wx', mode: 0o600 });
}
const request = async (method, path, body) => {
  const form = body instanceof FormData;
  const response = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    method, headers: { authorization: `Bearer ${token}`, ...(!form && body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: form ? body : JSON.stringify(body) } : {}), signal: AbortSignal.timeout(60000), redirect: 'error',
  });
  let data;
  try { data = await response.json(); } catch { throw new Error(`Cloudflare returned HTTP ${response.status}.`); }
  if (!response.ok) throw new Error(`Cloudflare returned HTTP ${response.status}. Check permissions privately.`);
  return data;
};
const result = await installPitwall({ accountId, workerName, request, adminKey: state.adminKey,
  releaseBase: process.env.PITWALL_RELEASE_BASE || 'https://github.com/dhannusch/pitwall/releases/latest/download' });
const temporary = `${stateFile}.${randomBytes(8).toString('hex')}.tmp`;
await writeFile(temporary, JSON.stringify({ ...state, result }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
await rename(temporary, stateFile);
console.log(JSON.stringify({ dashboard_url: result.dashboard_url, mcp_url: result.mcp_url, fresh: result.fresh,
  pending: result.pending, private_state_file: stateFile }, null, 2));
