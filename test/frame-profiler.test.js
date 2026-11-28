'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const Profiler=require('../src/frame-profiler');

function fixture(options={}) {
  let time=0;
  const reports=[],p=Profiler.create({now:()=>time,getContext:()=>({phase:'realshot',workerQueue:2}),onReport:r=>reports.push(r),...options});
  return {p,reports,at:value=>{time=value;},frame:(start,duration=2)=>{time=start;p.beginFrame();time=start+duration;p.endFrame();}};
}
const stage=(rows,name)=>rows.find(row=>row.name===name);

test('nested self time excludes children; frame and inter-frame work keep raw times',()=>{
  const f=fixture({stageNames:['outer','inner','worker']});
  f.at(1);const worker=f.p.enter('worker');f.at(7);f.p.leave(worker);
  f.at(10);f.p.beginFrame();const outer=f.p.enter('outer');
  f.at(15);const inner=f.p.enter('inner');f.at(25);f.p.leave(inner);
  f.at(50);f.p.leave(outer);f.p.endFrame();
  const report=f.p.drain('exit'),frame=report.frames[0];
  assert.equal(frame.durationMs,40);assert.equal(frame.at,10);assert.equal(frame.context.workerQueue,2);
  assert.deepEqual(stage(frame.stages,'outer'),{name:'outer',calls:1,inclusiveMs:40,selfMs:30,maxMs:40});
  assert.deepEqual(stage(frame.stages,'inner'),{name:'inner',calls:1,inclusiveMs:10,selfMs:10,maxMs:10});
  assert.equal(stage(frame.interFrame.stages,'worker').inclusiveMs,6);
  assert.equal(frame.interFrame.at,1);assert.equal(frame.interFrame.durationMs,9);
  assert.equal(report.incompletePostWindow,true);assert.equal(f.reports.length,0);f.p.dispose();
});

test('incident contains contiguous pre/post frames and continuous slow work chunks without losses',()=>{
  const f=fixture({preMs:100,postMs:100,chunkMs:200,chunkFrames:20,ringSize:12});
  for(let at=0;at<=160;at+=16)f.frame(at);
  f.frame(240); // Gap trigger includes the recent pre-window.
  for(let at=256;at<=368;at+=16)f.frame(at);
  assert.equal(f.reports.length,1);
  const first=f.reports[0];assert.equal(first.reason,'post-window');
  assert.deepEqual(first.frames.map(row=>row.at),[144,160,240,256,272,288,304,320,336,352]);
  assert.equal(first.frames.find(row=>row.at===240).gapMs,80);assert.equal(first.continuation,false);
  for(let at=420;at<=1020;at+=60)f.frame(at,35);
  const tail=f.p.drain('exit'),parts=[...f.reports.slice(1),tail];
  assert.ok(parts.length>=3);assert.ok(parts.slice(0,-1).every(report=>report.continuation));
  const sequences=parts.flatMap(report=>report.frames.map(row=>row.sequence));
  assert.equal(new Set(sequences).size,sequences.length);
  for(let i=1;i<sequences.length;i++)assert.equal(sequences[i],sequences[i-1]+1);
  assert.ok(parts.every(report=>report.frames.length<=20&&report.dropped.frames===0));
  assert.equal(tail.incompletePostWindow,true);f.p.dispose();
});

test('capacity splits retain every frame and disclose a truncated pre-window',()=>{
  const f=fixture({ringSize:3,chunkFrames:4,preMs:1500,postMs:1000});
  for(let at=0;at<100;at+=10)f.frame(at);
  f.frame(200,40);f.frame(250,40);f.frame(300,40);f.frame(350,40);f.frame(400,40);
  const parts=[...f.reports,f.p.drain()];
  assert.equal(parts[0].reason,'chunk-capacity');assert.equal(parts[0].dropped.preWindowTruncated,true);
  assert.ok(parts[0].dropped.preWindowMissingMs>0);
  const all=parts.flatMap(report=>report.frames.map(row=>row.at));
  assert.deepEqual(all,[80,90,200,250,300,350,400]);f.p.dispose();
});

