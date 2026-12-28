'use strict';

// Decides what counts as "on this machine" or "on this network".
// Neo Browser will only ever open pages at addresses accepted here.

const DEFAULT_ADDRESS = 'https://localhost:7868';
const LAN_SUFFIXES = ['.local', '.lan', '.home', '.internal', '.home.arpa'];

function ipv4Kind(host) {
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
  if (!m) return null;
  const [a, b] = [Number(m[1]), Number(m[2])];
  if (a === 127) return 'loopback';
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)) return 'lan';
  return 'public';
}

function ipv6Kind(host) {
  if (!host.includes(':')) return null;
  if (host === '::1') return 'loopback';
  // URL() rewrites ::ffff:127.0.0.1 as ::ffff:7f00:1
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
  if (mapped) {
    const hi = parseInt(mapped[1], 16);
    const lo = parseInt(mapped[2], 16);
    return ipv4Kind([hi >> 8, hi & 255, lo >> 8, lo & 255].join('.'));
  }
  if (/^f[cd][0-9a-f]{2}:/.test(host) || /^fe[89ab][0-9a-f]:/.test(host)) return 'lan';
  return 'public';
}

/** @returns {'loopback' | 'lan' | 'public'} */
function hostKind(hostname) {
  const host = String(hostname).toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) return 'public';
  if (host === 'localhost' || host.endsWith('.localhost')) return 'loopback';
  const ip = ipv4Kind(host) || ipv6Kind(host);
  if (ip) return ip;
  if (!host.includes('.') || LAN_SUFFIXES.some((s) => host.endsWith(s))) return 'lan';
  return 'public';
}

const isLocalHost = (hostname) => hostKind(hostname) !== 'public';

/** Turns what someone typed into a URL, or explains why it can't be used. */
function parseAddress(input) {
  let text = String(input || '').trim();
  if (!text) return { ok: false, error: 'Enter the address Forge Neo is running at, such as https://localhost:7868.' };
  if (/^\d+$/.test(text)) text = `localhost:${text}`;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `https://${text}`;

  let url;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, error: 'That isn’t a valid address. Try something like https://localhost:7868.' };
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return { ok: false, error: 'Only http:// and https:// addresses can be opened.' };
  }
  // Forge prints 0.0.0.0 when started with --listen, but nothing can connect to it.
  if (url.hostname === '0.0.0.0') url.hostname = 'localhost';

  const kind = hostKind(url.hostname);
  if (kind === 'public') {
    return { ok: false, error: `${url.hostname} is on the internet. Neo Browser only opens addresses on this PC or your home network.` };
  }
  url.username = '';
  url.password = '';
  return { ok: true, url: url.href, origin: url.origin, hostname: url.hostname, kind };
}

module.exports = { DEFAULT_ADDRESS, hostKind, isLocalHost, parseAddress };
