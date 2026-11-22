'use strict';

const assert = require('node:assert/strict');

const scenarios = [
  {profile:'A-standard',read:90,cart:'standard',buyers:'uniform'},
  {profile:'C-standard',read:40,cart:'standard',buyers:'uniform'},
  {profile:'C-hot',read:40,cart:'hot',buyers:'uniform'},
  {profile:'C-hot-skew',read:40,cart:'hot',buyers:'skew-a'},
  {profile:'H-strict',read:10,cart:'standard',buyers:'uniform',historical:true},
];
const heavyThresholds = Object.freeze({ maxTechnicalError:0.05, maxCheckoutP95:1000, minConfirmation:0.95 });
const tiers = [100,500,1000];
const seeds = [131,137];

function pair(scenario,vus,seed) {
  return (seed===137?['escrow','control']:['control','escrow']).map(mode=>({
    ...scenario, vus, seed, mode, seconds:60, container:true, points:true,
    realistic:!scenario.historical,
    name:`R25-${scenario.profile}-${vus}-${seed}-${mode}`,
  }));
}

function initialMatrix() {
  return scenarios.flatMap(scenario=>tiers.flatMap(vus=>seeds.flatMap(seed=>pair(scenario,vus,seed))));
}

function materialCandidateGains(results) {
  return scenarios.filter(scenario=>!scenario.historical).flatMap(scenario=>tiers.flatMap(vus=>{
    const paired=seeds.map(seed=>['control','escrow'].map(mode=>results.find(result=>
      result.name===`R25-${scenario.profile}-${vus}-${seed}-${mode}`)));
    assert(paired.flat().every(Boolean),'Incomplete initial matched matrix');
    const looksPromising=paired.every(([control,escrow])=>
      Object.values(escrow.gate).every(Boolean) &&
      escrow.offeredActions>=0.95*control.offeredActions && escrow.offeredCheckouts>=0.95*control.offeredCheckouts &&
      (escrow.commitsPerSecond>=control.commitsPerSecond*1.10 || escrow.p95<=control.p95*0.80));
    return looksPromising?pair(scenario,vus,149):[];
  }));
}

module.exports = { initialMatrix, materialCandidateGains, heavyThresholds };
if (require.main===module) {
  const matrix=initialMatrix();
  assert.equal(matrix.length,60);
  assert.equal(new Set(matrix.map(arm=>arm.name)).size,matrix.length);
  console.log(JSON.stringify({matrix,thirdSeedIfMaterial:149,heavyThresholds},null,2));
}
