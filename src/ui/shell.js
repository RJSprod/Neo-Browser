'use strict';

const $ = (id) => document.getElementById(id);
const stage = $('stage');
const address = $('address');
let shown = '';

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}
const button = (label, onclick, primary) => el('button', { className: `button${primary ? ' primary' : ''}`, textContent: label, onclick });
const actions = (...buttons) => el('div', { className: 'actions' }, ...buttons);
const changeAddress = () => button('Change address', () => address.select());
const heat = () => el('div', { className: 'heat' });

const screens = {
  welcome() {
    const input = el('input', { className: 'text-field', value: 'https://localhost:7868', spellcheck: false });
    input.setAttribute('aria-label', 'Forge Neo address');
    const problem = el('p', { className: 'problem', hidden: true });
    problem.setAttribute('role', 'alert');
    const form = el('form', {}, input, button('Connect', null, true));
    form.onsubmit = async (event) => {
      event.preventDefault();
      const error = await neo.send('open', input.value);
      problem.textContent = error || '';
      problem.hidden = !error;
    };
    queueMicrotask(() => input.select());
    return [
      el('h1', { textContent: 'Where is Forge Neo running?' }),
      el('p', { textContent: 'Enter its address once and Neo Browser will open it every time.' }),
      form,
      problem,
    ];
  },
  connecting: (s) => [
    heat(),
    el('h1', { textContent: 'Opening Forge Neo' }),
    el('p', { textContent: s.address }),
  ],
  waiting: (s) => [
    heat(),
    el('h1', { textContent: 'Waiting for Forge Neo' }),
    el('p', {}, 'Nothing is answering at ', el('strong', { textContent: s.address }), ' yet. Start Forge Neo and this window will connect by itself.'),
    actions(changeAddress()),
  ],
  protocol: (s) => [
    el('h1', { textContent: 'Forge Neo closed the connection' }),
    el('p', {}, 'Something is running at ', el('strong', { textContent: s.address }), ', but it may use ', new URL(s.connection.other).protocol.replace(':', ''), ' instead.'),
    actions(button(`Use ${s.connection.other}`, () => neo.send('open', s.connection.other), true), button('Try again', () => neo.send('retry'))),
  ],
  certificate: (s) => {
    const c = s.connection.certificate;
    return [
      el('h1', { textContent: c.changed ? 'This server’s certificate has changed' : 'Trust this server’s certificate?' }),
      el('p', {}, el('strong', { textContent: c.hostname }), c.changed
        ? ' is using a different certificate from the one you trusted. If you didn’t replace it, don’t continue.'
        : ' made its own certificate, so nobody else vouches for it. That’s normal for a home server. Continue only if it’s yours.'),
      el('code', { textContent: c.fingerprint }),
      actions(button('Trust and connect', () => neo.send('trust'), !c.changed), changeAddress()),
    ];
  },
  crashed: () => [
    el('h1', { textContent: 'The page stopped working' }),
    el('p', { textContent: 'Forge Neo itself may still be running. Reload to reconnect to it.' }),
    actions(button('Reload', () => neo.send('retry'), true)),
  ],
  error: (s) => [
    el('h1', { textContent: 'Forge Neo couldn’t be opened' }),
    el('p', {}, el('strong', { textContent: s.address }), ` answered with an error: ${s.connection.detail}`),
    actions(button('Try again', () => neo.send('retry'), true), changeAddress()),
  ],
};

function render(s) {
  applyTheme(s.theme);
  const screen = JSON.stringify([s.connection, s.address]);
  if (screen !== shown) {
    shown = screen;
    const content = screens[s.connection.state]?.(s);
    stage.replaceChildren(...(content ? [el('section', { className: 'screen' }, ...content)] : []));
  }

  if (document.activeElement !== address) address.value = s.address || '';
  $('address-form').hidden = s.connection.state === 'welcome';
  $('reload').hidden = s.connection.state === 'welcome';

  const local = s.webMode === 'local';
  $('web-label').textContent = local ? 'Local only' : 'Web data on';
  $('web').title = local ? 'Forge Neo’s page can’t reach the internet' : 'Forge Neo’s page can load data from the internet';
  $('web').querySelector('.dot').className = `dot ${local ? 'good' : ''}`;

  $('graphics-label').textContent = !s.gpu ? 'Graphics' : s.gpu.on ? 'GPU on' : 'GPU off';
  $('graphics').title = !s.gpu ? 'Checking graphics' : s.gpu.on ? s.gpu.renderer : 'Hardware acceleration isn’t running';
  $('graphics').querySelector('.dot').className = `dot ${!s.gpu ? '' : s.gpu.on ? 'good' : 'warn'}`;

  for (const b of document.querySelectorAll('[data-panel]')) {
    b.classList.toggle('open', b.dataset.panel === s.panel);
    b.setAttribute('aria-expanded', String(b.dataset.panel === s.panel));
  }
}

$('reload').onclick = () => neo.send('reload');
for (const b of document.querySelectorAll('[data-panel]')) b.onclick = () => neo.send('panel', b.dataset.panel);

const showError = (message) => {
  address.title = message || '';
  address.setCustomValidity(message || '');
  if (message) address.reportValidity();
};
$('address-form').onsubmit = async (event) => {
  event.preventDefault();
  const error = await neo.send('open', address.value);
  showError(error);
  if (!error) address.blur();
};
address.oninput = () => showError('');
address.onfocus = () => address.select();
address.onkeydown = async (event) => {
  if (event.key !== 'Escape') return;
  showError('');
  address.value = (await neo.getState()).address || '';
  address.blur();
};

neo.onFocusAddress(() => address.select());
neo.onState(render);
neo.getState().then(render);
