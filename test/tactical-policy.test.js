const test=require('node:test');
const assert=require('node:assert/strict');
const policy=require('../src/tactical-policy');
const geometry=require('../src/search-geometry');
const ball=(i,n,x,z)=>({i,n,x,z,r:.03,active:true});
const state=()=>({balls:[ball(0,0,0,0),ball(1,1,0,.5)],rules:{ballOn:2,playerIndex:0},scores:[0,0],remainingPoints:35,pockets:[{x:0,z:1}],bounds:{minX:-1,maxX:1,minZ:-1,maxZ:1}});
test('score context gives compact objective without inventing remaining points',()=>{
  const s=state();s.scores=[0,40];assert.equal(policy.analyze(s).objective,'need-snookers');
  s.scores=[30,0];assert.equal(policy.analyze(s).objective,'contain');
  delete s.remainingPoints;assert.equal(policy.analyze(s).objective,'build');
  assert.equal(policy.analyze(s).style,'unified');
});

test('legacy styles have no scoring effect and a leading black miss recognises the actual frame end',()=>{
  const s=state(),values=[7,-3];
  assert.deepEqual(policy.aggregate({...s,style:'attacking'},values),policy.aggregate({...s,style:'defensive'},values));
  s.scores=[20,0];s.balls=[ball(0,0,0,0),ball(7,7,.3,.3)];s.rules.ballOn=128;s.remainingPoints=7;
  const out=policy.evaluate(s,{kind:'safety'},{nextBalls:s.balls,adjudication:{score:0,nextBallOn:128,continueBreak:false}},geometry);
  assert.equal(out.terminalValue,100000);assert.equal(out.futureValue,0);assert.equal(out.features.earlyFrameReason,'black-lead');
});
test('own continuation prefers reachable next target to long distance or rail restriction',()=>{
  const s=state(),candidate={kind:'attack',cut:1,travel:.9};
  const evaluate=(cue)=>policy.evaluate(s,candidate,{nextBalls:[cue,ball(2,2,0,.5)],adjudication:{score:1,nextBallOn:4,continueBreak:true}},geometry);
  const good=evaluate(ball(0,0,0,0)),poor=evaluate(ball(0,0,.96,-.9));
  assert.ok(good.score>poor.score);assert.ok(good.features.nextChance>poor.features.nextChance);
  assert.equal(good.features.opponentChance,0);
});
test('safety rewards denying incoming routes and exposed target edges',()=>{
  const s=state(),adjudication={score:0,nextBallOn:2,continueBreak:false};
  const exposed=policy.evaluate(s,{kind:'safety'},{adjudication,nextBalls:s.balls},geometry);
  const hidden=policy.evaluate(s,{kind:'safety'},{adjudication,nextBalls:[...s.balls,ball(2,2,0,.25)]},geometry);
  assert.ok(hidden.score>exposed.score);assert.ok(hidden.features.visibleTargetEdges<exposed.features.visibleTargetEdges);
});
test('red to colour phase change does not manufacture cluster development',()=>{
  const s=state();s.balls.push(ball(2,2,0,.75));
  const result={nextBalls:[ball(0,0,.2,0),ball(2,2,0,.75)],adjudication:{score:1,nextBallOn:252,continueBreak:true}};
  const evaluated=policy.evaluate(s,{kind:'attack',cut:1,travel:1},result,geometry);
  assert.equal(evaluated.features.development,0);
  assert.deepEqual(evaluated.features.freedRedIds,[]);
  assert.equal(evaluated.features.clusterAccessibility,0);
  assert.equal(evaluated.features.nextTargetIndex,2);
  assert.equal(evaluated.features.alternativeTargets,0);
});

