/* Dependency-free boundary schemas for the portable connector installer.
 * Bundled with install.cjs so a connector needs neither npm nor Node imports.
 */
const ReleaseManifest = {
  parse(value) {
    const file = value?.files?.['pitwall.js'];
    if (value?.name !== 'pitwall' || !/^\d+\.\d+\.\d+(?:-[a-z\d.-]+)?$/.test(value?.version ?? '') ||
        !/^\d{4}-\d{2}-\d{2}$/.test(value?.compatibility_date ?? '') ||
        !/^[a-f\d]{64}$/.test(file?.sha256 ?? '') || !Number.isSafeInteger(file?.bytes) || file.bytes < 1 || file.bytes > 10000000) {
      throw new Error('Invalid Pitwall release manifest.');
    }
    return { name: value.name, version: value.version, compatibility_date: value.compatibility_date,
      files: { 'pitwall.js': { bytes: file.bytes, sha256: file.sha256 } } };
  },
};
const CloudflareEnvelope = {
  parse(value) {
    if (!value || value.success !== true || value.result === undefined) throw new Error('Invalid or unsuccessful Cloudflare response.');
    return { result: value.result, result_info: value.result_info };
  },
};
const WorkersSubdomain = {
  parse(value) {
    if (typeof value?.subdomain !== 'string' || !/^[a-z\d][a-z\d-]*[a-z\d]$/.test(value.subdomain)) throw new Error('Choose a workers.dev subdomain in Cloudflare Workers & Pages, then retry.');
    return { subdomain: value.subdomain };
  },
};
const WorkersList = {
  parse(value) {
    if (!Array.isArray(value) || value.some(item => typeof item?.id !== 'string')) throw new Error('Invalid Workers list.');
    return value.map(item => ({ id: item.id }));
  },
};
const WorkerBindings = {
  parse(value) {
    if (!Array.isArray(value?.bindings) || value.bindings.some(binding => !binding || typeof binding.name !== 'string' || typeof binding.type !== 'string')) throw new Error('Invalid Worker settings.');
    return value.bindings;
  },
};
module.exports = { ReleaseManifest, CloudflareEnvelope, WorkersSubdomain, WorkersList, WorkerBindings };
