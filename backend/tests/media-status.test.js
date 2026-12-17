import test from 'node:test';
import assert from 'node:assert/strict';
import { imageMediaPayload, normalizeEvolutionMessageStatus } from '../src/media.js';

test('image upload payload preserves the correct supported MIME type and base64 bytes',()=>{
  assert.deepEqual(imageMediaPayload('data:image/jpeg;base64,SlBFRw=='),{mimetype:'image/jpeg',media:'SlBFRw=='});
  assert.deepEqual(imageMediaPayload('data:image/png;base64,UE5H'),{mimetype:'image/png',media:'UE5H'});
  assert.deepEqual(imageMediaPayload('data:image/webp;base64,V0VCUA=='),{mimetype:'image/webp',media:'V0VCUA=='});
  assert.equal(imageMediaPayload('https://cdn.example.test/photo.jpg').mimetype,'image/jpeg');
  assert.deepEqual(imageMediaPayload('data:image/jpeg;base64,/9j/4AAQSkZJRg=='),{mimetype:'image/jpeg',media:'/9j/4AAQSkZJRg=='});
  assert.equal(imageMediaPayload('https://cdn.example.test/photo.jpg?download=1').mimetype,'image/jpeg');
});

test('Evolution message acknowledgements map to delivered/sent/read and ignore pending',()=>{
  assert.equal(normalizeEvolutionMessageStatus(3),'delivered');
  assert.equal(normalizeEvolutionMessageStatus('DELIVERY_ACK'),'delivered');
  assert.equal(normalizeEvolutionMessageStatus('DELIVERED'),'delivered');
  assert.equal(normalizeEvolutionMessageStatus(2),'sent');
  assert.equal(normalizeEvolutionMessageStatus(4),'read');
  assert.equal(normalizeEvolutionMessageStatus('PENDING'),null);
});
