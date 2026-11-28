const test=require('node:test'),assert=require('node:assert/strict');
const TurnManager=require('../src/turn-manager'),Scheduler=require('../src/compute-scheduler');

test('foul options follow the settled position, with a fresh free ball only for the incoming player',()=>{
  const core=require('../src/rules-core'),geometry=require('../src/search-geometry');
  const options=require('../src/turn-options').create({core,geometry});
  const ball=(i,n)=>({i,n,x:i*.25,y:0,z:0,r:.026,active:true});
  const rack=[ball(0,0),ball(1,1),ball(2,2),ball(5,5),ball(7,7)];
  function choices(beforeMask,beforeBalls,firstHits,potted,miss=false,beforeInHand=0){
    const before={rules:{ballOn:beforeMask,nominatedColour:beforeMask===252?7:null,inHand:beforeInHand,nRounds:4},balls:beforeBalls};
    const result=core.adjudicate({ballOn:beforeMask,nominatedColour:before.rules.nominatedColour,balls:beforeBalls,firstHits,potted});
    assert.ok(result.foulCode);
    const balls=beforeBalls.map(b=>potted.includes(b.i)&&!result.respots.includes(b.i)?{...b,active:false}:b);
    const scores=[8,7],state={balls,scores,rules:{ballOn:result.nextBallOn,inHand:result.requiresInHand?2:0,nRounds:5,freeBallAvailable:true}};
    return options.foulChoices(state,{offender:0,before,result,miss});
  }
  // Black hit first but Blue falls. Both new turns start on Red.
  const [take,again]=choices(252,rack,[7],[5]);
  assert.deepEqual([take,again].map(x=>[x.state.rules.ballOn,x.state.rules.playerIndex]),[[2,1],[2,0]]);
  assert.deepEqual(options.nominations(take.state).map(n=>n.nominee).sort(),[null,2,5,7].sort());
  assert.deepEqual(options.nominations(again.state).map(n=>n.nominee),[null]);
  // A miss on Black pockets the last actual Red. Only replacement restores the free colour.
  const [takeLast,againLast,restore]=choices(252,rack,[1],[1],true);
  assert.deepEqual([takeLast,againLast,restore].map(x=>x.state.rules.ballOn),[4,4,252]);
  assert.equal(restore.state.rules.nominatedColour,null);assert.equal(restore.state.rules.freeBallAvailable,false);
  assert.ok(restore.state.balls.find(b=>b.n===1).active);assert.equal(restore.state.rules.nRounds,5);
  assert.deepEqual(restore.state.rules.scores,[8,7]);
  // A foul after the last legally potted Red starts both new turns on Yellow; clearance Blue stays Blue.
  const noReds=rack.filter(b=>b.n!==1);
  assert.deepEqual(choices(252,noReds,[7],[5]).map(x=>x.state.rules.ballOn),[4,4]);
  assert.deepEqual(choices(32,noReds.filter(b=>b.n>=5||b.n===0),[7],[],true).map(x=>x.state.rules.ballOn),[32,32,32]);
  // Scratch on a miss from the D: ball in hand from where left; replaced white is fixed.
  const fromD=choices(2,rack,[],[0],true,2);
  assert.deepEqual(fromD.map(x=>x.state.rules.inHand),[2,2,0]);
  assert.deepEqual(fromD[2].state.balls[0],rack[0]);
});
function fixture(cooperativeYield) {
  let time=0,committed,choiceRequest,cancelled=0;const calls=[],events=[];
  const scheduler=Scheduler.create({now:()=>time,
    setTimer:(callback,ms)=>setTimeout(()=>{if(ms<=16)time+=1000;callback();},ms<=16?0:ms),clearTimer:clearTimeout});
  const state={rules:{ballOn:2,playerIndex:0,inHand:1},balls:[{i:0,n:0,x:0,y:0,z:0},{i:1,n:1,x:1,y:0,z:0}],skill:'strong'};
  const trial={snapshot:()=>({serial:1}),cancel:()=>cancelled++,simulateScenario(scenario,shot,opts){
    time+=1000;calls.push({position:scenario.cuePosition.id,power:shot.power,nomination:opts.nominatedColour});
    return {status:'complete',nextBalls:state.balls,adjudication:{score:1,foulCode:0,nextBallOn:252},stroke:[1],compiled:{actual:{}}};
  }};
  const manager=TurnManager.create({scheduler,cooperativeYield,getTrial:()=>trial,getState:()=>state,getPending:()=>null,
    options:{placements:()=>[{id:'a',x:0,z:0},{id:'b',x:.2,z:0}],nominations:()=>[{id:'ordinary',nominee:null}],
      summarize:()=>({bestPotQuality:1}),isOpening:()=>false},
    geometry:{generate:()=>Array.from({length:9},(_,i)=>({kind:['attack','safety','escape'][i%3],targetIndex:1,shot:{power:(i+1)/10}}))},
    policy:{evaluate:(_s,c)=>({score:c.shot.power,features:{}}),aggregate:(_s,rows)=>({score:rows.reduce((a,b)=>a+b,0)/rows.length})},
    skill:{describe:()=>({}),coordinates:i=>[i,.5,.5],perturb:shot=>shot},
    choose:async request=>{choiceRequest=request;return {choice:request.choices[0],reason:'local',source:'local'};},
    commit:choice=>committed=choice,onError:error=>{throw error;},onEvent:(kind,data)=>events.push({kind,data})});
  return {manager,calls,events,committed:()=>committed,choiceRequest:()=>choiceRequest,cancelled:()=>cancelled};
}
test('special-turn pacing preserves option order, trial coverage and nested effective budgets',async()=>{
  const direct=fixture(false),paced=fixture({sliceMs:0,delayMs:4});
  await direct.manager.run();await paced.manager.run();
  assert.deepEqual(paced.calls,direct.calls);assert.equal(paced.calls.length,18);
  assert.deepEqual(paced.committed(),direct.committed());
  const event=paced.events.find(e=>e.kind==='turn.search').data;
  assert.equal(event.scheduling.waitMs,18000);assert.equal(event.scheduling.budgetElapsedMs,18000);
  assert.equal(paced.choiceRequest().timeoutMs,direct.choiceRequest().timeoutMs);
  assert.equal(paced.choiceRequest().timeoutMs,72000);
});
test('special-turn cancellation wakes a scheduled pause and never commits a late choice',async()=>{
  const f=fixture({sliceMs:0,delayMs:16});
  const pending=f.manager.run();f.manager.cancel();await pending;
  assert.equal(f.calls.length,0);assert.equal(f.committed(),undefined);assert.equal(f.cancelled(),1);
  assert.equal(f.manager.getStatus().busy,false);
});

