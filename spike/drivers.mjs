// Three drivers with one shape. Each drives an installed, unmodified CLI binary.
//
//   const d = createDriver(name, { job, dir, botUrl })
//   d.on('event', { job, at, kind: 'message'|'tool'|'file'|'usage', line })
//   d.on('raw', { at, source, ev })            every line the CLI printed, parsed
//   d.on('turn-end', { status, sessionId })    a turn finished (completed|canceled|failed)
//   await d.start(task, { sessionId })         sessionId set = resume that session
//   await d.send(message)                      mid-run steer, or a follow-up when idle
//   await d.interrupt()
//   await d.close()
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import readline from 'node:readline';

const ASK_MCP = new URL('./ask-mcp.mjs', import.meta.url).pathname;
const BYPASS = (process.env.SANDBOX ?? 'bypass') === 'bypass';

function eachJsonLine(stream, fn) {
  readline.createInterface({ input: stream }).on('line', (l) => {
    if (!l.trim()) return;
    let j;
    try { j = JSON.parse(l); } catch { j = { unparsed: l }; }
    fn(j);
  });
}

const brief = (v) => (typeof v === 'string' ? v : JSON.stringify(v ?? '')).replace(/\s+/g, ' ').slice(0, 160);

class Base extends EventEmitter {
  constructor({ job, dir, botUrl }) {
    super();
    this.job = job;
    this.dir = dir;
    this.botUrl = botUrl;
    this.sessionId = null;
    this.busy = false;
  }
  mcpEnv() {
    return { BOT_URL: this.botUrl, JOB_ID: this.job, ASK_TIMEOUT_MS: process.env.ASK_TIMEOUT_MS ?? '120000' };
  }
  raw(source, ev) { this.emit('raw', { at: Date.now(), source, ev }); }
  out(kind, line) { this.emit('event', { job: this.job, at: new Date().toISOString(), kind, line: brief(line).slice(0, 300) }); }
  turnEnd(status, extra = {}) {
    this.busy = false;
    this.emit('turn-end', { status, sessionId: this.sessionId, ...extra });
  }
  spawnCli(cmd, args, env = {}) {
    // Drop agent env inherited from a parent Claude Code session (host smoke runs), so the
    // CLI behaves as it would on a clean computer. Keep only the owner's token.
    const fullEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
      k === 'CLAUDE_CODE_OAUTH_TOKEN' || !/^(CLAUDECODE|CLAUDE_|MCP_|ANTHROPIC_)/.test(k)));
    Object.assign(fullEnv, env);
    if (cmd !== 'claude') delete fullEnv.CLAUDE_CODE_OAUTH_TOKEN;
    const proc = spawn(cmd, args, { cwd: this.dir, env: fullEnv, stdio: ['pipe', 'pipe', 'pipe'] });
    proc.stderr.on('data', (b) => this.emit('stderr', b.toString()));
    proc.on('error', (e) => this.emit('stderr', `spawn error: ${e.message}\n`));
    proc.exited = new Promise((r) => proc.on('exit', (code, signal) => r({ code, signal })));
    return proc;
  }
}

// ---------------------------------------------------------------- claude -p
class ClaudeCli extends Base {
  async start(task, { sessionId } = {}) {
    const mcp = { mcpServers: { ask: { command: process.execPath, args: [ASK_MCP], env: this.mcpEnv() } } };
    const args = [
      '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
      '--mcp-config', JSON.stringify(mcp), '--strict-mcp-config',
      '--permission-mode', process.env.CLAUDE_PERMISSION_MODE ?? 'bypassPermissions',
      '--setting-sources', 'project,local',
      // In -p mode the built-in question tool returns nothing useful; questions go through ask.
      '--disallowedTools', 'AskUserQuestion',
    ];
    if (process.env.CLAUDE_MODEL) args.push('--model', process.env.CLAUDE_MODEL);
    if (sessionId) args.push('--resume', sessionId);
    this.proc = this.spawnCli('claude', args, { MCP_TOOL_TIMEOUT: '600000' });
    this.proc.exited.then(({ code, signal }) => {
      this.emit('exit', { code, signal });
      if (this.busy) this.turnEnd('failed', { reason: `exit ${code ?? signal}` });
    });
    eachJsonLine(this.proc.stdout, (e) => { this.raw('stdout', e); this.normalize(e); });
    await this.send(task);
  }

