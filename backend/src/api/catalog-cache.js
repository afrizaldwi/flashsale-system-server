'use strict';
function createCatalogCache(read, ttlMs, clock = () => performance.now()) {
  let entry;
  let inflight;
  return async function get() {
    if (entry && clock()-entry.at<ttlMs) return {...entry.value, cache:'HIT', ageMs:Math.ceil(clock()-entry.at)};
    if (!inflight) {
      const at=clock();
      inflight=read().then(value=>{
        if (!value.source.endsWith('-degraded')) entry={at,value};
        return {...value,cache:'MISS',ageMs:Math.ceil(clock()-at)};
      }).finally(()=>{inflight=undefined;});
    }
    return inflight;
  };
}
module.exports={createCatalogCache};