test('effect classification uses actual pot rather than safety seed label',()=>{
  const s=state(),r={nextBalls:s.balls,adjudication:{score:1,nextBallOn:2,continueBreak:true}};
  assert.equal(policy.classify(s,{kind:'safety'},r,geometry),'attack');
});
test('search evaluator reuses only its immutable root and preserves per-result values',()=>{
  const s=state(),candidate={kind:'safety'};
  let rootShadows=0;
  const g={...geometry,shadowZones(st){if(st===s)rootShadows++;return geometry.shadowZones(st);}};
  const evaluate=policy.createEvaluator(s,g);
  for(const x of [-.9,.2]){
    const result={nextBalls:[ball(0,0,x,0),ball(1,1,0,.5)],adjudication:{score:0,nextBallOn:2,continueBreak:false}};
    assert.deepEqual(evaluate(candidate,result),policy.evaluate(s,candidate,result,geometry));
  }
  assert.equal(rootShadows,1);
  const result={nextBalls:s.balls,adjudication:{score:0,nextBallOn:2,continueBreak:false}};
  policy.evaluate(s,candidate,result,g);
  s.balls[1].z=.7;
  policy.evaluate(s,candidate,result,g);
  assert.equal(rootShadows,3);
});

test('a search session reuses parent-result geometry while retaining candidate-specific values',()=>{
  const s=state(),calls={clear:0,routes:0,shadows:0};
  const g={...geometry,clear(...args){calls.clear++;return geometry.clear(...args);},
    attackRoutes(...args){calls.routes++;return geometry.attackRoutes(...args);},
    shadowZones(...args){calls.shadows++;return geometry.shadowZones(...args);}};
  const session=policy.createSession(g);
  for(const score of [1,0]){
    const result={nextBalls:[ball(0,0,-.9,0),ball(1,1,0,.6)],
      adjudication:{score,nextBallOn:2,continueBreak:score>0}};
    const first={kind:'attack',cut:.8,travel:.7},second={kind:'attack',cut:.3,travel:1.2,opening:true};
    assert.deepEqual(session.evaluate(s,first,result),policy.evaluate(s,first,result,geometry));
    const before={...calls};
    assert.deepEqual(session.evaluate(s,second,result),policy.evaluate(s,second,result,geometry));
    assert.deepEqual(calls,before,'same parent/result must not rerun geometric facts for another candidate');
    const next={...s,balls:result.nextBalls,rules:{...s.rules,ballOn:2,playerIndex:score>0?0:1}};
    assert.deepEqual(session.layout(next),policy.layout(next,geometry));
    assert.deepEqual(calls,before,'the settled node reuses its equivalent evaluated layout');
  }
  assert.equal(calls.shadows,3,'one parent and two resulting positions');
  s.balls[1].z=.75;
  const fresh=policy.createSession(g),result={nextBalls:s.balls,adjudication:{score:0,nextBallOn:2}};
  assert.deepEqual(fresh.evaluate(s,{},result),policy.evaluate(s,{},result,geometry));
});

test('layout reuse keeps colour nominations and free-ball declarations separate',()=>{
  const s=state();s.balls.push(ball(2,2,.15,.4),ball(7,7,-.15,.4));
  let routes=0;const g={...geometry,attackRoutes(...args){routes++;return geometry.attackRoutes(...args);}};
  const session=policy.createSession(g);
  for(const rules of [{ballOn:252,playerIndex:0,nominatedColour:2},
    {ballOn:252,playerIndex:0,nominatedColour:7},
    {ballOn:252,playerIndex:0,nominatedColour:2,freeBallNominee:2}]){
    const next={...s,rules};
    assert.deepEqual(session.layout(next),policy.layout(next,geometry));
    assert.deepEqual(session.layout({...next,rules:{...rules}}),policy.layout(next,geometry));
  }
  assert.equal(routes,3);
});
test('pink pot leaving a hopeless black deficit is marked mathematically dead',()=>{
  const s=state();s.scores=[0,30];s.remainingPoints=13;s.balls=[ball(0,0,0,0),ball(6,6,.3,.3),ball(7,7,.5,.5)];s.rules.ballOn=64;
  const out=policy.evaluate(s,{kind:'attack'},{nextBalls:[s.balls[0],s.balls[2]],adjudication:{score:6,nextBallOn:128,continueBreak:true}},geometry);
  assert.equal(out.features.mathematicallyDead,true);
  assert.equal(out.features.blockerDelta,-1);
});
test('rail cue cannot conceal a comfortable displaced object-ball leak',()=>{
  const s=state(),g={targets:st=>st.balls.filter(b=>b.n===1),clear:()=>true,attackRoutes:(st,cue,on)=>on.map(b=>({targetIndex:b.i,cut:1,travel:.05}))};
  const out=policy.evaluate(s,{kind:'safety'},{nextBalls:[ball(0,0,-.99,0),ball(1,1,0,.98)],adjudication:{score:0,nextBallOn:2,continueBreak:false}},g);
  assert.ok(out.features.objectBallLeak>.8);
  assert.ok(out.immediateCost<0);
});

