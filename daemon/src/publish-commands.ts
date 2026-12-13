import { JobId, PublishOutcome, type DashboardMessage } from "@pitwall/protocol";
import { PitwallError } from "./cli/wire.ts";
import { maskSecrets } from "./link/mask.ts";
import type { PublishResult } from "./publish.ts";
import type { Store } from "./store/store.ts";

type Options = { store: Pick<Store, "publish">; publish: (job: string) => Promise<PublishResult> };

const KEEP = 100;
const internal: PublishOutcome = { ok: false, error: { code: "internal", message: "Pitwall could not open the pull request. Check the job on the computer, then try again." } };

/** Turns a publication's result or error into the outcome the dashboard shows. Only coded errors keep their fixed message. */
export function publishOutcome(result: PublishResult | PitwallError): PublishOutcome {
  const parsed = PublishOutcome.safeParse(result instanceof PitwallError
    ? { ok: false, error: { code: result.code, message: maskSecrets(result.message).slice(0, 1000) } }
    : { ok: true, pr: { url: result.pr_url, ...(result.pr_number === undefined ? {} : { number: result.pr_number }) } });
  return parsed.success ? parsed.data : internal;
}

/**
 * Runs the dashboard's "Open PR" requests through `publishJob` and reports each result once per
 * request id. A repeated request id gets the same answer without publishing again. The job's `pr`
 * field reaches the dashboard through the normal job updates before the result does.
 */
export class PublishCommands {
  readonly #store: Options["store"];
  readonly #publish: Options["publish"];
  readonly #running = new Map<string, Promise<void>>();
  readonly #done = new Map<string, { job: string; result: PublishOutcome }>();

  constructor({ store, publish }: Options) {
    this.#store = store;
    this.#publish = publish;
  }

  handle(message: DashboardMessage): boolean {
    if (message.type !== "job.publish") return false;
    const { request, job } = message;
    if (this.#running.has(request)) return true;
    const done = this.#done.get(request);
    if (done) {
      this.#report(request, done.job, done.result);
      return true;
    }
    const work = (async () => {
      let result: PublishOutcome;
      try {
        result = publishOutcome(await this.#publish(job));
      } catch (error) {
        result = error instanceof PitwallError ? publishOutcome(error) : internal;
      }
      this.#done.set(request, { job, result });
      if (this.#done.size > KEEP) this.#done.delete(this.#done.keys().next().value!);
      this.#report(request, job, result);
    })().finally(() => this.#running.delete(request));
    this.#running.set(request, work);
    return true;
  }

  #report(request: string, job: string, result: PublishOutcome): void {
    this.#store.publish({ type: "publish.result", request, job: JobId.parse(job), result });
  }

  async close(): Promise<void> {
    await Promise.allSettled(this.#running.values());
  }
}
