import { AgentId, JobTitle, TITLE_LIMIT } from "@pitwall/protocol";
import { resolve } from "node:path";
import { parseArgs, type ParseArgsOptionsConfig } from "node:util";
import { expandHome } from "../config.ts";
import type { AutostartCommand } from "./autostart.ts";
import type { HooksCommand } from "./hooks.ts";
import { helpFor } from "./help.ts";
import { BaseBranch, PitwallError, PruneAge, WorkerChoice, type Request } from "./wire.ts";

export type Command = { kind: "init"; dashboardUrl: string; worker: "auto" | "claude" | "codex" } | { kind: "help"; text: string } | { kind: "daemon" } | { kind: "start" } | AutostartCommand | HooksCommand | { kind: "pair"; dashboardUrl: string } | { kind: "call"; request: Request };

export type ArgsContext = {
  cwd: string;
  env: Readonly<Record<string, string | undefined>>;
  stdin: () => string;
};

type Values = Record<string, string | boolean | (string | boolean)[] | undefined>;
type Spec = {
  options: ParseArgsOptionsConfig;
  build: (values: Values, positionals: string[], ctx: ArgsContext) => Command;
};

const bad = (message: string) => new PitwallError("bad_args", message);
const call = (request: Request): Command => ({ kind: "call", request });
const string = (values: Values, name: string) => (typeof values[name] === "string" ? values[name] : undefined);

function text(positionals: readonly string[], name: string, ctx: ArgsContext): string {
  const joined = positionals.length === 1 && positionals[0] === "-" ? ctx.stdin() : positionals.join(" ");
  if (!joined.trim()) throw bad(`the ${name} is missing`);
  return joined;
}

function jobArg(positionals: readonly string[], command: string): string {
  const [job, ...extra] = positionals;
  if (job === undefined || extra.length > 0) throw bad(`${command} takes exactly one job id`);
  return job;
}

const agent = (values: Values, ctx: ArgsContext) => string(values, "agent") || ctx.env.PITWALL_AGENT || "agent";

function timeout(values: Values): { timeout?: number } {
  const raw = string(values, "timeout");
  if (raw === undefined) return {};
  const seconds = Number(raw);
  if (!values.wait || !raw.trim() || !Number.isFinite(seconds) || seconds <= 0 || seconds > 2147483) {
    throw bad("--timeout needs --wait and a number of seconds greater than 0 and at most 2147483");
  }
  return { timeout: seconds };
}

