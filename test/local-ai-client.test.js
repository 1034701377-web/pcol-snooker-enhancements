const test=require('node:test');
const assert=require('node:assert/strict');
const LocalAI=require('../src/local-ai-client');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const intent={task:'position',targetId:1,nextBallId:2,sectorId:'north',preserveIds:[]};
const plan={primaryIntent:intent,fallbackIntent:{...intent,task:'contain'},reason:'retain position'};
function fixture({preparePlan,run,brief,scheduler}={}) {
  let serial=1,reuse=false,cancelled=0;
  const runs=[],events=[],candidate={id:'shot',score:12,shot:{power:1},expectedNext:{sectorId:'north'}};
  const preparation=active=>({needsReplan:!reuse,reason:reuse?'verified-continuation':'initial-plan',continuedPlan:active,
    planCompliance:{compliant:reuse},brief:brief||{defaultPrimary:plan.primaryIntent,defaultFallback:plan.fallbackIntent}});
  const client=LocalAI.create({scheduler,getTrial:()=>({snapshot:()=>({serial})}),
    getContext:()=>({playerIndex:0,ballOn:2,scores:[0,0],balls:[{i:1,n:1}],lastOutcome:{foulCode:0,score:7}}),
    onEvent:(kind,data)=>events.push({kind,data}),
    getSearch:()=>({preparePlan:(active,meta)=>preparePlan?preparePlan(()=>preparation(active),active,meta):preparation(active),
      run:async options=>{
        runs.push(options);
        const result={status:'complete',elapsedMs:20,budgetMs:options.budgetMs,counts:{tested:2},
          candidates:[candidate,{id:'dead-high-score',score:100000}],
          activePlan:{...options.plan,actor:0,expectedNext:candidate.expectedNext},searchIntent:options.plan?.primaryIntent,
          planCompliance:{compliant:true},categoryBest:{position:candidate.id}};
        return run?run(options,result):result;
      },cancel(){cancelled++;}})});
  return {client,runs,events,candidate,cancelled:()=>cancelled,reuse:()=>{reuse=true;},change:()=>serial++};
}

test('local defaults preserve original search order, bounded budget and decision events',async()=>{
  const f=fixture();
  const result=await f.client.decide({budgetMs:120000,plan:{primaryIntent:{task:'ignored'}}});
  assert.equal(result.source,'local-plan');assert.equal(result.candidate,f.candidate);
  assert.deepEqual(f.runs[0].plan,{primaryIntent:plan.primaryIntent,fallbackIntent:plan.fallbackIntent});
  assert.equal(f.runs[0].budgetMs,65000);assert.equal(f.runs[0].fastPlan,false);
  assert.equal(f.events.filter(e=>e.kind==='plan.check').length,1);
  const log=f.events.find(e=>e.kind==='search.complete').data;
  assert.ok(log.activePlan);assert.ok(log.searchIntent);assert.ok(log.planCompliance);assert.ok(log.categoryBest);
  assert.equal(f.events.find(e=>e.kind==='selection.complete').data.id,f.candidate.id);
  assert.equal(f.client.getStatus().lastDecision.candidateId,f.candidate.id);
});

test('verified continuation reuses the plan and keeps copied resume state',async()=>{
  const f=fixture({brief:{defaultPlan:plan}});
  await f.client.decide();f.reuse();
  assert.equal((await f.client.decide({budgetMs:17})).source,'continued-plan');
  assert.equal(f.runs[1].fastPlan,true);assert.equal(f.runs[1].budgetMs,17);
  assert.equal(f.runs[1].plan.expectedNext.sectorId,'north');
  const saved=f.client.getPlan();saved.actor=99;assert.equal(f.client.getPlan().actor,0);
  f.client.clearPlan();assert.equal(f.client.getPlan(),null);
  f.client.setPlan(saved);saved.actor=100;assert.equal(f.client.getPlan().actor,99);
});

test('explicit search selection is retained',async()=>{
  const f=fixture({run:(_,result)=>({...result,selected:result.candidates[1]})});
  assert.equal((await f.client.decide()).candidate.id,'dead-high-score');
});

test('changed table invalidates preparation and completed search',async()=>{
  for(const stage of ['preparePlan','run']){
    let f;
    f=fixture(stage==='preparePlan'?{preparePlan:defaults=>{f.change();return defaults();}}
      :{run:(_,result)=>{f.change();return result;}});
    await assert.rejects(f.client.decide(),{code:'stale'});
    assert.equal(f.runs.length,stage==='preparePlan'?0:1);
    assert.equal(f.events.some(e=>e.kind==='selection.complete'),false);
    assert.equal(f.client.getStatus().busy,false);
  }
});

test('cancel interrupts pending preparation and prevents a late result from running search',async()=>{
  let resolve;
  const f=fixture({preparePlan:defaults=>new Promise(done=>{resolve=()=>done(defaults());})});
  const pending=f.client.decide();
  await assert.rejects(f.client.decide(),{code:'busy'});
  f.client.cancel();await assert.rejects(pending,{code:'cancelled'});
  resolve();await tick();
  assert.equal(f.cancelled(),1);assert.equal(f.runs.length,0);
  assert.equal(f.client.getStatus().phase,'idle');assert.equal(f.client.getStatus().busy,false);
});

