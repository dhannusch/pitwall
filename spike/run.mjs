#!/usr/bin/env node
// node run.mjs <driver|all> <scenario|all>
// Writes spike/out/<driver>/<scenario>/{raw.jsonl,events.jsonl,stderr.log,bot.jsonl,result.json,checks.txt}
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createDriver, driverNames } from './drivers.mjs';
import { startBot, scenarios } from './fake-bot.mjs';

const SPIKE = path.dirname(new URL(import.meta.url).pathname);
const OUT = process.env.OUT_DIR ?? path.join(SPIKE, 'out');
const WORK = process.env.WORK_ROOT ?? path.join(os.tmpdir(), 'pitwall-spike-work');

function makeFixture(dir) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'README.md'), '# Fixture\n\nA scratch repo for the Pitwall driver spike.\n');
  // A long-running step that is not a bare `sleep` (Claude Code refuses those in the foreground).
  fs.writeFileSync(path.join(dir, 'wait.js'), "const s = Number(process.argv[2] ?? 10); console.log(`waiting ${s}s`); setTimeout(() => console.log('waited'), s * 1000);\n");
  const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
  git('init', '-q');
  git('add', '.');
  git('-c', 'user.name=spike', '-c', 'user.email=spike@example.invalid', 'commit', '-qm', 'fixture');
}

// The daemon's role: own the driver, record everything, POST webhooks to the bot.
function makeDaemon(driverName, job, dir, botUrl, outDir) {
  const files = Object.fromEntries(['raw', 'events', 'stderr'].map((k) =>
    [k, fs.createWriteStream(path.join(outDir, k === 'stderr' ? 'stderr.log' : `${k}.jsonl`))]));
  const kinds = new Set();
  const changedFiles = new Set();
  const listeners = [];
  let lastEventAt = 0;
  let driver;

  const webhook = (body) => fetch(`${botUrl}/webhook`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ job, ...body }),
  }).catch(() => {});

  const attach = () => {
    driver = createDriver(driverName, { job, dir, botUrl });
    driver.on('raw', (r) => files.raw.write(JSON.stringify(r) + '\n'));
    driver.on('stderr', (s) => files.stderr.write(s));
    driver.on('exit', (x) => files.stderr.write(`[exit ${JSON.stringify(x)}]\n`));
    driver.on('event', (e) => {
      lastEventAt = Date.now();
      kinds.add(e.kind);
      files.events.write(JSON.stringify(e) + '\n');
      console.log(`  ${e.kind.padEnd(7)} ${e.line.slice(0, 140)}`);
      for (const l of [...listeners]) if (l.match(e)) { listeners.splice(listeners.indexOf(l), 1); l.resolve(e); }
    });
    driver.on('turn-end', (t) => {
      lastEventAt = Date.now();
      // CLIs that edit files through the shell emit no file event, so the daemon asks git.
      const changed = execFileSync('git', ['status', '--porcelain'], { cwd: dir, encoding: 'utf8' }).split('\n').filter(Boolean);
      for (const c of changed) {
        changedFiles.add(c.slice(3));
        files.events.write(JSON.stringify({ job, at: new Date().toISOString(), kind: 'file', line: `git ${c}`, source: 'git' }) + '\n');
      }
      console.log(`  turn-end ${t.status} session=${t.sessionId} git-changed=${changed.length}`);
      webhook({ state: t.status, sessionId: t.sessionId, detail: t.subtype ?? t.turnStatus ?? t.code });
    });
  };

  return {
    job,
    kinds,
    changedFiles,
    get sessionId() { return driver?.sessionId; },
    start: (task) => { attach(); return driver.start(task); },
    resume: (sessionId, msg) => { attach(); return driver.start(msg, { sessionId }); },
    send: (msg) => driver.send(msg),
    interrupt: () => driver.interrupt(),
    close: () => driver?.close(),
    busy: () => !!driver?.busy,
    alive: () => driver?.proc ? driver.proc.exitCode === null && driver.proc.signalCode === null : false,
    lastEventAt: () => lastEventAt,
    waitForEvent(match, timeoutMs, label) {
      return new Promise((resolve, reject) => {
        const l = { match, resolve: (e) => { clearTimeout(t); resolve(e); } };
        const t = setTimeout(() => reject(new Error(`timeout waiting for ${label}`)), timeoutMs);
        listeners.push(l);
      });
    },
    async finish() { await Promise.all(Object.values(files).map((f) => new Promise((r) => f.end(r)))); },
  };
}

