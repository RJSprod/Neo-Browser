'use strict';

const net = require('node:net');
const path = require('node:path');
const { BrowserWindow, WebContentsView, dialog, nativeTheme, screen } = require('electron');
const { DEFAULT_ADDRESS, parseAddress } = require('./address');
const { PARTITION } = require('./forge-session');

const BAR_HEIGHT = 44;
const PANEL_WIDTH = 384;
const RETRY_MS = 1500;
const FULL_SCREEN_SETTLE_MS = 700;
const UI = path.join(__dirname, '..', 'ui');
const PRELOAD = path.join(__dirname, '..', 'preload');

// Forge's own colours once they're known; until then, whatever Windows uses.
function barColors(theme) {
  const height = BAR_HEIGHT - 1;
  if (theme) return { color: theme.background, symbolColor: theme.text, height };
  return nativeTheme.shouldUseDarkColors
    ? { color: '#1b1b1f', symbolColor: '#e9e7e4', height }
    : { color: '#f4f2ef', symbolColor: '#26242a', height };
}

const forgeWebPreferences = {
  partition: PARTITION,
  preload: path.join(PRELOAD, 'forge.js'),
  spellcheck: false,
  // Keep previews and progress moving while minimised or during a remote disconnect.
  backgroundThrottling: false,
};

