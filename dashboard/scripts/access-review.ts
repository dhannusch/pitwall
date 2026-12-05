// Local owner-access review. No worker CLI jobs, deployments or production data.
import { watch, writeFileSync } from "node:fs";
import { startDashboard, signIn } from "../test/harness.ts";
import { ownerLink } from "./dev.ts";
const dashboard = await startDashboard();
const { origin } = dashboard;
const cookie = await signIn(origin);
const post = async (path: string, body: unknown) =>
  fetch(origin + "/api/access/" + path, {
    method: "POST",
    headers: {
      origin,
      cookie,
      "content-type": "application/json",
      "user-agent": "iPhone",
    },
    body: JSON.stringify(body),
  });
const request = await post("start", {
  request: "preview-local-device-request-0123456789abcdef",
  standalone: true,
});
const code = (await request.json()) as { code: string; claim: string };
await post("approve", { code: code.code });
await post("claim", { claim: code.claim });
const { url } = await ownerLink(origin, cookie);
writeFileSync(
  "/tmp/pitwall-access-review-private.json",
  JSON.stringify({ origin, signInUrl: url }),
  { mode: 0o600 },
);
let refresh: ReturnType<typeof setTimeout> | undefined;
watch(new URL("../src/", import.meta.url), { recursive: true }, () => {
  clearTimeout(refresh);
  refresh = setTimeout(() => {
    void dashboard.server
      .update((current) => current)
      .catch(() => console.error("Local review refresh failed"));
  }, 200);
});
console.log("Local owner-access review: " + origin);
console.log(
  "Private review link saved in /tmp/pitwall-access-review-private.json",
);
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => {
    void dashboard.server.close().then(() => process.exit(0));
  });
await new Promise(() => {});
