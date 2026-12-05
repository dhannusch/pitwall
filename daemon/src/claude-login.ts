import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { homedir } from "node:os";
import type { webcrypto } from "node:crypto";
import { ClaudeApprovalUrl, LoginEnvelope, type DashboardMessage, type LoginFlow, type LoginFailure } from "@pitwall/protocol";
import { workerEnv } from "./drivers/env.ts";

const encode = (bytes: ArrayBuffer) => Buffer.from(bytes).toString("base64url");
const decode = (value: string) => new Uint8Array(Buffer.from(value, "base64url"));
const LIFE = 10 * 60_000;
const transitions: Record<LoginFlow["state"], readonly LoginFlow["state"][]> = {
  starting: ["browser", "failed"], waiting: [],
  browser: ["browser", "completing", "succeeded", "failed"],
  completing: ["browser", "succeeded", "failed"], succeeded: [], failed: [],
};
export const completionCode = (text: string) => /^[A-Za-z0-9_-]{8,1024}#[A-Za-z0-9_-]{8,1024}$/.test(text);

/** Extract only an official approval URL. OSC hyperlinks and ANSI styling are not forwarded. */
export function readClaudeApproval(output: string): string | undefined {
  const text = output.replace(/\x1b\][^;]*;;([^\x07\x1b]*)[\x07]/g, "$1\n").replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "");
  for (const candidate of text.match(/https:\/\/[^\s\x00-\x20<>\x7f]+/g) ?? []) {
    const parsed = ClaudeApprovalUrl.safeParse(candidate);
    if (parsed.success) return parsed.data;
  }
}

type Active = {
  id: string; state: LoginFlow; proc?: ChildProcessWithoutNullStreams;
  key?: webcrypto.CryptoKey; seen: Set<string>; busy: boolean; expires: number;
  timers: ReturnType<typeof setTimeout>[]; done: Promise<void>; resolve: () => void;
};
type Options = {
  publish: (flow: LoginFlow) => void;
  confirmed: () => Promise<boolean>;
  command?: readonly [string, ...string[]]; cwd?: string; env?: NodeJS.ProcessEnv;
  lifeMs?: number; startupMs?: number;
};