test('baulk reward has physical minX orientation at both table ends',()=>{
 const s=state(),r=x=>({nextBalls:[ball(0,0,x,0),ball(1,1,0,.5)],adjudication:{score:0,nextBallOn:2,continueBreak:false}});
 const baulk=policy.evaluate(s,{kind:'safety'},r(-.9),geometry),black=policy.evaluate(s,{kind:'safety'},r(.9),geometry);
 assert.ok(baulk.features.cueBaulk>.9);assert.ok(black.features.cueBaulk<.1);
});

test('a protected return beats an open pack leave, but loses to a genuine lock and to a legal red',()=>{
  const red=ball(1,1,1.12,0),black=ball(21,7,.83,.70);
  const s={...state(),balls:[ball(0,0,-1.56,.44),red,black],pockets:[],opponentSkill:'strong',rootPlayerIndex:0,
    bounds:{minX:-1.8,maxX:1.8,minZ:-.9,maxZ:.9}};
  const leave=(cue,objects=[red,black],pockets=[],seed={kind:'safety'})=>policy.evaluate({...s,pockets},seed,
    {nextBalls:[cue,...objects],adjudication:{score:0,nextBallOn:2,continueBreak:false}},geometry);
  const back=leave(ball(0,0,-1.2,.05)),near=leave(ball(0,0,1.045,0));
  const trapped=leave(ball(0,0,.46,0),[red,ball(21,7,.83,0)]);
  const pot=policy.evaluate(s,{kind:'attack'},{nextBalls:[ball(0,0,1,.3),black],potted:[1],
    adjudication:{score:1,nextBallOn:252,continueBreak:true}},geometry);
  assert.equal(back.features.protectedReturn,true);assert.ok(back.features.safeMiss);
  assert.ok(trapped.features.opponentSnookered);assert.equal(trapped.features.hasDirectHit,false);
  assert.ok(near.score<back.score&&back.score<trapped.score&&trapped.score<pot.score);
  assert.equal(back.score,leave(ball(0,0,-1.2,.05),undefined,[],{kind:'attack',baulkProbe:'pot'}).score);
  const pockets=[{x:1.8,z:0,r:.05}],long=leave(ball(0,0,-1.2,0),undefined,pockets);
  const hanger=ball(1,1,1.72,0);
  const exposed=policy.evaluate({...s,balls:[s.balls[0],hanger,black],pockets},{kind:'safety'},
    {nextBalls:[ball(0,0,-1.2,0),hanger,black],adjudication:{score:0,nextBallOn:2,continueBreak:false}},geometry);
  assert.ok(exposed.features.opponentChance>long.features.opponentChance);
  assert.equal(exposed.features.objectBallLeak,0); // the open red did not move
  assert.equal(exposed.features.costlyMiss,true);assert.equal(exposed.features.protectedReturn,false);
  assert.ok(exposed.score<near.score);
  const looseRed=leave(ball(0,0,-1.2,0),[red,ball(2,1,-1.08,.04),black]);
  assert.equal(looseRed.features.protectedReturn,false);assert.equal(looseRed.features.safeMiss,false);
  assert.ok(looseRed.score<back.score);
});
test('dead black deficit uses root perspective after opponent pots pink',()=>{
 const s=state();s.rootPlayerIndex=0;s.rules.playerIndex=1;s.rules.ballOn=64;s.scores=[0,15];s.remainingPoints=13;s.balls=[ball(0,0,0,0),ball(6,6,.3,.3),ball(7,7,.5,.5)];
 const out=policy.evaluate(s,{kind:'attack'},{nextBalls:[s.balls[0],s.balls[2]],adjudication:{score:6,nextBallOn:128,continueBreak:true}},geometry);
 assert.equal(out.netPoints,-6);assert.equal(out.features.mathematicallyDead,true);
});

