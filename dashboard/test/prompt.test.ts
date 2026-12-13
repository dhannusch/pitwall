import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { FloorState } from "../src/ui/floor/model.ts";
import { renderFloor } from "../src/ui/floor/render.ts";
import { JobView } from "../src/ui/job/model.ts";
import { renderJob } from "../src/ui/job/render.ts";
import { collapsible, markdown, promptClient, promptStyle, renderDetails, renderPrompt } from "../src/ui/prompt/index.ts";

const LONG = `Redesign how a job's prompt is presented in the dashboard. It is a wall of text.

Design goals:
1. A short title for every job.
2. Keep the prompt's **formatting**:
   - line breaks
   - lists and \`code spans\`

\`\`\`ts
const a = 1 < 2 && "<b>";
\`\`\`
See https://github.com/dhannusch/pitwall/pull/49.`;

const XSS = `<img src=x onerror="alert(1)"> and <script>alert(2)</script>
- [x](javascript:alert(3)) "quoted" 'single' & more
\`\`\`
</code></pre><script>alert(4)</script>
\`\`\`
https://evil.test/"onmouseover="alert(5)`;

/** Strips the escaped copy source, so assertions read only what the page renders. */
const rendered = (html: string) => html.replace(/<textarea[^>]*>[^<]*<\/textarea>/g, "");

