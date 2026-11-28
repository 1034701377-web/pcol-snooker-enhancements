const test=require('node:test'),assert=require('node:assert/strict');
const Planner=require('../src/continuation-planner');
const seed=(id,n,kind='attack')=>({targetIndex:id,nominatedColour:n,kind,priority:.8,shot:{power:.3}});
const result=(id,on=2,extra={})=>({status:'complete',nextBalls:[],nextSnapshot:{rules:{ballOn:on,playerIndex:0}},nextContext:{playerIndex:0},potted:[id],adjudication:{foulCode:0,score:1,nextBallOn:on,continueBreak:true},...extra});
const policy={layout:()=>({hasDirectHit:true}),evaluate:(s,c,r)=>({score:1,netPoints:1,immediateCost:0,futureValue:0,terminalValue:0,features:{nextPlayerIndex:r.nextContext?.playerIndex}})};
const state={rules:{ballOn:2,playerIndex:0},touching:{deemedHit:true}};
test('leaf replacement preserves immediate recovery costs at root and recursive branches',async()=>{
  const policy={layout:()=>({hasDirectHit:true}),evaluate:(_s,c)=>c.targetIndex===0?
    {score:-7,netPoints:1,immediateCost:-10,futureValue:2,terminalValue:0}:
    {score:-2,netPoints:1,immediateCost:-5,futureValue:2,terminalValue:0}};
  const p=Planner.create({policy,geometry:{generate:()=>[seed(1)]}});
  const out=await p.evaluate({state,candidate:seed(0),result:result(0),maxTrials:6,simulateFrom:async()=>result(1)});
  assert.equal(out.summary.trials,2);
  assert.equal(out.futureValue,-6); // First branch's -5 cost survives replacement by child -2.
  assert.equal(-7+out.scoreDelta,-15); // Root's -10 cost also survives replacing its +2 leaf.
});

test('prepared shallow evaluation avoids another root evaluation without changing its value',async()=>{
  let calls=0;const p=Planner.create({geometry:{generate:()=>[]},policy:{...policy,evaluate(...args){calls++;return policy.evaluate(...args);}}});
  const root=result(0),candidate=seed(0),preparedEvaluation=policy.evaluate(state,candidate,root);
  const reused=await p.evaluate({state,candidate,result:root,maxTrials:0,preparedEvaluation});
  assert.equal(calls,0);
  assert.deepEqual(reused,await p.evaluate({state,candidate,result:root,maxTrials:0}));
  assert.equal(calls,1);
});

