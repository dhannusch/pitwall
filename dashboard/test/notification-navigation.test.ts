import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { serviceWorker } from "../src/ui/pwa/service-worker.ts";
import { notificationNavigation } from "../src/ui/pwa/navigation.ts";

const origin = "https://pitwall.example";
const target = origin + "/job?daemon=computer&job=failed-job";
type Client = ReturnType<typeof windowClient>;
function windowClient(id = "app", url = origin + "/settings") {
  return {
    id, url, type: "window", focused: false, visibilityState: "hidden",
    focus: vi.fn(async function (this: Client) { return this; }),
    navigate: vi.fn(async function (this: Client, url: string): Promise<Client | null> { this.url = url; return this; }),
    postMessage: vi.fn(),
  };
}
function worker(windows: Client[]) {
  const handlers = new Map<string, (event: any) => void>();
  const openWindow = vi.fn(async (url: string) => windowClient("new-app", url));
  runInNewContext(serviceWorker, {
    URL, setTimeout, clearTimeout,
    self: {
      location: { origin },
      addEventListener: (name: string, handler: (event: any) => void) => handlers.set(name, handler),
      clients: { matchAll: async () => windows, openWindow },
    },
  });
  const ready = (source: Client) => handlers.get("message")!({ data: { type: "pitwall-notification-ready" }, source });
  async function click(url = target) {
    let work: Promise<void> | undefined;
    handlers.get("notificationclick")!({ notification: { close: vi.fn(), data: { url } }, waitUntil: (p: Promise<void>) => { work = p; } });
    return work!;
  }
  return { click, ready, openWindow };
}
afterEach(() => vi.useRealTimers());

describe("notification destination handoff", () => {
  it("wakes a suspended app before navigating, then waits for the actual page", async () => {
    const app = windowClient();
    const w = worker([app]);
    const click = w.click();
    await vi.waitFor(() => expect(app.postMessage).toHaveBeenCalled());
    expect(app.focus.mock.invocationCallOrder[0]).toBeLessThan(app.navigate.mock.invocationCallOrder[0]!);
    expect(app.navigate).toHaveBeenCalledWith(target);
    w.ready(app);
    await click;
    expect(w.openWindow).not.toHaveBeenCalled();
  });

  it.each(["reject", "null"])("hands the exact job to the page if browser navigation returns %s", async failure => {
    const app = windowClient();
    app.navigate.mockImplementation(async () => { if (failure === "reject") throw new Error("navigate failed"); return null; });
    const w = worker([app]);
    const click = w.click();
    await vi.waitFor(() => expect(app.postMessage).toHaveBeenCalledWith({ type: "pitwall-notification-target", url: target }));
    app.url = target;
    w.ready(app);
    await click;
    expect(w.openWindow).not.toHaveBeenCalled();
  });

  it("recovers a cold launch that restores the previous screen", async () => {
    const app = windowClient("cold-app");
    const w = worker([]);
    w.openWindow.mockResolvedValue(app);
    const click = w.click();
    await vi.waitFor(() => expect(app.postMessage).toHaveBeenCalled());
    // A restored page may install its listener after the initial message was sent.
    app.postMessage.mockClear();
    w.ready(app);
    expect(app.postMessage).toHaveBeenCalledWith({ type: "pitwall-notification-target", url: target });
    app.url = target;
    w.ready(app);
    await click;
  });

  it("does not redirect another same-origin tab and expires an unclaimed click", async () => {
    vi.useFakeTimers();
    const app = windowClient(), other = windowClient("other");
    app.navigate.mockResolvedValue(null);
    const w = worker([app, other]);
    const click = w.click();
    await vi.advanceTimersByTimeAsync(0);
    w.ready(other);
    expect(other.postMessage).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10000);
    await click;
    app.postMessage.mockClear();
    w.ready(app);
    expect(app.postMessage).not.toHaveBeenCalled();
  });

  it("uses the app home for a foreign notification URL", async () => {
    const app = windowClient();
    const w = worker([app]);
    const click = w.click("https://evil.example/steal");
    await vi.waitFor(() => expect(app.navigate).toHaveBeenCalledWith(origin + "/"));
    w.ready(app);
    await click;
  });
});

it("the restored page follows only this service worker's same-origin destination", () => {
  const handlers = new Map<string, (event: any) => void>();
  const source = { scriptURL: origin + "/sw.js", postMessage: vi.fn() };
  const assign = vi.fn();
  const register = vi.fn(async () => ({}));
  const workers = { controller: source, register, addEventListener: (name: string, fn: (event: any) => void) => handlers.set(name, fn) };
  runInNewContext(notificationNavigation, {
    URL, navigator: { serviceWorker: workers }, location: { origin, href: origin + "/settings", assign },
    document: { visibilityState: "visible", addEventListener: vi.fn() }, addEventListener: vi.fn(),
  });
  expect(register).toHaveBeenCalledWith("/sw.js", { scope: "/" });
  const message = handlers.get("message")!;
  message({ source: { scriptURL: "https://evil.example/sw.js" }, data: { type: "pitwall-notification-target", url: target } });
  message({ source, data: { type: "pitwall-notification-target", url: "https://evil.example/" } });
  expect(assign).not.toHaveBeenCalled();
  message({ source, data: { type: "pitwall-notification-target", url: target } });
  expect(assign).toHaveBeenCalledWith(target);
});
