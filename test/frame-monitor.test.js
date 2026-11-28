'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const Monitor=require('../src/frame-monitor');

function fixture({observe=false,brokenObserver=false}={}) {
  let time=0,phase='idle',observer;
  const loadContext={workerBusy:false,mainWorkMs:0};
  const reports=[],loads=[],listeners=new Map();
  const document={hidden:false,addEventListener:(name,fn)=>listeners.set(name,fn),removeEventListener:name=>listeners.delete(name)};
  class Observer {
    static supportedEntryTypes=['long-animation-frame'];
    constructor(callback){this.callback=callback;this.pending=[];this.disconnected=false;observer=this;}
    observe(){if(brokenObserver)throw new Error('unsupported');}
    takeRecords(){const entries=this.pending;this.pending=[];return entries;}
    disconnect(){this.disconnected=true;}
  }
  const window={document,performance:{now:()=>time,timeOrigin:100000},...(observe?{PerformanceObserver:Observer}:{})};
  const monitor=Monitor.create({window,getPhase:()=>phase,getLoadContext:()=>loadContext,onReport:report=>reports.push(report),onLoad:load=>loads.push(load)});
  return {monitor,reports,loads,listeners,document,get observer(){return observer;},
    load:(workerBusy,mainWorkMs=0)=>Object.assign(loadContext,{workerBusy,mainWorkMs}),
    tick:value=>{time=value;monitor.tick(time);},advance:value=>{time=value;},
    phase:(value,at=time)=>{time=at;phase=value;monitor.setPhase(value);},
    hidden:(value,at=time)=>{time=at;document.hidden=value;listeners.get('visibilitychange')?.();}};
}

test('frame samples and phase keys are bounded; drain reports exactly once',()=>{
  const f=fixture();f.phase('ai');f.tick(0);
  for(let i=1;i<=40;i++)f.tick(i*60);
  assert.equal(f.reports.length,0);
  const report=f.monitor.drain('stroke');
  assert.equal(report.frames,40);assert.equal(report.slowFrames,40);assert.equal(report.maxGapMs,60);
  assert.ok(report.samples.length<=32);assert.equal(report.dropped,40-report.samples.length);assert.equal(report.samples[0].at,0);
  assert.ok(report.samples.some(row=>row.at>=2000));assert.equal(report.gapHistogram.from50To100,40);
  assert.deepEqual(report.phaseCounts,{idle:0,ai:40,turn:0,realshot:0,'stroke-end':0});
  assert.deepEqual(JSON.parse(JSON.stringify(report)),report);
  assert.equal(report.longAnimationFrames.supported,false);
  assert.equal(f.monitor.drain('exit'),null);assert.equal(f.reports.length,1);
  f.phase('unrecognized-dynamic-id');f.tick(2500);f.tick(2516);
  assert.equal(f.monitor.drain().frames,2);assert.equal(report.frames,40);
  f.monitor.dispose();
});

test('draining keeps the boundary gap and late LoAF; stroke end reports on the next existing tick',()=>{
  const f=fixture({observe:true});f.phase('realshot');f.tick(0);f.tick(16);
  f.advance(20);const done=f.monitor.beginStrokeEnd({turnId:'7',strokeId:'s7'});
  f.advance(30);f.monitor.drain('frame-finished');
  f.advance(90);f.phase('idle');done();
  // This entry started before the earlier drain but was delivered afterward.
  f.observer.pending=[{startTime:18,duration:80,blockingDuration:40,scripts:[]}];
  assert.equal(f.reports.length,1);f.tick(100);
  const report=f.reports[1];assert.equal(report.reason,'stroke');
  assert.equal(report.samples[0].at,16);assert.equal(report.samples[0].gapMs,84);
  assert.equal(report.longAnimationFrames.count,1);assert.equal(report.timeOrigin,100000);
  assert.deepEqual(report.strokeEnds,[{at:20,durationMs:70,turnId:'7',strokeId:'s7'}]);
  assert.ok(report.samples[0].recentPhases.some(p=>p.phase==='stroke-end'));
  f.tick(116);assert.equal(f.reports.length,2);f.monitor.dispose();
});

