import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, writeFile, mkdir, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
const exec = promisify(execFile);
const { installPitwall } = createRequire(import.meta.url)('../dist/release/install.cjs');
const out = resolve('dist/release');
const manifest = JSON.parse(await readFile(`${out}/manifest.json`, 'utf8'));
const workerJs = await readFile(`${out}/pitwall.js`, 'utf8');
const accountId = 'a'.repeat(32);
const key = 'synthetic-install-check-key-'.repeat(3);
const ok = result => ({ success: true, result });

function fakeAccount({ existing = false, unrelated = false, failAddress = false } = {}) {
  const changes = [];
  const owner = { type: 'durable_object_namespace', name: 'OWNER', class_name: 'Owner', namespace_id: 'existing-owner-namespace' };
  const request = async (method, path, body) => {
    if (method === 'GET' && path.endsWith('/subdomain')) return ok({ subdomain: 'example-owner' });
    if (method === 'GET' && path.includes('/scripts?')) return ok(existing ? [{ id: 'pitwall' }] : []);
    if (method === 'GET' && path.endsWith('/settings')) return ok({ bindings: unrelated ? [] : [owner,
      { type: 'plain_text', name: 'PITWALL_INSTALL_VERSION', text: '0.0.1' },
      { type: 'secret_text', name: 'PITWALL_ADMIN_KEY' },
      { type: 'secret_text', name: 'OTHER_SECRET' }] });
    changes.push({ method, path, metadata: body instanceof FormData ? JSON.parse(await body.get('metadata').text()) : body });
    if (failAddress && path.endsWith('/subdomain')) throw new Error('Synthetic unavailable address');
    return ok({});
  };
  return { request, changes, owner };
}
const options = { accountId, manifest, workerJs, waitSeconds: 0 };

test('fresh connector install binds SQLite Owner and uses the caller-persisted key', async () => {
  const fake = fakeAccount();
  const result = await installPitwall({ ...options, request: fake.request, adminKey: key });
  assert.equal(result.fresh, true);
  assert.equal(result.dashboard_url, 'https://pitwall.example-owner.workers.dev');
  const metadata = fake.changes[0].metadata;
  assert.deepEqual(metadata.migrations, { new_tag: 'v1', new_sqlite_classes: ['Owner'] });
  assert.equal(metadata.bindings.find(b => b.name === 'PITWALL_ADMIN_KEY').text, key);
  assert.ok(!JSON.stringify(result).includes(key));
});

test('updates retain the exact Owner namespace and all secret bindings without rotation', async () => {
  const fake = fakeAccount({ existing: true });
  const result = await installPitwall({ ...options, request: fake.request });
  assert.equal(result.fresh, false);
  const metadata = fake.changes[0].metadata;
  assert.deepEqual(metadata.bindings.find(b => b.name === 'OWNER'), fake.owner);
  assert.deepEqual(metadata.keep_bindings, ['secret_text']);
  assert.equal(metadata.migrations, undefined);
  assert.ok(!metadata.bindings.some(b => b.type === 'secret_text'));
});

test('refuses unrelated Workers, corrupt artifacts and missing fresh keys before writes', async () => {
  const unrelated = fakeAccount({ existing: true, unrelated: true });
  await assert.rejects(installPitwall({ ...options, request: unrelated.request }), /not a recognized/);
  assert.equal(unrelated.changes.length, 0);
  const corrupt = fakeAccount();
  await assert.rejects(installPitwall({ ...options, workerJs: workerJs + 'tamper', request: corrupt.request, adminKey: key }), /does not match/);
  assert.equal(corrupt.changes.length, 0);
  await assert.rejects(installPitwall({ ...options, request: corrupt.request }), /Save a random admin key/);
  assert.equal(corrupt.changes.length, 0);
});

test('partial install returns a retryable result and never returns the admin key', async () => {
  const fake = fakeAccount({ failAddress: true });
  const result = await installPitwall({ ...options, request: fake.request, adminKey: key });
  assert.match(result.pending, /Retry/);
  assert.ok(!JSON.stringify(result).includes(key));
});

test('release manifest matches the distributable bytes', async () => {
  for (const [file, expected] of Object.entries(manifest.files)) {
    const bytes = await readFile(join(out, file));
    assert.equal(bytes.length, expected.bytes);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), expected.sha256);
  }
});

