const test=require('node:test'),assert=require('node:assert/strict');
const DecisionClient=require('../src/decision-client');
const tick=()=>new Promise(resolve=>setImmediate(resolve));

test('progress refreshes the transport watchdog, stale progress cannot rescue a stalled request',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const f=fixture();t.after(()=>f.client.dispose());
  const pending=f.client.decide(),worker=await f.ready(),request=worker.messages.at(-1);
  for(let i=0;i<8;i++){t.mock.timers.tick(50000);worker.emit({type:'progress',id:request.id,progress:{waitMs:i*50000}});}
  assert.equal(worker.terminations,0);
  worker.reply(request,{candidate:{id:'finished'}});assert.equal((await pending).candidate.id,'finished');
  const next=f.client.decide();const rejected=assert.rejects(next,{code:'timeout',limitKind:'no-progress'});await tick();
  t.mock.timers.tick(50000);worker.emit({type:'progress',id:request.id,progress:{waitMs:500000}});
  t.mock.timers.tick(10000);await rejected;assert.equal(worker.terminations,1);
});
class FakeWorker {
  constructor(){this.messages=[];this.terminations=0;}
  postMessage(message){this.messages.push(structuredClone(message));}
  terminate(){this.terminations++;}
  emit(data){this.onmessage?.({data});}
  reply(request,result){this.emit({type:'result',id:request.id,result});}
}
function fixture({getState,getContext}={}) {
  let serial=1;const runtime={source:'native-runtime'},workers=[],events=[],states=[];
  const trial={snapshot:()=>({serial,rules:{ballOn:2}}),fingerprint:()=>String(serial),exportRuntime:()=>runtime};
  const client=DecisionClient.create({getTrial:()=>trial,getState:getState||(snapshot=>({rules:snapshot.rules})),getContext:getContext||(()=>({playerIndex:0})),
    onEvent:(kind,data)=>events.push({kind,data}),onChange:state=>states.push(state),
    workerFactory:()=>{const worker=new FakeWorker();workers.push(worker);return worker;}});
  async function ready(){const worker=workers.at(-1);worker.reply(worker.messages[0],{ready:true});await tick();return worker;}
  return {client,workers,events,states,ready,change:()=>serial++};
}
test('one initialized worker serves consecutive decisions and forwards ordered events and state',async t=>{
  const f=fixture();t.after(()=>f.client.dispose());
  const first=f.client.decide({budgetMs:1000}),worker=await f.ready(),request=worker.messages.at(-1);
  assert.equal(request.type,'decide');assert.equal(request.payload.options.budgetMs,1000);
  worker.emit({type:'event',id:request.id,kind:'plan.check',data:{reason:'initial'}});
  worker.emit({type:'event',id:request.id,kind:'search.complete',data:{counts:{tried:3}}});
  worker.emit({type:'state',id:request.id,state:{phase:'ready',lastDecision:{candidateId:'a'}}});
  const result={candidate:{id:'a'},source:'local'};worker.reply(request,result);
  assert.deepEqual(await first,result);
  const second=f.client.decide();await tick();worker.reply(worker.messages.at(-1),{candidate:{id:'b'}});
  assert.equal((await second).candidate.id,'b');
  assert.equal(f.workers.length,1);assert.deepEqual(worker.messages.map(m=>m.type),['init','decide','decide']);
  assert.deepEqual(f.events,[{kind:'plan.check',data:{reason:'initial'}},{kind:'search.complete',data:{counts:{tried:3}}}]);
  assert.ok(f.states.some(state=>state.phase==='ready'&&state.lastDecision?.candidateId==='a'));
  assert.equal(f.client.getStatus().busy,false);assert.equal(f.client.getStatus().worker,true);
});
test('a changed live position rejects the completed worker decision',async t=>{
  const f=fixture();t.after(()=>f.client.dispose());
  const pending=f.client.decide(),worker=await f.ready(),request=worker.messages.at(-1);
  const rejected=assert.rejects(pending,{code:'stale'});f.change();worker.reply(request,{candidate:{id:'old-position'}});await rejected;
  assert.equal(f.client.getStatus().busy,false);assert.equal(f.client.getStatus().errorClassification,'stale');
  assert.equal(f.events.at(-1).kind,'decision.transport');assert.equal(f.events.at(-1).data.classification,'stale');
});
test('cancelling a special turn terminates pending work and never commits its late response',async t=>{
  const f=fixture(),commits=[],errors=[];t.after(()=>f.client.dispose());
  const manager=f.client.createTurnManager({getPending:()=>({id:'foul'}),commit:(...args)=>commits.push(args),onError:error=>errors.push(error)});
  const pending=manager.run(),worker=await f.ready(),request=worker.messages.at(-1);
  assert.equal(request.type,'turn');assert.deepEqual(request.payload.pending,{id:'foul'});
  manager.cancel();await pending;worker.reply(request,{choice:{id:'late'},kind:'foul',reason:'late',source:'local'});await tick();
  assert.equal(worker.terminations,1);assert.deepEqual(commits,[]);assert.deepEqual(errors,[]);
  assert.equal(manager.getStatus().busy,false);assert.equal(manager.getStatus().failed,false);
});
test('a special turn commits exactly once despite a repeated run and duplicate completion',async t=>{
  const f=fixture(),commits=[],errors=[],turnStates=[];t.after(()=>f.client.dispose());
  const manager=f.client.createTurnManager({getPending:()=>null,commit:(...args)=>commits.push(args),onError:error=>errors.push(error),
    onChange:state=>turnStates.push(state)});
  const pending=manager.run(),worker=await f.ready(),request=worker.messages.at(-1);
  await manager.run();assert.equal(worker.messages.filter(m=>m.type==='turn').length,1);
  worker.emit({type:'turn-state',id:request.id,state:{busy:true,failed:false,phase:'turn-selection',lastResult:null}});
  const result={choice:{id:'place-a',score:3},kind:'placement',reason:'verified',source:'local'};
  worker.reply(request,result);await pending;worker.reply(request,result);await tick();
  assert.deepEqual(commits,[[result.choice,'placement','verified','local']]);assert.deepEqual(errors,[]);
  assert.ok(turnStates.some(state=>state.phase==='turn-selection'));
  assert.equal(manager.getStatus().busy,false);assert.equal(manager.getStatus().lastResult.choiceId,'place-a');
});

