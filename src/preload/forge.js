'use strict';

// Electron has no window.prompt(), but Forge Neo uses it (for example to name a
// new style). This gives the page a working one; nothing else is exposed to it.
const { contextBridge, ipcRenderer, webFrame } = require('electron');

contextBridge.executeInMainWorld({
  func: (ask) => {
    window.prompt = (message = '', value = '') => ask(String(message), String(value));
  },
  args: [(message, value) => ipcRenderer.sendSync('forge:prompt', message, value)],
});

// ---- Matching Forge's theme ----------------------------------------------

const SCROLLBAR_LINGER_MS = 500;
const THEME_CHECK_MS = 1000;
const SCROLLING = 'data-neo-scrolling';

const pixel = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true });

/** Any CSS colour as [r, g, b], or null if it's missing or see-through. */
function readColor(value) {
  const color = String(value || '').trim();
  if (!color || !CSS.supports('color', color)) return null;
  pixel.clearRect(0, 0, 1, 1);
  pixel.fillStyle = '#000';
  pixel.fillStyle = color;
  pixel.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = pixel.getImageData(0, 0, 1, 1).data;
  return a > 230 ? [r, g, b] : null;
}

const toHex = (rgb) => `#${rgb.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`;
const mix = (a, b, amount) => a.map((c, i) => c + (b[i] - c) * amount);

/** The colours Forge is showing right now, whichever theme or extension set them. */
function readTheme() {
  const root = document.querySelector('.gradio-container') || document.body;
  if (!root) return null;
  const style = getComputedStyle(root);
  const background = [root, document.body, document.documentElement]
    .map((el) => readColor(getComputedStyle(el).backgroundColor)).find(Boolean);
  if (!background) return null;
  const input = document.querySelector('#txt2img_prompt textarea');
  const text = readColor(style.color) || (background[0] + background[1] + background[2] > 382 ? [0, 0, 0] : [255, 255, 255]);
  return {
    background: toHex(background),
    field: toHex(readColor(input && getComputedStyle(input).backgroundColor)
      || readColor(style.getPropertyValue('--input-background-fill')) || mix(background, text, 0.08)),
    line: toHex(readColor(style.getPropertyValue('--border-color-primary')) || mix(background, text, 0.18)),
    text: toHex(text),
    accent: toHex(readColor(style.getPropertyValue('--color-accent')) || text),
  };
}

// Always takes up its 8 pixels, so nothing shifts when it appears.
const scrollbarCss = ({ background, line, text }) => `
  * { scrollbar-color: auto !important; }
  *:not(.scroll-hide) { scrollbar-width: auto !important; }
  *::-webkit-scrollbar { width: 8px !important; height: 8px !important; background: transparent !important; }
  *::-webkit-scrollbar-track, *::-webkit-scrollbar-corner {
    background: transparent !important; border: 0 !important; box-shadow: none !important;
  }
  html::-webkit-scrollbar, body::-webkit-scrollbar { background: ${background} !important; }
  *::-webkit-scrollbar-button { display: none !important; }
  *::-webkit-scrollbar-thumb {
    min-height: 32px; min-width: 32px;
    background: transparent !important; background-clip: border-box !important;
    border: 1px solid transparent !important; border-radius: 4px !important; box-shadow: none !important;
  }
  [${SCROLLING}]::-webkit-scrollbar-thumb, *::-webkit-scrollbar-thumb:hover, *::-webkit-scrollbar-thumb:active {
    background: ${background} !important;
    border-color: color-mix(in srgb, ${line}, ${text} 35%) !important;
  }`;

let shownTheme = '';
let sentTheme = '';
let scrollbarSheet = null;

function followTheme() {
  const theme = readTheme();
  const key = JSON.stringify(theme);
  if (!theme) return;
  if (key !== shownTheme) {
    shownTheme = key;
    const previous = scrollbarSheet;
    // "user" styles win over the page's own scrollbar rules.
    scrollbarSheet = webFrame.insertCSS(scrollbarCss(theme), { cssOrigin: 'user' });
    if (previous) webFrame.removeInsertedCSS(previous);
  }
  // The app's own bar waits until Forge has finished drawing itself.
  if (key !== sentTheme && document.querySelector('#txt2img_prompt')) {
    sentTheme = key;
    ipcRenderer.send('forge:theme', theme);
  }
}

const lingering = new WeakMap();
window.addEventListener('scroll', ({ target }) => {
  // Chromium takes the page's own scrollbar style from <body>.
  const el = target === document ? document.body : target;
  if (!(el instanceof Element)) return;
  if (lingering.has(el)) clearTimeout(lingering.get(el));
  else el.setAttribute(SCROLLING, '');
  lingering.set(el, setTimeout(() => {
    lingering.delete(el);
    el.removeAttribute(SCROLLING);
  }, SCROLLBAR_LINGER_MS));
}, { capture: true, passive: true });

window.addEventListener('DOMContentLoaded', () => {
  followTheme();
  setInterval(followTheme, THEME_CHECK_MS);
});
