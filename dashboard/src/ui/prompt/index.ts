import { esc } from "../floor/html.ts";

// A job's prompt, its compact Details list, and the small client that keeps both usable across live refreshes.
// Prompts come from hiring agents, so every character is escaped. Only the markup below is ever produced.

/** Inline Markdown: code spans, bold and https links. Everything else, including any HTML, stays text. */
export function inline(text: string): string {
  let html = "";
  let cursor = 0;
  for (const match of text.matchAll(/(?<!`)`([^`\n]+)`(?!`)/g)) {
    html += prose(text.slice(cursor, match.index));
    html += `<code>${esc(match[1]!)}</code>`;
    cursor = match.index + match[0].length;
  }
  return html + prose(text.slice(cursor));
}

function prose(text: string): string {
  let html = "";
  let cursor = 0;
  for (const match of text.matchAll(/\bhttps:\/\/[^\s<>"'`]+[^\s<>"'`.,;:!?)\]]/g)) {
    html += strong(text.slice(cursor, match.index));
    html += `<a href="${esc(match[0])}" target="_blank" rel="noopener noreferrer">${esc(match[0])}</a>`;
    cursor = match.index + match[0].length;
  }
  return html + strong(text.slice(cursor));
}

// Markers survive escaping unchanged, so bold is applied to text that is already safe.
const strong = (text: string) => esc(text).replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, "<strong>$2</strong>");

type List = { tag: "ul" | "ol"; indent: number };

/**
 * Block Markdown, enough to keep a prompt's shape: paragraphs with their line breaks, headings, nested
 * lists, quotes, rules and fenced code. It never emits attributes from the text except escaped https links.
 */
export function markdown(text: string): string {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  const lists: List[] = [];
  let paragraph: string[] = [];
  let quote: string[] = [];
  const flushParagraph = () => { if (paragraph.length) out.push(`<p>${paragraph.join("<br>")}</p>`); paragraph = []; };
  const flushQuote = () => { if (quote.length) out.push(`<blockquote><p>${quote.join("<br>")}</p></blockquote>`); quote = []; };
  const closeLists = (indent = -1) => {
    while (lists.length && lists.at(-1)!.indent > indent) out.push(`</li></${lists.pop()!.tag}>`);
  };
  const flush = () => { flushParagraph(); flushQuote(); };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fence = /^\s*(`{3,}|~{3,})\s*([\w.+#-]*)\s*$/.exec(line);
    if (fence) {
      flush(); closeLists();
      const close = new RegExp(`^\\s*${fence[1]![0] === "`" ? "`" : "~"}{${fence[1]!.length},}\\s*$`);
      const code: string[] = [];
      while (++i < lines.length && !close.test(lines[i]!)) code.push(lines[i]!);
      out.push(`<pre><code>${esc(code.join("\n"))}</code></pre>`);
      continue;
    }
    if (!line.trim()) { flush(); continue; }
    const item = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/.exec(line);
    if (item && !/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush();
      const indent = item[1]!.replace(/\t/g, "    ").length;
      const tag = /\d/.test(item[2]!) ? "ol" : "ul";
      closeLists(indent);
      const top = lists.at(-1);
      if (top && top.indent === indent && top.tag !== tag) { out.push(`</li></${top.tag}>`); lists.pop(); }
      const current = lists.at(-1);
      if (current?.indent === indent) out.push(`</li><li>${inline(item[3]!)}`);
      else {
        const start = tag === "ol" && Number.parseInt(item[2]!, 10) !== 1 ? ` start="${Number.parseInt(item[2]!, 10)}"` : "";
        out.push(`<${tag}${start}><li>${inline(item[3]!)}`);
        lists.push({ tag, indent });
      }
      continue;
    }
    // An indented line right after an item continues that item.
    if (lists.length && /^\s+\S/.test(line) && !paragraph.length && !quote.length) { out.push(`<br>${inline(line.trim())}`); continue; }
    closeLists();
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { flush(); out.push("<hr>"); continue; }
    const heading = /^\s*#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) { flush(); out.push(`<p class="md-heading">${inline(heading[1]!)}</p>`); continue; }
    const quoted = /^\s*>\s?(.*)$/.exec(line);
    if (quoted) { flushParagraph(); quote.push(inline(quoted[1]!)); continue; }
    flushQuote();
    paragraph.push(inline(line));
  }
  flush(); closeLists();
  return out.join("");
}

/** Long prompts start collapsed. Short ones show in full with no toggle. */
export const collapsible = (task: string) => task.length > 320 || task.trim().split(/\r\n?|\n/).length > 5;

/**
 * The Prompt section: the prompt in its original shape, collapsed with a fade when long, with a copy button.
 * `key` names this prompt so its open state and focus survive live refreshes.
 */
export function renderPrompt(task: string, key: string, heading = "h2"): string {
  const id = `prompt-${key.replace(/[^\w-]/g, "_")}`;
  const long = collapsible(task);
  return `<section class="prompt" data-prompt="${esc(key)}"${long ? " data-collapsible data-collapsed" : ""} aria-labelledby="${id}-title">
    <div class="prompt-head"><${heading} id="${id}-title">Prompt</${heading}><button type="button" class="small quiet" data-prompt-copy aria-label="Copy prompt">Copy</button></div>
    <div class="prompt-body md" id="${id}">${markdown(task) || '<p class="muted">No prompt recorded.</p>'}</div>
    ${long ? `<button type="button" class="small quiet prompt-toggle" data-prompt-toggle aria-expanded="false" aria-controls="${id}">Show full prompt</button>` : ""}
    <textarea hidden readonly data-prompt-source aria-hidden="true">${esc(task)}</textarea></section>`;
}

/** A compact, secondary list of where and how a job ran. Rows without a value are left out. */
export function renderDetails(rows: readonly [label: string, value: string | undefined][], key: string): string {
  const shown = rows.filter((row): row is [string, string] => !!row[1]);
  if (!shown.length) return "";
  return `<details class="job-details" data-keep="${esc(key)}"><summary>Details</summary><dl>${shown.map(([label, value]) => `<div><dt>${esc(label)}</dt><dd><code>${esc(value)}</code></dd></div>`).join("")}</dl></details>`;
}

export const promptStyle = `
.prompt{margin-top:22px;min-width:0}
.prompt-head{display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:36px}
.prompt-head h2,.prompt-head h4{margin:0}
.prompt-head h4{color:var(--muted);font-size:12px;font-weight:500}
.md{font-size:14px;line-height:1.6;font-weight:400;overflow-wrap:anywhere;min-width:0}
.md>*+*{margin-top:.6em}
.md p,.md li{white-space:normal}
.md ul,.md ol{display:block;padding-left:1.4em;margin-block:0}
.md ul{list-style:disc}.md ol{list-style:decimal}
.md li+li{margin-top:.2em}
.md li>ul,.md li>ol{margin-top:.2em}
.md .md-heading{font-weight:600}
.md blockquote{margin:0;padding-left:12px;border-left:3px solid var(--edge);color:var(--muted)}
.md hr{border:0;border-top:1px solid var(--edge)}
.md pre{white-space:pre;overflow-x:auto;max-width:100%;font:12.5px/1.6 var(--mono);background:var(--well);box-shadow:var(--well-shadow);padding:10px 12px;border-radius:12px}
.md pre code{background:none;box-shadow:none;padding:0}
.md a{color:var(--link)}
.prompt-body{margin-top:8px;padding:12px 14px;border-radius:14px;background:var(--well);box-shadow:var(--well-shadow);color:var(--text)}
.prompt[data-collapsed] .prompt-body{max-height:7.6em;overflow:hidden;-webkit-mask-image:linear-gradient(#000 45%,transparent);mask-image:linear-gradient(#000 45%,transparent)}
.prompt-toggle{margin-top:4px;padding-inline:2px}
button.quiet{background:transparent;border-color:transparent;box-shadow:none;color:var(--link);font-weight:500}
button.small{min-height:36px;padding:6px 12px;font-size:13px}
.job-details{margin-top:18px;font-size:13px}
.job-details summary{color:var(--muted);min-height:44px;display:flex;align-items:center;gap:8px;list-style:none;font-weight:500}
.job-details summary::-webkit-details-marker{display:none}
.job-details summary::before{content:"";width:6px;height:6px;border-right:1.6px solid currentColor;border-bottom:1.6px solid currentColor;transform:rotate(-45deg);transition:transform .15s ease;margin:0 2px}
.job-details[open] summary::before{transform:rotate(45deg)}
.job-details dl{display:grid;gap:8px;margin:4px 0 0;padding:12px 14px;border-radius:14px;background:var(--well);box-shadow:var(--well-shadow)}
.job-details dl>div{display:grid;grid-template-columns:7.5em minmax(0,1fr);gap:10px;align-items:baseline}
.job-details dt{color:var(--muted)}
.job-details dd{margin:0;min-width:0;overflow-wrap:anywhere}
.job-details code{font-size:12px;background:none;box-shadow:none;padding:0}
@media (max-width:430px){.job-details dl>div{grid-template-columns:1fr;gap:2px}}
`;

// Pages replace their markup on each refresh. This keeps an opened prompt open, an opened Details list
// open, and keyboard focus on the same control, without touching the pages' own refresh code.
export const promptClient = `
(() => {
  const open = new Set(), kept = new Set();
  let focus;
  const label = expanded => expanded ? 'Show less' : 'Show full prompt';
  function setPrompt(prompt, expanded) {
    if (!prompt.hasAttribute('data-collapsible')) return;
    if (prompt.hasAttribute('data-collapsed') === expanded) prompt.toggleAttribute('data-collapsed', !expanded);
    const button = prompt.querySelector('[data-prompt-toggle]');
    if (!button) return;
    if (button.getAttribute('aria-expanded') !== String(expanded)) button.setAttribute('aria-expanded', String(expanded));
    if (button.textContent !== label(expanded)) button.textContent = label(expanded);
  }
  function apply() {
    for (const prompt of document.querySelectorAll('[data-prompt]')) setPrompt(prompt, open.has(prompt.dataset.prompt));
    for (const details of document.querySelectorAll('details[data-keep]')) { const want = kept.has(details.dataset.keep); if (details.open !== want) details.open = want; }
    if (!focus || (document.activeElement && document.activeElement !== document.body)) return;
    const prompt = [...document.querySelectorAll('[data-prompt]')].find(p => p.dataset.prompt === focus.key && !p.closest('[hidden]'));
    prompt?.querySelector(focus.copy ? '[data-prompt-copy]' : '[data-prompt-toggle]')?.focus({preventScroll: true});
  }
  document.addEventListener('click', async event => {
    const toggle = event.target.closest?.('[data-prompt-toggle]');
    if (toggle) {
      const prompt = toggle.closest('[data-prompt]'), key = prompt.dataset.prompt;
      if (open.has(key)) open.delete(key); else open.add(key);
      setPrompt(prompt, open.has(key));
      return;
    }
    const copy = event.target.closest?.('[data-prompt-copy]');
    if (!copy) return;
    const source = copy.closest('[data-prompt]').querySelector('[data-prompt-source]');
    try { await navigator.clipboard.writeText(source.value); copy.textContent = 'Copied'; }
    catch { copy.textContent = 'Copy failed'; }
    setTimeout(() => { for (const button of document.querySelectorAll('[data-prompt-copy]')) button.textContent = 'Copy'; }, 2000);
  });
  document.addEventListener('toggle', event => {
    const details = event.target;
    if (!details.matches?.('details[data-keep]')) return;
    if (details.open) kept.add(details.dataset.keep); else kept.delete(details.dataset.keep);
  }, true);
  document.addEventListener('focusin', event => {
    const control = event.target.closest?.('[data-prompt-toggle], [data-prompt-copy]');
    focus = control ? { key: control.closest('[data-prompt]').dataset.prompt, copy: control.hasAttribute('data-prompt-copy') } : undefined;
  });
  document.addEventListener('pointerdown', event => { if (!event.target.closest?.('[data-prompt]')) focus = undefined; });
  new MutationObserver(apply).observe(document.body, { childList: true, subtree: true });
})();
`;
