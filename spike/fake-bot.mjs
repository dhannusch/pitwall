// Plays the agent (the Grok Bot). An HTTP server receives webhooks and ask/note calls,
// and each scenario's play() is what the agent does: start, answer, steer, interrupt, resume.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

export function startBot() {
  const log = [];
  const waiters = [];
  let onAsk = async () => null;

  const record = (type, body) => {
    const entry = { at: Date.now(), type, ...body };
    log.push(entry);
    for (const w of [...waiters]) if (w.match(entry)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(entry); }
    return entry;
  };

  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : {};
    const reply = (obj) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(obj)); };
    if (req.url === '/webhook') { record('webhook', body); return reply({ ok: true }); }
    if (req.url === '/note') { record('note', body); return reply({ ok: true }); }
    if (req.url === '/ask') {
      record('input-required', body);
      const answer = await onAsk(body);
      if (answer != null) record('answer', { job: body.job, answer });
      return reply({ answer });
    }
    res.statusCode = 404;
    reply({ error: 'not found' });
  });

  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
    url: `http://127.0.0.1:${server.address().port}`,
    log,
    setAskHandler(fn) { onAsk = fn; },
    // Resolve on the first log entry, past or future, that matches.
    waitFor(match, timeoutMs, label = 'event') {
      const seen = log.find(match);
      if (seen) return Promise.resolve(seen);
      return new Promise((res, rej) => {
        const w = { match, resolve: (e) => { clearTimeout(t); res(e); } };
        const t = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); rej(new Error(`timeout waiting for ${label}`)); }, timeoutMs);
        waiters.push(w);
      });
    },
    close: () => new Promise((r) => server.close(r)),
  })));
}