// Did usage and rate-limit windows (used percent, reset time) show up anywhere in the raw stream?
function scanUsage(outDir, driverName, sessionId) {
  const raw = fs.readFileSync(path.join(outDir, 'raw.jsonl'), 'utf8');
  const lines = raw.split('\n').filter(Boolean);
  const rl = lines.filter((l) => /rate_?limit/i.test(l));
  const report = {
    tokenUsageInStream: lines.some((l) => /"(usage|tokenUsage)"/.test(l)),
    rateLimitInStream: rl.length > 0,
    usedPercentInStream: rl.some((l) => /used_?percent|utilization/i.test(l)),
    resetTimeInStream: rl.some((l) => /resets?_?at|resetsAt/i.test(l)),
    rateLimitSample: rl.length ? JSON.parse(rl[rl.length - 1]).ev : null,
  };
  // codex exec does not print rate limits in --json; check its own session log as the design's log tailer would.
  if (driverName.startsWith('codex') && sessionId) {
    const home = process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex');
    try {
      const hit = execFileSync('grep', ['-rl', sessionId, path.join(home, 'sessions')], { encoding: 'utf8' }).split('\n')[0];
      const rlLines = fs.readFileSync(hit, 'utf8').split('\n').filter((l) => /"rate_limits"/.test(l));
      report.rolloutFile = hit;
      report.rateLimitInRollout = rlLines.length > 0;
      report.rolloutRateLimitSample = rlLines.length ? JSON.parse(rlLines[rlLines.length - 1]).payload?.rate_limits ?? null : null;
    } catch (e) {
      report.rateLimitInRollout = `not checked: ${e.message.split('\n')[0]}`;
    }
  }
  return report;
}

async function runOne(driverName, scenarioName) {
  const scenario = scenarios[scenarioName];
  const job = `${driverName}-${scenarioName}-${Date.now()}`;
  const outDir = path.join(OUT, driverName, scenarioName);
  const dir = path.join(WORK, job);
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  makeFixture(dir);
  console.log(`\n== ${driverName} / ${scenarioName}  dir=${dir}`);

  const bot = await startBot();
  const daemon = makeDaemon(driverName, job, dir, bot.url, outDir);
  const ctx = { timings: {}, kinds: daemon.kinds, changedFiles: daemon.changedFiles };
  const t0 = Date.now();
  let error = null;
  try {
    await scenario.play(bot, daemon, ctx);
  } catch (e) {
    error = e.message;
  }
  ctx.timings.totalMs = Date.now() - t0;
  const sessionId = daemon.sessionId;
  await daemon.close().catch(() => {});
  await daemon.finish();
  await bot.close();

  const checks = [['scenario ran without error', !error, error], ...scenario.checks(dir, ctx)]
    .map(([name, pass, detail]) => ({ name, pass: !!pass, detail: detail ?? null }));
  const usage = scanUsage(outDir, driverName, sessionId);
  const lines = checks.map((c) => `${c.pass ? 'PASS' : 'FAIL'} ${driverName}/${scenarioName}: ${c.name}${c.detail != null ? ` (${String(c.detail).slice(0, 200)})` : ''}`);
  lines.push(`INFO ${driverName}/${scenarioName}: file events in CLI stream: ${daemon.kinds.has('file')}; changed files via git: ${[...daemon.changedFiles].join(', ') || 'none'}`);
  lines.push(`INFO ${driverName}/${scenarioName}: usage ${JSON.stringify({ ...usage, rateLimitSample: undefined, rolloutRateLimitSample: undefined })}`);
  lines.push(`INFO ${driverName}/${scenarioName}: timings ${JSON.stringify(ctx.timings)}`);
  fs.writeFileSync(path.join(outDir, 'bot.jsonl'), bot.log.map((e) => JSON.stringify(e)).join('\n') + '\n');
  fs.writeFileSync(path.join(outDir, 'checks.txt'), lines.join('\n') + '\n');
  fs.writeFileSync(path.join(outDir, 'result.json'), JSON.stringify({ driver: driverName, scenario: scenarioName, dir, sessionId, timings: ctx.timings, checks, usage, error }, null, 2));
  console.log(lines.join('\n'));
  return checks.every((c) => c.pass);
}

const [d = 'all', s = 'all'] = process.argv.slice(2);
const ds = d === 'all' ? driverNames : d.split(',');
const ss = s === 'all' ? Object.keys(scenarios) : s.split(',');
for (const x of ss) if (!scenarios[x]) { console.error(`unknown scenario ${x}; one of ${Object.keys(scenarios).join(', ')}`); process.exit(2); }
let ok = true;
for (const dn of ds) for (const sn of ss) ok = (await runOne(dn, sn)) && ok;
process.exit(ok ? 0 : 1);