test('near-pocket displaced legal ball leaks more than equally reachable distant ball',()=>{
 const s=state(),g={targets:st=>st.balls.filter(b=>b.n===1),clear:()=>true,attackRoutes:(st,c,on)=>on.map(b=>({targetIndex:b.i,cut:1,travel:.1}))};
 const value=(n,z)=>policy.evaluate(s,{}, {nextBalls:[ball(0,0,-.9,0),ball(1,n,0,z)],adjudication:{score:0,nextBallOn:2,continueBreak:false}},g).features.objectBallLeak;
 assert.ok(value(1,.98)>value(1,.2));assert.equal(value(2,.98),0);
});
test('opponent containment penalty has root perspective sign',()=>{
 const s=state();s.rootPlayerIndex=0;s.rules.playerIndex=1;
 const out=policy.evaluate(s,{}, {nextBalls:s.balls,adjudication:{score:0,nextBallOn:2,continueBreak:false}},geometry);
 const own={...s,rules:{...s.rules,playerIndex:0}};
 const mirror=policy.evaluate(own,{}, {nextBalls:s.balls,adjudication:{score:0,nextBallOn:2,continueBreak:false}},geometry);
 assert.equal(out.immediateCost,-mirror.immediateCost);
});

test('one visible target edge is restriction rather than a verified snooker',()=>{
 const s=state(),g={...geometry,visibleEdges:()=>1};
 const out=policy.evaluate(s,{kind:'safety'},{nextBalls:[...s.balls,ball(2,2,0,.25)],adjudication:{score:0,nextBallOn:2,continueBreak:false}},g);
 assert.equal(out.features.opponentSnookered,false);assert.equal(out.features.snookered,false);assert.notEqual(out.features.effect,'snooker');
 const hidden=policy.evaluate(s,{}, {nextBalls:s.balls,adjudication:{score:0,nextBallOn:2,continueBreak:false}},{...g,visibleEdges:()=>0});
 assert.equal(hidden.features.opponentSnookered,true);assert.equal(hidden.features.effect,'snooker');
});

test('still needing fouls discounts easy clearance and values improved snooker resources',()=>{
 const s=state();s.scores=[0,51];s.remainingPoints=25;s.rules.ballOn=8;s.balls=[ball(0,0,-.9,0),ball(3,3,0,.3),ball(4,4,.2,.4),ball(5,5,.3,.5),ball(6,6,.4,.6),ball(7,7,.5,.7)];
 const r={nextBalls:s.balls.filter(b=>b.i!==3),potted:[3],adjudication:{score:3,nextBallOn:16,continueBreak:true}};
 const plain=policy.evaluate(s,{kind:'escape'},r,{...geometry,shadowZones:()=>[]});
 const improved=policy.evaluate(s,{kind:'escape'},r,{...geometry,shadowZones:st=>st.balls.length===s.balls.length?[]:Array(6).fill({})});
 assert.equal(plain.features.effect,'attack');assert.ok(plain.features.scoringDiscount<0);assert.ok(plain.score<0);
 assert.ok(improved.score>plain.score);assert.ok(improved.features.shadowDelta>0);
});
test('clinch shot crossing snookers-in-hand threshold receives clinch bonus and shallow comeback avoids deep discount',()=>{
 const s=state();s.scores=[30,0];s.remainingPoints=35;
 const clinch=policy.evaluate(s,{kind:'attack'},{nextBalls:[ball(0,0,-.2,0),ball(7,7,.5,.5)],potted:[7],adjudication:{score:7,nextBallOn:2,continueBreak:true}},geometry);
 assert.equal(clinch.features.clinchAfter,true);assert.ok(clinch.score>7);
 const comeback={...state(),scores:[0,62],remainingPoints:51,balls:[ball(0,0,0,0),ball(1,1,0,.4),ball(2,1,.2,.4),ball(3,1,-.2,.4),ball(7,7,0,.7)]};
 const cbOut=policy.evaluate(comeback,{kind:'attack'},{nextBalls:comeback.balls,potted:[7],adjudication:{score:7,nextBallOn:2,continueBreak:true}},geometry);
 assert.equal(cbOut.features.shallowComeback,true);assert.ok(cbOut.features.scoringDiscount>-1.5);
});