/** Is a server accepting connections yet? */
function isListening(url) {
  const { hostname, port, protocol } = new URL(url);
  return new Promise((resolve) => {
    const socket = net.connect({
      host: hostname.replace(/^\[|\]$/g, ''),
      port: Number(port) || (protocol === 'https:' ? 443 : 80),
      timeout: 3000,
    });
    const finish = (up) => {
      socket.destroy();
      resolve(up);
    };
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

/**
 * The main window: the app's bar and start screen, with the Forge page as a
 * view on top of it, and the drop-down panel on top of that.
 */
class NeoWindow {
  constructor({ config, forge, onState }) {
    this.config = config;
    this.forge = forge;
    this.onState = onState;
    this.connection = { state: 'welcome' };
    this.attempt = 0;
    this.panel = null;
    this.closing = false;
    this.restartOnClose = false;

    const saved = config.get('window') || {};
    this.win = new BrowserWindow({
      width: saved.width || 1440,
      height: saved.height || 900,
      ...(Number.isFinite(saved.x) && Number.isFinite(saved.y) ? { x: saved.x, y: saved.y } : {}),
      minWidth: 560,
      minHeight: 400,
      show: false,
      title: 'Neo Browser',
      titleBarStyle: 'hidden',
      titleBarOverlay: barColors(config.get('theme')),
      backgroundColor: barColors(config.get('theme')).color,
      webPreferences: { preload: path.join(PRELOAD, 'ui.js'), spellcheck: false },
    });
    this.keepOnScreen();
    if (saved.maximized) this.win.maximize();
    this.win.once('ready-to-show', () => this.win.show());
    this.win.loadFile(path.join(UI, 'shell.html'));

    this.view = new WebContentsView({ webPreferences: forgeWebPreferences });
    this.view.setBackgroundColor(barColors(config.get('theme')).color);
    this.view.setVisible(false);
    this.win.contentView.addChildView(this.view);

    this.panelView = new WebContentsView({ webPreferences: { preload: path.join(PRELOAD, 'ui.js'), spellcheck: false, transparent: true } });
    this.panelView.setBackgroundColor('#00000000');
    this.panelView.setVisible(false);
    this.panelView.webContents.loadFile(path.join(UI, 'panel.html'));
    this.win.contentView.addChildView(this.panelView);

    this.#wireWindow();
    this.#wirePage();
    // Loading Forge while this is still starting up can crash the page process.
    this.pageReady = this.page.loadURL('about:blank').catch(() => {});
    this.layout();
  }

  get page() {
    return this.view.webContents;
  }

  // ---- window -----------------------------------------------------------

  #wireWindow() {
    const { win } = this;
    let timer;
    const remember = () => {
      clearTimeout(timer);
      timer = setTimeout(() => this.#saveBounds(), 400);
    };
    for (const event of ['resize', 'move', 'maximize', 'unmaximize']) win.on(event, remember);
    for (const event of ['resize', 'maximize', 'unmaximize']) win.on(event, () => this.layout());
    win.on('enter-full-screen', () => this.#holdForPage(true));
    win.on('leave-full-screen', () => this.#holdForPage(false));
    this.page.on('enter-html-full-screen', () => this.#expectFullScreen(true));
    this.page.on('leave-html-full-screen', () => this.#expectFullScreen(Boolean(this.userFullScreen)));
    win.on('focus', () => {
      if (this.connection.state === 'connected' && !this.panel) this.page.focus();
    });
    win.on('close', (event) => {
      if (this.closing) return;
      event.preventDefault();
      clearTimeout(timer);
      this.#saveBounds();
      this.#close();
    });
    nativeTheme.on('updated', () => {
      this.applyTheme();
    });
  }

  // Closing the window doesn't ask the page inside it, so do that here: Forge
  // can be set to confirm before leaving.
  async #close() {
    if (this.connection.state === 'connected' && !this.page.isCrashed()) {
      const now = Date.now();
      // A second attempt means the page isn't answering.
      const stuck = this.closeAsked && now - this.closeAsked > 3000;
      this.closeAsked = now;
      if (!stuck) {
        const left = await new Promise((resolve) => {
          this.page.once('destroyed', () => resolve(true));
          this.stayed = () => resolve(false);
          this.page.close({ waitForBeforeUnload: true });
        });
        if (!left) {
          this.closeAsked = 0;
          this.restartOnClose = false;
          return;
        }
      }
    }
    this.closing = true;
    await this.forge.flush().catch(() => {});
    if (!this.win.isDestroyed()) this.win.destroy();
  }

  #saveBounds() {
    const { win } = this;
    if (win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return;
    this.config.set('window', { ...win.getNormalBounds(), maximized: win.isMaximized() });
  }

  applyTheme() {
    if (this.win.isDestroyed()) return;
    const colors = barColors(this.config.get('theme'));
    this.win.setTitleBarOverlay(colors);
    this.win.setBackgroundColor(colors.color);
    this.view.setBackgroundColor(colors.color);
    this.onState();
  }

  /** Remote sessions change the screen size, which can strand a window off-screen. */
  keepOnScreen() {
    const { win } = this;
    if (win.isDestroyed() || win.isMaximized() || win.isFullScreen() || win.isMinimized()) return;
    const b = win.getBounds();
    const area = screen.getDisplayMatching(b).workArea;
    const width = Math.min(b.width, area.width);
    const height = Math.min(b.height, area.height);
    const visible = b.x < area.x + area.width - 120 && b.x + b.width > area.x + 120
      && b.y >= area.y - 10 && b.y < area.y + area.height - BAR_HEIGHT;
    if (visible && width === b.width && height === b.height) return;
    win.setBounds({
      width,
      height,
      x: Math.max(area.x, Math.min(b.x, area.x + area.width - width)),
      y: Math.max(area.y, Math.min(b.y, area.y + area.height - height)),
    });
  }

  refreshDisplay() {
    if (this.win.isDestroyed()) return;
    this.keepOnScreen();
    this.layout();
    for (const wc of [this.win.webContents, this.page, this.panelView.webContents]) {
      if (wc && !wc.isDestroyed()) wc.invalidate();
    }
  }

  /**
   * When the page asks for full screen, the window changes first and the page
   * hears about it a moment later. Resized before that, it lays everything out
   * at the new size before it even starts showing the picture. So wait.
   */
  #holdForPage(full) {
    if (this.expected === full || this.held) return; // F11, which the page isn't told about.
    this.held = true;
    this.#settleSoon();
  }

  /** Goes straight to the final size, not through the steps Windows takes. */
  #expectFullScreen(full) {
    this.held = false;
    this.expected = full;
    this.layout();
    this.#settleSoon();
  }

  #settleSoon() {
    clearTimeout(this.settling);
    this.settling = setTimeout(() => {
      this.held = false;
      this.expected = null;
      this.laidOutFull = this.win.isDestroyed() || this.win.isFullScreen();
      this.layout();
    }, FULL_SCREEN_SETTLE_MS);
  }

  #setFullScreen(full) {
    this.userFullScreen = full;
    this.#expectFullScreen(full);
    this.win.setFullScreen(full);
  }

  #size() {
    const [width, height] = this.win.getContentSize();
    if (this.expected === true) {
      const { bounds } = screen.getDisplayMatching(this.win.getBounds());
      return [bounds.width, bounds.height];
    }
    if (this.expected === false) return this.normalSize;
    if (!this.win.isFullScreen()) this.normalSize = [width, height];
    return [width, height];
  }

  layout() {
    if (this.win.isDestroyed() || this.held) return;
    const full = this.expected ?? this.win.isFullScreen();
    // The window's resize can arrive before the news that it's now full screen.
    if (this.expected == null && full !== Boolean(this.laidOutFull)) return void this.#holdForPage(full);
    this.laidOutFull = full;
    const [width, height] = this.#size();
    const top = full ? 0 : BAR_HEIGHT;
    this.view.setBounds({ x: 0, y: top, width, height: Math.max(0, height - top) });
    const panelWidth = Math.min(PANEL_WIDTH, width);
    this.panelView.setBounds({ x: width - panelWidth, y: top, width: panelWidth, height: Math.min(600, Math.max(0, height - top)) });
  }

  toggleFullScreen() {
    if (!this.win.isFullScreen()) this.showPanel(null);
    this.#setFullScreen(!this.win.isFullScreen());
  }

  focus() {
    if (this.win.isMinimized()) this.win.restore();
    this.win.show();
    this.win.focus();
  }

  focusAddress() {
    if (this.win.isFullScreen()) this.#setFullScreen(false);
    this.win.webContents.focus();
    this.win.webContents.send('ui:focus-address');
  }

  showPanel(name) {
    this.panel = this.panel === name ? null : name;
    this.panelView.setVisible(Boolean(this.panel));
    if (this.panel) this.panelView.webContents.focus();
    else if (this.connection.state === 'connected') this.page.focus();
    this.onState();
  }

  setZoom(level) {
    const zoom = Math.max(-5, Math.min(5, level));
    this.config.set('zoom', zoom);
    this.page.setZoomLevel(zoom);
    this.onState();
  }

  // ---- connection -------------------------------------------------------

  #wirePage() {
    const { page } = this;
    page.on('dom-ready', () => {
      page.setZoomLevel(this.config.get('zoom'));
      if (this.connection.state === 'connecting' && !this.failed && page.getURL() !== 'about:blank') this.#setConnection({ state: 'connected' });
    });
    page.on('focus', () => {
      if (this.panel) this.showPanel(null);
    });
    page.on('did-fail-load', (_e, code, description, _url, isMainFrame) => {
      if (!isMainFrame || code === -3) return; // -3: replaced by another load.
      this.failed = true;
      this.#explainFailure(code, description);
    });
    page.on('render-process-gone', (_e, { reason, exitCode }) => {
      if (reason === 'clean-exit') return;
      // Dying before anything was shown costs nothing to retry.
      if (this.connection.state === 'connecting' && !this.retriedCrash) {
        this.retriedCrash = true;
        this.connect();
        return;
      }
      this.#setConnection({ state: 'crashed', detail: `${reason} (${exitCode})` });
    });
    page.on('will-prevent-unload', (event) => {
      const choice = dialog.showMessageBoxSync(this.win, {
        type: 'question',
        message: 'Leave Forge Neo?',
        detail: 'Settings on the page that you haven’t saved will be lost. A generation that is already running carries on in Forge.',
        buttons: ['Leave', 'Stay'],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      });
      if (choice === 0) {
        event.preventDefault();
        return;
      }
      this.stayed?.();
      if (this.connection.state === 'connecting') {
        if (this.previousAddress) this.config.set('address', this.previousAddress);
        this.#setConnection({ state: 'connected' });
      }
    });
  }

  #setConnection(next) {
    this.connection = next;
    const connected = next.state === 'connected';
    if (connected) this.retriedCrash = false;
    this.view.setVisible(connected);
    if (connected && !this.panel) this.page.focus();
    this.onState();
  }

  /** Opens an address typed by the user. Returns an error message, or null. */
  open(input) {
    const parsed = parseAddress(input);
    if (!parsed.ok) return parsed.error;
    this.previousAddress = this.config.get('address');
    this.config.set('address', parsed.url);
    this.connect();
    return null;
  }

  async connect() {
    const address = this.config.get('address');
    if (!address) return this.#setConnection({ state: 'welcome', suggested: DEFAULT_ADDRESS });

    const attempt = ++this.attempt;
    const current = () => attempt === this.attempt && !this.win.isDestroyed() && !this.closing;
    this.#setConnection({ state: 'connecting' });
    while (!(await isListening(address))) {
      if (!current()) return;
      if (this.connection.state !== 'waiting') this.#setConnection({ state: 'waiting' });
      await new Promise((r) => setTimeout(r, RETRY_MS));
      if (!current()) return;
    }
    const certificate = await this.forge.findUntrustedCertificate(address);
    if (!current()) return;
    if (certificate) return this.#setConnection({ state: 'certificate', certificate });
    await this.pageReady;
    if (!current()) return;
    this.failed = false;
    if (this.connection.state !== 'connecting') this.#setConnection({ state: 'connecting' });
    this.page.loadURL(address).catch(() => {}); // Reported by did-fail-load.
  }

  #explainFailure(code, description) {
    const address = this.config.get('address');
    const { protocol } = new URL(address);
    // Timed out, refused or unreachable: Forge is still starting, or has stopped.
    if ([-7, -102, -104, -118].includes(code)) return this.#retrySoon();
    // Closed, reset, garbled or empty: usually an https address answered by an
    // http server, or the other way round.
    if ([-100, -101, -107, -324].includes(code)) {
      const other = protocol === 'https:' ? address.replace(/^https/, 'http') : address.replace(/^http/, 'https');
      return this.#setConnection({ state: 'protocol', other });
    }
    this.#setConnection({ state: 'error', detail: `${description || 'Unknown error'} (${code})` });
  }

  #retrySoon() {
    const { attempt } = this;
    this.#setConnection({ state: 'waiting' });
    setTimeout(() => {
      if (attempt === this.attempt && !this.closing) this.connect();
    }, RETRY_MS);
  }

  reload({ ignoreCache = false } = {}) {
    if (this.connection.state !== 'connected') return void this.connect();
    if (ignoreCache) this.page.reloadIgnoringCache();
    else this.page.reload();
  }
}

module.exports = { NeoWindow, forgeWebPreferences, UI, PRELOAD };