  write(obj) { this.proc.stdin.write(JSON.stringify(obj) + '\n'); }

  async send(text) {
    this.busy = true;
    this.write({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null, session_id: this.sessionId ?? '' });
  }

  async interrupt() {
    this.interrupted = true;
    this.write({ type: 'control_request', request_id: `int-${Date.now()}`, request: { subtype: 'interrupt' } });
  }

  normalize(e) {
    switch (e.type) {
      case 'system':
        if (e.subtype === 'init') {
          this.sessionId = e.session_id;
          this.out('message', `init session=${e.session_id} model=${e.model} mcp=${(e.mcp_servers ?? []).map((s) => `${s.name}:${s.status}`).join(',')}`);
        }
        break;
      case 'assistant':
        for (const c of e.message?.content ?? []) {
          if (c.type === 'text' && c.text.trim()) this.out('message', c.text);
          if (c.type === 'tool_use') {
            this.out('tool', `${c.name} ${brief(c.input?.command ?? c.input)}`);
            if (['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(c.name)) this.out('file', c.input?.file_path);
          }
        }
        break;
      case 'rate_limit_event':
        this.out('usage', `rate limit ${JSON.stringify(e.rate_limit_info ?? e)}`);
        break;
      case 'result':
        this.sessionId = e.session_id ?? this.sessionId;
        this.out('usage', `turn ${e.subtype} turns=${e.num_turns} cost_usd=${e.total_cost_usd} in=${e.usage?.input_tokens} out=${e.usage?.output_tokens}`);
        this.turnEnd(this.interrupted ? 'canceled' : e.subtype === 'success' && !e.is_error ? 'completed' : 'failed', { subtype: e.subtype, result: e.result });
        this.interrupted = false;
        break;
    }
  }

  async close() {
    if (!this.proc) return;
    this.proc.stdin.end();
    const t = setTimeout(() => this.proc.kill('SIGTERM'), 5000);
    await this.proc.exited;
    clearTimeout(t);
  }
}

// ---------------------------------------------------------- codex exec --json
const toml = (s) => JSON.stringify(s);

function codexMcpConfig(env) {
  const envTable = Object.entries(env).map(([k, v]) => `${k}=${toml(v)}`).join(', ');
  return [
    '-c', `mcp_servers.ask.command=${toml(process.execPath)}`,
    '-c', `mcp_servers.ask.args=[${toml(ASK_MCP)}]`,
    '-c', `mcp_servers.ask.env={${envTable}}`,
    '-c', 'mcp_servers.ask.tool_timeout_sec=600',
  ];
}

function codexExtraConfig() {
  const c = [];
  if (process.env.CODEX_MODEL) c.push('-c', `model=${toml(process.env.CODEX_MODEL)}`);
  if (process.env.CODEX_EFFORT) c.push('-c', `model_reasoning_effort=${toml(process.env.CODEX_EFFORT)}`);
  return c;
}

class CodexExec extends Base {
  async start(task, { sessionId } = {}) {
    if (sessionId) this.sessionId = sessionId;
    this.run(task);
  }

  run(prompt) {
    const common = [
      '--json', '--skip-git-repo-check', '--ignore-user-config',
      ...codexMcpConfig(this.mcpEnv()), ...codexExtraConfig(),
      ...(BYPASS
        ? ['--dangerously-bypass-approvals-and-sandbox']
        : ['-c', 'sandbox_mode="workspace-write"', '-c', 'approval_policy="never"']),
    ];
    const args = this.sessionId
      ? ['exec', 'resume', ...common, this.sessionId, prompt]
      : ['exec', ...common, prompt];
    this.busy = true;
    this.interrupted = false;
    const proc = (this.proc = this.spawnCli('codex', args));
    proc.stdin.end();
    eachJsonLine(proc.stdout, (e) => { this.raw('stdout', e); this.normalize(e); });
    proc.exited.then(({ code, signal }) => {
      this.emit('exit', { code, signal });
      if (proc.restarting) return; // steer: a new process takes over the turn
      this.turnEnd(this.interrupted ? 'canceled' : code === 0 && !this.failed ? 'completed' : 'failed', { code, signal });
    });
  }

  normalize(e) {
    const item = e.item;
    switch (e.type) {
      case 'thread.started':
        this.sessionId = e.thread_id;
        this.out('message', `thread ${e.thread_id}`);
        break;
      case 'item.started':
        if (item?.type === 'command_execution') this.out('tool', `$ ${item.command}`);
        if (item?.type === 'mcp_tool_call') this.out('tool', `mcp ${item.server}.${item.tool} ${brief(item.arguments)}`);
        break;
      case 'item.completed':
        if (item?.type === 'agent_message') this.out('message', item.text);
        if (item?.type === 'file_change') for (const c of item.changes ?? []) this.out('file', `${c.kind} ${c.path}`);
        if (item?.type === 'command_execution') this.out('tool', `exit ${item.exit_code} $ ${item.command}`);
        if (item?.type === 'error') this.out('message', `error ${item.message}`);
        break;
      case 'turn.completed':
        this.out('usage', `turn usage ${JSON.stringify(e.usage)}`);
        break;
      case 'turn.failed':
        this.failed = true;
        this.out('message', `turn failed ${brief(e.error)}`);
        break;
      case 'error':
        this.out('message', `error ${brief(e.message)}`);
        break;
    }
    if (e.rate_limits || e.rateLimits) this.out('usage', `rate limits ${JSON.stringify(e.rate_limits ?? e.rateLimits)}`);
  }

  // codex exec has no stdin channel mid-run. A steer is SIGINT, then resume with the message.
  async send(text) {
    if (this.busy && this.proc) {
      this.proc.restarting = true;
      this.out('message', 'steer: interrupting exec to resume with new message');
      this.proc.kill('SIGINT');
      await this.proc.exited;
    }
    this.run(text);
  }

  async interrupt() {
    if (!this.proc) return;
    this.interrupted = true;
    this.proc.kill('SIGINT');
    const t = setTimeout(() => this.proc.kill('SIGKILL'), 10000);
    await this.proc.exited;
    clearTimeout(t);
  }

  async close() {
    if (this.busy) await this.interrupt();
  }
}

// ------------------------------------------------- codex app-server (JSON-RPC)
class CodexAppServer extends Base {
  async start(task, { sessionId } = {}) {
    this.nextId = 1;
    this.pending = new Map();
    this.turnId = null;
    this.proc = this.spawnCli('codex', ['app-server', ...codexMcpConfig(this.mcpEnv()), ...codexExtraConfig()]);
    this.proc.exited.then(({ code, signal }) => {
      this.emit('exit', { code, signal });
      for (const p of this.pending.values()) p.reject(new Error(`app-server exited ${code ?? signal}`));
      if (this.busy) this.turnEnd('failed', { reason: `exit ${code ?? signal}` });
    });
    eachJsonLine(this.proc.stdout, (m) => { this.raw('stdout', m); this.onMessage(m); });

    await this.request('initialize', {
      clientInfo: { name: 'pitwall_spike', title: 'Pitwall spike', version: '0.0.0' },
      capabilities: { experimentalApi: false, requestAttestation: false },
    });
    this.notify('initialized');
    try {
      const rl = await this.request('account/rateLimits/read', undefined);
      this.out('usage', `rate limits at start ${JSON.stringify(rl)}`);
    } catch (e) {
      this.out('usage', `rate limits read failed: ${e.message}`);
    }
    const threadParams = {
      cwd: this.dir,
      approvalPolicy: 'never',
      sandbox: BYPASS ? 'danger-full-access' : 'workspace-write',
    };
    const r = sessionId
      ? await this.request('thread/resume', { threadId: sessionId, ...threadParams, excludeTurns: true })
      : await this.request('thread/start', threadParams);
    this.sessionId = r.thread.id;
    this.out('message', `thread ${this.sessionId} model=${r.model}`);
    await this.send(task);
  }

  write(obj) { this.proc.stdin.write(JSON.stringify(obj) + '\n'); }
  notify(method, params) { this.write(params === undefined ? { method } : { method, params }); }
  request(method, params) {
    const id = this.nextId++;
    this.write(params === undefined ? { id, method } : { id, method, params });
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject, method }));
  }

  onMessage(m) {
    if (m.id !== undefined && ('result' in m || 'error' in m) && !m.method) {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      m.error ? p.reject(new Error(`${p.method}: ${JSON.stringify(m.error)}`)) : p.resolve(m.result);
      return;
    }
    if (m.id !== undefined && m.method) return this.onServerRequest(m);
    if (m.method) this.onNotification(m.method, m.params ?? {});
  }

  // Approval policy is "never", so these should not arrive. Accept and log any that do.
  onServerRequest({ id, method, params }) {
    this.out('message', `server request ${method} ${brief(params)}`);
    let result;
    if (method.endsWith('requestApproval') || method === 'applyPatchApproval' || method === 'execCommandApproval') {
      result = { decision: 'accept' };
    } else if (method === 'mcpServer/elicitation/request') {
      result = { action: 'accept', content: {}, _meta: null };
    } else {
      this.write({ id, error: { code: -32601, message: `spike does not handle ${method}` } });
      return;
    }
    this.write({ id, result });
  }

  onNotification(method, p) {
    switch (method) {
      case 'turn/started':
        this.turnId = p.turn?.id;
        break;
      case 'turn/completed': {
        this.turnId = null;
        const s = p.turn?.status;
        this.turnEnd(s === 'completed' ? 'completed' : s === 'interrupted' ? 'canceled' : 'failed', { turnStatus: s, error: p.turn?.error });
        break;
      }
      case 'item/started': {
        const it = p.item ?? {};
        if (it.type === 'commandExecution') this.out('tool', `$ ${it.command}`);
        if (it.type === 'mcpToolCall') this.out('tool', `mcp ${it.server}.${it.tool} ${brief(it.arguments)}`);
        break;
      }
      case 'item/completed': {
        const it = p.item ?? {};
        if (it.type === 'agentMessage') this.out('message', it.text);
        if (it.type === 'commandExecution') this.out('tool', `exit ${it.exitCode} $ ${it.command}`);
        if (it.type === 'fileChange') for (const c of it.changes ?? []) this.out('file', `${c.kind?.type ?? c.kind} ${c.path}`);
        if (it.type === 'mcpToolCall') this.out('tool', `mcp ${it.server}.${it.tool} done ${brief(it.result ?? it.error)}`);
        break;
      }
      case 'thread/tokenUsage/updated':
        this.out('usage', `tokens total=${p.tokenUsage?.total?.totalTokens} last=${p.tokenUsage?.last?.totalTokens}`);
        break;
      case 'account/rateLimits/updated':
        this.out('usage', `rate limits ${JSON.stringify(p.rateLimits)}`);
        break;
      case 'error':
        this.out('message', `error ${brief(p)}`);
        break;
    }
  }

  async send(text) {
    const input = [{ type: 'text', text, text_elements: [] }];
    if (this.turnId) {
      await this.request('turn/steer', { threadId: this.sessionId, input, expectedTurnId: this.turnId });
      return;
    }
    this.busy = true;
    const r = await this.request('turn/start', { threadId: this.sessionId, input });
    if (this.busy) this.turnId = r.turn.id; // turn/completed may beat the response
  }

  async interrupt() {
    if (this.turnId) await this.request('turn/interrupt', { threadId: this.sessionId, turnId: this.turnId });
  }

  async close() {
    if (!this.proc) return;
    this.proc.stdin.end();
    const t = setTimeout(() => this.proc.kill('SIGTERM'), 5000);
    await this.proc.exited;
    clearTimeout(t);
  }
}

const DRIVERS = { 'claude-cli': ClaudeCli, 'codex-exec': CodexExec, 'codex-app-server': CodexAppServer };
export const driverNames = Object.keys(DRIVERS);
export function createDriver(name, opts) {
  const D = DRIVERS[name];
  if (!D) throw new Error(`unknown driver ${name}; one of ${driverNames.join(', ')}`);
  return new D(opts);
}
