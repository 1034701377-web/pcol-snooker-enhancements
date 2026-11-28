const test=require('node:test'),assert=require('node:assert/strict');
const Planner=require('../src/continuation-planner');
const state={rules:{ballOn:2,playerIndex:0}};
const result={status:'complete',nextBalls:[],nextSnapshot:{rules:{ballOn:2,playerIndex:1}},adjudication:{score:0}};
const policy={layout:()=>({}),evaluate:()=>({score:4,netPoints:0,futureValue:4,terminalValue:0})};
const geometry={generate:()=>[{kind:'safety',targetIndex:1}]};
test('missing horizon is explicitly unknown and retains common shallow value',async()=>{
 const p=Planner.create({policy,geometry});const out=await p.evaluate({state,candidate:{},result,maxTrials:0});
 assert.equal(out.summary.coverage,'unknown');assert.equal(out.horizonScore,null);assert.equal(out.comparableScore,4);
});
test('interrupted simulations produce partial coverage without proving terminal loss',async()=>{
 const p=Planner.create({policy,geometry});const out=await p.evaluate({state,candidate:{},result,maxTrials:2,simulateFrom:async()=>({status:'incomplete'})});
 assert.equal(out.summary.coverage,'partial');assert.equal(out.summary.provenTerminalLoss,false);
});
test('sampled terminal reply loss is evidence, not a proven forced root loss',async()=>{
 const p=Planner.create({geometry,policy:{...policy,evaluate:(s,c)=>c.targetIndex!==1?policy.evaluate():{score:-100000,netPoints:0,futureValue:0,terminalValue:-100000}}});
 const out=await p.evaluate({state,candidate:{},result,maxTrials:2,simulateFrom:async()=>({...result,nextSnapshot:{rules:{ballOn:0}}})});
 assert.equal(out.summary.sampledTerminalLoss,true);assert.equal(out.summary.provenTerminalLoss,false);
});


test('allocated cap chooses uniform covered horizon before simulations',async()=>{
 const p=Planner.create({policy,geometry:{generate:()=>[{kind:'attack',targetIndex:1},{kind:'attack',targetIndex:2}]}});
 for(const [cap,depth,trials] of [[3,1,2],[6,2,6]]){
  const out=await p.evaluate({state,candidate:{},result,maxTrials:cap,simulateFrom:async()=>result});
  assert.equal(out.summary.depth,depth);assert.equal(out.summary.trials,trials);assert.equal(out.summary.coverage,'covered');
 }
});


test('known foul penalty does not settle the recipient choices or turn unknown into zero',async()=>{
 const p=Planner.create({policy,geometry});
 const foul={...result,adjudication:{score:-4,foulCode:2}};
 const root=await p.evaluate({state,candidate:{},result:foul,maxTrials:6,simulateFrom:()=>assert.fail('unresolved foul must not branch')});
 assert.equal(root.summary.coverage,'unknown');assert.equal(root.futureValue,4);assert.equal(root.summary.adjudicationPending,true);
 const child=await p.evaluate({state,candidate:{},result,maxTrials:2,simulateFrom:async()=>foul});
 assert.equal(child.summary.coverage,'partial');assert.equal(child.summary.adjudicationPending,true);
});

test('continuation compares meaningful independent routes and passes geometry to development',async()=>{
 const g={generate:()=>[{kind:'attack',targetIndex:1,cut:.2},{kind:'safety',targetIndex:2},{kind:'attack',targetIndex:3,cut:.9}]};let inspected=false;const seen=[];
 const p=Planner.create({policy,geometry:g,development:{generate:(_s,geometry)=>{assert.equal(geometry,g);inspected=true;return [];}}});
 await p.evaluate({state,candidate:{},result,maxTrials:2,simulateFrom:async(_,s)=>{seen.push(s.targetIndex);return result;}});
 assert.equal(inspected,true);assert.deepEqual(seen,[3,1]);
});