test('human shots queue without starting work; worker acknowledgements prune the bounded queue and retain the model',async t=>{
  const f=fixture();t.after(()=>f.client.dispose());
  f.client.recordHumanShot({controller:'local',actor:1});
  for(let i=0;i<70;i++)f.client.recordHumanShot({controller:'human',actor:0,before:{balls:[]}});
  assert.equal(f.workers.length,0);
  const first=f.client.decide(),worker=await f.ready(),request=worker.messages.at(-1);
  assert.equal(request.payload.humanOpponent.observations.length,64);
  const checkpoint={schema:1,lastId:70};
  worker.emit({type:'opponent',id:request.id,throughId:70,checkpoint,profile:{revision:2},observations:[],elapsedMs:.3});
  worker.reply(request,{candidate:{id:'a'}});await first;
  const second=f.client.decide();await tick();const next=worker.messages.at(-1);
  assert.deepEqual(next.payload.humanOpponent.observations,[]);assert.deepEqual(next.payload.humanOpponent.checkpoint,checkpoint);
  worker.reply(next,{candidate:{id:'b'}});await second;
  assert.equal(f.events.find(e=>e.kind==='opponent.update').data.discardedObservations,6);
});

test('a frame boundary keeps accumulated evidence and freezes the latest profile for the next frame',async t=>{
  const f=fixture();t.after(()=>f.client.dispose());
  const first=f.client.decide(),worker=await f.ready(),request=worker.messages.at(-1);
  const profile={kind:'player-profile',revision:5},checkpoint={schema:2,lastId:8};
  worker.emit({type:'opponent',id:request.id,throughId:8,checkpoint,profile,frameProfile:{revision:1},observations:[],elapsedMs:1});
  worker.reply(request,{candidate:{id:'a'}});await first;
  f.client.resetExperience();f.client.recordMatch({humanScore:10,aiScore:20,difficulty:'matched'});
  const next=f.client.decide();await tick();const message=worker.messages.at(-1);
  assert.deepEqual(message.payload.humanOpponent.checkpoint,checkpoint);
  assert.deepEqual(message.payload.humanOpponent.frameProfile,profile);
  assert.ok(message.payload.humanOpponent.balance>0);
  worker.reply(message,{candidate:{id:'b'}});await next;
});

const strokeInput=()=>({observation:{actor:0,controller:'human',guideMode:'native',before:{balls:[],rules:{}},
  stroke:[],power:.3,potted:[1],thinkMs:8000},table:{},after:{balls:[],rules:{}},actor:0,result:{foulCode:0,score:1}});