test('packed npm artifact starts its own daemon outside the source tree', { timeout: 30000 }, async () => {
  const temp = await mkdtemp(join(tmpdir(), 'pw-pack-'));
  let pid;
  try {
    const { stdout } = await exec('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', temp], { cwd: `${out}/package` });
    const packed = JSON.parse(stdout)[0];
    assert.ok(packed.files.every(f => !f.path.endsWith('.ts')));
    assert.ok(packed.files.some(f => f.path === 'bridge/mcp.js'));
    await exec('npm', ['install', '--ignore-scripts', '--offline', '--prefix', temp, join(temp, packed.filename)]);
    const bin = join(temp, 'bin');
    await mkdir(bin);
    await symlink(process.execPath, join(bin, 'node'));
    const home = join(temp, 'state');
    const env = { ...process.env, PATH: bin, PITWALL_HOME: home };
    const cli = join(temp, 'node_modules', manifest.npm.name, 'cli/main.js');
    const help = await exec(process.execPath, [cli, '--help'], { cwd: temp, env });
    assert.match(help.stdout, /pitwall hires/);
    // Start through the separately bundled bridge first. This catches paths that
    // work in cli/main.js but resolve differently in bridge/mcp.js.
    const bridgeFile = join(temp, 'node_modules', manifest.npm.name, 'bridge/mcp.js');
    const bridgeOutput = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [bridgeFile], { cwd: temp, env: { ...env, PITWALL_BRIDGE_JOB: 'synthetic-job', PITWALL_BRIDGE_KEY: 'synthetic-bridge-key-for-package-test' } });
      let stdout = '';
      const timer = setTimeout(() => { child.kill(); reject(new Error('Packaged bridge did not finish')); }, 20000);
      child.stdout.on('data', bytes => { stdout += bytes; });
      child.on('error', reject);
      child.on('close', () => { clearTimeout(timer); resolve(stdout); });
      child.stdin.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'note', arguments: { body: 'Synthetic package check' } } }) + '\n');
    });
    assert.ok(!bridgeOutput.includes('bridge unavailable'));
    assert.ok(JSON.parse(bridgeOutput).result.isError);
    const result = await exec(process.execPath, [cli, 'status'], { cwd: temp, env, timeout: 20000 });
    pid = Number((await readFile(join(home, 'daemon.pid'), 'utf8')).trim());
    assert.deepEqual(JSON.parse(result.stdout), { jobs: [], toolUpdates: { automatic: false, tools: {} } });
    assert.ok(Number.isSafeInteger(pid) && pid > 1);
    process.kill(pid, 'SIGTERM');
    pid = undefined;
  } finally {
    if (pid) { try { process.kill(pid, 'SIGTERM'); } catch {} }
    await rm(temp, { recursive: true, force: true });
  }
});

test('the release build leaves the npm publisher in the source checkout', async () => {
  await assert.rejects(readFile(join(out, 'publish-npm.mjs')), { code: 'ENOENT' });
});

test('publishing retries verify integrity and never hide registry failures', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'pw-publish-check-'));
  try {
    const bin = join(temp, 'bin'); await mkdir(bin);
    const fixtureNpm = join(bin, 'npm');
    await writeFile(fixtureNpm, `#!${process.execPath}\nconst fs=require('node:fs'); if(process.argv[2]==='view'){ if(process.env.SYNTHETIC_REGISTRY_ERROR){console.log(JSON.stringify({error:{code:process.env.SYNTHETIC_REGISTRY_ERROR}}));process.exit(1)} console.log(JSON.stringify(process.env.SYNTHETIC_INTEGRITY))}else if(process.argv[2]==='publish'){if(!require('node:path').isAbsolute(process.argv[3])){console.error('Expected an absolute tarball path');process.exit(42)}fs.writeFileSync(process.env.SYNTHETIC_PUBLISH_MARKER,'published')}else{process.exit(2)}\n`, { mode: 0o755 });
    const bytes = Buffer.from('synthetic tarball bytes, never a real package');
    await writeFile(join(temp, 'package.tgz'), bytes);
    await writeFile(join(temp, 'manifest.json'), JSON.stringify(manifest));
    const marker = join(temp, 'published');
    const env = { ...process.env, PATH: `${bin}:${dirname(process.execPath)}`, SYNTHETIC_PUBLISH_MARKER: marker,
      SYNTHETIC_INTEGRITY: 'sha512-' + createHash('sha512').update(bytes).digest('base64') };
    const script = resolve('scripts/publish-npm.mjs');
    await exec(process.execPath, [script, temp], { env });
    await assert.rejects(readFile(marker), { code: 'ENOENT' });
    await assert.rejects(exec(process.execPath, [script, temp], { env: { ...env, SYNTHETIC_INTEGRITY: 'sha512-different' } }), /different bytes/);
    await assert.rejects(exec(process.execPath, [script, temp], { env: { ...env, SYNTHETIC_REGISTRY_ERROR: 'E401' } }), /Publication was not attempted/);
    await assert.rejects(readFile(marker), { code: 'ENOENT' });
    await exec(process.execPath, [script, basename(temp)], { cwd: dirname(temp), env: { ...env, SYNTHETIC_REGISTRY_ERROR: 'E404' } });
    assert.equal(await readFile(marker, 'utf8'), 'published');
  } finally { await rm(temp, { recursive: true, force: true }); }
});
