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

const THEME_CHECK_MS = 750;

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
  // The nearest painted layer. Gradio can leave the body white behind a dark page.
  let background = null;
  for (let el = root; el && !background; el = el.parentElement) background = readColor(getComputedStyle(el).backgroundColor);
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

let sentTheme = '';
let lastTheme = '';

function followTheme() {
  // The app's own bar waits until Forge has finished drawing itself.
  if (!document.querySelector('#txt2img_prompt')) return;
  const theme = readTheme();
  const key = JSON.stringify(theme);
  // Seen twice in a row, so a colour that is fading or animating isn't followed.
  const settled = key === lastTheme;
  lastTheme = key;
  if (!theme || !settled || key === sentTheme) return;
  sentTheme = key;
  ipcRenderer.send('forge:theme', theme);
}

// No scrollbars anywhere. Never change the page while it scrolls, not even an
// attribute: Forge extensions that watch for changes then rescan the whole page.
webFrame.insertCSS('* { scrollbar-width: none !important; }', { cssOrigin: 'user' });

window.addEventListener('DOMContentLoaded', () => setInterval(followTheme, THEME_CHECK_MS));