const strokeResult={intent:{reason:'no-clear-direct-attack'},potSuccess:null,snookered:false,planCompliance:null};

test('restoration gates worker work and reassigns queued human IDs beyond the checkpoint',async t=>{
  let restore;const worker=new FakeWorker(),saved={checkpoint:{schema:2,lastId:159},profile:{revision:1272},balance:.12};
  const client=DecisionClient.create({loadProfile:()=>new Promise(resolve=>restore=resolve),workerFactory:()=>worker,
    getTrial:()=>({snapshot:()=>({}),fingerprint:()=>'',exportRuntime:()=>({})}),getState:()=>({}),getContext:()=>({})});
  t.after(()=>client.dispose());client.recordHumanShot({controller:'human',actor:0});
  const pending=client.decide();await tick();assert.equal(worker.messages.length,0);
  restore(saved);await tick();worker.reply(worker.messages[0],{ready:true});await tick();
  const request=worker.messages.at(-1),input=request.payload.humanOpponent;
  assert.deepEqual(input.checkpoint,saved.checkpoint);assert.equal(input.observations[0].id,160);
  assert.equal(input.balance,.12);assert.deepEqual(input.frameProfile,saved.profile);
  worker.reply(request,{candidate:{id:'a'}});await pending;
});

test('stroke analysis starts without native initialization and reaches the next decision before queue release',async t=>{
  const f=fixture();t.after(()=>f.client.dispose());
  const input=strokeInput(),analysis=f.client.analyzeStroke(input),worker=f.workers[0];
  assert.deepEqual(worker.messages.map(message=>message.type),['analyze-stroke']);
  const decision=f.client.decide();assert.equal(worker.messages.length,1);
  input.observation.potted.push(2);
  worker.reply(worker.messages[0],strokeResult);assert.deepEqual(await analysis,strokeResult);await tick();
  assert.equal(worker.messages.at(-1).type,'init');
  worker.reply(worker.messages.at(-1),{ready:true});await tick();
  const request=worker.messages.at(-1),observations=request.payload.humanOpponent.observations;
  assert.equal(request.type,'decide');assert.equal(observations.length,1);
  assert.deepEqual(observations[0].intent,strokeResult.intent);assert.equal(observations[0].intentSchema,1);
  assert.deepEqual(observations[0].potted,[1]);assert.equal(observations[0].points,1);
  assert.deepEqual(observations[0].after,input.after);assert.equal(observations[0].thinkMs,8000);
  worker.reply(request,{candidate:{id:'new'}});await decision;
});

test('a cancelled decision cannot terminate the preceding analysis or discard queued analysis',async t=>{
  const f=fixture();t.after(()=>f.client.dispose());
  const first=f.client.analyzeStroke(strokeInput()),worker=f.workers[0],request=worker.messages[0];
  const old=f.client.decide(),rejected=assert.rejects(old,{code:'cancelled'});
  const second=f.client.analyzeStroke(strokeInput());f.client.cancel();await rejected;
  assert.equal(worker.terminations,0);
  worker.reply(request,strokeResult);await first;await tick();
  const next=worker.messages.at(-1);assert.equal(next.type,'analyze-stroke');assert.notEqual(next.id,request.id);
  worker.reply(next,strokeResult);await second;
  assert.equal(worker.messages.length,2);
});

test('cancelling running search preserves waiting analyses and rejects late responses from the old worker',async t=>{
  const f=fixture();t.after(()=>f.client.dispose());
  const old=f.client.decide(),worker=await f.ready(),request=worker.messages.at(-1);
  const rejected=assert.rejects(old,{code:'cancelled'}),analysis=f.client.analyzeStroke(strokeInput());
  f.client.cancel();await rejected;await tick();
  const replacement=f.workers.at(-1),next=replacement.messages[0];
  assert.notEqual(replacement,worker);assert.equal(next.type,'analyze-stroke');
  worker.emit({type:'state',id:null,state:{phase:'old-worker'}});
  worker.reply(request,{candidate:{id:'cancelled'}});
  assert.notEqual(f.client.getStatus().phase,'old-worker');
  replacement.reply(next,strokeResult);await analysis;
});