test('cancel interrupts pending search and forwards cancellation exactly once',async()=>{
  let resolve;
  const f=fixture({run:(_,result)=>new Promise(done=>{resolve=()=>done(result);})});
  const pending=f.client.decide();await tick();
  assert.equal(f.runs.length,1);f.client.cancel();
  await assert.rejects(pending,{code:'cancelled'});resolve();await tick();
  assert.equal(f.cancelled(),1);assert.equal(f.client.getPlan(),null);
  assert.equal(f.events.some(e=>e.kind==='selection.complete'),false);
});

test('preparation time reduces the remaining budget and overdue search is rejected',async t=>{
  let now=1000;t.mock.method(Date,'now',()=>now);
  const f=fixture({preparePlan:defaults=>{now+=50000;return defaults();},
    run:(_,result)=>{now+=40000;return result;}});
  await assert.rejects(f.client.decide(),{code:'timeout'});
  assert.equal(f.runs[0].budgetMs,39500);
  assert.equal(f.client.getPlan(),null);assert.equal(f.client.getStatus().busy,false);
});

test('continued progress permits long rests until the independent 600-second wall limit',async t=>{
  const Scheduler=require('../src/compute-scheduler');let now=1000;t.mock.method(Date,'now',()=>now);
  for(const pauseMs of [100000,360001,600001]){
    const started=now;let remaining=pauseMs;
    const scheduler=Scheduler.create({now:()=>now,setTimer:(callback,ms)=>setTimeout(()=>{
      if(ms<=16){const elapsed=Math.min(30000,remaining);remaining-=elapsed;now+=elapsed;}callback();
    },ms<=16?0:ms),clearTimer:clearTimeout});
    const f=fixture({scheduler,run:async(options,result)=>{while(now-started<pauseMs)await options.schedulerSession.checkpoint();return result;}});
    const decision=f.client.decide({cooperativeYield:{sliceMs:0,delayMs:4}});
    if(pauseMs<600000)assert.equal((await decision).candidate,f.candidate);
    else {await assert.rejects(decision,{code:'wall-limit'});assert.equal(f.events.some(e=>e.kind==='selection.complete'),false);}
  }
});

test('unsuccessful search statuses and empty candidates cannot yield a shot',async()=>{
  for(const status of ['stale','cancelled','needs-ruling','wall-limit','complete']){
    const f=fixture({run:(_,result)=>({...result,status,candidates:[]})});
    await assert.rejects(f.client.decide(),{code:status==='complete'?'no-candidates':status});
    assert.equal(f.events.some(e=>e.kind==='selection.complete'),false);
  }
});

test('all special turns choose the highest local score and clear the active shot plan',async()=>{
  const f=fixture();
  for(const kind of ['opening','foul','placement','free-ball','colour']){
    f.client.setPlan(plan);
    const choices=[{id:'a',score:1},{id:'b',score:4}];
    const result=await f.client.chooseTurn({kind,choices});
    assert.equal(result.choice,choices[1]);assert.equal(result.source,'local');
    assert.equal(choices[0].id,'a');assert.equal(f.client.getPlan(),null);
  }
  assert.equal(f.runs.length,0);assert.equal(f.events.filter(e=>e.kind==='selection.complete').length,5);
});

test('special turns reject cancellation, changed table and missing options',async()=>{
  const f=fixture(),choices=[{id:'a',score:1}];
  let pending=f.client.chooseTurn({kind:'foul',choices});f.client.cancel();
  await assert.rejects(pending,{code:'cancelled'});
  pending=f.client.chooseTurn({kind:'free-ball',choices});f.change();
  await assert.rejects(pending,{code:'stale'});
  await assert.rejects(f.client.chooseTurn({kind:'opening',choices:[]}),{code:'no-candidates'});
  assert.equal(f.client.getStatus().busy,false);
});

test('execution feedback survives exact-table restoration but not a changed target position or a new frame',async()=>{
  const initial={sceneId:'table',rules:{ballOn:2,playerIndex:1,inHand:0,nRounds:2,scores:[0,0]},
    balls:[{i:0,n:0,active:true,x:0,y:1,z:0,r:.026},{i:4,n:1,active:true,x:1,y:1,z:0,r:.026}]};
  let current=structuredClone(initial);const runs=[];
  const candidate={id:'soft',kind:'safety',targetIndex:4,shot:{direction:{x:1,z:0},power:.21}};
  const client=LocalAI.create({getTrial:()=>({snapshot:()=>current}),getContext:()=>({balls:current.balls,playerIndex:1}),
    getSearch:()=>({run:async options=>{runs.push(options);return {status:'complete',candidates:[candidate]};}})});
  client.rememberDelivery(initial,candidate,{...candidate.shot,power:.185});
  client.recordOutcome({score:-4,foulCode:1,firstHits:[]});
  current.rules={...current.rules,nRounds:3,scores:[4,0]};
  await client.decide();assert.equal(runs[0].failureEvidence.length,1);
  assert.equal(runs[0].failureEvidence[0].actualShot.power,.185);
  current.balls[1].x+=.01;await client.decide();assert.equal(runs[1].failureEvidence.length,0);
  current=structuredClone(initial);client.resetExperience();await client.decide();
  assert.equal(runs[2].failureEvidence.length,0);
});
