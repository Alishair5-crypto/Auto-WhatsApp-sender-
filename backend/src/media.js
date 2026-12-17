export function imageMediaPayload(value) {
  const input=String(value||'').trim();
  const data=input.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=\r\n]+)$/i);
  if(data) return {mimetype:data[1].toLowerCase()==='image/jpg'?'image/jpeg':data[1].toLowerCase(),media:data[2].replace(/\s/g,'')};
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
