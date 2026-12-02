export const esc = (value: string | number): string => String(value).replace(/[&<>"']/g,
  c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);

export const short = (text: string, max = 240): string => text.length > max ? `${text.slice(0, max)}…` : text;

/** Only paired inline backticks add markup. Everything inside and outside stays escaped. */
export function inlineCode(text: string, max = text.length): string {
  const parts: { text: string; code: boolean }[] = [];
  let cursor = 0;
  for (const match of text.matchAll(/(?<!`)`([^`\n]+)`(?!`)/g)) {
    parts.push({ text: text.slice(cursor, match.index), code: false }, { text: match[1]!, code: true });
    cursor = match.index + match[0].length;
  }
  parts.push({ text: text.slice(cursor), code: false });
  let remaining = max;
  let clipped = false;
  let html = "";
  for (const part of parts) {
    const visible = part.text.slice(0, remaining);
    remaining -= visible.length;
    clipped ||= visible.length < part.text.length;
    if (visible) html += part.code ? `<code>${esc(visible)}</code>` : esc(visible);
  }
  return html + (clipped ? "…" : "");
}
