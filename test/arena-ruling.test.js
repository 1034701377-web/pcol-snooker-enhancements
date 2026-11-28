const test=require('node:test'),assert=require('node:assert/strict');
const {create}=require('../src/arena');
const players=[{engine:'local'},{engine:'local'}];
function fixture({nominal=true,physics='complete',resume=false,snookered=false}={}) {
  const events=[],starts=[],choices=[];
  const snapshot={balls:[],rules:{ballOn:2,scores:[0,0],playerIndex:0,nRounds:0}};
  let simulations=0;
  const arena=create({capture:()=>snapshot,getState:s=>s,skill:{perturb:s=>s},
    core:{earlyFrameOutcome:()=>null,hasDirectHit:()=>({hasDirectHit:false}),remainingPoints:()=>100,
      isSnookered:()=>({snookered,reason:'test-assessment'})},
    getTrial:()=>({createSession:()=>({dispose(){},simulateScenario:async()=>{
      simulations++;return simulations===1?{status:physics,nextBalls:[],adjudication:{score:-4,foulCode:1,nextBallOn:2},nextContext:{ballOn:2}}:
        {status:'complete',nextBalls:[],adjudication:{score:7,foulCode:0,frameOutcome:'end'}};
    }})}),makeSearch:()=>({cancel(){}}),
    createClient:()=>({cancel(){},decide:async()=>({source:'local-plan',candidate:{id:'shot',shot:{},
      ...(nominal?{evidence:{nominal:{legal:true}},outcome:{score:0,foulCode:0,nextBallOn:2,firstHits:[1],simulatedSeconds:1}}:{})}})}),
    createTurnManager:({getPending,commit})=>({cancel(){},run:async()=>{
      const pending=structuredClone(getPending());choices.push(pending);
      commit({id:'accept',action:'accept',state:{balls:[],rules:{...snapshot.rules,playerIndex:1,scores:[0,4],nRounds:1}}},'foul');
    }}),createRecorder:()=>({startFrame:m=>starts.push(m),event:(kind,data)=>events.push({kind,...data}),
      endFrame(){},flush:async()=>{},getStatus:()=>({frameId:'fixture'})})});
  return {arena,events,starts,choices,snapshot};
}
test('complete legal nominal trial proves experimental Miss and known free-ball ruling continues',async()=>{
  const f=fixture(),result=await f.arena.run({players,maxShots:3});
  assert.equal(result.complete,true);assert.equal(f.choices[0].miss,true);
  assert.deepEqual(f.events.find(e=>e.kind==='ruling.miss'),{kind:'ruling.miss',mode:'arena',execution:'isolated-original-physics',seat:0,provider:'local',
    basis:'nominal-trial',miss:true,direct:false,nominalLegal:true,needsSnookers:false,experimental:true});
  const free=f.events.find(e=>e.kind==='ruling.free-ball');assert.equal(free.uncertain,false);assert.equal(free.available,false);assert.equal(free.experimental,false);
  const checkpoint=f.events.find(e=>e.kind==='arena.checkpoint'&&e.basis==='foul-ruling');
  assert.equal(checkpoint.pending.miss,true);assert.equal(checkpoint.shots,1);assert.equal(checkpoint.reviewFoul,true);
  assert.equal(f.starts[0].autoRefereePolicy,'arena-experimental-v1');
});

test('uncertain free-ball assessment pauses with its foul and review state intact',async()=>{
  const f=fixture({snookered:null}),result=await f.arena.run({players,maxShots:3});
  assert.equal(result.complete,false);assert.equal(result.reason,'free-ball-needs-ruling');
  assert.equal(result.resume.snapshot.rules.freeBallReview,true);assert.ok(result.resume.pending);
  assert.equal(f.choices.length,0);assert.equal(result.shots,1);
});
test('missing nominal evidence continues as ordinary foul',async()=>{
  const f=fixture({nominal:false}),result=await f.arena.run({players,maxShots:3});
  assert.equal(result.complete,true);assert.equal(f.choices[0].miss,false);
});
test('uncertain physics remains stopped with recoverable checkpoint',async()=>{
  const f=fixture({physics:'needs-ruling'}),result=await f.arena.run({players});
  assert.equal(result.complete,false);assert.equal(result.reason,'physics-needs-ruling');assert.equal(result.resume.shots,1);assert.deepEqual(result.resume.snapshot,f.snapshot);
});
test('resume reviews interrupted foul before opponent choice',async()=>{
  const f=fixture(),result=await f.arena.run({players,maxShots:1,resumeFrom:{snapshot:{...f.snapshot,rules:{...f.snapshot.rules,playerIndex:1}},
    pending:{offender:0,before:f.snapshot,result:{foulCode:1},miss:true},shots:8,randomState:12,reviewFoul:true,
    ruling:{basis:'nominal-trial',miss:true,experimental:true}}});
  assert.equal(f.choices[0].miss,true);assert.equal(f.events[0].kind,'ruling.resume');assert.equal(f.events[1].kind,'ruling.free-ball');
  assert.equal(result.resume.shots,9);assert.notEqual(result.reason,'free-ball-needs-ruling');
});