describe("markdown", () => {
  it("keeps paragraphs, line breaks, nested lists, code spans, code blocks and https links", () => {
    expect(markdown("one\ntwo\n\nthree")).toBe("<p>one<br>two</p><p>three</p>");
    const html = markdown(LONG);
    expect(html).toContain("<p>Design goals:</p><ol><li>A short title for every job.</li><li>Keep the prompt&#39;s <strong>formatting</strong>:<ul><li>line breaks</li><li>lists and <code>code spans</code></li></ul></li></ol>");
    expect(html).toContain("<pre><code>const a = 1 &lt; 2 &amp;&amp; &quot;&lt;b&gt;&quot;;</code></pre>");
    expect(html).toContain('<a href="https://github.com/dhannusch/pitwall/pull/49" target="_blank" rel="noopener noreferrer">https://github.com/dhannusch/pitwall/pull/49</a>.');
    expect(markdown("# Heading\n> quoted\n> more\n\n---")).toBe('<p class="md-heading">Heading</p><blockquote><p>quoted<br>more</p></blockquote><hr>');
    expect(markdown("3. third\n4. fourth")).toBe('<ol start="3"><li>third</li><li>fourth</li></ol>');
  });

  it("never renders HTML from a prompt, and only links https", () => {
    const html = markdown(XSS);
    expect(html).not.toMatch(/<(img|script)\b/);
    expect(html).not.toContain("javascript:alert(3)\"");
    expect(html).not.toMatch(/href="(?!https:)/);
    expect(html).not.toContain('"onmouseover');
    expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
    expect(html).toContain("<pre><code>&lt;/code&gt;&lt;/pre&gt;&lt;script&gt;alert(4)&lt;/script&gt;</code></pre>");
    // Only the tags the renderer makes appear.
    for (const [, tag] of html.matchAll(/<\/?([a-z0-9]+)/g)) expect(["p", "br", "ul", "ol", "li", "pre", "code", "a", "strong", "hr", "blockquote"]).toContain(tag);
  });
});

describe("renderPrompt", () => {
  it("collapses a long prompt behind a fade, with a toggle and a copy button", () => {
    const html = renderPrompt(LONG, "job:one");
    expect(collapsible(LONG)).toBe(true);
    expect(html).toMatch(/<section class="prompt" data-prompt="job:one" data-collapsible data-collapsed/);
    expect(html).toContain('data-prompt-toggle aria-expanded="false" aria-controls="prompt-job_one">Show full prompt</button>');
    expect(html).toContain("data-prompt-copy");
    // Collapsing is a style on the same markup: the full prompt is always there to expand.
    expect(rendered(html)).toContain(markdown(LONG));
    expect(promptStyle).toMatch(/\.prompt\[data-collapsed\] \.prompt-body\{max-height:[^}]*mask-image/);
  });

  it("shows a short prompt in full with no toggle", () => {
    const html = renderPrompt("Fix the flaky clock test", "k");
    expect(html).not.toContain("data-collapsed");
    expect(html).not.toContain("data-prompt-toggle");
    expect(html).toContain("<p>Fix the flaky clock test</p>");
  });

  it("escapes the exact prompt for the copy button", () => {
    const html = renderPrompt(XSS, '"><script>alert(6)</script>');
    expect(html).not.toMatch(/<(img|script)\b/);
    const source = /<textarea hidden readonly data-prompt-source aria-hidden="true">([^<]*)<\/textarea>/.exec(html)?.[1];
    expect(source?.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&")).toBe(XSS);
  });

  it("lists only the details that have values", () => {
    const html = renderDetails([["Job", "job-1"], ["Branch", undefined], ["Folder", "/a<b>"]], "k");
    expect(html).toContain("<dt>Job</dt><dd><code>job-1</code></dd>");
    expect(html).toContain("<code>/a&lt;b&gt;</code>");
    expect(html).not.toContain("Branch");
    expect(renderDetails([["Branch", undefined]], "k")).toBe("");
  });
});

// A minimal page for the prompt client: enough elements and events to toggle, refresh and copy.
function page(html: string) {
  type Node = { attrs: Map<string, string>; text: string; value?: string; parent?: Node; children: Node[]; tag: string; focused?: boolean };
  const listeners = new Map<string, ((event: unknown) => unknown)[]>();
  let observer: (() => void) | undefined;
  let copied: string | undefined;
  let body: Node;
  const parse = (markup: string): Node => {
    const root: Node = { attrs: new Map(), text: "", children: [], tag: "body" };
    const stack = [root];
    for (const match of markup.matchAll(/<(\/?)(\w+)([^>]*)>([^<]*)/g)) {
      const [, close, tag, rawAttrs, text] = match;
      if (close) { stack.pop(); stack.at(-1)!.text += text!; continue; }
      const node: Node = { attrs: new Map([...rawAttrs!.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(([, k, v]) => [k!, v ?? ""])), text: text!, children: [], tag: tag!, parent: stack.at(-1) };
      if (tag === "textarea") node.value = text!.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");
      stack.at(-1)!.children.push(node);
      if (!["br", "hr"].includes(tag!)) stack.push(node);
    }
    return root;
  };
  const all = (node: Node): Node[] => node.children.flatMap((child) => [child, ...all(child)]);
  const matches = (node: Node, selector: string) => selector.split(",").some((part) => {
    const s = part.trim();
    const attr = /\[([\w-]+)\]/.exec(s)?.[1];
    const tag = /^(\w+)/.exec(s)?.[1];
    return (!attr || node.attrs.has(attr)) && (!tag || node.tag === tag);
  });
  const wrap = (node: Node): Record<string, unknown> => ({
    node,
    dataset: new Proxy({}, { get: (_t, key: string) => node.attrs.get(`data-${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`) }),
    get value() { return node.value; },
    get textContent() { return node.text; },
    set textContent(value: string) { node.text = value; observer?.(); },
    hasAttribute: (name: string) => node.attrs.has(name),
    getAttribute: (name: string) => node.attrs.get(name) ?? null,
    setAttribute: (name: string, value: string) => node.attrs.set(name, value),
    toggleAttribute: (name: string, force: boolean) => { if (force) node.attrs.set(name, ""); else node.attrs.delete(name); },
    querySelector: (selector: string) => { const found = all(node).find((n) => matches(n, selector)); return found && wrap(found); },
    closest: (selector: string) => { for (let n: Node | undefined = node; n; n = n.parent) if (matches(n, selector)) return wrap(n); return null; },
    matches: (selector: string) => matches(node, selector),
    focus: () => { for (const n of all(body)) n.focused = false; node.focused = true; },
  });
  const document = {
    body: {},
    get activeElement() { const n = all(body).find((x) => x.focused); return n ? wrap(n) : document.body; },
    querySelectorAll: (selector: string) => all(body).filter((n) => matches(n, selector)).map(wrap),
    addEventListener: (type: string, listener: (event: unknown) => unknown) => listeners.set(type, [...(listeners.get(type) ?? []), listener]),
  };
  const context = {
    document,
    navigator: { clipboard: { writeText: async (text: string) => { copied = text; } } },
    setTimeout: () => 0,
    MutationObserver: class { constructor(callback: () => void) { observer = callback; } observe() {} },
  };
  const load = (markup: string) => { body = parse(markup); observer?.(); };
  load(html);
  runInNewContext(promptClient, context);
  const find = (attr: string) => all(body).find((n) => n.attrs.has(attr))!;
  const fire = async (type: string, node: Node) => { for (const listener of listeners.get(type) ?? []) await listener({ target: wrap(node) }); };
  return { find, fire, load, copied: () => copied };
}

describe("prompt client", () => {
  it("expands and collapses a long prompt, and keeps it open across a refresh", async () => {
    const html = renderPrompt(LONG, "job:one");
    const view = page(html);
    await view.fire("click", view.find("data-prompt-toggle"));
    expect(view.find("data-prompt").attrs.has("data-collapsed")).toBe(false);
    expect(view.find("data-prompt-toggle").attrs.get("aria-expanded")).toBe("true");
    expect(view.find("data-prompt-toggle").text).toBe("Show less");
    // A live refresh replaces the markup. The prompt stays open.
    view.load(html);
    expect(view.find("data-prompt").attrs.has("data-collapsed")).toBe(false);
    expect(view.find("data-prompt-toggle").text).toBe("Show less");
    await view.fire("click", view.find("data-prompt-toggle"));
    expect(view.find("data-prompt").attrs.has("data-collapsed")).toBe(true);
    expect(view.find("data-prompt-toggle").text).toBe("Show full prompt");
  });

  it("copies the exact prompt text", async () => {
    const view = page(renderPrompt(XSS, "k"));
    await view.fire("click", view.find("data-prompt-copy"));
    expect(view.copied()).toBe(XSS);
    expect(view.find("data-prompt-copy").text).toBe("Copied");
  });
});

const now = Date.parse("2026-12-01T12:01:00.000Z");
const floor = (jobs: Record<string, unknown>[]) => FloorState.parse({
  daemons: [{ id: "one", name: "Studio", connected: true, lastSeenAt: now }],
  workers: [{ daemon: "one", id: "claude", tool: "claude", plan: "Max", login: "ok", limits: [] }],
  jobs: jobs.map((job, i) => ({ daemon: "one", id: `job-${i}`, worker: "claude", requestedBy: "grok", dir: "/repo", state: "working", ...job })),
  activity: [],
});

describe("titles in the job list and details", () => {
  it("shows one short title per row: explicit, then generated, then derived", () => {
    const html = renderFloor(floor([
      { task: LONG, title: "Redesign job prompt view", generatedTitle: "Ignored" },
      { task: LONG, generatedTitle: "Calmer job prompt display" },
      { task: LONG },
    ]), now);
    const rows = [...html.matchAll(/<span class="job-title">(.*?)<\/span>/g)].map((m) => m[1]);
    expect(rows).toEqual(["Redesign job prompt view", "Calmer job prompt display", "Redesign how a job&#39;s prompt is presented in the dashboard"]);
    // The row never carries the prompt body.
    expect(html.match(/<button type="button" class="job"[\s\S]*?<\/button>/g)!.join("")).not.toContain("Design goals");
  });

  it("puts the title, status row, latest activity, prompt and details in that order in the inspector", () => {
    const html = renderFloor(floor([{ task: LONG, sessionId: "s-1" }]), now);
    const order = ['class="detail-title"', 'class="status-row"', "Latest activity", 'class="prompt"', 'class="job-details"'].map((needle) => html.indexOf(needle));
    expect(order.every((index, i) => index > 0 && (i === 0 || index > order[i - 1]!))).toBe(true);
    expect(html).toContain("<dt>Session</dt><dd><code>s-1</code></dd>");
    // The inspector clock uses the shared ticking clock from the live-status work.
    expect(html).toMatch(/<p class="status-row">.*<span class="time" title=/);
  });

  it("escapes HTML in titles and prompts everywhere", () => {
    const html = rendered(renderFloor(floor([{ task: XSS }, { task: "x", title: "<img src=x onerror=alert(1)>" }]), now));
    // The only images are the tool logos.
    expect(html).not.toMatch(/<script\b|<img src=x/);
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
  });

  it("leads the job page with the title and status, then the outcome, then the prompt and details", () => {
    const view = JobView.parse({
      daemon: { id: "one", name: "Studio", connected: true }, worker: null, messages: [],
      job: { id: "job-1", requestedBy: "grok", worker: "claude", task: XSS, title: "Fix <b>it</b>", dir: "/repo", state: "completed", pr: { url: "https://github.com/o/r/pull/7", number: 7 },
        result: { summary: "Done.\n\n- one\n- two", files: [], branch: "pitwall/job-1" } },
      events: [{ id: "e1", job: "job-1", at: "2026-12-01T12:00:00Z", kind: "tool", line: "ran" }, { id: "e2", job: "job-1", at: "2026-12-01T12:02:05Z", kind: "tool", line: "ran" }],
    });
    const html = renderJob(view, now);
    expect(html).toContain('<h1 class="job-title">Fix &lt;b&gt;it&lt;/b&gt;</h1>');
    expect(html).toContain('<span class="time" title="Activity span">2m 5s</span>');
    expect(html).toContain('<div class="md result-summary"><p>Done.</p><ul><li>one</li><li>two</li></ul></div>');
    const order = ['class="job-title"', 'class="status-row"', "<h2>Result</h2>", "data-pr", 'class="prompt"', 'class="job-details"', "Activity replay"].map((needle) => html.indexOf(needle));
    expect(order.every((index, i) => index > 0 && (i === 0 || index > order[i - 1]!))).toBe(true);
    expect(html).toContain("<dt>Branch</dt><dd><code>pitwall/job-1</code></dd>");
    expect(rendered(html)).not.toMatch(/<(img|script|b)\b/);
  });
});
