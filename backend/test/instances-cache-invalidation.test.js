import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const sourcePath = fileURLToPath(new URL('../src/client-dashboard.js', import.meta.url));
const source = await readFile(sourcePath, 'utf8');

test('instances list cache invalidation and tenant isolation contract', async t => {
  const cacheStart = source.indexOf('const instancesListCache=new Map()');
  const cacheEnd = source.indexOf("cr.get('/api/client/dashboard-stats'", cacheStart);
  assert.notEqual(cacheStart, -1, 'instances list cache must exist');
  assert.notEqual(cacheEnd, -1, 'instances cache declaration must be present');
  const cacheBlock = source.slice(cacheStart, cacheEnd);

  await t.test('successful disconnect invalidates before the next instances GET can reuse cached data', () => {
    const disconnectStart = source.indexOf("cr.post('/api/client/instances/:id/disconnect'");
    const disconnectEnd = source.indexOf("cr.get('/api/client/instances/:id/status'", disconnectStart);
    assert.notEqual(disconnectStart, -1, 'disconnect route must exist');
    const route = source.slice(disconnectStart, disconnectEnd);
    const providerCall = route.indexOf("await evolution('/instance/logout/");
    const invalidation = route.indexOf('invalidateInstancesListCache(req.client.id)');
    assert.ok(providerCall >= 0, 'disconnect must call Evolution logout');
    assert.ok(invalidation > providerCall, 'cache is invalidated only after successful provider logout');
    assert.match(route, /catch\(error\)[\s\S]*fail\(/, 'provider failure must take the failure path');
    assert.ok(!route.slice(route.indexOf('catch(error)')).includes('invalidateInstancesListCache'),
      'failed disconnect must not invalidate via the success path');
  });

  await t.test('failed disconnect stale-state risk is explicitly bounded by the 30-second cache TTL', () => {
    const getStart = source.indexOf("cr.get('/api/client/instances'");
    const getEnd = source.indexOf("cr.post('/api/client/instances'", getStart);
    const route = source.slice(getStart, getEnd);
    assert.match(route, /cached\.until>Date\.now\(\)/, 'GET serves only an unexpired cache entry');
    assert.match(route, /Date\.now\(\)\+30000/, 'cache lifetime is capped at 30 seconds');
    assert.match(route, /cached:true/, 'cache hit is explicitly identified');
    // A failed provider logout leaves the successful-response cache untouched.
    // Therefore a previously cached Connected state can remain visible for at most
    // the remainder of its 30-second TTL; no behavior is changed by this test.
  });

  await t.test('instances cache is keyed by client_id, preventing cross-tenant cache reuse', () => {
    assert.match(cacheBlock, /const cacheKey=String\(req\.client\.id\)/,
      'GET cache key must be derived from authenticated client_id');
    assert.match(cacheBlock, /instancesListCache\.get\(cacheKey\)/,
      'GET must read using the tenant-specific cache key');
    assert.match(cacheBlock, /instancesListCache\.set\(cacheKey,/,
      'GET must write using the same tenant-specific cache key');
    assert.match(cacheBlock, /invalidateInstancesListCache=req=>|invalidateInstancesListCache=clientId=>instancesListCache\.delete\(String\(clientId\)\)/,
      'invalidation must delete only the specified tenant cache key');
  });
});
