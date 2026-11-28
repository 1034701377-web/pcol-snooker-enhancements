'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const Trace=require('../src/shot-trace');

test('chunked traces preserve Float64 positions, activity and the original export shapes',()=>{
  const balls=[{index:0,number:0,radius:.02625,active:true,position:{x:Math.PI,y:.02625,z:1e-15}},
    {index:17,number:1,radius:.02625,active:true,position:{x:.2,y:.02625,z:0}}];
  const trace=Trace.create(balls,{chunkSize:2,cap:3,seconds:true}),expected=[];
  for(let t=0;t<3;t++) {
    balls[0].position.x=Math.PI+t*1e-12;balls[1].active=t!==2;
    const row=trace.sample(balls,t/1000);
    expected.push({t,seconds:t/1000,...balls[0].position,balls:balls.map(b=>({i:b.index,n:b.number,r:b.radius,...b.position,active:b.active}))});
    assert.deepEqual(row,{t,...balls[0].position});
  }
  assert.equal(trace.sample(balls,1),null);assert.equal(trace.length,3);
  balls[0].position.x=99;
  assert.deepEqual(trace.toArray(),expected);
  assert.deepEqual(trace.toCueArray(),expected.map(({t,x,z})=>({t,x,z})));
  const out={};assert.equal(trace.readBall(0,{i:17},out),out);assert.equal(out.x,.2);
  assert.deepEqual(trace.readBall(0,{i:'17',x:8,y:9,z:10,r:1}),{i:'17',x:8,y:9,z:10,r:1,active:false});
  trace.release();
});

test('bounded pool leases each chunk to one trace and explicit release preserves detached exports',()=>{
  const pool=Trace.createPool({maxBytes:80,maxChunks:1});
  const balls=[{index:0,number:0,radius:.1,active:true,position:{x:Math.PI,y:.1,z:0}}];
  const first=Trace.create(balls,{cap:4,chunkSize:2,pool});first.sample(balls,0);
  const exported=first.toArray(),second=Trace.create(balls,{cap:2,chunkSize:2,pool});
  balls[0].position.x=9;second.sample(balls,0);
  assert.equal(first.readCue(0).x,Math.PI);
  assert.equal(pool.stats().allocations,2);assert.equal(pool.stats().activeChunks,2);
  assert.equal(first.release(),true);assert.equal(first.release(),false);
  assert.throws(()=>first.toArray(),/released/);assert.equal(first.length,0);
  const third=Trace.create(balls,{cap:2,chunkSize:2,pool});third.sample(balls,0);
  assert.equal(pool.stats().reuses,1);assert.equal(second.readCue(0).x,9);
  assert.equal(exported[0].x,Math.PI);
  second.release();third.release();
  assert.equal(pool.stats().activeChunks,0);assert.equal(pool.stats().pooledChunks,1);assert.equal(pool.stats().pooledBytes,80);
});

test('airborne ranges preserve boundary segments across chunks and release ownership',()=>{
  const balls=[{index:0,number:0,radius:.1,active:true,position:{x:0,y:.1,z:0}}];
  const trace=Trace.create(balls,{cap:9,chunkSize:3});
  for(const y of [.1,.1,.2,.3,.1,.1,.1,.4,.1]){balls[0].position.y=y;trace.sample(balls);}
  assert.deepEqual(trace.airborneSpans(.1),[1,4,6,8]);
  assert.deepEqual(trace.airborneSpans(.4),[]);
  assert.deepEqual(trace.airborneSpans(NaN),[0,8]);
  assert.equal(trace.length,9);
  trace.release();assert.throws(()=>trace.airborneSpans(.1),/released/);
});
