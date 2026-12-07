import { config } from './config.js';
import { charClass } from './util.js';

const MIN_PART = 4;

function decoded(s) {
  try { return decodeURIComponent(s); } catch { return s; }
}

// What must never reach a log line or a page: the Coingecko key, and the userinfo, path and query
// values of a keyed Solana RPC URL, each as written and decoded. Longest first, so a part inside
// another is not left half shown.
export function secretsFor({ apiKey = '', rpcUrls = [] } = {}) {
  const out = new Set();
  const add = (s) => {
    if (typeof s !== 'string' || s.length < MIN_PART) return;
    out.add(s);
    out.add(decoded(s));
    out.add(encodeURIComponent(decoded(s)));
  };
  if (apiKey && apiKey.length >= 8) add(apiKey);
  for (const rpcUrl of rpcUrls) {
    let url = null;
    try { url = rpcUrl ? new URL(rpcUrl) : null; } catch { url = null; }
    if (!url) continue;
    add(url.username);
    add(url.password);
    if (url.pathname && url.pathname !== '/') {
      add(url.pathname);
      for (const part of url.pathname.split('/')) add(part);
    }
    for (const pair of url.search.slice(1).split('&')) add(pair.slice(pair.indexOf('=') + 1));
    for (const value of url.searchParams.values()) add(value);
  }
  return [...out].filter((s) => s.length >= MIN_PART).sort((a, b) => b.length - a.length);
}

let cached = null;
const secrets = () => (cached ??= secretsFor({ apiKey: config.apiKey, rpcUrls: config.rpcUrls }));

// Strip secrets from anything about to be printed or served.
export function redact(value, list = secrets()) {
  let s;
  if (value instanceof Error) s = `${value.name}: ${value.message}`;
  else if (typeof value === 'string') s = value;
  else {
    try { s = JSON.stringify(value) ?? String(value); } catch { s = String(value); }
  }
  for (const k of list) s = s.split(k).join('***');
  return s;
}

// Token names reach the log. Control and direction characters could fake lines or move the cursor.
const UNPRINTABLE = new RegExp(charClass([[0x00, 0x1f], [0x7f, 0x9f], [0x2028, 0x2029], [0x202a, 0x202e], [0x2066, 0x2069]]), 'g');
const unprintable = (s) => s.replace(UNPRINTABLE, (c) => `${String.fromCharCode(92)}u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

function write(stream, level, args) {
  stream.write(`${new Date().toISOString()} ${level} ${args.map((a) => unprintable(redact(a))).join(' ')}\n`);
}

export const log = {
  info: (...a) => write(process.stdout, 'info', a),
  warn: (...a) => write(process.stderr, 'warn', a),
  error: (...a) => write(process.stderr, 'error', a),
};

// For tests and scripts that want silence.
export const quietLog = { info() {}, warn() {}, error() {} };
