'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parseAddress } = require('./address');
const { DEFAULT_BLOCKED_HOSTS } = require('./policy');

const defaults = () => ({
  address: null,
  webMode: 'web',
  blockedHosts: [...DEFAULT_BLOCKED_HOSTS],
  trustedCerts: {},
  zoom: 0,
  graphicsCard: 'windows',
  theme: null,
  window: null,
});

const THEME_COLORS = ['background', 'field', 'line', 'text', 'accent'];

/** Forge's colours as the page reported them, or null if anything is off. */
function cleanTheme(theme) {
  if (!theme || !THEME_COLORS.every((name) => /^#[0-9a-f]{6}$/.test(theme[name]))) return null;
  return Object.fromEntries(THEME_COLORS.map((name) => [name, theme[name]]));
}

/** Settings file. Anything missing or damaged falls back to its default. */
class Config {
  constructor(dir) {
    this.file = path.join(dir, 'neo-settings.json');
    this.data = defaults();
    let saved;
    try {
      saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      return;
    }
    if (!saved || typeof saved !== 'object') return;
    const parsed = parseAddress(saved.address);
    if (saved.address && parsed.ok) this.data.address = parsed.url;
    if (saved.webMode === 'local') this.data.webMode = 'local';
    if (Array.isArray(saved.blockedHosts)) this.data.blockedHosts = saved.blockedHosts.filter((h) => typeof h === 'string');
    if (saved.trustedCerts && typeof saved.trustedCerts === 'object') this.data.trustedCerts = saved.trustedCerts;
    if (Number.isFinite(saved.zoom)) this.data.zoom = Math.max(-5, Math.min(5, saved.zoom));
    if (saved.graphicsCard === 'fastest') this.data.graphicsCard = 'fastest';
    this.data.theme = cleanTheme(saved.theme);
    if (saved.window && [saved.window.width, saved.window.height].every(Number.isFinite)) this.data.window = saved.window;
  }

  get(key) {
    return this.data[key];
  }

  set(key, value) {
    this.data[key] = value;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }
}

module.exports = { Config, cleanTheme };