function concessionFixture(excess=1) {
  const s=state();s.rules.ballOn=32;s.balls=[ball(0,0,0,0),ball(5,5,.1,.3),ball(6,6,.3,.5),ball(7,7,.5,.7)];
  s.remainingPoints=18;s.scores=[0,18+excess];
  const candidate=(id,pocketIndex)=>({id,kind:'safety',targetIndex:5,pocketIndex,score:-4,
    features:{opponentChance:.65,objectBallLeak:.45,costlyMiss:true,stillNeedsSnookers:true,
      shadowBefore:0,shadowAfter:0,blockerDelta:0,effect:'exposure'},
    risk:{coverage:'complete',samples:2,incomplete:0,costlyMissRate:1,safeMissRate:0},
    evidence:{nominal:{legal:true,nextActor:1},samples:[0,1].map(sampleIndex=>({sampleIndex,legal:true,points:0,nextActor:1,opponentSnookered:false}))}});
  const a=candidate('a',0),b=candidate('b',1);
  return {s,decision:{candidate:a,shortlist:[a,b],search:{status:'budget-exhausted'}},g:{shadowZones:()=>[]}};
}

test('optional concession uses poor existing observations and sparse hiding resources without simulating',()=>{
  const {s,decision,g}=concessionFixture(),before=JSON.stringify({s,decision});
  const result=policy.concession(s,decision,g);
  assert.equal(result.action,'concede');assert.equal(result.evidence.excess,1);
  assert.equal(result.evidence.minimumFoulEvents,1);assert.equal(result.evidence.usefulBlockers,0);
  assert.equal(result.evidence.candidates[0].costlyMisses,2);
  assert.match(result.evidence.interpretation,/not calibrated/);assert.equal(JSON.stringify({s,decision}),before);
});

test('concession eligibility is from the current trailing player and respects one point over the table',()=>{
  const {s,decision,g}=concessionFixture(0);
  assert.equal(policy.concession(s,decision,g).action,'continue');
  s.scores=[30,0];assert.equal(policy.concession(s,decision,g).action,'continue');
  s.rules.playerIndex=1;assert.equal(policy.concession(s,decision,g).evidence.excess,12);
  s.rules.freeBallReview=true;assert.equal(policy.concession(s,decision,g).reason,'unresolved-turn-options');
});

test('observed snookers and safe defense retain the frame even when other routes are poor',()=>{
  for(const kind of ['nominal-snooker','sample-snooker','safe-miss','category-contain']){
    const {s,decision,g}=concessionFixture(10);
    if(kind==='nominal-snooker')decision.candidate.features.opponentSnookered=true;
    if(kind==='sample-snooker')decision.candidate.evidence.samples[0].opponentSnookered=true;
    if(kind==='safe-miss')decision.candidate.risk.safeMissRate=.5;
    if(kind==='category-contain')decision.search.categoryBest={contain:{points:0,opponentChance:.1}};
    assert.equal(policy.concession(s,decision,g).action,'continue',kind);
  }
});

test('partial, absent or single-route search evidence keeps playing',()=>{
  for(const kind of ['partial','missing-sample','single-route','stale','no-geometry']){
    const {s,decision,g}=concessionFixture(10);
    if(kind==='partial')decision.shortlist[1].risk.coverage='partial';
    if(kind==='missing-sample')decision.shortlist[1].evidence.samples.pop();
    if(kind==='single-route')decision.shortlist[1].pocketIndex=0;
    if(kind==='stale')decision.search.status='stale';
    if(kind==='no-geometry')delete g.shadowZones;
    assert.equal(policy.concession(s,decision,g).action,'continue',kind);
  }
});

test('useful blocker geometry and improving resources change optional concession decisions',()=>{
  const {s,decision,g}=concessionFixture(10);
  g.shadowZones=()=>[{hideBehindBallId:6},{hideBehindBallId:7}];
  assert.equal(policy.concession(s,decision,g).reason,'defensive-resources-remain');
  g.shadowZones=()=>[];decision.candidate.features.shadowAfter=2;
  assert.equal(policy.concession(s,decision,g).reason,'recovery-resources-can-improve');
});

test('missing an attack or a non-poor execution observation does not establish hopeless recovery',()=>{
  const {s,decision,g}=concessionFixture();
  decision.shortlist[1].features.costlyMiss=false;decision.shortlist[1].features.opponentChance=0;
  decision.shortlist[1].features.objectBallLeak=0;decision.shortlist[1].risk.costlyMissRate=0;
  assert.equal(policy.concession(s,decision,g).reason,'recovery-evidence-not-poor-enough');
});
