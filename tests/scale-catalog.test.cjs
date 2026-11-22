'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createCatalogCache}=require('../backend/src/api/catalog-cache');
test('bounded catalog sample coalesces misses, expires and does not retain degraded data',async()=>{
  let time=0,reads=0,source='standby';
  const get=createCatalogCache(async()=>({rows:[++reads],source}),250,()=>time);
  assert.deepEqual((await Promise.all([get(),get()])).map(r=>r.rows),[[1],[1]]);
  time=249;
  assert.equal((await get()).cache,'HIT');
  time=250;source='standby-degraded';
  assert.equal((await get()).cache,'MISS');
  assert.deepEqual((await get()).rows,[3]);
});

