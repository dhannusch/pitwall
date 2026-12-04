const $ = (id) => document.getElementById(id);
let dirty = false;
const setState = (state, note) => { $('state').textContent = state; $('sync-note').textContent = note; };
function changed() { dirty = true; $('save').disabled = $('computer').selectedIndex === 1; $('save-note').textContent = 'Unsaved changes'; }
for (const button of document.querySelectorAll('[data-tab]')) button.addEventListener('click', () => {
  for (const tab of document.querySelectorAll('[data-tab]')) tab.removeAttribute('aria-current');
  button.setAttribute('aria-current', 'page');
  for (const pane of document.querySelectorAll('.pane')) pane.hidden = pane.id !== button.dataset.tab;
});
$('theme').onclick = () => { document.documentElement.dataset.theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'; };
for (const field of document.querySelectorAll('.pane input,.pane textarea,.pane select')) field.addEventListener('input', changed);
$('save').onclick = () => { dirty = false; $('save').disabled = true; $('save-note').textContent = 'Saved in preview'; setState('Up to date', 'Saved setup matches this computer.'); };
$('simulate').onclick = () => { document.querySelector('[data-tab="instructions"]').click(); $('drift').hidden = false; $('save').disabled = true; setState('Drifted', 'Review the local edit before applying changes.'); };
$('keep').onclick = () => { if (!$('instruction-text').value.includes('Keep replies concise.')) $('instruction-text').value += '\nKeep replies concise.'; $('drift').hidden = true; changed(); setState('Edit kept', 'Save to use these instructions for both tools.'); };
$('restore').onclick = () => { $('drift').hidden = true; setState('Up to date', 'Saved instructions restored in preview.'); $('save').disabled = !dirty; };
$('computer').onchange = () => { const offline = $('computer').selectedIndex === 1; $('computer-name').textContent = offline ? 'Travel laptop' : 'Studio Mac'; setState(offline ? 'Offline' : 'Up to date', offline ? 'Connect this computer to review and apply its setup.' : 'Saved setup matches this computer.'); $('save').disabled = offline || !dirty; document.querySelector('.editor').inert = offline; };
for (const button of document.querySelectorAll('[data-remove]')) button.onclick = () => { button.closest('.item').remove(); changed(); updateCounts(); };
function updateCounts() { document.querySelector('[data-tab="skills"] span').textContent = $('skill-list').children.length; }
$('skill-form').onsubmit = (event) => { event.preventDefault(); const url = new URL($('skill-url').value); if (url.hostname !== 'github.com' || !url.pathname.includes('/tree/')) { $('skill-url').setCustomValidity('Use a public GitHub folder URL with a revision.'); $('skill-url').reportValidity(); return; } const row = document.createElement('div'); row.className = 'item'; const text = document.createElement('p'); text.textContent = url.pathname + ' · Revision review pending'; row.append(text); $('skill-list').append(row); changed(); updateCounts(); };
$('skill-url').addEventListener('input', () => $('skill-url').setCustomValidity(''));
$('remove-mcp').onclick = () => { $('remove-mcp').closest('.item').hidden = true; document.querySelector('[data-tab="mcp"] span').textContent = '0'; changed(); };
$('mcp-form').onsubmit = (event) => { event.preventDefault(); const item = $('remove-mcp').closest('.item'); item.hidden = false; item.querySelector('h3').textContent = $('server-name').value; document.querySelector('[data-tab="mcp"] span').textContent = '1'; changed(); };