const Core=require('../src/rules-core');
const object=(i,n)=>({i,n,active:true,r:Core.RADIUS,x:i*.15,y:Core.RADIUS,z:0});
const colours=()=>[object(0,0),...[2,3,4,5,6,7].map((n,i)=>object(i+1,n))];
function earlyFixture(snapshot,results=[],policy) {
  const events=[],choices=[];let simulations=0,decisions=0;
  const arena=create({capture:()=>snapshot,getState:s=>({...s,scores:s.rules.scores}),skill:{perturb:s=>s},policy,geometry:{},
    core:{...Core,isSnookered:()=>({snookered:false})},
    getTrial:()=>({createSession:()=>({dispose(){},simulateScenario:async()=>{simulations++;const result=results.shift();if(!result)throw new Error('Unexpected stroke');return result;}})}),
    makeSearch:()=>({cancel(){}}),createClient:()=>({cancel(){},decide:async()=>{decisions++;return {candidate:{id:'shot',shot:{}}};}}),
    createTurnManager:({getPending,getState,commit})=>({cancel(){},run:async()=>{const pending=getPending();choices.push(structuredClone(pending));const s=getState();commit({id:'continue',action:'continue',state:s},'foul');}}),
    createRecorder:()=>({startFrame(){},event:(kind,data)=>events.push({kind,...data}),endFrame(){},flush:async()=>{},getStatus:()=>({frameId:'early-fixture'})})});
  return {arena,events,choices,simulations:()=>simulations,decisions:()=>decisions};
}

test('arena preserves the leading break and finishes immediately on interruption at the shot limit',async()=>{
  const initial={balls:colours(),rules:{ballOn:4,scores:[44,0],playerIndex:0,nRounds:2}};
  const next={balls:initial.balls.map(b=>b.n===2?{...b,active:false}:b),rules:{...initial.rules,ballOn:8,scores:[46,0],nRounds:3}};
  const ended={...next,rules:{...next.rules,playerIndex:1,nRounds:4}};
  const f=earlyFixture(initial,[
    {status:'complete',nextBalls:next.balls,nextContext:next.rules,nextSnapshot:next,adjudication:{score:2,foulCode:0,nextBallOn:8,continueBreak:true}},
    {status:'complete',nextBalls:ended.balls,nextContext:ended.rules,nextSnapshot:ended,adjudication:{score:0,foulCode:0,nextBallOn:8,continueBreak:false}}
  ]);
  const result=await f.arena.run({players,maxShots:2,resumeFrom:{snapshot:initial,lastOutcome:{actor:0,score:1,continueBreak:true}}});
  assert.equal(result.complete,true);assert.equal(result.winner,0);assert.equal(result.reason,'custom-excess-threshold');
  assert.equal(result.shots,2);assert.equal(f.simulations(),2);assert.deepEqual(result.scores,[46,0]);
});

test('arena settles the foul penalty and incoming choice before the custom finish',async()=>{
  const initial={balls:colours(),rules:{ballOn:4,scores:[48,0],playerIndex:0,nRounds:2}};
  const f=earlyFixture(initial,[{status:'complete',nextBalls:initial.balls,nextContext:{ballOn:4},adjudication:{score:-4,foulCode:1,nextBallOn:4,continueBreak:false}}]);
  const result=await f.arena.run({players,maxShots:2,resumeFrom:{snapshot:initial,lastOutcome:{actor:0,score:2,continueBreak:true}}});
  assert.equal(result.complete,true);assert.equal(result.winner,0);assert.equal(result.shots,1);
  assert.equal(f.choices.length,1);assert.deepEqual(result.scores,[48,4]);
  assert.ok(f.events.find(e=>e.choiceId==='continue'&&e.action==='continue'));assert.equal(f.simulations(),1);
});

test('arena only-black lead ends before selection and local concession reuses table policy after selection',async()=>{
  let initial={balls:[object(0,0),object(1,7)],rules:{ballOn:128,scores:[8,0],playerIndex:1,nRounds:2}};
  let f=earlyFixture(initial),result=await f.arena.run({players,maxShots:1});
  assert.equal(result.complete,true);assert.equal(result.reason,'custom-black-lead');assert.equal(f.decisions(),0);assert.equal(f.simulations(),0);
  initial={balls:colours(),rules:{ballOn:4,scores:[28,0],playerIndex:1,nRounds:2}};
  let assessed=0;
  f=earlyFixture(initial,[],{concession:(state,decision)=>{assessed++;assert.equal(state.rules.playerIndex,1);assert.equal(decision.candidate.id,'shot');return {action:'concede',reason:'no credible table route',evidence:{excess:1}};}});
  result=await f.arena.run({players,maxShots:1});
  assert.equal(result.complete,true);assert.equal(result.reason,'concession');assert.equal(result.winner,0);
  assert.equal(assessed,1);assert.equal(f.decisions(),1);assert.equal(f.simulations(),0);
  assert.equal(f.events.find(e=>e.kind==='concession.check').evidence.excess,1);
});
