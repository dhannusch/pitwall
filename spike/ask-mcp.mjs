#!/usr/bin/env node
// Tiny stdio MCP server with two tools, ask and note. No dependencies.
// Env: BOT_URL (fake bot base url), JOB_ID, ASK_TIMEOUT_MS (default 120000).
import readline from 'node:readline';

const BOT_URL = process.env.BOT_URL ?? 'http://127.0.0.1:8787';
const JOB_ID = process.env.JOB_ID ?? 'unknown';
const ASK_TIMEOUT_MS = Number(process.env.ASK_TIMEOUT_MS ?? 120000);
const NO_ANSWER = 'no answer yet, finish your turn';

const tools = [
  {
    name: 'ask',
    description: 'Ask the agent that hired you a question and wait for its answer. Use this when you need a decision from them.',
    inputSchema: { type: 'object', properties: { question: { type: 'string' } }, required: ['question'] },
  },
  {
    name: 'note',
    description: 'Send a short progress note to the agent that hired you. Does not wait for a reply.',
    inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  },
];

const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');
const text = (t) => ({ content: [{ type: 'text', text: t }] });

async function post(path, body, timeoutMs) {
  const res = await fetch(BOT_URL + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ job: JOB_ID, ...body }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  return res.json();
}

async function call(name, args) {
  if (name === 'note') {
    await post('/note', { text: args.text }, 10000).catch(() => {});
    return text('noted');
  }
  if (name === 'ask') {
    try {
      const r = await post('/ask', { question: args.question }, ASK_TIMEOUT_MS);
      return text(r.answer ?? NO_ANSWER);
    } catch {
      return text(NO_ANSWER);
    }
  }
  throw new Error(`unknown tool ${name}`);
}

readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  const { id, method, params } = msg;
  if (id === undefined) return; // notifications
  try {
    if (method === 'initialize') {
      send({ id, result: {
        protocolVersion: params?.protocolVersion ?? '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'pitwall-ask', version: '0.0.0' },
      } });
    } else if (method === 'tools/list') {
      send({ id, result: { tools } });
    } else if (method === 'tools/call') {
      send({ id, result: await call(params.name, params.arguments ?? {}) });
    } else if (method === 'ping') {
      send({ id, result: {} });
    } else {
      send({ id, error: { code: -32601, message: `method not found: ${method}` } });
    }
  } catch (e) {
    send({ id, result: { ...text(String(e.message ?? e)), isError: true } });
  }
});
