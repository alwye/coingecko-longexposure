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

test('cleanText decodes HTML entities once, before the strip (review I)', () => {
  assert.equal(cleanText('Tom &amp; Jerry', 64), 'Tom & Jerry');
  assert.equal(cleanText('&lt;b&gt;&quot;hi&quot;&lt;/b&gt;', 64), '<b>"hi"</b>');
  assert.equal(cleanText('it&#39;s it&apos;s', 64), "it's it's");
  assert.equal(cleanText('&#36;BONK &#x1F680; &#X1f680;', 64), '$BONK 🚀 🚀');
  // Once: an escaped entity stays an entity.
  assert.equal(cleanText('&amp;lt;b&amp;gt;', 64), '&lt;b&gt;');
  // A decoded control or direction character goes like any other; a line break is a space.
  assert.equal(cleanText('a&#8238;b&#x200B;c&#0;d&#10;e', 64), 'abcd e');
  // Not decoded: other names, surrogates, code points past U+10FFFF, no semicolon.
  assert.equal(cleanText('&nbsp; &#xD800; &#1114112; &amp &AMP;', 64), '&nbsp; &#xD800; &#1114112; &amp &AMP;');
  // The bound counts decoded characters.
  assert.equal(cleanText('&amp;'.repeat(30), 24), '&'.repeat(24));
});
