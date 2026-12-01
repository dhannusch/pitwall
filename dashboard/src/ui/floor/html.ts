export const esc = (value: string | number): string => String(value).replace(/[&<>"']/g,
  c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);

export const short = (text: string, max = 240): string => text.length > max ? `${text.slice(0, max)}…` : text;
