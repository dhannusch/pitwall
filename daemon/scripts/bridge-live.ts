// P6 live check. Each installed worker asks once with a timely answer and once with a late answer.
// Run in the logged-in Linux container: node daemon/scripts/bridge-live.ts
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { WebhookNotice } from "@pitwall/protocol";
import { verifyWebhook } from "../src/bridge/webhooks.ts";

const run = promisify(execFile);
const cli = fileURLToPath(new URL("../src/cli/main.ts", import.meta.url));
const home = mkdtempSync(join(tmpdir(), "pw-bl-"));
const env = { ...process.env, PITWALL_HOME: home };
const secret = "bridge-live-webhook-secret-123456";
const notices: { id: string; valid: boolean }[] = [];
const receiver = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const notice = WebhookNotice.parse(JSON.parse(body));
  notices.push({ id: notice.id, valid: verifyWebhook(secret, String(req.headers["x-pitwall-timestamp"]), body, String(req.headers["x-pitwall-signature"])) });
  res.writeHead(notices.length === 1 ? 503 : 200).end();
});
await new Promise<void>((resolve) => receiver.listen(0, "127.0.0.1", resolve));
const { port } = receiver.address() as { port: number };
writeFileSync(join(home, "agents.json"), JSON.stringify({ "bridge-live": { url: `http://127.0.0.1:${port}/wake`, secret } }), { mode: 0o600 });
const pitwall = async (...args: string[]) => JSON.parse((await run(process.execPath, ["--disable-warning=ExperimentalWarning", cli, ...args], { env, timeout: 180_000, maxBuffer: 32 << 20 })).stdout);
let checks = 0;
function check(name: string, pass: boolean) { if (!pass) throw new Error(`FAIL ${name}`); checks++; console.log(`PASS ${name}`); }
type Job = { job_id: string; state: string; dir: string; session_id?: string; result?: { files: string[]; summary: string } };
async function poll(id: string, test: (job: Job) => boolean): Promise<Job> {
  for (let i = 0; i < 600; i++) {
    const current = await pitwall("status", id) as Job;
    if (test(current)) return current;
    if (["failed", "canceled"].includes(current.state)) throw new Error(`${current.state}: ${current.result?.summary}`);
    await sleep(200);
  }
  throw new Error("worker did not reach expected state");
}
const task = "Before writing any files, call the Pitwall ask tool with question 'JSON or YAML?'. If its result says the agent has not answered yet, end your turn immediately without writing any file. Once you have the answer, YAML means create only settings.yaml containing exactly 'theme: dark' and a newline. JSON means create only settings.json with theme dark. Do not ask again after receiving the answer. Call the Pitwall note tool once after writing the chosen file, then finish with one short sentence.";
try {
  for (const worker of ["claude", "codex"]) {
    for (const late of [false, true]) {
      const label = `${worker} ${late ? "late" : "timely"}`;
      writeFileSync(join(home, "config.json"), JSON.stringify({ roots: [], askTimeoutSeconds: late ? 0.05 : 30 }));
      const job = await pitwall("run", task, "--worker", worker, "--agent", "bridge-live", "--detach") as Job;
      const asked = await poll(job.job_id, (j) => j.state === "input-required");
      check(`${label}: ask moves the job to input-required`, !!asked.session_id);
      const thread = await pitwall("thread", job.job_id) as { messages: { kind: string; body: string }[] };
      check(`${label}: question is in the durable thread`, thread.messages.some((m) => m.kind === "question" && /JSON.*YAML/.test(m.body)));
      if (late) {
        const ended = await poll(job.job_id, (j) => j.state === "input-required" && !!j.result);
        check(`${label}: the unanswered worker ends its turn without a file`, ended.result!.files.length === 0);
      }
      const messageId = `${worker}-${late ? "late" : "timely"}-answer`;
      const done = await pitwall("reply", job.job_id, "Use YAML.", "--agent", "bridge-live", "--message-id", messageId, "--wait", "--timeout", "120") as Job;
      check(`${label}: answer completes the same session`, done.state === "completed" && done.session_id === asked.session_id);
      check(`${label}: only the requested YAML file was written`, done.result?.files.length === 1 && done.result.files[0] === "settings.yaml" && readFileSync(join(done.dir, "settings.yaml"), "utf8").trim() === "theme: dark");
      await pitwall("reply", job.job_id, "Use YAML.", "--agent", "bridge-live", "--message-id", messageId);
      const final = await pitwall("thread", job.job_id) as { messages: { kind: string }[] };
      check(`${label}: repeated answer is harmless and note is recorded`, final.messages.filter((m) => m.kind === "answer").length === 1 && final.messages.some((m) => m.kind === "note"));
    }
  }
  const inbox = await pitwall("inbox", "--agent", "bridge-live") as { messages: unknown[]; cursor: number };
  check("inbox contains worker messages", inbox.messages.length >= 12);
  const empty = await pitwall("inbox", "--agent", "bridge-live", "--after", String(inbox.cursor)) as { messages: unknown[] };
  check("inbox cursor avoids repeats", empty.messages.length === 0);
  for (let i = 0; i < 100 && notices.filter((n) => n.id === notices[0]?.id).length < 2; i++) await sleep(100);
  check("webhooks are signed and an HTTP failure is retried with the same id", notices.length > 0 && notices.every((n) => n.valid) && notices.filter((n) => n.id === notices[0]?.id).length >= 2);
  console.log(`${checks}/${checks} bridge live checks passed`);
} finally {
  try {
    const pid = Number(readFileSync(join(home, "daemon.pid"), "utf8"));
    process.kill(pid, "SIGTERM");
    for (let i = 0; i < 50; i++) {
      try { process.kill(pid, 0); } catch { break; }
      await sleep(100);
    }
  } catch {}
  await new Promise<void>((resolve) => receiver.close(() => resolve()));
  rmSync(home, { recursive: true, force: true });
}
