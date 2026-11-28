'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {CONFIG}=require('../src/codex-match-core');

test('Luna competition finishes at two wins, keeps all frames and starts no second match',async()=>{
  const source=fs.readFileSync(require.resolve('../src/codex-controller'),'utf8');
  const session={matchIndex:0,wins:[0,0],frames:[],results:[],snapshot:{rules:{scores:[60,30]}},frameShots:40,frameStartTokens:0,metrics:{tokens:100}};
  const events=[];let framesStarted=0;
  const finish=vm.runInNewContext('('+source.slice(source.indexOf('async function finishFrame('),source.indexOf('async function shot(')).trim()+')',{
    C:CONFIG,session,copy:structuredClone,newFrame:()=>{framesStarted++;},emit:async(kind,data)=>events.push({kind,data})});
  await finish(0,'frame-end');assert.equal(session.finished,undefined);
  await finish(1,'frame-end');assert.equal(session.finished,undefined);
  await finish(0,'frame-end');assert.equal(session.finished,true);
  assert.deepEqual(session.wins,[2,1]);assert.equal(session.results.length,1);assert.equal(session.results[0].frames.length,3);
  assert.equal(framesStarted,2);assert.equal(session.matchIndex,0);assert.equal(events.filter(e=>e.kind==='series.complete').length,1);
});
