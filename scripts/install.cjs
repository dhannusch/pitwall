/* Portable Cloudflare-connector installer. No dependencies and no CLI login credentials.
 * The caller supplies request(method, path, body?) returning Cloudflare's API envelope.
 * Persist adminKey privately before a fresh install. Never print it or request bodies.
 */
async function installPitwall({ accountId, request, workerName = 'pitwall', releaseBase, manifest, workerJs, adminKey, waitSeconds = 60 }) {
  if (!/^[a-f\d]{32}$/i.test(accountId ?? '')) throw new Error('Choose a valid Cloudflare account ID.');
  if (!/^[a-z][a-z\d-]{1,61}[a-z\d]$/.test(workerName)) throw new Error('Choose a valid Worker name.');
  if (typeof request !== 'function') throw new Error('A Cloudflare request adapter is required.');
  if (!Number.isFinite(waitSeconds) || waitSeconds < 0 || waitSeconds > 120) throw new Error('waitSeconds must be between 0 and 120.');
  const steps = [];
  const result = (response, step) => {
    if (!response || response.success !== true || response.result === undefined) throw new Error(`${step} failed. Check the account permissions and Cloudflare response privately.`);
    steps.push(step);
    return response.result;
  };
  // Validate and verify all downloaded code before changing the account.
  if (!manifest || !workerJs) {
    const url = new URL(releaseBase ?? '');
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new Error('Use an HTTPS release base URL without credentials.');
    const download = async (file) => {
      const response = await fetch(`${url.href.replace(/\/$/, '')}/${file}`, { signal: AbortSignal.timeout(30000) });
      if (!response.ok) throw new Error(`Could not download ${file}.`);
      return response.text();
    };
    manifest ??= JSON.parse(await download('manifest.json'));
    workerJs ??= await download('pitwall.js');
  }
  const expected = manifest?.files?.['pitwall.js'];
  if (manifest?.name !== 'pitwall' || !/^\d+\.\d+\.\d+(?:-[a-z\d.-]+)?$/.test(manifest.version ?? '') ||
      !/^\d{4}-\d{2}-\d{2}$/.test(manifest.compatibility_date ?? '') ||
      !/^[a-f\d]{64}$/.test(expected?.sha256 ?? '') || !Number.isSafeInteger(expected?.bytes) || expected.bytes < 1 || expected.bytes > 10_000_000 || typeof workerJs !== 'string') {
    throw new Error('Invalid Pitwall release manifest.');
  }
  const bytes = new TextEncoder().encode(workerJs);
  const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('');
  if (bytes.length !== expected.bytes || digest !== expected.sha256) throw new Error('Dashboard bundle does not match the release manifest.');
  const base = `/accounts/${accountId}/workers`;
  const subdomain = result(await request('GET', `${base}/subdomain`), 'Read workers.dev address');
  if (!/^[a-z\d][a-z\d-]*[a-z\d]$/.test(subdomain?.subdomain ?? '')) throw new Error('Choose a workers.dev subdomain in Cloudflare Workers & Pages, then retry.');
  const origin = `https://${workerName}.${subdomain.subdomain}.workers.dev`;
  let existing = false;
  for (let page = 1; page <= 50; page++) {
    const response = await request('GET', `${base}/scripts?page=${page}&per_page=100`);
    const scripts = result(response, 'Check existing Workers');
    if (!Array.isArray(scripts) || scripts.some(script => typeof script?.id !== 'string')) throw new Error('Invalid Workers list.');
    if (scripts.some(script => script.id === workerName)) { existing = true; break; }
    const pages = response.result_info?.total_pages;
    if ((Number.isSafeInteger(pages) && page >= pages) || (!pages && scripts.length < 100)) break;
    if (page === 50 || (!pages && scripts.length >= 100)) throw new Error('Could not safely determine whether the Worker exists.');
  }
  let bindings = [{ type: 'durable_object_namespace', name: 'OWNER', class_name: 'Owner' },
    { type: 'plain_text', name: 'PITWALL_INSTALL_VERSION', text: manifest.version }];
  if (existing) {
    const settings = result(await request('GET', `${base}/scripts/${workerName}/settings`), 'Verify existing Pitwall deployment');
    const old = settings?.bindings;
    if (!Array.isArray(old) || !old.some(b => b.name === 'PITWALL_INSTALL_VERSION' && b.type === 'plain_text') ||
        !old.some(b => b.name === 'OWNER' && b.type === 'durable_object_namespace' && b.class_name === 'Owner') ||
        !old.some(b => b.name === 'PITWALL_ADMIN_KEY' && b.type === 'secret_text')) {
      throw new Error('This Worker is not a recognized Pitwall installation. Choose another name. Nothing was replaced.');
    }
    // Preserve all unrelated settings bindings and the exact existing DO namespace.
    bindings = old.filter(b => b.type !== 'secret_text' && b.name !== 'PITWALL_INSTALL_VERSION');
    bindings.push({ type: 'plain_text', name: 'PITWALL_INSTALL_VERSION', text: manifest.version });
  } else {
    if (typeof adminKey !== 'string' || adminKey.length < 32 || /\s/.test(adminKey)) throw new Error('Save a random admin key of at least 32 characters privately, then pass it to the installer.');
    bindings.push({ type: 'secret_text', name: 'PITWALL_ADMIN_KEY', text: adminKey });
  }
  const metadata = { main_module: 'pitwall.js', compatibility_date: manifest.compatibility_date, bindings,
    observability: { enabled: true },
    ...(existing ? { keep_bindings: ['secret_text'] } : { migrations: { new_tag: 'v1', new_sqlite_classes: ['Owner'] } }) };
  const body = new FormData();
  body.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
  body.append('pitwall.js', new Blob([workerJs], { type: 'application/javascript+module' }), 'pitwall.js');
  result(await request('PUT', `${base}/scripts/${workerName}`, body), existing ? 'Updated Pitwall' : 'Created Pitwall');
  // After upload, errors become a recoverable result. Never lose the saved admin key on retry.
  let signInUrl = null;
  let pending = null;
  try {
    result(await request('POST', `${base}/scripts/${workerName}/subdomain`, { enabled: true, previews_enabled: false }), 'Enabled dashboard address');
    if (adminKey) {
      const until = Date.now() + waitSeconds * 1000;
      while (Date.now() < until) {
        try {
          const response = await fetch(`${origin}/api/sign-in-link`, { method: 'POST', redirect: 'error',
            headers: { authorization: `Bearer ${adminKey}` }, signal: AbortSignal.timeout(Math.min(10000, Math.max(1, until - Date.now()))) });
          if (response.ok) {
            const data = await response.json();
            const url = new URL(data.url);
            if (url.origin !== origin || !/^\/auth\/[a-z\d_-]{20,}$/i.test(url.pathname) || url.search || url.hash) throw new Error('Invalid sign-in response.');
            signInUrl = url.href; break;
          }
        } catch { /* A new workers.dev address may need time to propagate. */ }
        if (Date.now() < until) await new Promise(resolve => setTimeout(resolve, Math.min(3000, until - Date.now())));
      }
    }
    if (!signInUrl && adminKey) pending = 'The Worker is installed. Retry with the same saved admin key when the address is ready.';
  } catch { pending = 'The Worker was uploaded. Retry with the same name and saved admin key to finish enabling its address.'; }
  return { fresh: !existing, dashboard_url: origin, mcp_url: `${origin}/mcp`, version: manifest.version,
    sign_in_url: signInUrl, pending, steps };
}

if (typeof module !== 'undefined') module.exports = { installPitwall };
