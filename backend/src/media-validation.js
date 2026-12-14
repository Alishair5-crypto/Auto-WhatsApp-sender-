const IMAGE_SIGNATURES = [
  { mime: 'image/jpeg', extension: 'jpg', test: b => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: 'image/png', extension: 'png', test: b => b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a])) },
  { mime: 'image/webp', extension: 'webp', test: b => b.length >= 12 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP' }
];

export function detectImageMime(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw new Error('Media file not found');
  return IMAGE_SIGNATURES.find(x => x.test(buffer)) || null;
}

export function parseImageDataUrl(value, { maxBytes = 5 * 1024 * 1024 } = {}) {
  const input = String(value ?? '').trim();
  const match = input.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/);
  if (!match || match[2].length % 4 !== 0) throw new Error('Invalid mimetype');
  const declaredMime = match[1].toLowerCase();
  const encoded = match[2];
  const buffer = Buffer.from(encoded, 'base64');
  if (!buffer.length) throw new Error('Media file not found');
  if (buffer.length > maxBytes) throw new Error('Media file exceeds 5 MB');
  if (buffer.toString('base64') !== encoded) throw new Error('Invalid media encoding');
  const detected = detectImageMime(buffer);
  if (!detected || detected.mime !== declaredMime) throw new Error('Invalid mimetype');
  return { buffer, base64: encoded, mimetype: detected.mime, extension: detected.extension, size: buffer.length };
}

export function parseImageBase64(value, declaredMime) {
  const mime = String(declaredMime ?? '').trim().toLowerCase();
  if (!mime || ['false', 'undefined', 'null'].includes(mime)) throw new Error('Invalid mimetype');
  const encoded = String(value ?? '').replace(/^data:[^,]+,/, '');
  if (!encoded || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4 !== 0) throw new Error('Media file not found');
  const buffer = Buffer.from(encoded, 'base64');
  if (!buffer.length) throw new Error('Media file not found');
  const detected = detectImageMime(buffer);
  if (!detected || mime !== detected.mime) throw new Error('Invalid mimetype');
  return { buffer, base64: buffer.toString('base64'), mimetype: detected.mime, extension: detected.extension, size: buffer.length };
}

export function instanceConnectionState(connection) {
  return connection?.instance?.state || connection?.state || connection?.instance?.connectionStatus || connection?.connectionStatus || 'unknown';
}

export function isInstanceConnected(connection) {
  return instanceConnectionState(connection) === 'open';
}
