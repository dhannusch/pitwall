// WCAG contrast of the material's text colors on every surface they sit on.
// Values copied from dashboard/src/ui/material/style.ts. Run: node docs/reviews/material/contrast.mjs
const channel = c => { c /= 255; return c <= .03928 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4; };
const rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const luminance = h => { const [r, g, b] = rgb(h).map(channel); return .2126 * r + .7152 * g + .0722 * b; };
const over = ([r, g, b, a], bg) => '#' + rgb(bg).map((c, i) => Math.round([r, g, b][i] * a + c * (1 - a)).toString(16).padStart(2, '0')).join('');
const ratio = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + .05) / (y + .05); };

const themes = {
  Frost: { ground: '#D5DDE5', frame: '#E6EBF0', well: '#DCE3EA', raised: '#F5F7F9', key: [20, 28, 43, .06], text: '#141C2B', muted: '#505C6D', link: '#2441B8', onInk: '#F5F7F9', ink: '#141B2D' },
  Night: { ground: '#0B0E12', frame: '#141921', well: '#0F1318', raised: '#1C222B', key: [255, 255, 255, .07], text: '#E8EDF3', muted: '#95A1B2', link: '#C4D2FF', onInk: '#121821', ink: '#E8EDF3' },
};
for (const [name, t] of Object.entries(themes)) {
  const surfaces = { ground: t.ground, frame: t.frame, well: t.well, raised: t.raised, 'chip on frame': over(t.key, t.frame), 'chip on well': over(t.key, t.well), 'chip on raised': over(t.key, t.raised) };
  console.log(name);
  for (const fg of ['text', 'muted', 'link']) {
    const rows = Object.entries(surfaces).map(([s, bg]) => [s, ratio(t[fg], bg)]);
    console.log(`  ${fg.padEnd(6)} min ${Math.min(...rows.map(r => r[1])).toFixed(2)}  ${rows.map(([s, r]) => `${s} ${r.toFixed(2)}`).join(', ')}`);
  }
  console.log(`  button text on ink ${ratio(t.onInk, t.ink).toFixed(2)}, rail icon on rail ${ratio('#A9AAA4', name === 'Frost' ? '#141B2D' : '#05070A').toFixed(2)}`);
}
