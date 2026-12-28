'use strict';

const net = require('node:net');
const path = require('node:path');
const tls = require('node:tls');
const { app, session, dialog } = require('electron');
const { hostKind, isLocalHost } = require('./address');
const { decide, canOpenPage, proxyConfig } = require('./policy');

const PARTITION = 'persist:forge';
const USE_CHROMIUM_RESULT = -3;
const TRUST = 0;

const ALLOWED_PERMISSIONS = new Set([
  'notifications', 'clipboard-read', 'clipboard-sanitized-write', 'fullscreen',
  'pointerLock', 'fileSystem', 'persistent-storage', 'storage-access',
]);
const ASK_PERMISSIONS = new Set(['media']);

function readCertificate(url) {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  return new Promise((resolve) => {
    const socket = tls.connect({
      host,
      port: Number(url.port) || 443,
      ...(net.isIP(host) ? {} : { servername: host }),
      rejectUnauthorized: false, // Only reading it. Nothing is sent.
      timeout: 5000,
    });
    const finish = (result) => {
      socket.destroy();
      resolve(result);
    };
    socket.once('secureConnect', () => {
      const { fingerprint256 } = socket.getPeerCertificate();
      if (!fingerprint256) return finish(null);
      // Same form Chromium uses, so the two can be compared.
      const digest = Buffer.from(fingerprint256.replaceAll(':', ''), 'hex').toString('base64');
      finish({ valid: socket.authorized, fingerprint: `sha256/${digest}` });
    });
    socket.once('timeout', () => finish(null));
    socket.once('error', () => finish(null));
  });
}

/**
 * Chromium fetches a spell-check dictionary from Google whenever a session
 * starts, outside the request filter. setSpellCheckerEnabled(false) alone does
 * not stop it; an empty language list does. Must run before the app is ready.
 */
function stopDictionaryDownloads() {
  app.on('session-created', (ses) => {
    ses.setSpellCheckerLanguages([]);
    ses.setSpellCheckerDictionaryDownloadURL('file:///nowhere/');
    ses.setSpellCheckerEnabled(false);
  });
}

/** The app's own screens are local files, so their session never needs the network. */
function lockDownUiSession() {
  const ses = session.defaultSession;
  ses.setProxy({ mode: 'direct' });
  ses.webRequest.onBeforeRequest((details, done) => {
    done({ cancel: !/^(file|data|blob|devtools):/.test(details.url) });
  });
  ses.setPermissionRequestHandler((_wc, _permission, done) => done(false));
  ses.setPermissionCheckHandler(() => false);
}

/**
 * The session the Forge page runs in. Its storage is kept on disk, so Forge
 * remembers what it would remember in any browser.
 */
class ForgeSession {
  constructor(config, { onActivity }) {
    this.config = config;
    this.onActivity = onActivity;
    this.hosts = new Map(); // Kept in memory only.
    this.ses = session.fromPartition(PARTITION);

    this.#filterRequests();
    this.#checkCertificates();
    this.#handlePermissions();
    this.ses.on('will-download', (_e, item) => {
      item.setSaveDialogOptions({ defaultPath: path.join(app.getPath('downloads'), item.getFilename()) });
    });
  }

  async applyWebMode() {
    await this.ses.setProxy(proxyConfig(this.config.get('webMode')));
    await this.ses.closeAllConnections();
  }

  #filterRequests() {
    const { webRequest } = this.ses;
    webRequest.onBeforeRequest((details, done) => {
      const verdict = decide(details, { webMode: this.config.get('webMode'), blockedHosts: this.config.get('blockedHosts') });
      if (verdict.host) this.#record(verdict);
      done({ cancel: !verdict.allow });
    });

    // Internet sites get the request and nothing else: no page address, no cookies.
    webRequest.onBeforeSendHeaders((details, done) => {
      const headers = details.requestHeaders;
      if (!isLocalHost(new URL(details.url).hostname)) {
        for (const name of Object.keys(headers)) {
          if (/^(referer|cookie)$/i.test(name)) delete headers[name];
        }
      }
      done({ requestHeaders: headers });
    });
    webRequest.onHeadersReceived((details, done) => {
      const headers = details.responseHeaders || {};
      if (!isLocalHost(new URL(details.url).hostname)) {
        for (const name of Object.keys(headers)) {
          if (/^set-cookie$/i.test(name)) delete headers[name];
        }
      }
      done({ responseHeaders: headers });
    });
  }

  #record({ host, allow }) {
    const entry = this.hosts.get(host) || { host, allowed: 0, blocked: 0 };
    entry[allow ? 'allowed' : 'blocked'] += 1;
    this.hosts.set(host, entry);
    this.onActivity();
  }

  #checkCertificates() {
    this.ses.setCertificateVerifyProc((request, done) => {
      // Forge's https certificate is normally one you made yourself. Traffic to
      // this PC never leaves it, so there is nobody to impersonate the server.
      if (hostKind(request.hostname) === 'loopback') return done(TRUST);
      const trusted = this.config.get('trustedCerts')[request.hostname];
      done(trusted && trusted === request.certificate.fingerprint ? TRUST : USE_CHROMIUM_RESULT);
    });
  }

  /**
   * Looks at another computer's certificate before the page is opened, because
   * Chromium never forgets rejecting one. Returns it if the user must decide.
   */
  async findUntrustedCertificate(address) {
    const url = new URL(address);
    if (url.protocol !== 'https:' || hostKind(url.hostname) === 'loopback') return null;
    const seen = await readCertificate(url);
    if (!seen || seen.valid) return null;
    const trusted = this.config.get('trustedCerts')[url.hostname];
    if (trusted === seen.fingerprint) return null;
    return { hostname: url.hostname, fingerprint: seen.fingerprint, changed: Boolean(trusted) };
  }

  trustCertificate({ hostname, fingerprint }) {
    this.config.set('trustedCerts', { ...this.config.get('trustedCerts'), [hostname]: fingerprint });
  }

  #handlePermissions() {
    this.ses.setPermissionCheckHandler((_wc, permission, origin) => canOpenPage(origin) && ALLOWED_PERMISSIONS.has(permission));
    this.ses.setPermissionRequestHandler(async (_wc, permission, done, details) => {
      if (!canOpenPage(details.requestingUrl)) return done(false);
      if (ALLOWED_PERMISSIONS.has(permission)) return done(true);
      if (!ASK_PERMISSIONS.has(permission)) return done(false);
      const wants = (details.mediaTypes || []).map((t) => (t === 'video' ? 'camera' : 'microphone')).join(' and ') || 'camera or microphone';
      const { response } = await dialog.showMessageBox({
        type: 'question',
        message: `Let Forge Neo use your ${wants}?`,
        buttons: ['Allow this time', 'Don’t allow'],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      });
      done(response === 0);
    });
  }

  async flush() {
    this.ses.flushStorageData();
    await this.ses.cookies.flushStore();
  }
}

module.exports = { ForgeSession, PARTITION, lockDownUiSession, stopDictionaryDownloads };
