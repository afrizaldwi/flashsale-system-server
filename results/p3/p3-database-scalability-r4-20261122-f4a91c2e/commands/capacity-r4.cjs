'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const repository = path.resolve(__dirname,'../../../..');
const decode = file => JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));

function scenarios(previous) {
  const common={visitors:1000000,hotSkuShare:0.25,shardSkew:1.2,staleSeconds:2,
    uncertainReceiptShare:0.01,statusLookups:2,replicaCopies:3};
  const base=previous.base.params;
  const high=previous.high.params;
  return [
    {...common,name:'million visitors in one hour',...base,arrivalPlateauFraction:0.20,activeMode:'event'},
    {...common,name:'million simultaneously active',...base,duration:1200,activeMode:'fixed'},
    {...common,name:'flash-sale opening burst',duration:1800,peakFraction:0.20,session:90,rps:0.35,read:0.40,
      conversion:0.12,lines:2,retry:0.08,hit:0.97,arrivalPlateauFraction:0.15,activeMode:'event',
      hotSkuShare:0.60,shardSkew:1.6,uncertainReceiptShare:0.03},
    {...common,name:'checkout-heavy stress',...high,arrivalPlateauFraction:0.15,activeMode:'event',
      hotSkuShare:0.75,shardSkew:1.8,uncertainReceiptShare:0.08,staleSeconds:1},
  ];
}

function arrivals(s) {
  const eventAverage=s.visitors/s.duration;
  if (s.activeMode==='fixed') {
    const sessionsStartedPerSecond=s.visitors/s.session;
    return {shape:'constant active plateau', peakActive:s.visitors, activeFraction:1,
      sessionsStartedPerSecond, sessionStarts:sessionsStartedPerSecond*s.duration};
  }
  const peakActive=s.visitors*s.peakFraction;
  const peakArrival=peakActive/s.session;
  const peakSpan=s.duration*s.arrivalPlateauFraction;
  const backgroundArrival=(s.visitors-peakSpan*peakArrival)/(s.duration-peakSpan);
  assert(backgroundArrival>=0,'Arrival wave exceeds population');
  return {shape:'peak plateau with uniform background',peakActive,activeFraction:s.peakFraction,peakSpan,
    peakArrival,entryRateAverage:eventAverage,backgroundArrival,sessionsStartedPerSecond:peakArrival,
    sessionStarts:s.visitors};
}

function capacityLanes(offered, unit, skew, utilization, retainedAfterFailure) {
  if (unit?.qualified!==true || !(unit.ordersPerSecond>0)) return null;
  const budgetPerLane=unit.ordersPerSecond*utilization*retainedAfterFailure/skew;
  return {testedRate:unit.ordersPerSecond,rateProvenance:unit.source,budgetPerLane,
    lowerBound:Math.ceil(offered/budgetPerLane)};
}

function derive(s, historical, observed) {
  const visible=arrivals(s);
  const browse=visible.peakActive*s.rps*s.read;
  const newCheckout=visible.peakActive*s.rps*(1-s.read);
  const attemptsPerSession=s.session*s.rps*(1-s.read);
  assert(s.conversion<=attemptsPerSession,'Conversion target exceeds possible attempts');
  const commitGivenAttempt=s.conversion/attemptsPerSession;
  const confirmed=newCheckout*commitGivenAttempt;
  const retries=newCheckout*s.retry;
  const status=newCheckout*s.uncertainReceiptShare*s.statusLookups;
  const apiRps=browse+newCheckout+retries+status+visible.sessionsStartedPerSecond;
  const peakDatabaseCandidates=newCheckout+retries;
  const logicalAttempts=visible.sessionStarts*attemptsPerSession;
  const logicalOrders=visible.sessionStarts*s.conversion;
  const payloadBytes=logicalAttempts*historical.commandBytes+logicalOrders*s.lines*historical.lineBytes;
  const walPerCommit=observed.wal?.bytesPerCommit ?? null;
  const primaryCommitWalPerSecond=walPerCommit==null?null:walPerCommit*confirmed;
  const retention=historical.retentionEvents;
  const replicationPeers=s.replicaCopies-1;
  const retainedAfterFailure=0.8;
  return {
    assumptions:s,arrival:visible,
    demandPerSecond:{browse,originCatalog:browse*(1-s.hit),newCheckout,wireCheckout:newCheckout+retries,
      confirmed,receiptStatus:status,sessionLogins:visible.sessionsStartedPerSecond,apiRps,peakDatabaseCandidates,
      candidateRegistryBindingsUpperBound:newCheckout,hotSkuCheckout:newCheckout*s.hotSkuShare,
      confirmationProbabilityPerAttempt:commitGivenAttempt},
    eventTotals:{logicalAttempts,logicalOrders,payloadBytes,replicatedPayloadBytes:payloadBytes*s.replicaCopies,
      sevenEventRetainedPayloadBytes:payloadBytes*s.replicaCopies*retention,
      backupPayloadBytesFloor:payloadBytes*retention,
      primaryCommitWalBytes:walPerCommit==null?null:logicalOrders*walPerCommit},
    networkPeak:{apiResponseBytesPerSecond:apiRps*historical.replyBytes,
      primaryCommitWalPerSecond,replicaWalBytesPerSecond:primaryCommitWalPerSecond==null?null:primaryCommitWalPerSecond*replicationPeers},
    budget:{targetUtilization:historical.util,retainedAfterFailure,shardSkew:s.shardSkew,
      referenceControlLanes:capacityLanes(peakDatabaseCandidates,observed.control,s.shardSkew,historical.util,retainedAfterFailure),
      candidateLanes:capacityLanes(peakDatabaseCandidates,observed.candidate,s.shardSkew,historical.util,retainedAfterFailure),
      registryLanes:capacityLanes(newCheckout,observed.registry,1,historical.util,retainedAfterFailure),
      assumedRateSensitivity:[50,100,150,250].map(rate=>({assumedOrdersPerSecond:rate,
        lanes:Math.ceil(peakDatabaseCandidates*s.shardSkew/(rate*historical.util*retainedAfterFailure))})),
    },
  };
}

function model(observed) {
  const previous=decode(path.join(repository,'results','scale-optimization','capacity.json'));
  return { observed, sourceAssumptions:'results/scale-optimization/capacity.json',
    cases:scenarios(previous).map(s=>derive(s,previous.base.common,observed)) };
}

if (require.main===module) {
  assert(process.argv[2],'Provide a documented file of observed qualifying rates and WAL measurements');
  console.log(JSON.stringify(model(decode(process.argv[2])),null,2));
}
module.exports={model};