test('hidden tabs and long suspension reset the baseline without false slow frames',()=>{
  const f=fixture();f.tick(0);f.tick(16);
  f.hidden(true,20);f.tick(10000);f.hidden(false,10000);f.tick(10000);f.tick(10016);
  f.tick(20000);f.tick(20016);
  const report=f.monitor.drain();
  assert.equal(report.frames,3);assert.equal(report.slowFrames,0);assert.equal(report.pauses,2);
  assert.equal(report.maxPauseMs,9984);assert.equal(report.maxGapMs,16);
  f.monitor.dispose();assert.equal(f.listeners.size,0);
  f.tick(20080);assert.equal(f.monitor.drain(),null);
});

test('a slow interval keeps the starting phase and transitions before idle recovery',()=>{
  const f=fixture();f.phase('ai');f.tick(0);f.phase('turn',10);f.phase('realshot',70);f.phase('idle',95);f.tick(100);
  const report=f.monitor.drain();
  assert.equal(report.samples[0].phase,'ai');assert.equal(report.samples[0].phaseAtResume,'idle');
  assert.deepEqual(report.samples[0].recentPhases.map(row=>row.phase),['ai','turn','realshot','idle']);
  f.monitor.dispose();
});

test('optional LoAF attribution is bounded, drained once, and limited to the document',()=>{
  const f=fixture({observe:true});f.phase('turn');
  const scripts=Array.from({length:6},()=>({duration:52,sourceURL:'https://example.test/game.js?token=omitted',sourceFunctionName:'update'}));
  f.observer.pending=Array.from({length:12},(_,i)=>({startTime:i*60,duration:60,blockingDuration:10,scripts}));
  const report=f.monitor.drain('exit');
  const loaf=report.longAnimationFrames;
  assert.equal(loaf.supported,true);assert.equal(loaf.scope,'document-main-thread-only');
  assert.equal(loaf.count,12);assert.ok(loaf.samples.length<=8);assert.equal(loaf.dropped,12-loaf.samples.length);
  assert.equal(loaf.samples[0].scripts.length,6);assert.equal(loaf.samples[0].scripts[0].sourceURL,'https://example.test/game.js');
  assert.deepEqual(JSON.parse(JSON.stringify(report)),report);assert.equal(f.monitor.drain(),null);
  f.hidden(true,800);f.observer.callback({getEntries:()=>[{startTime:810,duration:60}]});
  f.hidden(false,1000);f.observer.callback({getEntries:()=>[{startTime:810,duration:60}]});
  assert.equal(f.monitor.drain().longAnimationFrames.count,0);
  f.monitor.dispose();assert.equal(f.observer.disconnected,true);
  const fallback=fixture({observe:true,brokenObserver:true});fallback.tick(0);fallback.tick(60);
  assert.equal(fallback.monitor.drain().longAnimationFrames.supported,false);fallback.monitor.dispose();
});

test('bounded sampling retains early peaks and whole-window counts and time coverage',()=>{
  const f=fixture({observe:true});let time=0;f.tick(time);
  for(let i=0;i<200;i++){time+=i===0?490:60;f.tick(time);}
  f.observer.pending=Array.from({length:200},(_,i)=>({startTime:i*60,duration:i===0?490:60,renderStart:i*60+10,styleAndLayoutStart:i*60+20,scripts:[{duration:5}]}));
  const report=f.monitor.drain();
  assert.equal(report.slowFrames,200);assert.ok(report.samples.length<=32);
  assert.equal(report.samples[0].gapMs,490);assert.ok(report.samples.some(row=>row.at>9000));
  assert.equal(Object.values(report.gapHistogram).reduce((a,b)=>a+b,0),200);
  const loaf=report.longAnimationFrames;assert.equal(loaf.count,200);assert.ok(loaf.samples.length<=8);
  assert.equal(loaf.samples[0].durationMs,490);assert.ok(loaf.samples.some(row=>row.at>7000));
  assert.equal(loaf.samples[0].renderingMs,480);assert.equal(loaf.samples[0].styleAndLayoutMs,470);assert.equal(loaf.samples[0].scriptDurationMs,5);
  assert.equal(Object.values(loaf.histogram).reduce((a,b)=>a+b,0),200);f.monitor.dispose();
});

