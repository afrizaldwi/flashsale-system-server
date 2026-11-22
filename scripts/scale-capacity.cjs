'use strict';
// All capacities and traffic inputs are planning assumptions, never benchmark results.
const fs=require('node:fs');
const defaults={
  low:{duration:7200,peakFraction:0.02,session:60,rps:0.2,read:0.95,conversion:0.01,lines:1,retry:0.02,hit:0.99},
  base:{duration:3600,peakFraction:0.1,session:120,rps:0.5,read:0.90,conversion:0.05,lines:2,retry:0.10,hit:0.97},
  high:{duration:1800,peakFraction:0.4,session:180,rps:1,read:0.10,conversion:0.15,lines:4,retry:0.25,hit:0.90}
};
const common={visitors:1000000,simultaneous:1000000,util:0.65,partitionRate:250,workerRate:25,queueRate:2000,
  pollSeconds:2,waitSeconds:5,commandBytes:2048,lineBytes:256,replyBytes:4096,replicas:3,retentionEvents:7};
function calculate(s,c) {
  const eventAttempts=c.visitors*s.session*s.rps*(1-s.read);
  const purchased=c.visitors*s.conversion;
  if (purchased>eventAttempts || c.visitors*s.session/s.duration>c.visitors*s.peakFraction)
    throw Error('Event average exceeds peak or conversions exceed attempts');
  return {arrivalsPerSec:c.visitors/s.duration,eventAttempts,purchased,
    retainedBytes:c.retentionEvents*c.replicas*(eventAttempts*c.commandBytes+purchased*s.lines*c.lineBytes),
    objectives:[c.visitors*s.peakFraction,c.simultaneous].map(active=>{
      const requests=active*s.rps,reads=requests*s.read,attempts=requests*(1-s.read),wire=attempts*(1+s.retry);
      const polls=attempts*c.waitSeconds/c.pollSeconds;
      return {active,requests,reads,originReads:reads*(1-s.hit),attempts,wire,polls,
        peakApiRps:reads+wire+polls,workerLanes:Math.ceil(attempts/(c.util*c.workerRate)),
        queuePartitions:Math.ceil(attempts/(c.util*c.queueRate)),writePartitions:Math.ceil(attempts/(c.util*c.partitionRate)),
        maxInQueue:Math.ceil(attempts*c.waitSeconds),networkBytesPerSec:(reads+wire+polls)*c.replyBytes};
    })};
}
const custom=process.argv[2]?JSON.parse(fs.readFileSync(process.argv[2],'utf8')):{};
const config={...common,...custom.common};
const output={};
for(const [name,profile] of Object.entries(defaults)){
  const params={...profile,...custom[name]};
  output[name]={params,common:config,...calculate(params,config)};
}
console.log(JSON.stringify(output,null,2));