test('failed analysis retains the human shot without cached intent for normal model inference',async t=>{
  const f=fixture();t.after(()=>f.client.dispose());
  const analysis=f.client.analyzeStroke(strokeInput()),worker=f.workers[0],request=worker.messages[0];
  const rejected=assert.rejects(analysis,{code:'analysis-failure'}),decision=f.client.decide();
  worker.emit({type:'error',id:request.id,error:{code:'analysis-failure',message:'classification unavailable'}});
  await rejected;await tick();worker.reply(worker.messages.at(-1),{ready:true});await tick();
  const next=worker.messages.at(-1),observations=next.payload.humanOpponent.observations;
  assert.equal(observations.length,1);assert.equal(observations[0].intent,undefined);assert.equal(observations[0].intentSchema,undefined);
  assert.deepEqual(observations[0].before,strokeInput().observation.before);
  worker.reply(next,{candidate:{id:'fallback'}});await decision;
});

test('permanent dispose rejects running and queued analyses exactly once',async()=>{
  const f=fixture(),first=f.client.analyzeStroke(strokeInput()),second=f.client.analyzeStroke(strokeInput());
  const checks=[assert.rejects(first,{code:'cancelled'}),assert.rejects(second,{code:'cancelled'})];
  const worker=f.workers[0],request=worker.messages[0];f.client.dispose({permanent:true});await Promise.all(checks);
  worker.reply(request,strokeResult);await tick();
  assert.equal(worker.terminations,1);assert.equal(worker.messages.length,1);
  await assert.rejects(f.client.analyzeStroke(strokeInput()),{code:'cancelled'});
  assert.equal(f.workers.length,1);
});

test('default dispose rejects pending analysis and lets the same client initialize the next frame',async t=>{
  const f=fixture();t.after(()=>f.client.dispose());
  const analysis=f.client.analyzeStroke(strokeInput()),old=f.workers[0],rejected=assert.rejects(analysis,{code:'cancelled'});
  old.reply(old.messages[0],strokeResult);
  f.client.dispose();
  const decision=f.client.decide();await rejected;await tick();
  const worker=f.workers.at(-1);assert.notEqual(worker,old);assert.equal(old.terminations,1);
  assert.equal(worker.messages[0].type,'init');worker.reply(worker.messages[0],{ready:true});await tick();
  const request=worker.messages.at(-1);assert.equal(request.type,'decide');
  assert.equal(request.payload.humanOpponent.observations.length,1);
  assert.equal(request.payload.humanOpponent.observations[0].intent,undefined);
  worker.reply(request,{candidate:{id:'next-frame'}});assert.equal((await decision).candidate.id,'next-frame');
});

test('queued decisions keep their submitted table and context while reading the completed human analysis',async t=>{
  let scope='submitted';
  const f=fixture({getState:snapshot=>({rules:snapshot.rules,scope}),getContext:()=>({playerIndex:0,scope})});
  t.after(()=>f.client.dispose());
  const analysis=f.client.analyzeStroke(strokeInput()),worker=f.workers[0],decision=f.client.decide();
  scope='changed';worker.reply(worker.messages[0],strokeResult);await analysis;await tick();
  worker.reply(worker.messages.at(-1),{ready:true});await tick();
  const request=worker.messages.at(-1);
  assert.equal(request.payload.state.scope,'submitted');assert.equal(request.payload.context.scope,'submitted');
  assert.equal(request.payload.humanOpponent.observations.length,1);
  worker.reply(request,{candidate:{id:'consistent'}});await decision;
});

test('pacing survives worker replacement and shortlist evidence is delivered once per request',async t=>{
  const f=fixture();t.after(()=>f.client.dispose());
  f.client.setPacing({sliceMs:4,delayMs:8});
  const decision=f.client.decide(),worker=f.workers[0];
  assert.deepEqual(worker.messages[0],{type:'control',method:'setPacing',args:[{sliceMs:4,delayMs:8}]});
  worker.reply(worker.messages.find(m=>m.type==='init'),{ready:true});await tick();
  const request=worker.messages.at(-1),candidates=[{id:'a',evidence:{samples:12}}];
  worker.emit({type:'event',id:request.id,kind:'search.complete',data:{candidates}});
  worker.emit({type:'result',id:request.id,shortlistFromSearch:true,result:{candidate:{id:'a'}}});
  assert.deepEqual((await decision).shortlist,candidates);
  assert.equal(f.events.filter(e=>e.kind==='search.complete').length,1);
  f.client.dispose();
  const next=f.client.decide();await tick();const replacement=f.workers.at(-1);
  assert.deepEqual(replacement.messages[0],worker.messages[0]);
  replacement.reply(replacement.messages.find(m=>m.type==='init'),{ready:true});await tick();
  replacement.reply(replacement.messages.at(-1),{candidate:{id:'b'}});await next;
});