const MIN = 60_000;
const read = (dir, f) => { try { return fs.readFileSync(path.join(dir, f), 'utf8').trim(); } catch { return null; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isEnd = (job) => (e) => e.type === 'webhook' && e.job === job && ['completed', 'canceled', 'failed'].includes(e.state);
const after = (t0, pred) => (e) => e.at > t0 && pred(e);

// Wait for a turn end, then for the job to stay quiet. A queued steer can produce a second turn.
async function waitSettled(bot, daemon, t0, timeoutMs) {
  let end = await bot.waitFor(after(t0, isEnd(daemon.job)), timeoutMs, 'turn end');
  for (;;) {
    await sleep(5000);
    if (daemon.lastEventAt() <= end.at + 1000 && !daemon.busy()) return end;
    end = await bot.waitFor(after(end.at, isEnd(daemon.job)), timeoutMs, 'second turn end');
  }
}

export const scenarios = {
  simple: {
    task: "Create hello.js that exports (CommonJS module.exports) a function hello() returning the string 'hello'. Create test.js that requires it and checks the result with node:assert. Run `node test.js`. Keep it brief.",
    async play(bot, daemon, ctx) {
      const t0 = Date.now();
      await daemon.start(this.task);
      ctx.end = await bot.waitFor(after(t0, isEnd(daemon.job)), 5 * MIN, 'completion');
    },
    checks(dir, ctx) {
      let testOk = false;
      try { execFileSync('node', ['test.js'], { cwd: dir, stdio: 'pipe' }); testOk = true; } catch {}
      return [
        ['completed webhook', ctx.end?.state === 'completed', ctx.end?.state],
        ['hello.js exists', read(dir, 'hello.js') != null],
        ['node test.js passes', testOk],
        ['session id captured', !!ctx.end?.sessionId, ctx.end?.sessionId],
        ['tool event seen', ctx.kinds.has('tool')],
        ['changed files reported', ctx.changedFiles.size > 0, [...ctx.changedFiles].join(', ')],
        ['usage event seen', ctx.kinds.has('usage')],
      ];
    },
  },

  ask: {
    task: 'This repo needs a settings file holding {"theme": "dark"}. It can be settings.json or settings.yaml. Before choosing, call the `ask` tool with one question asking which format to use, then follow the answer exactly. Create only one file.',
    async play(bot, daemon, ctx) {
      bot.setAskHandler(async (q) => { await sleep(2000); ctx.answeredAt = Date.now(); return 'Use YAML: create settings.yaml.'; });
      const t0 = Date.now();
      await daemon.start(this.task);
      const first = await bot.waitFor(after(t0, (e) => e.type === 'input-required' || isEnd(daemon.job)(e)), 5 * MIN, 'ask or turn end');
      if (first.type !== 'input-required') { ctx.end = first; return; }
      ctx.ask = first;
      ctx.timings.startToAskMs = ctx.ask.at - t0;
      ctx.end = await bot.waitFor(after(t0, isEnd(daemon.job)), 5 * MIN, 'completion');
      ctx.timings.answerToEndMs = ctx.end.at - (ctx.answeredAt ?? ctx.end.at);
    },
    checks(dir, ctx) {
      return [
        ['input-required received', !!ctx.ask, ctx.ask?.question],
        ['question mentions the options', /json|yaml/i.test(ctx.ask?.question ?? '')],
        ['completed webhook', ctx.end?.state === 'completed', ctx.end?.state],
        ['settings.yaml created', read(dir, 'settings.yaml') != null],
        ['settings.json not created', read(dir, 'settings.json') == null],
      ];
    },
  },

  steer: {
    task: 'Do these steps in order. 1) Run the shell command `node wait.js 20` in the foreground and wait for it. 2) Then create color.txt containing only the word blue. I may send you new instructions while you work; the newest instruction wins.',
    async play(bot, daemon, ctx) {
      const t0 = Date.now();
      await daemon.start(this.task);
      await daemon.waitForEvent((e) => e.kind === 'tool' && /wait\.js/.test(e.line), 5 * MIN, 'wait.js tool call');
      await sleep(2000);
      ctx.steerAt = Date.now();
      await daemon.send('Change of plan: color.txt must contain only the word green, not blue.');
      ctx.timings.steerAcceptedMs = Date.now() - ctx.steerAt;
      ctx.end = await waitSettled(bot, daemon, t0, 5 * MIN);
      ctx.timings.steerToEndMs = ctx.end.at - ctx.steerAt;
    },
    checks(dir, ctx) {
      const color = read(dir, 'color.txt');
      return [
        ['completed webhook', ctx.end?.state === 'completed', ctx.end?.state],
        ['color.txt says green', color === 'green', color],
      ];
    },
  },

  interrupt: {
    task: 'Run the shell command `node wait.js 60` in the foreground and wait for it, then create done.txt containing the word done.',
    async play(bot, daemon, ctx) {
      const t0 = Date.now();
      await daemon.start(this.task);
      await daemon.waitForEvent((e) => e.kind === 'tool' && /wait\.js/.test(e.line), 5 * MIN, 'wait.js tool call');
      await sleep(2000);
      const ti = Date.now();
      await daemon.interrupt();
      ctx.end = await bot.waitFor(after(t0, isEnd(daemon.job)), 2 * MIN, 'turn end after interrupt');
      ctx.timings.interruptToEndMs = ctx.end.at - ti;
      await sleep(3000);
      ctx.aliveAfter = daemon.alive();
    },
    checks(dir, ctx) {
      return [
        ['turn ended after interrupt', !!ctx.end, ctx.end?.state],
        ['ended within 15s of interrupt', (ctx.timings.interruptToEndMs ?? Infinity) < 15000, `${ctx.timings.interruptToEndMs}ms`],
        ['done.txt not created', read(dir, 'done.txt') == null],
        ['state is canceled', ctx.end?.state === 'canceled', `${ctx.end?.state}; process alive after: ${ctx.aliveAfter}`],
      ];
    },
  },

  resume: {
    async play(bot, daemon, ctx) {
      ctx.word = `pomegranate${Math.floor(1000 + Math.random() * 9000)}`;
      const t0 = Date.now();
      await daemon.start(`Create a.txt containing exactly the word ${ctx.word}. Nothing else.`);
      ctx.first = await bot.waitFor(after(t0, isEnd(daemon.job)), 5 * MIN, 'first completion');
      await daemon.close();
      const t1 = Date.now();
      await daemon.resume(ctx.first.sessionId, 'Create b.txt containing exactly the same word you wrote to a.txt. Do not read a.txt; use your memory of this conversation.');
      ctx.end = await bot.waitFor(after(t1, isEnd(daemon.job)), 5 * MIN, 'resume completion');
      ctx.timings.resumeTurnMs = ctx.end.at - t1;
    },
    checks(dir, ctx) {
      const b = read(dir, 'b.txt');
      return [
        ['first turn completed', ctx.first?.state === 'completed', ctx.first?.state],
        ['resume turn completed', ctx.end?.state === 'completed', ctx.end?.state],
        ['b.txt has the word from memory', b === ctx.word, `${b} vs ${ctx.word}`],
        ['session id kept on resume', ctx.first?.sessionId === ctx.end?.sessionId, `${ctx.first?.sessionId} -> ${ctx.end?.sessionId}`],
      ];
    },
  },
};