test('update timing separates measured work from unobserved intervals and survives drains',()=>{
  const f=fixture();f.tick(0);f.monitor.recordWork(0,3,13,18);
  const first=f.monitor.drain();assert.equal(first.updateWork.count,1);
  f.tick(80);f.monitor.recordWork(80,82,102,107);
  f.tick(160);f.monitor.recordWork(160,150,170,180); // Invalid clock ordering is ignored.
  const report=f.monitor.drain();
  assert.deepEqual(report.samples[0].previousWork,{gameUpdateMs:10,scriptMs:8,totalMs:18});
  assert.equal(report.samples[0].betweenUpdatesMs,62);
  assert.deepEqual(report.samples[1].previousWork,{gameUpdateMs:20,scriptMs:7,totalMs:27});
  assert.equal(report.samples[1].betweenUpdatesMs,53);assert.equal(report.updateWork.count,1);
  assert.equal(report.updateWork.maxGameUpdateMs,20);assert.equal(report.updateWork.maxScriptMs,7);f.monitor.dispose();
});

test('idle render gaps stay at base pacing and do not carry into a new worker job',()=>{
  const f=fixture();let time=0;f.tick(time);
  for(let i=0;i<40;i++){time+=100;f.tick(time);}
  assert.deepEqual(f.loads.map(row=>row.level),[0,0,0,0]);
  assert.ok(f.loads.every(row=>row.workerBusyFrames===0&&row.pressureFrames===0));
  f.load(true,2);time+=180;f.tick(time);
  for(let i=0;i<63;i++){time+=16;f.tick(time);}
  assert.equal(f.loads.at(-1).level,0);assert.equal(f.loads.at(-1).pressureFrames,0);
  assert.equal(f.loads.at(-1).workerBusyFrames,63);
  const report=f.monitor.drain();assert.equal(report.load.slowWindows,0);assert.equal(report.load.pressureFrames,0);
  f.monitor.dispose();
});

test('busy pressure raises pacing, stable work recovers, and stopping clears extra rest immediately',()=>{
  const f=fixture();let time=0;f.load(true);f.tick(time);
  for(let i=0;i<40;i++){time+=100;f.tick(time);}
  assert.equal(f.loads.length,4);assert.deepEqual(f.loads.map(row=>row.level),[1,2,3,4]);
  assert.equal(f.loads.at(-1).restMs,8);assert.equal(f.reports.length,0);
  assert.equal(f.loads.at(-1).workerBusyFrames,10);assert.equal(f.loads.at(-1).pressureFrames,10);
  for(let i=0;i<63*3;i++){time+=16;f.tick(time);}
  assert.equal(f.loads.at(-1).level,3);
  const report=f.monitor.drain();assert.equal(report.load.slowWindows,4);assert.equal(report.load.peakLevel,4);
  assert.equal(report.load.level,3);assert.equal(report.load.windows,7);
  f.load(false);time+=100;f.tick(time);
  assert.equal(f.loads.at(-1).level,0);assert.equal(f.loads.at(-1).reason,'worker-idle');
  f.load(true,35);time+=180;f.tick(time);
  for(let i=0;i<25;i++){time+=40;f.tick(time);}
  assert.equal(f.loads.at(-1).level,1);assert.equal(f.loads.at(-1).slowFrames,0);
  assert.equal(f.loads.at(-1).mainWorkFrames,25);assert.equal(f.loads.at(-1).pressureFrames,25);
  const loadCount=f.loads.length;
  f.hidden(true,time);f.hidden(false,time+10000);f.tick(time+10000);f.tick(time+10016);
  assert.equal(f.loads.length,loadCount+1);assert.equal(f.loads.at(-1).level,0);f.monitor.dispose();
});