/** One official CLI process and ephemeral decryption key. Raw CLI output is never logged. */
export class ClaudeBrowserLogin {
  readonly #options: Options;
  #active?: Active;
  #closing: Promise<void> = Promise.resolve();
  constructor(options: Options) { this.#options = options; }

  handle(message: DashboardMessage): boolean {
    if (!("tool" in message) || message.tool !== "claude") return false;
    if (message.type === "login.start") { this.#start(message.flow); return true; }
    if (message.type === "login.cancel") { if (this.#active?.id === message.flow) this.#end(this.#active, "canceled"); return true; }
    if (message.type === "login.complete") { void this.#complete(message.flow, message.envelope).catch(() => {}); return true; }
    return false;
  }
  async close() { if (this.#active) this.#end(this.#active, "interrupted"); await this.#closing; }
  #publish(active: Active, state: LoginFlow) {
    if (this.#active !== active) return;
    if (!transitions[active.state.state].includes(state.state)) throw new Error("Invalid Claude sign-in transition");
    active.state = state; this.#options.publish(state);
  }
  #end(active: Active, reason: LoginFailure) {
    if (this.#active !== active) return;
    this.#publish(active, { state: "failed", id: active.id, at: new Date(), reason });
    this.#dispose(active);
  }
  #dispose(active: Active) {
    if (this.#active === active) this.#active = undefined;
    for (const timer of active.timers) clearTimeout(timer);
    active.key = undefined; active.seen.clear();
    const proc = active.proc;
    if (!proc || proc.exitCode !== null || proc.signalCode !== null) { active.resolve(); return; }
    const kill = (signal: NodeJS.Signals) => {
      try { if (process.platform !== "win32" && proc.pid) process.kill(-proc.pid, signal); else proc.kill(signal); } catch {}
    };
    kill("SIGTERM");
    const force = setTimeout(() => kill("SIGKILL"), 2000).unref();
    proc.once("close", () => { clearTimeout(force); active.resolve(); });
    this.#closing = active.done;
  }
  #start(id: string) {
    if (this.#active) { this.#options.publish(this.#active.state); return; }
    let resolve!: () => void;
    const active: Active = { id, state: { state: "starting", id, at: new Date() }, seen: new Set(), busy: false, expires: Date.now() + (this.#options.lifeMs ?? LIFE), timers: [], done: new Promise(r => { resolve = r; }), resolve: () => resolve() };
    this.#active = active; this.#options.publish(active.state);
    void this.#launch(active).catch(() => this.#end(active, "tool-error"));
  }
  async #launch(active: Active) {
    await this.#closing;
    const keys = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveKey"]);
    const publicKey = encode(await crypto.subtle.exportKey("raw", keys.publicKey));
    if (this.#active !== active) return;
    active.key = keys.privateKey;
    const [bin, ...args] = this.#options.command ?? ["claude", "auth", "login", "--claudeai"];
    const proc = spawn(bin, args, { cwd: this.#options.cwd ?? homedir(), env: this.#options.env ?? workerEnv(process.env, []), stdio: ["pipe", "pipe", "pipe"], detached: process.platform !== "win32" });
    active.proc = proc;
    let buffer = "", approval: string | undefined;
    const startup = setTimeout(() => this.#end(active, "update-required"), this.#options.startupMs ?? 30_000);
    active.timers.push(startup, setTimeout(() => this.#end(active, "expired"), Math.max(1, active.expires - Date.now())));
    const read = (chunk: Buffer) => {
      if (this.#active !== active) return;
      buffer = (buffer + chunk.toString("utf8")).slice(-16384);
      approval ??= readClaudeApproval(buffer);
      if (approval && /Paste code here if prompted/i.test(buffer)) {
        clearTimeout(startup);
        if (active.state.state === "starting") this.#publish(active, { state: "browser", id: active.id, at: new Date(), url: approval, publicKey, expiresAt: new Date(active.expires) });
      }
      if (/doesn't look like the full code|invalid (?:authorization )?code|invalid_grant/i.test(buffer) && approval && active.state.state === "completing")
        this.#publish(active, { state: "browser", id: active.id, at: new Date(), url: approval, publicKey, expiresAt: new Date(active.expires), invalidCode: true });
      // Keep only a split prompt/URL until the safe URL has been extracted.
      if (approval && /Paste code here if prompted/i.test(buffer)) buffer = "";
    };
    proc.stdout.on("data", read); proc.stderr.on("data", read);
    proc.once("exit", () => active.resolve());
    proc.stdin.on("error", () => this.#end(active, "tool-error"));
    proc.once("error", () => { active.resolve(); this.#end(active, "tool-error"); });
    proc.once("close", code => {
      active.resolve();
      if (this.#active !== active) return;
      if (code !== 0 || !approval || active.state.state === "starting") { this.#end(active, "tool-error"); return; }
      void this.#options.confirmed().then(ok => {
        if (this.#active !== active) return;
        if (!ok) this.#end(active, "tool-error");
        else { this.#publish(active, { state: "succeeded", id: active.id, at: new Date() }); this.#dispose(active); }
      }).catch(() => this.#end(active, "tool-error"));
    });
  }
  async #complete(id: string, raw: unknown) {
    const active = this.#active, parsed = LoginEnvelope.safeParse(raw);
    if (!active || active.id !== id || !parsed.success || !active.key || active.busy || active.state.state !== "browser" || active.expires <= Date.now()) return;
    const envelope = parsed.data;
    if (active.seen.has(envelope.request)) return;
    if (active.seen.size >= 20) { this.#end(active, "invalid-code"); return; }
    active.seen.add(envelope.request); active.busy = true;
    try {
      const peer = await crypto.subtle.importKey("raw", decode(envelope.publicKey), { name: "ECDH", namedCurve: "P-256" }, false, []);
      const key = await crypto.subtle.deriveKey({ name: "ECDH", public: peer }, active.key, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
      const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: decode(envelope.iv), additionalData: new TextEncoder().encode("pitwall-claude-login:" + id) }, key, decode(envelope.ciphertext));
      const bytes = new Uint8Array(plain);
      try {
        if (this.#active !== active || active.expires <= Date.now()) return;
        const code = new TextDecoder().decode(bytes);
        if (!completionCode(code)) { this.#publish(active, { ...active.state as Extract<LoginFlow, { state: "browser" }>, invalidCode: true }); return; }
        this.#publish(active, { state: "completing", id, at: new Date(), expiresAt: new Date(active.expires) });
        active.proc?.stdin.write(code + "\n");
      } finally { bytes.fill(0); }
    } catch {
      if (this.#active === active && active.state.state === "browser") this.#publish(active, { ...active.state, invalidCode: true });
    } finally { active.busy = false; }
  }
}
