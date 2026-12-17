export function imageMediaPayload(value) {
  const input=String(value||'').trim();
  const data=input.match(/^data:(image\\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=\\r\\n]+)$/i);
  if(data) return {mimetype:data[1].toLowerCase()==='image/jpg'?'image/jpeg':data[1].toLowerCase(),media:data[2].replace(/\\s/g,'')};
  const path=input.split(/[?#]/,1)[0].toLowerCase();
  const ext=path.includes('.')?path.slice(path.lastIndexOf('.')+1):'';
  const mimetype=({jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp'})[ext]||'image/jpeg';
  return {mimetype,media:input};
}

export function normalizeEvolutionMessageStatus(raw) {
  const value=typeof raw==='number'?raw:String(raw??'').trim().toUpperCase();
  if(value===4||value===5||['4','5','READ','PLAYED','READ_ACK'].includes(value))return 'read';
  if(value===3||value==='3'||['DELIVERY_ACK','DELIVERED'].includes(value))return 'delivered';
  if(value===2||value==='2'||['SERVER_ACK','SENT'].includes(value))return 'sent';
  return null;
}

/**
 * Evolution v2.3.8 wraps Baileys receipts with its own messageId (an internal
 * database identifier) and exposes the WhatsApp message identifier as keyId.
 * Always prefer keyId/key.id; never correlate a campaign using messageId.
 */
export function extractEvolutionMessageUpdate(item, envelope = {}) {
  const candidates = [];
  const seen = new Set();
  const visit = (value, depth = 0) => {
    if (!value || typeof value !== 'object' || seen.has(value) || depth > 4) return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const entry of value) visit(entry, depth + 1);
      return;
    }
    candidates.push(value);
    visit(value.data, depth + 1);
    visit(value.key, depth + 1);
    visit(value.update, depth + 1);
  };
  visit(item);
  visit(envelope);
  const first = (values) => values.find(value => value !== undefined && value !== null && String(value).trim() !== '');
  const keyId = first(candidates.flatMap(value => [value.keyId, value.key?.id]));
  const fallbackId = keyId || first(candidates.map(value => value.id));
  const rawStatus = first(candidates.flatMap(value => [value.update?.status, value.status, value.update?.ack, value.ack]));
  const remoteJid = first(candidates.map(value => value.remoteJid)) || null;
  const fromMe = first(candidates.map(value => value.fromMe));
  return {
    keyId: fallbackId ? String(fallbackId).trim() : '',
    rawStatus: rawStatus ?? null,
    status: normalizeEvolutionMessageStatus(rawStatus),
    remoteJid: remoteJid ? String(remoteJid) : null,
    fromMe: typeof fromMe === 'boolean' ? fromMe : null
  };
}
