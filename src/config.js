import fs from 'node:fs';

// Settings from the environment. Live mode reads ENV_FILE (default .env) first, without overriding
// variables already set. Replay reads no env file: it needs no key.
const replay = process.argv.includes('--replay');
const envFile = process.env.ENV_FILE || '.env';
if (!replay && fs.existsSync(envFile)) process.loadEnvFile(envFile);

function num(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`${name} must be a number`);
  return n;
}

function list(name, fallback) {
  const raw = process.env[name];
  const parts = (raw === undefined || raw.trim() === '' ? fallback : raw).split(',').map((s) => s.trim()).filter(Boolean);
  return parts;
}

const rpcUrls = list('SOLANA_RPC_URLS', 'https://solana-rpc.publicnode.com,https://api.mainnet-beta.solana.com');
const rates = list('SOLANA_RPC_RATES', '6,1.5').map(Number);
if (rates.some((r) => !Number.isFinite(r) || r <= 0)) throw new Error('SOLANA_RPC_RATES must be positive numbers, comma-separated');

export const config = {
  apiKey: replay ? '' : process.env.COINGECKO_API_KEY || '',
  apiBase: (process.env.CG_BASE_URL || 'https://pro-api.coingecko.com/api/v3').replace(/\/+$/, ''),
  dailyCap: num('CG_DAILY_CAP', 6000),
  rpcUrls,
  // One rate per URL, in requests a second; a missing rate takes the last one given.
  rpcRates: rpcUrls.map((_, i) => rates[i] ?? rates.at(-1) ?? 1),
  dataDir: process.env.DATA_DIR || './data',
  port: num('PORT', 3000),
  host: process.env.HOST || '127.0.0.1',
  publicUrl: (process.env.PUBLIC_URL || '').replace(/\/+$/, ''),
  // Development: stop a births backfill after this many pages (0: no cap besides the 48 h the API keeps).
  backfillMaxPages: num('BACKFILL_MAX_PAGES', 0),
};

export function assertLiveConfig() {
  if (!config.apiKey) throw new Error('COINGECKO_API_KEY is not set. Copy .env.example to .env and add your key, or run npm run replay.');
}