const specs: Record<string, Spec> = {
  init: {
    options: { worker: { type: "string", default: "auto" } },
    build: (values, positionals) => {
      const worker = WorkerChoice.safeParse(values.worker);
      if (!worker.success || positionals.length !== 1) throw bad("init needs one dashboard URL and --worker auto, claude or codex");
      try {
        const url = new URL(positionals[0]!);
        if (url.username || url.password || url.search || url.hash || url.pathname !== "/" ||
          !(url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))) throw new Error();
        return { kind: "init", dashboardUrl: url.origin, worker: worker.data };
      } catch { throw bad("init needs an HTTPS dashboard origin, or HTTP on localhost, without credentials or extra paths"); }
    },
  },
  run: {
    options: {
      worker: { type: "string", default: "auto" },
      dir: { type: "string" },
      parent: { type: "string" },
      detach: { type: "boolean" },
      wait: { type: "boolean" },
      timeout: { type: "string" },
      agent: { type: "string" },
      title: { type: "string" },
    },
    build: (values, positionals, ctx) => {
      if (values.detach && values.wait) throw bad("--detach and --wait cannot be used together");
      const worker = WorkerChoice.safeParse(values.worker);
      if (!worker.success) throw bad(`--worker must be auto, claude or codex, not ${String(values.worker)}`);
      const dir = string(values, "dir");
      const title = string(values, "title");
      if (title !== undefined && !JobTitle.safeParse(title).success) throw bad(`--title needs 1 to ${TITLE_LIMIT} characters`);
      return call({
        op: "run",
        task: text(positionals, "task", ctx),
        ...(title === undefined ? {} : { title }),
        worker: worker.data,
        dir: dir === undefined ? undefined : resolve(ctx.cwd, expandHome(dir)),
        agent: agent(values, ctx),
        wait: values.wait === true,
        ...(string(values, "parent") === undefined ? {} : { parent: string(values, "parent") }),
        ...timeout(values),
      });
    },
  },
  status: {
    options: {},
    build: (_, positionals) => {
      if (positionals.length > 1) throw bad("status takes at most one job id");
      return call({ op: "status", job: positionals[0] });
    },
  },
  reply: {
    options: { "message-id": { type: "string" }, wait: { type: "boolean" }, timeout: { type: "string" }, agent: { type: "string" } },
    build: (values, [job, ...rest], ctx) => {
      if (job === undefined) throw bad("reply needs a job id and a message");
      return call({ op: "reply", job, text: text(rest, "message", ctx), agent: agent(values, ctx), wait: values.wait === true, ...(string(values, "message-id") === undefined ? {} : { messageId: string(values, "message-id") }), ...timeout(values) });
    },
  },
  stop: { options: {}, build: (_, positionals) => call({ op: "stop", job: jobArg(positionals, "stop") }) },
  pr: {
    options: { title: { type: "string" }, body: { type: "string" }, base: { type: "string" }, draft: { type: "boolean" } },
    build: (values, positionals, ctx) => {
      const job = jobArg(positionals, "pr");
      const title = string(values, "title");
      const body = string(values, "body");
      const base = string(values, "base");
      if (title !== undefined && (!title.trim() || title.length > 256)) throw bad("--title needs 1 to 256 characters");
      if (base !== undefined && !BaseBranch.safeParse(base).success) throw bad("--base needs a branch name without spaces that does not start with -");
      const bodyText = body === "-" ? ctx.stdin() : body;
      if (bodyText !== undefined && bodyText.length > 65536) throw bad("--body is longer than 65536 characters");
      return call({
        op: "pr", job, draft: values.draft === true,
        ...(title === undefined ? {} : { title }),
        ...(bodyText === undefined ? {} : { body: bodyText }),
        ...(base === undefined ? {} : { base }),
      });
    },
  },
  prune: {
    options: { "older-than": { type: "string" }, yes: { type: "boolean" }, force: { type: "boolean" }, agent: { type: "string" } },
    build: (values, jobs, ctx) => {
      const raw = string(values, "older-than") ?? "1";
      const age = PruneAge.safeParse(Number(raw));
      if (!raw.trim() || !age.success) throw bad("--older-than needs a nonnegative number of days");
      return call({ op: "prune", jobs, olderThan: age.data, yes: values.yes === true, force: values.force === true, agent: agent(values, ctx) });
    },
  },
  usage: {
    options: {},
    build: (_, positionals) => {
      if (positionals.length > 0) throw bad("usage takes no arguments");
      return call({ op: "usage" });
    },
  },
  thread: { options: {}, build: (_, positionals) => call({ op: "thread", job: jobArg(positionals, "thread") }) },
  inbox: {
    options: { agent: { type: "string" }, after: { type: "string" } },
    build: (values, positionals, ctx) => {
      const raw = string(values, "after") ?? "0";
      const after = Number(raw);
      if (positionals.length || !/^\d+$/.test(raw) || !Number.isSafeInteger(after)) throw bad("inbox takes --agent <id> and --after <cursor>");
      return call({ op: "inbox", agent: agent(values, ctx), after });
    },
  },
  roots: {
    options: {},
    build: (_, positionals) => {
      if (positionals.length) throw bad("roots takes no arguments");
      return call({ op: "roots" });
    },
  },
  ...Object.fromEntries((["allow", "disallow"] as const).map((op) => [op, {
    options: { agent: { type: "string" as const } },
    build: (values: Values, positionals: string[], ctx: ArgsContext) => {
      if (positionals.length !== 1 || !positionals[0]?.trim()) throw bad(`${op} takes exactly one path`);
      return call({ op, path: resolve(ctx.cwd, expandHome(positionals[0])), agent: agent(values, ctx) });
    },
  }])),
  pair: {
    options: {},
    build: (_, positionals) => {
      if (positionals.length !== 1) throw bad("pair takes exactly one dashboard URL");
      try {
        const url = new URL(positionals[0]!);
        if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw bad("pair needs an HTTP or HTTPS dashboard URL");
        return { kind: "pair", dashboardUrl: url.origin };
      } catch { throw bad("pair needs an HTTP or HTTPS dashboard URL"); }
    },
  },
  start: {
    options: {},
    build: (_, positionals) => {
      if (positionals.length) throw bad("start takes no arguments");
      return { kind: "start" };
    },
  },
  autostart: {
    options: { "shell-hook": { type: "boolean" } },
    build: (values, positionals) => {
      const [action = "status"] = positionals;
      if (positionals.length > 1 || (action !== "status" && action !== "install" && action !== "remove")) {
        throw bad("autostart takes status, install or remove");
      }
      return { kind: "autostart", action, shellHook: values["shell-hook"] === true };
    },
  },
  hooks: {
    options: { url: { type: "string" }, "secret-file": { type: "string" }, "secret-stdin": { type: "boolean" } },
    build: (values, [action, agent, ...extra], ctx) => {
      const hasOptions = Object.keys(values).length > 0;
      if (action === "list" && agent === undefined && !hasOptions) return { kind: "hooks", action };
      const id = AgentId.safeParse(agent);
      if (extra.length || !id.success || !id.data.trim()) throw bad("use hooks set <agent>, hooks remove <agent>, or hooks list");
      if (action === "remove" && !hasOptions) return { kind: "hooks", action, agent: id.data };
      const file = string(values, "secret-file");
      const stdin = values["secret-stdin"] === true;
      if (action !== "set" || file === "" || (file !== undefined) === stdin) {
        throw bad("hooks set needs --url and exactly one of --secret-file or --secret-stdin");
      }
      const raw = string(values, "url");
      const url = raw === undefined ? null : URL.parse(raw);
      if (!url || url.username || url.password || url.hash ||
        !(url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))) {
        throw bad("hooks set needs an HTTPS URL or an HTTP loopback URL, without credentials or a fragment");
      }
      const source = file === undefined ? { stdin: ctx.stdin } : { file: resolve(ctx.cwd, expandHome(file)) };
      return { kind: "hooks", action, agent: id.data, url: url.href, source };
    },
  },
  daemon: {
    options: {},
    build: (_, positionals) => {
      if (positionals.length > 0) throw bad("daemon takes no arguments");
      return { kind: "daemon" };
    },
  },
};

/** Turns argv (without `node` and the script) into a help page, the daemon, or one request. Throws `bad_args`. */
export function parseCommand(argv: readonly string[], ctx: ArgsContext): Command {
  const [name, ...rest] = argv;
  if (name === undefined || name === "--help" || name === "-h") return { kind: "help", text: helpFor() };
  if (name === "help") return { kind: "help", text: helpFor(rest[0]) };
  const spec = specs[name];
  if (!spec || !Object.hasOwn(specs, name)) throw bad(`unknown command ${name}. Commands: init, start, autostart, run, status, reply, stop, pr, prune, usage, allow, disallow, roots, pair, inbox, thread, hooks. Run pitwall --help.`);
  if (rest.includes("--help") || rest.includes("-h")) return { kind: "help", text: helpFor(name) };
  let parsed: { values: Values; positionals: string[] };
  try {
    parsed = parseArgs({ args: [...rest], options: spec.options, allowPositionals: true, strict: true });
  } catch (error) {
    if (name === "hooks") throw bad("invalid hooks arguments. Run pitwall hooks --help.");
    throw bad(`${(error as Error).message}. Run pitwall ${name} --help.`);
  }
  return spec.build(parsed.values, parsed.positionals, ctx);
}
