import test from 'node:test';
import assert from 'node:assert/strict';
import {poolWindowState,validatePoolTargets} from '../src/pool-campaign-policy.js';

test('pool sending window is 09:00 inclusive to 18:00 exclusive Pakistan time',()=>{
  assert.equal(poolWindowState(new Date('2026-12-17T03:59:00.000Z')).inside,false); // 08:59 PKT
  assert.equal(poolWindowState(new Date('2026-12-17T04:00:00.000Z')).inside,true);  // 09:00 PKT
  assert.equal(poolWindowState(new Date('2026-12-17T12:59:00.000Z')).inside,true); // 17:59 PKT
  assert.equal(poolWindowState(new Date('2026-12-17T13:00:00.000Z')).inside,false); // 18:00 PKT
});
test('outside-window starts queue for the next 09:00 PKT',()=>{
  assert.equal(poolWindowState(new Date('2026-12-17T03:59:00.000Z')).nextRunAt.toISOString(),'2026-12-17T04:00:00.000Z');
  assert.equal(poolWindowState(new Date('2026-12-17T13:00:00.000Z')).nextRunAt.toISOString(),'2026-12-18T04:00:00.000Z');
});
test('cumulative cap is shared across campaigns while daily target is campaign-specific',()=>{
  assert.equal(validatePoolTargets({totalTarget:300,dailyTarget:100,cap:500,allocated:200}),null);
  assert.match(validatePoolTargets({totalTarget:301,dailyTarget:100,cap:500,allocated:200}),/cap exceeded/i);
  assert.match(validatePoolTargets({totalTarget:100,dailyTarget:101,cap:500,allocated:0}),/Daily target/);
});
