import test from 'node:test';
import assert from 'node:assert/strict';
import { detectImageMime, parseImageDataUrl, parseImageBase64 } from '../src/media-validation.js';

const jpeg = Buffer.from([0xff,0xd8,0xff,0xe0,0x00,0x10,0x4a,0x46,0x49,0x46,0x00,0x01]);
const png = Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,0x00]);
const webp = Buffer.from('RIFF0000WEBPVP8 ', 'ascii');

test('detects JPEG MIME from file signature, not filename', () => {
  assert.equal(detectImageMime(jpeg).mime, 'image/jpeg');
  assert.equal(parseImageDataUrl('data:image/jpeg;base64,'+jpeg.toString('base64')).mimetype, 'image/jpeg');
});

test('rejects mimetype false, missing MIME, and declared/signature mismatch', () => {
  assert.throws(() => parseImageDataUrl('data:false;base64,'+jpeg.toString('base64')), /Invalid mimetype/);
  assert.throws(() => parseImageDataUrl(''), /Invalid mimetype/);
  assert.throws(() => parseImageDataUrl('data:image/png;base64,'+jpeg.toString('base64')), /Invalid mimetype/);
});

test('accepts valid PNG and WEBP signatures', () => {
  assert.equal(parseImageDataUrl('data:image/png;base64,'+png.toString('base64')).mimetype, 'image/png');
  assert.equal(parseImageDataUrl('data:image/webp;base64,'+webp.toString('base64')).mimetype, 'image/webp');
});

test('rejects empty, malformed, and oversized media', () => {
  assert.throws(() => parseImageBase64(''), /Media file not found/);
  assert.throws(() => parseImageDataUrl('data:image/jpeg;base64,'+Buffer.alloc(5*1024*1024+3,0xff).toString('base64')), /exceeds 5 MB/);
});

import { instanceConnectionState, isInstanceConnected } from '../src/media-validation.js';

test('only an open Evolution instance is eligible to send', () => {
  assert.equal(instanceConnectionState({ instance: { state: 'open' } }), 'open');
  assert.equal(isInstanceConnected({ instance: { state: 'open' } }), true);
  for (const state of ['close', 'connecting', 'unknown', undefined]) {
    assert.equal(isInstanceConnected({ instance: { state } }), false);
  }
});

test('media proxy rejects missing or false MIME and accepts matching binary MIME', () => {
  const encoded = jpeg.toString('base64');
  assert.throws(() => parseImageBase64(encoded, undefined), /Invalid mimetype/);
  assert.throws(() => parseImageBase64(encoded, 'false'), /Invalid mimetype/);
  assert.equal(parseImageBase64(encoded, 'image/jpeg').mimetype, 'image/jpeg');
});