test('drain preserves open scopes, captures inter-frame tail, and reset/dispose are safe',()=>{
  const f=fixture({stageNames:['outer','inner']});
  f.at(0);f.p.beginFrame();const outer=f.p.enter('outer');f.at(10);
  const first=f.p.drain('stroke');assert.equal(first.tail.scope,'in-frame');assert.equal(first.tail.stages[0].inclusiveMs,10);
  const inner=f.p.enter('inner');f.at(20);f.p.leave(inner);f.at(40);f.p.leave(outer);f.p.endFrame();
  const report=f.p.drain();assert.equal(stage(report.frames[0].stages,'outer').selfMs,30);
  assert.equal(stage(report.frames[0].stages,'outer').maxMs,40);
  f.at(45);const inter=f.p.enter('inner');f.at(55);f.p.leave(inter);
  const tail=f.p.reset();assert.equal(tail.tail.scope,'inter-frame');assert.equal(stage(tail.tail.stages,'inner').inclusiveMs,10);
  f.frame(10000);assert.equal(f.p.drain().summary.slowFrames,0);
  f.at(10010);const old=f.p.enter('outer');f.at(10020);
  const last=f.p.dispose();assert.equal(last.tail.stages[0].inclusiveMs,10);
  f.p.leave(old);assert.equal(f.p.beginFrame(),false);assert.equal(f.p.endFrame(),false);
  assert.equal(f.p.enter('outer'),0);assert.equal(f.p.drain(),null);assert.equal(f.p.dispose(),null);
});

test('wrapped exceptions restore the stack and preserve this, return values and all-function summaries',()=>{
  const f=fixture({summaryMs:1000});
  const boom=f.p.wrap('throwing',function(){f.at(5);throw new Error('expected');});
  const object={value:7,run:f.p.wrap('success',function(increment){f.at(8);return this.value+increment;})};
  assert.throws(boom,/expected/);assert.equal(object.run(2),9);
  f.frame(20);f.frame(1020);
  // The long gap opens an incident; a manual drain still exposes all summary entries.
  const report=f.p.drain();assert.equal(stage(report.summary.stages,'throwing').selfMs,5);
  assert.equal(stage(report.summary.stages,'success').selfMs,3);assert.equal(stage(report.summary.stages,'success').calls,1);
  f.p.dispose();
});

test('diagnostic work stays visible without generating recursive slow incidents',()=>{
  const f=fixture({stageNames:['serialize'],summaryMs:1000});
  f.frame(0);f.at(3);const token=f.p.enter('serialize',{diagnostic:true});f.at(103);f.p.leave(token);f.frame(110);
  const report=f.p.drain();assert.equal(report.kind,'summary');assert.equal(report.summary.slowFrames,0);
  assert.equal(stage(report.summary.stages,'serialize').inclusiveMs,100);
  // Summary-only emission occurs on endFrame and includes ordinary functions.
  for(let at=126;at<1150;at+=16)f.frame(at);
  assert.ok(f.reports.some(row=>row.kind==='summary'));f.p.dispose();
});

test('transferable incidents preserve every field and never detach the live recording buffers',()=>{
  const plain=fixture({stageNames:['draw'],ringSize:3,chunkFrames:4}),packed=fixture({packed:true,stageNames:['draw'],ringSize:3,chunkFrames:4});
  for(const f of [plain,packed]){
    for(const start of [0,16,32,100,160,220]){
      f.at(start);f.p.beginFrame();const scope=f.p.enter('draw');f.at(start+35);f.p.leave(scope);f.p.endFrame();
    }
  }
  const first=packed.reports[0],wire=structuredClone(first,{transfer:Profiler.transferables(first)});
  assert.equal(first.packedFrames.values.byteLength,0);
  assert.deepEqual(Profiler.unpackReport(wire),plain.reports[0]);
  for(const f of [plain,packed])f.frame(280,40);
  assert.deepEqual(Profiler.unpackReport(packed.p.drain('exit')),plain.p.drain('exit'));
  plain.p.dispose();packed.p.dispose();
});
