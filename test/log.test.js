import test from 'node:test';
import assert from 'node:assert/strict';
import { redact, secretsFor } from '../src/log.js';
import { cleanText } from '../src/util.js';

test('redact removes the key and every secret part of keyed RPC URLs', () => {
  const list = secretsFor({ apiKey: 'CG-abcdefgh12345678', rpcUrls: ['https://u:p4ssw0rd@rpc.example/v1/abcdef123456?api-key=zzz999yyy', 'https://solana-rpc.publicnode.com'] });
  const s = redact('key CG-abcdefgh12345678 url https://u:p4ssw0rd@rpc.example/v1/abcdef123456?api-key=zzz999yyy', list);
  for (const part of ['CG-abcdefgh12345678', 'p4ssw0rd', 'abcdef123456', 'zzz999yyy']) assert.ok(!s.includes(part), part);
  assert.ok(s.includes('rpc.example'));
  assert.equal(redact('https://solana-rpc.publicnode.com', list), 'https://solana-rpc.publicnode.com');
});

test('cleanText drops control and direction characters and bounds the length', () => {
  const rlo = String.fromCharCode(0x202e);
  const zw = String.fromCharCode(0x200b);
  assert.equal(cleanText(`a${rlo}b${zw}c\n\td`, 10), 'abc d');
  assert.equal(cleanText('x'.repeat(40), 24).length, 24);
  assert.equal(cleanText(null, 5), '');
});
