'use strict';

const { readFileSync,writeSync } = require('node:fs');
const { pool, closePools } = require('../config/db');
const { createBuyerEscrow } = require('./buyer-escrow');
const { CheckoutError } = require('./checkout');

async function main() {
  if (process.env.SHARDING_MODE!=='escrow-r4') throw new Error('Buyer escrow fixture mode required');
  const escrow=createBuyerEscrow(pool);
  try {
    const args=JSON.parse(readFileSync(0,'utf8') || '{}');
    let result;
    switch (process.argv[2]) {
      case 'audit':
        result=await escrow.audit();
        break;
      case 'transfer':
        result=await escrow.transfer(args.transfer,args.interrupt ?? null,checkpoint=>{
          writeSync(1,JSON.stringify({fault:'abrupt transfer worker exit',checkpoint})+'\n');
          process.exit(77);
        });
        break;
      case 'move':
        result=await escrow.move(args,args.interruptAfterFence ? () => {
          throw new CheckoutError(503,'ESCROW_TEST_INTERRUPTED_FENCE');
        } : undefined);
        break;
      case 'probe-fence':
        await escrow.probeFence(args);
        result={ verified:true };
        break;
      case 'retire':
        result=await escrow.retire(args.shard);
        break;
      case 'fence-backup-cut':
        result=await escrow.fenceBackupCut(args.shard);
        break;
      case 'activate-restored-cut':
        result=await escrow.activateRestoredCut(args);
        break;
      default:
        throw new CheckoutError(400,'UNKNOWN_ESCROW_FIXTURE_OPERATION');
    }
    console.log(JSON.stringify({result}));
  } finally {
    await escrow.close();
    await closePools();
  }
}

main().catch(error=>{
  // The host harness stores fault outcomes separately from the synthetic inputs.
  console.error(JSON.stringify({ status:error.status ?? 500, code:error instanceof CheckoutError ? error.message : error.code || error.name }));
  process.exitCode=1;
});
