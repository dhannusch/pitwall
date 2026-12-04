export type DiffLine =
  | { kind: "same" | "add"; text: string; line: number }
  | { kind: "del"; text: string; line: null }
  | { kind: "gap"; hidden: number };

const CONTEXT = 3;
const MAX_CELLS = 1_000_000;

const lines = (text: string) => (text === "" ? [] : text.replace(/\n$/, "").split("\n"));

type Op = { kind: "same" | "add" | "del"; text: string };

/** Longest common subsequence over lines. Past MAX_CELLS it shows the middle as replaced. */
function middle(a: string[], b: string[]): Op[] {
  if (a.length * b.length > MAX_CELLS) return [...a.map((text) => ({ kind: "del" as const, text })), ...b.map((text) => ({ kind: "add" as const, text }))];
  const width = b.length + 1;
  const table = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i * width + j] = a[i] === b[j] ? table[(i + 1) * width + j + 1]! + 1 : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
    }
  }
  const ops: Op[] = [];
  let i = 0, j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) ops.push({ kind: "same", text: a[i++]! }), j++;
    else if (table[(i + 1) * width + j]! >= table[i * width + j + 1]!) ops.push({ kind: "del", text: a[i++]! });
    else ops.push({ kind: "add", text: b[j++]! });
  }
  while (i < a.length) ops.push({ kind: "del", text: a[i++]! });
  while (j < b.length) ops.push({ kind: "add", text: b[j++]! });
  return ops;
}

/** The lines of `after` against `before`, numbered as in `after`, with long unchanged runs folded. */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = lines(before), b = lines(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length, endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) endA--, endB--;
  const ops: Op[] = [
    ...a.slice(0, start).map((text) => ({ kind: "same" as const, text })),
    ...middle(a.slice(start, endA), b.slice(start, endB)),
    ...a.slice(endA).map((text) => ({ kind: "same" as const, text })),
  ];
  // Distance from each line to the nearest change, from a pass in each direction.
  const distance = ops.map(() => Infinity);
  for (let i = 0, last = -Infinity; i < ops.length; i++) {
    if (ops[i]!.kind !== "same") last = i;
    distance[i] = i - last;
  }
  for (let i = ops.length - 1, next = Infinity; i >= 0; i--) {
    if (ops[i]!.kind !== "same") next = i;
    distance[i] = Math.min(distance[i]!, next - i);
  }
  const out: DiffLine[] = [];
  let line = 0;
  ops.forEach((op, i) => {
    if (op.kind !== "del") line++;
    if (op.kind === "same" && distance[i]! > CONTEXT) {
      const last = out.at(-1);
      if (last?.kind === "gap") last.hidden++;
      else out.push({ kind: "gap", hidden: 1 });
      return;
    }
    out.push(op.kind === "del" ? { kind: "del", text: op.text, line: null } : { kind: op.kind, text: op.text, line });
  });
  return out;
}

export function diffSummary(diff: readonly DiffLine[]): string {
  const added = diff.filter((d) => d.kind === "add").length;
  const removed = diff.filter((d) => d.kind === "del").length;
  const count = (n: number, what: string) => `${n} ${n === 1 ? "line" : "lines"} ${what}`;
  if (added && removed) return `${count(added, "added")} and ${removed} removed`;
  return added ? count(added, "added") : removed ? count(removed, "removed") : "No line changes";
}