test('foul choices evaluate the human with the independent profile and keep AI execution at club',async()=>{
  const Skill=require('../src/shot-skill'),Options=require('../src/turn-options'),core=require('../src/rules-core');
  const seen=[];let chosen;
  const state={rules:{ballOn:2,playerIndex:1,inHand:0},scores:[0,0],remainingPoints:35,skill:'club',skillPlayerIndex:1,
    opponentModel:{kind:'human-estimate',playerIndex:0,angle:.0008,longAngle:.0008,power:.00972,vertical:.0216,revision:2},
    balls:[{i:0,n:0,x:0,y:0,z:0,r:.026},{i:1,n:1,x:1,y:0,z:0,r:.026}]};
  const geometry={targets:s=>s.balls.filter(b=>b.n===1),attackRoutes:()=>[],
    generate:()=>[{kind:'attack',targetIndex:1,shot:{direction:{x:1,z:0},power:.3}}]};
  const trial={snapshot:()=>({serial:1}),cancel(){},async simulateScenario(s,shot){
    if(shot.profile)seen.push({actor:s.rules.playerIndex,profile:shot.profile});
    return {status:'complete',nextBalls:s.balls,adjudication:{score:1,foulCode:0,nextBallOn:252},stroke:[],compiled:{actual:{}},
      value:shot.profile==='club'?-2:shot.profile==='human-estimate'?3:1};
  }};
  const manager=TurnManager.create({getState:()=>state,getTrial:()=>trial,
    getPending:()=>({offender:0,before:{context:{ballOn:2,playerIndex:0}},result:{nextBallOn:2}}),
    options:Options.create({geometry,core}),geometry,skill:{...Skill,perturb:(shot,d)=>({...shot,profile:d.level})},
    policy:{evaluate:(_s,_c,r)=>({score:r.value,features:{}}),aggregate:(_s,rows)=>({score:rows.reduce((a,b)=>a+b,0)/rows.length})},
    choose:async request=>({choice:request.choices[0]}),commit:c=>{chosen=c;},onError:e=>{throw e;}});
  await manager.run();assert.equal(chosen.action,'continue');
  assert.ok(seen.some(row=>row.actor===0&&row.profile==='human-estimate'));
  assert.ok(seen.some(row=>row.actor===1&&row.profile==='club'));
  assert.ok(seen.every(row=>row.actor===0?row.profile==='human-estimate':row.profile==='club'));
});