test('a continuation session reuses revisited seed lists and sibling preparation at unchanged breadth',async()=>{
  let generated=0,developed=0,prepared=0;
  const touched=new Map(),root=result(0,252),results=new WeakMap();
  const g={generate:s=>{generated++;return [seed(s.rules.ballOn===252?2:1)];}};
  const development={generate:s=>{developed++;return [{...seed(s.rules.ballOn===252?4:5),development:{clusterIds:[8]}}];}};
  const sharedPolicy={...policy,createEvaluator:s=>{prepared++;return (c,r)=>policy.evaluate(s,c,r);}};
  const core={touchingStatus:({balls})=>{touched.set(balls,(touched.get(balls)||0)+1);return {};}};
  const planner=Planner.create({geometry:g,policy:sharedPolicy,development,core}),session=planner.createSession();
  const simulateFrom=async(parent,c)=>{
    let children=results.get(parent);if(!children){children=new Map();results.set(parent,children);}
    if(!children.has(c.targetIndex))children.set(c.targetIndex,result(c.targetIndex,parent.nextSnapshot.rules.ballOn===252?2:252));
    return children.get(c.targetIndex);
  };
  const args={state,candidate:seed(0),result:root,preparedEvaluation:policy.evaluate(state,seed(0),root),simulateFrom,breadth:2};
  const shallow=await session.evaluate({...args,maxTrials:2,depth:1});
  const deep=await session.evaluate({...args,maxTrials:6,depth:2});
  assert.equal(generated,3);assert.equal(developed,3);assert.equal(prepared,3);
  assert.equal(shallow.summary.trials,2);assert.equal(deep.summary.trials,6);
  assert.equal(deep.summary.coverage,'covered');
  assert.equal(touched.get(root.nextBalls),1);
  assert.ok([...touched.values()].every(n=>n===1),'each immutable result is settled once per parent');
  const independent=await planner.evaluate({...args,maxTrials:6,depth:2});
  assert.deepEqual(deep,independent);
  assert.deepEqual(shallow.summary.sampledPath.map(e=>e.targetIndex),[2]);
  assert.deepEqual(deep.summary.sampledPath.map(e=>e.targetIndex),[2,1]);
});
test('red-colour-red requires both completed intended pots and carries nominations',async()=>{
  const p=Planner.create({policy,geometry:{generate:s=>[s.rules.ballOn===252?seed(2,2):seed(1)]}});
  const out=await p.evaluate({state,candidate:seed(1),result:result(1,252),simulateFrom:async(parent,s)=>result(s.targetIndex,s.nominatedColour?2:252)});
  assert.equal(out.summary.chainVerified,true);assert.deepEqual(out.summary.verifiedPath.map(s=>s.targetIndex),[2,1]);assert.equal(out.summary.verifiedPath[0].nominatedColour,2);
});
test('foul miss and timeout cannot become a verified chain',async()=>{
  for(const failed of [result(1,252,{adjudication:{foulCode:4,continueBreak:true}}),result(9),{status:'incomplete'},null]) {
    let calls=0;const p=Planner.create({policy,geometry:{generate:s=>[s.rules.ballOn===252?seed(2,2):seed(1)]}});
    const out=await p.evaluate({state,candidate:seed(1),result:result(1,252),simulateFrom:async()=>++calls===1?result(2):failed});
    assert.equal(out.summary.chainVerified,false);assert.equal(out.summary.verifiedPath.length,1);
  }
});
test('opponent best legal reply decreases own score using opponent context',async()=>{
  let actor;const p=Planner.create({policy,geometry:{generate:()=>[seed(1),seed(3)]},policy:{...policy,evaluate:(s,c)=>{actor=s.rules.playerIndex;return {score:-c.targetIndex*10,netPoints:-c.targetIndex*10,futureValue:0,terminalValue:c.targetIndex?1:0};}}});
  const root=result(0,2,{nextContext:{playerIndex:1},adjudication:{nextBallOn:2,continueBreak:false}});
  const out=await p.evaluate({state,candidate:seed(0,undefined,'safety'),result:root,simulateFrom:async(_,s)=>result(s.targetIndex)});
  assert.equal(actor,1);assert.equal(out.scoreDelta,-30);assert.equal(out.summary.opponentBestReply.targetIndex,3);
});
test('settled context clears stale touching and declaration contexts skip trials',async()=>{
  let inspected,calls=0;const core={touchingStatus:()=>({deemedHit:false}),remainingPoints:()=>17};
  const p=Planner.create({policy,core,geometry:{generate:s=>{inspected=s;return [seed(1)];}}});
  await p.evaluate({state,candidate:seed(1),result:result(1),simulateFrom:async()=>{calls++;return result(1);}});
  assert.equal(inspected.touching.deemedHit,false);assert.equal(inspected.remainingPoints,17);
  await p.evaluate({state,candidate:seed(1),result:result(1,2,{nextContext:{inHand:true}}),simulateFrom:async()=>{calls++;}});
  assert.equal(calls,2);
});
test('small cap selects a completely covered shallow continuation',async()=>{
  const p=Planner.create({policy,geometry:{generate:()=>[seed(1),seed(2),seed(3)]}});
  const out=await p.evaluate({state,candidate:seed(1),result:result(1,252),maxTrials:1,simulateFrom:async()=>result(1)});
  assert.equal(out.summary.trials,1);assert.equal(out.summary.coverage,'covered');assert.equal(out.summary.depth,1);assert.equal(out.summary.chainVerified,false);
});

