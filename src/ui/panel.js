'use strict';

const $ = (id) => document.getElementById(id);

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function siteRow(site) {
  const total = site.allowed + site.blocked;
  const parts = [];
  if (site.allowed) parts.push(`${site.allowed} loaded`);
  if (site.blocked) parts.push(`${site.blocked} blocked`);
  if (!total) parts.push(site.isBlocked ? 'Always blocked' : 'Allowed');
  return el('li', {},
    el('div', {}, el('span', { textContent: site.host, title: site.host }), el('small', { textContent: parts.join(', ') })),
    el('button', {
      className: 'button small',
      textContent: site.isBlocked ? 'Allow' : 'Block',
      onclick: () => neo.send('blockSite', { host: site.host, block: !site.isBlocked }),
    }));
}

let sitesShown = '';

function render(s) {
  applyTheme(s.theme);
  for (const section of document.querySelectorAll('[data-section]')) section.hidden = section.dataset.section !== s.panel;

  for (const input of document.getElementsByName('mode')) input.checked = input.value === s.webMode;
  const key = JSON.stringify(s.sites);
  if (key !== sitesShown) {
    sitesShown = key;
    $('sites').replaceChildren(...s.sites.map(siteRow));
  }
  $('restart-note').hidden = !s.sites.some((site) => site.needsRestart);

  if (s.gpu) {
    $('gpu-title').textContent = s.gpu.on ? 'Hardware acceleration is on' : 'Hardware acceleration isn’t running';
    const where = s.gpu.remote ? ' Neo Browser was started inside a Remote Desktop session.' : '';
    $('gpu-text').textContent = s.gpu.on
      ? `Using ${s.gpu.renderer || 'your graphics card'}.${where}`
      : `Pages are being drawn by the processor instead${s.gpu.renderer ? ` (${s.gpu.renderer})` : ''}. Restarting the app usually fixes this after a remote session changes.${where}`;
    $('restart-gpu').hidden = s.gpu.on && !s.cardNeedsRestart;
    $('card-note').hidden = !s.cardNeedsRestart;
    for (const input of document.getElementsByName('card')) input.checked = input.value === s.graphicsCard;
    $('gpu-features').hidden = !s.gpu.on;
    $('gpu-features').replaceChildren(...Object.entries(s.gpu.features).flatMap(([name, value]) => [
      el('dt', { textContent: name }),
      el('dd', { textContent: String(value || 'unknown').replaceAll('_', ' ') }),
    ]));
  }

  $('zoom').textContent = `${s.zoom}%`;
  $('about').textContent = `Neo Browser ${s.version}, Chromium ${s.engine}`;
}

for (const input of document.getElementsByName('mode')) input.onchange = () => neo.send('webMode', input.value);
for (const input of document.getElementsByName('card')) input.onchange = () => neo.send('graphicsCard', input.value);
for (const b of document.querySelectorAll('[data-zoom]')) b.onclick = () => neo.send('zoom', Number(b.dataset.zoom));
for (const b of document.querySelectorAll('[data-action]')) {
  b.onclick = () => {
    neo.send('panel', null);
    neo.send(b.dataset.action);
  };
}
$('restart-sites').onclick = $('restart-gpu').onclick = () => neo.send('restart');
$('copy-gpu').onclick = () => neo.send('copyGpu');
document.onkeydown = (event) => {
  if (event.key === 'Escape') neo.send('panel', null);
};

neo.onState(render);
neo.getState().then(render);
