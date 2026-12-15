import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, copyFile, cp, chmod, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
process.chdir(root);
const config = JSON.parse(await readFile('scripts/release-config.json', 'utf8'));
if (!/^@[a-z\d-]+\/[a-z\d-]+$/.test(config.name) || !/^\d+\.\d+\.\d+(?:-[a-z\d.-]+)?$/.test(config.version)) throw new Error('Invalid release name or version');
if (process.env.GITHUB_REF_TYPE === 'tag' && process.env.GITHUB_REF_NAME !== `v${config.version}`) throw new Error('Release tag does not match release-config.json');
const out = resolve('dist/release');
await rm(out, { recursive: true, force: true });
await mkdir(`${out}/package`, { recursive: true });
await build({
  entryPoints: ['daemon/src/cli/main.ts', 'daemon/src/bridge/mcp.ts'], outbase: 'daemon/src',
  outdir: `${out}/package`, bundle: true, platform: 'node', target: 'node22.18', format: 'esm',
  // Bundled ws loads Node built-ins through CommonJS.
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  packages: 'bundle', legalComments: 'eof',
});
await chmod(`${out}/package/cli/main.js`, 0o755);
const workerLicenses = (await Promise.all(['LICENSE', 'dashboard/src/ui/floor/assets/sora-LICENSE.txt', 'dashboard/src/ui/floor/assets/geist-LICENSE.txt', 'node_modules/zod/LICENSE', 'third_party/licenses/qrcode-generator-MIT.txt', 'third_party/licenses/heroicons-MIT.txt'].map(path => readFile(path, 'utf8')))).join('\n\n');
await writeFile(`${out}/LICENSES.txt`, workerLicenses);
await copyFile('THIRD_PARTY_NOTICES.md', `${out}/THIRD_PARTY_NOTICES.md`);
await build({ banner: { js: `/*! Bundled project, font and dependency licenses:\n${workerLicenses.replaceAll('*/', '* /')}\n*/` }, entryPoints: ['dashboard/src/index.ts'], outfile: `${out}/pitwall.js`, bundle: true,
  platform: 'neutral', target: 'es2022', format: 'esm', minify: true, legalComments: 'eof',
  external: ['cloudflare:workers'], conditions: ['workerd', 'worker', 'import'], mainFields: ['module', 'main'],
});
const zod = JSON.parse(await readFile('node_modules/zod/package.json', 'utf8'));
await writeFile(`${out}/package/package.json`, JSON.stringify({
  name: config.name, version: config.version, type: 'module', description: 'A self-hosted control plane for Claude Code and Codex workers.',
  bin: { pitwall: 'cli/main.js' }, engines: { node: '>=22.18' }, license: 'MIT',
  repository: { type: 'git', url: `${config.repository}.git` }, homepage: config.repository,
  bugs: { url: `${config.repository}/issues` }, publishConfig: { access: 'public' },
  files: ['cli/', 'bridge/', 'LICENSE', 'README.md', 'THIRD_PARTY_NOTICES.md', 'third_party/'],
}, null, 2) + '\n');
for (const name of ['LICENSE', 'README.md', 'THIRD_PARTY_NOTICES.md']) await copyFile(name, `${out}/package/${name}`);
const tagBase = `${config.repository}/blob/v${config.version}/`;
const rawBase = `https://raw.githubusercontent.com/dhannusch/pitwall/v${config.version}/`;
let readme = await readFile(`${out}/package/README.md`, 'utf8');
readme = readme.replace(/\b(src|srcset)="(docs\/images\/[^"]+)"/g, (_, attr, path) => `${attr}="${rawBase}${path}"`);
readme = readme.replace(/\]\(([^\s)]+)\)/g, (match, target) => {
  if (/^(?:[a-z][a-z\d+.-]*:|#)/i.test(target) || ['LICENSE', 'THIRD_PARTY_NOTICES.md'].includes(target)) return match;
  return `](${target.endsWith('/') ? tagBase.replace('/blob/', '/tree/') : tagBase}${target})`;
});
await writeFile(`${out}/package/README.md`, readme);
await cp('third_party', `${out}/package/third_party`, { recursive: true });
await copyFile('node_modules/ws/LICENSE', `${out}/package/third_party/licenses/ws-MIT.txt`);
await copyFile('node_modules/zod/LICENSE', `${out}/package/third_party/licenses/zod-MIT.txt`);
await writeFile(`${out}/package/THIRD_PARTY_NOTICES.md`, `# Package third-party notices\n\nThe CLI bundles Zod ${zod.version}, licensed under MIT. See third_party/licenses/zod-MIT.txt. The CLI also bundles ws under MIT. See third_party/licenses/ws-MIT.txt.\n\nCodex protocol declarations retain their upstream Apache-2.0 terms. Copies of the OpenAI Codex license and NOTICE are in third_party/licenses/. Pitwall narrows the upstream declarations to the fields it uses.\n\nThis CLI package does not contain vendor artwork or fonts.\n`);
await build({ entryPoints: ['scripts/install.cjs'], outfile: `${out}/install.cjs`, bundle: true, platform: 'neutral', target: 'es2022', format: 'cjs', legalComments: 'eof' });
await copyFile('scripts/publish-npm.mjs', `${out}/publish-npm.mjs`);
const manifest = { name: 'pitwall', version: config.version, compatibility_date: config.compatibility_date,
  npm: { name: config.name, version: config.version }, files: {} };
for (const name of ['pitwall.js', 'install.cjs', 'LICENSES.txt', 'THIRD_PARTY_NOTICES.md']) {
  const bytes = await readFile(`${out}/${name}`);
  manifest.files[name] = { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
}
await writeFile(`${out}/manifest.json`, JSON.stringify(manifest, null, 2) + '\n');
console.log(`Built ${config.name}@${config.version} and dashboard in dist/release`);