test('bounded followup samples own execution, keeps failed outcomes and leaves unknown opponents uncalibrated',async()=>{
  const Skill=require('../src/shot-skill'),Policy=require('../src/tactical-policy');
  const shot={direction:{x:1,z:0},power:.3,vertical:0};
  const root=result(0),attempts=[];
  const p=Planner.create({skill:Skill,geometry:{generate:()=>[{...seed(1),shot}]},policy:{...policy,aggregate:Policy.aggregate,
    evaluate:(_s,_c,r)=>({score:r.adjudication.score,netPoints:r.adjudication.score,futureValue:0,terminalValue:0})}});
  const run=(r,maxTrials)=>p.evaluate({state:{...state,skill:'strong'},candidate:{},result:r,maxTrials,
    simulateFrom:async(_,c)=>{attempts.push(c.shot.power);return result(1,2,{adjudication:{score:c.shot.power<.3?0:1,foulCode:0}});}});
  const own=await run(root,3);
  assert.equal(attempts.length,3);assert.equal(own.summary.coverage,'covered');assert.ok(own.futureValue<1);
  assert.equal(own.summary.executionOutcomes.length,3);
  const opponent=await run({...root,nextContext:{playerIndex:1}},3);
  assert.equal(opponent.summary.executionOutcomes.length,1);assert.match(opponent.summary.execution,/unknown/);
});
test('development insurance requires the full chain ending outside the cluster',async()=>{
  for(const redId of [1,3]) {
    const p=Planner.create({policy,geometry:{generate:s=>[s.rules.ballOn===252?seed(2,2):seed(redId)]}});
    const out=await p.evaluate({state,candidate:{...seed(1),development:{clusterIds:[1]}},result:result(1,252),simulateFrom:async(_,s)=>result(s.targetIndex,s.nominatedColour?2:252)});
    assert.equal(out.summary.insuranceVerified,redId===3);
  }
});
test('score-selected inside red does not falsely claim outside insurance',async()=>{
  const p=Planner.create({policy,geometry:{generate:s=>s.rules.ballOn===252?[seed(2,2)]:[{...seed(1),priority:1},{...seed(3),priority:.1}]}});
  const out=await p.evaluate({state,candidate:{...seed(1),development:{clusterIds:[1]}},result:result(1,252),simulateFrom:async(_,s)=>result(s.targetIndex,s.nominatedColour?2:252)});
  assert.equal(out.summary.insuranceVerified,false);assert.equal(out.summary.verifiedPath.at(-1).targetIndex,1);
});
test('missing adjudication and terminal context never spawn continuation trials',async()=>{
  const p=Planner.create({policy,geometry:{generate:()=>{throw new Error('No terminal branch');}}});
  for(const root of [result(1,252,{adjudication:null}),result(1,252,{nextContext:{ballOn:0}}),result(1,252,{nextContext:{requiresDraw:true}})]) {
    const out=await p.evaluate({state,candidate:seed(1),result:root,simulateFrom:async()=>{throw new Error('No terminal trial');}});
    assert.equal(out.summary.trials,0);
  }
});
test('child development chain requires actual cluster contact opening and outside insurance',async()=>{
  for(const redId of [4,8]) {
    const colour={...seed(2,2),development:{clusterIds:[4],entryIndex:4}};
    const p=Planner.create({geometry:{generate:s=>s.rules.ballOn===252?[]:[seed(redId)]},development:{generate:s=>s.rules.ballOn===252?[colour]:[]},policy:{...policy,evaluate:(s,c,r)=>({...policy.evaluate(s,c,r),features:{freedRedIds:[4]}})}});
    const out=await p.evaluate({state,candidate:seed(1),result:result(1,252),simulateFrom:async(_,s)=>result(s.targetIndex,s.nominatedColour?2:252,{firstHits:[2],contacts:[{ballIndex:4}]})});
    assert.equal(out.summary.chainVerified,redId===8);
    if(redId===8){assert.equal(out.summary.verifiedPath[0].development,true);assert.equal(out.summary.verifiedPath.at(-1).targetIndex,8);}
  }
});


test('a colour after an inside-pack red is not verified outside-red insurance',async()=>{
 const p=Planner.create({policy,geometry:{generate:s=>[s.rules.ballOn===2?seed(4):seed(21,7)]}});
 const out=await p.evaluate({state,candidate:{...seed(21,7),development:{clusterIds:[4,5]}},result:result(21,2),maxTrials:6,
  simulateFrom:async(_,s)=>result(s.targetIndex,s.nominatedColour?2:252)});
 assert.equal(out.summary.chainVerified,true);assert.equal(out.summary.insuranceVerified,false);
});
