import { readFile, stat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const documents = ['README.md', 'CHANGELOG.md', 'CONTRIBUTING.md', 'SECURITY.md', 'CODE_OF_CONDUCT.md',
  'THIRD_PARTY_NOTICES.md', 'docs/GETTING_STARTED.md', 'docs/INSTALLATION.md', 'docs/RELEASING.md', 'docs/OPEN_SOURCE_READINESS.md', 'docs/images/README.md', 'skills/pitwall/SKILL.md'];
const errors = [];
let checked = 0;
for (const document of documents) {
  const path = resolve(root, document);
  const source = await readFile(path, 'utf8');
  // Check inline Markdown links/images and HTML image sources used by GitHub pictures.
  const targets = [...source.matchAll(/\]\(([^\s)]+)(?:\s+"[^"]*")?\)/g)].map(match => match[1]);
  targets.push(...[...source.matchAll(/\b(?:src|srcset)="([^"]+)"/g)].map(match => match[1]));
  for (const target of targets) {
    if (/^(?:[a-z][a-z\d+.-]*:|#|\/\/)/i.test(target)) continue;
    const relative = decodeURIComponent(target.split(/[?#]/)[0]);
    if (!relative) continue;
    try { await stat(resolve(dirname(path), relative)); checked++; }
    catch { errors.push(`${document}: missing target ${target}`); }
  }
}
for (const workspace of ['', 'daemon/', 'dashboard/', 'protocol/']) {
  const manifest = JSON.parse(await readFile(resolve(root, workspace, 'package.json'), 'utf8'));
  if (manifest.license !== 'MIT') errors.push(`${workspace}package.json: expected MIT license`);
  if (manifest.engines?.node !== '>=22.18') errors.push(`${workspace}package.json: expected Node >=22.18`);
}
if (errors.length) {
  console.error(errors.join('\n'));
  process.exitCode = 1;
} else {
  console.log(`Checked ${documents.length} public documents, ${checked} local links and 4 manifests.`);
}
