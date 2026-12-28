'use strict';

const { isLocalHost } = require('./address');

// Forge Neo's page always asks for these, but works the same without them
// (it ships its own copy of its font). They can be allowed again in the app.
const DEFAULT_BLOCKED_HOSTS = [
  'cdnjs.cloudflare.com',
  'fonts.googleapis.com',
  'fonts.gstatic.com',
];

// Nothing listens here, so anything sent to this proxy goes nowhere.
const DEAD_PROXY = 'http://127.0.0.1:9';
const LOCAL_BYPASS = [
  '<local>', 'localhost', '*.localhost', '127.0.0.0/8', '[::1]',
  '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '169.254.0.0/16', '[fc00::]/7', '[fe80::]/10',
  '*.local', '*.lan', '*.home', '*.internal', '*.home.arpa',
].join(';');

const NETWORK_SCHEMES = new Set(['http:', 'https:', 'ws:', 'wss:']);
const IN_PAGE_SCHEMES = new Set(['blob:', 'data:', 'about:', 'devtools:']);

/**
 * Decides whether a request made by the Forge page may go ahead.
 * webMode 'web' lets the page load data from internet sites; 'local' does not.
 */
function decide({ url, resourceType }, { webMode, blockedHosts }) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return { allow: false, host: null, reason: 'invalid' };
  }
  if (IN_PAGE_SCHEMES.has(u.protocol)) return { allow: true, host: null };
  if (!NETWORK_SCHEMES.has(u.protocol)) return { allow: false, host: null, reason: 'scheme' };
  if (isLocalHost(u.hostname)) return { allow: true, host: null };

  const host = u.hostname;
  if (resourceType === 'mainFrame') return { allow: false, host, reason: 'page' };
  if (webMode !== 'web') return { allow: false, host, reason: 'local-only' };
  if (blockedHosts.includes(host)) return { allow: false, host, reason: 'blocked' };
  return { allow: true, host };
}

/** Pages (as opposed to the data they load) may only ever come from local addresses. */
function canOpenPage(url) {
  try {
    const u = new URL(url);
    if (u.protocol === 'blob:') return canOpenPage(u.pathname);
    return (u.protocol === 'http:' || u.protocol === 'https:') && isLocalHost(u.hostname);
  } catch {
    return false;
  }
}

const isWebLink = (url) => /^https?:\/\//i.test(url) && !canOpenPage(url);

const proxyConfig = (webMode) => (webMode === 'web'
  ? { mode: 'system' }
  : { mode: 'fixed_servers', proxyRules: DEAD_PROXY, proxyBypassRules: LOCAL_BYPASS });

// <link rel="preconnect"> opens a connection without going through webRequest,
// so blocked sites are also made impossible to look up. Read once at startup.
// "wpad" is Windows' automatic proxy search: any device on the network that
// answers to that name could redirect traffic through itself.
const resolverRules = (blockedHosts) => ['wpad', ...blockedHosts]
  .filter((h) => /^[a-z0-9.-]+$/i.test(h))
  .map((h) => `MAP ${h} ~NOTFOUND`)
  .join(', ');

module.exports = { DEFAULT_BLOCKED_HOSTS, decide, canOpenPage, isWebLink, proxyConfig, resolverRules };
