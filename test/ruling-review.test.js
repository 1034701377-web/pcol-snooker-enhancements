const test=require('node:test'),assert=require('node:assert/strict');
const Review=require('../src/ruling-review'),Core=require('../src/rules-core');
test('review corrects only repeatable verdicts on matching physics, preserving uncertainty and genuine fouls',async()=>{
  const balls=[{i:0,n:0,active:true,x:0,y:.90625,z:0,r:.02625},{i:20,n:6,active:false,x:1.73,y:.62955,z:.795,r:.02625}];
  const legal=Core.adjudicate({ballOn:252,nominatedColour:6,balls,firstHits:[20],potted:[20]});
  const original=Core.adjudicate({ballOn:252,nominatedColour:6,balls,firstHits:[20],potted:[20],jumpFoul:true});
  const evidence={snapshot:{fixed:true},stroke:[1,2,3,4,5,6,7,8],original,balls,potted:[20],outOfBounds:[]};
  let calls=0;
  const replay=input=>{calls++;assert.deepEqual(input.stroke,evidence.stroke);return {status:'complete',balls,potted:[20],outOfBounds:[],jump:{foul:false,indeterminate:false},adjudication:legal};};
  assert.equal((await Review.review(evidence,replay)).status,'corrected');assert.equal(calls,2);
  assert.equal((await Review.review({...evidence,original:legal},replay)).status,'upheld');
  assert.equal((await Review.review(evidence,()=>({...replay({stroke:evidence.stroke}),balls:balls.map(b=>({...b,x:b.x+.1}))}))).status,'inconclusive');
  assert.equal((await Review.review(evidence,()=>({...replay({stroke:evidence.stroke}),jump:{indeterminate:true}}))).status,'inconclusive');
  assert.equal((await Review.review(evidence,()=>({...replay({stroke:evidence.stroke}),adjudication:original}))).status,'upheld');
});
