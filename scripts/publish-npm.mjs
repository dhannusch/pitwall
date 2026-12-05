// Run only in the owner-approved release environment. No long-lived npm token.
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
const dir = resolve(process.argv[2] || 'release');
const files = (await readdir(dir)).filter(file => file.endsWith('.tgz'));
if (files.length !== 1) throw new Error('Expected exactly one tested npm tarball');
const manifest = JSON.parse(await readFile(`${dir}/manifest.json`, 'utf8'));
const name = manifest.npm?.name;
const version = manifest.npm?.version;
if (!/^@[a-z\d-]+\/[a-z\d-]+$/.test(name ?? '') || !/^\d+\.\d+\.\d+(?:-[a-z\d.-]+)?$/.test(version ?? '')) throw new Error('Invalid package identity');
const tarball = `${dir}/${files[0]}`;
const expected = 'sha512-' + createHash('sha512').update(await readFile(tarball)).digest('base64');
let existing;
try {
  existing = JSON.parse(execFileSync('npm', ['view', `${name}@${version}`, 'dist.integrity', '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }));
} catch (error) {
  let response;
  try { response = JSON.parse(String(error.stdout)); } catch { throw new Error('Could not verify the npm version. Publication was not attempted.'); }
  if (response.error?.code !== 'E404') throw new Error('Could not verify npm access. Publication was not attempted.');
}
if (existing) {
  if (existing !== expected) throw new Error('This version already exists with different bytes. Choose a new version.');
  console.log('The identical tested npm package is already published.');
} else {
  execFileSync('npm', ['publish', tarball, '--access', 'public', '--provenance'], { stdio: 'inherit' });
}
