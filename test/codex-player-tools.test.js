const test=require('node:test'),assert=require('node:assert/strict');
const Tools=require('../src/codex-player-tools');
const Geometry=require('../src/search-geometry');
const Skill=require('../src/shot-skill');
const TurnOptions=require('../src/turn-options');
const Core=require('../src/rules-core');
const Search=require('../src/candidate-search');
const clone=value=>structuredClone(value);
function makeSnapshot(overrides={}) {
  return {sceneId:'test',serial:{evolution:1},rules:{ballOn:2,playerIndex:0,nRounds:1,scores:[0,0],...overrides},
    balls:[{i:0,n:0,r:.026,active:true,x:0,y:.026,z:1},
      ...Array.from({length:6},(_,i)=>({i:i+1,n:1,r:.026,active:true,x:(i-2.5)*.22,y:.026,z:-.3-Math.abs(i-2.5)*.18})),
      {i:7,n:7,r:.026,active:true,x:.65,y:.026,z:1.4}]};
}
function setup({rules={},budget,initialMode,simulate}={}) {
  let live=makeSnapshot(rules),calls=[];
  const state=s=>({balls:clone(s.balls),rules:clone(s.rules),scores:clone(s.rules.scores),remainingPoints:75,
    bounds:{minX:-1,maxX:1,minZ:-2,maxZ:2},pockets:[{x:-1,z:-2},{x:1,z:-2},{x:-1,z:0},{x:1,z:0},{x:-1,z:2},{x:1,z:2}],
    dArea:{center:{x:0,y:.026,z:1},arcDir:{x:0,z:1},diameterDir:{x:1,z:0},radius:.4},
    touching:Core.touchingStatus({balls:s.balls,...s.rules})});
  const result=(snapshot,shot,opts)=>{
    const balls=clone(snapshot.balls),nextRules={...snapshot.rules,playerIndex:1-snapshot.rules.playerIndex,nRounds:snapshot.rules.nRounds+1};
    return {status:'complete',stale:false,snapshot:clone(live),nextSnapshot:{...clone(snapshot),rules:nextRules,balls},nextBalls:balls,
      adjudication:{score:0,foulCode:0,nextBallOn:2,continueBreak:false},potted:[],firstHits:[1],stroke:[1,2,3,4,5,6,7,8],
      simulatedSeconds:2,compiled:{actual:{power:shot.power}},trace:[{t:0,x:0,y:.026,z:1},{t:2,x:.1,y:.026,z:.7}],contacts:[],
      score:999,ranking:[1],features:{recommendation:'MUST NEVER LEAK'}};
  };
  const trial={snapshot:()=>clone(live),cancel(){},getStatus:()=>({busy:false}),
    async simulateScenario(scenario,shot,opts) {calls.push({scenario:clone(scenario),shot:clone(shot),opts});return simulate?simulate(scenario,shot,opts,result):result({...clone(live),...scenario},shot,opts);},
    async simulateFrom(parent,shot,opts) {calls.push({parent,shot:clone(shot),opts});return result(parent.nextSnapshot,shot,opts);}};
  const geometry=Geometry,turnOptions=TurnOptions.create({geometry,core:Core});
  const tools=Tools.create({snapshot:live,getTrial:()=>trial,getState:state,geometry,skill:Skill,turnOptions,budget,initialMode,
    random:()=>.5,policy:{evaluate:()=>({score:9876,features:{secretRank:1},recommendation:'HIDDEN'})}});
  return {tools,trial,calls,state,mutate:()=>{live.serial.evolution++;}};
}
async function firstCandidate(tools,extra={}) {
  const routes=await tools.call('routes');
  const route=routes.routes.find(r=>r.tactic==='safety')||routes.routes[0];
  return (await tools.call('trial',{routeId:route.id,count:1,...extra})).candidates[0];
}
test('tool definitions match the exposed model surface and use structured schemas',()=>{
  assert.deepEqual(Tools.toolDefinitions.map(d=>d.name),Tools.toolNames);
  for(const definition of Tools.toolDefinitions)assert.equal(definition.inputSchema.additionalProperties,false);
});
test('neutral browsing covers every legal target beyond the legacy four-candidate shortlist',async()=>{
  const {tools}=setup();const routes=await tools.call('routes');
  assert.deepEqual([...new Set(routes.routes.map(r=>r.targetId))],[1,2,3,4,5,6]);
  assert.ok(routes.routes.length>4);assert.ok(routes.routes.every(r=>!('priority' in r)&&!('score' in r)));
  const target=routes.routes.find(r=>r.targetId===6);
  const tested=await tools.call('trial',{routeId:target.id,count:1});
  assert.equal(tested.candidates[0].targetId,6);
});
test('all public paths omit nested local scores, ranking and recommendations, preserving objective scores',async()=>{
  const {tools}=setup(),c=await firstCandidate(tools);
  const responses=[tools.observation(),await tools.call('inspect',{candidateId:c.id,trajectory:true}),
    await tools.call('sample',{candidateId:c.id,count:2,positions:true}),await tools.call('query',{routes:true})];
  const output=JSON.stringify(responses);
  for(const privateValue of ['"score":9876','"score":999','secretRank','MUST NEVER LEAK','HIDDEN','"ranking"','"features"','"priority"'])assert.ok(!output.includes(privateValue),privateValue);
  assert.equal(responses[1].outcome.score,0);assert.equal(responses[2].candidate.sampling.count,2);
  const audit=tools.hiddenAudit();assert.equal(audit.evaluations[0].evaluation.score,9876);
  assert.equal(audit.candidates[0].samples.length,2);
  assert.deepEqual(tools.resolve(c.id).skill,Skill.describe(setup().state(makeSnapshot()),tools.resolve(c.id),'strong'));
});
test('branch trials use the real endpoint and actor; hypothetical IDs cannot execute at root',async()=>{
  const {tools,calls}=setup(),root=await firstCandidate(tools);
  assert.equal(root.outcome.nextActor,1);
  const obs=await tools.call('observe',{parentId:root.id});assert.equal(obs.rules.playerIndex,1);
  const routes=await tools.call('routes',{parentId:root.id});
  const next=(await tools.call('branch',{parentId:root.id,routeId:routes.routes[0].id,count:1})).candidates[0];
  assert.equal(next.outcome.actor,1);assert.equal(next.executable,false);assert.ok(calls[1].parent);
  assert.throws(()=>tools.resolve(next.id),{code:'branch-not-executable'});
  const inspected=await tools.call('inspect',{candidateId:root.id});assert.deepEqual(inspected.verifiedContinuationIds,[next.id]);
});
test('stale table rejects tool calls and previously verified final candidate',async()=>{
  const {tools,mutate}=setup(),c=await firstCandidate(tools);mutate();
  await assert.rejects(tools.call('routes'),{code:'stale'});assert.throws(()=>tools.resolve(c.id),{code:'stale'});
});
test('call and simulation budgets count actual tool and physics use',async()=>{
  const {tools}=setup({budget:{calls:3,trials:1}}),c=await firstCandidate(tools);
  await assert.rejects(tools.call('sample',{candidateId:c.id,count:1}),{code:'trial-budget'});
  assert.equal(tools.usage().trials,1);assert.equal(tools.usage().calls,3);
  await assert.rejects(tools.call('observe'),{code:'call-budget'});
  assert.equal(tools.resolve(c.id).id,c.id);
});
test('model mode controls default trial tactic and preserves all legal routes',async()=>{
  const {tools}=setup();await tools.call('set_mode',{mode:'defensive'});
  let trial=await tools.call('trial',{count:1});assert.equal(trial.candidates[0].tactic,'safety');
  await tools.call('set_mode',{mode:'attacking'});trial=await tools.call('trial',{count:1});assert.equal(trial.candidates[0].tactic,'attack');
  const result=await tools.call('set_mode',{mode:'hit-and-run'});assert.equal(result.algorithmStyle,'balanced');
  assert.equal(tools.observation().mode,'hit-and-run');assert.equal((await tools.call('routes')).routes.some(r=>r.tactic==='safety'),true);
  await assert.rejects(tools.call('set_mode',{mode:'superhuman'}),{code:'invalid-mode'});
});
test('prepare-turn supports all free-ball nominees and placement then invalidates previous candidates',async()=>{
  const {tools,calls}=setup({rules:{inHand:2,freeBallAvailable:true,freeBallDeclined:true}});
  assert.deepEqual(tools.observation().turnOptions.freeBallNominees,[7]);
  const old=await firstCandidate(tools);
  const obs=tools.observation(),position=obs.turnOptions.placements[0];
  await tools.call('prepare_turn',{placementId:position.id,freeBallNominee:7});
  assert.throws(()=>tools.resolve(old.id),{code:'unknown-candidate'});
  const fresh=await firstCandidate(tools),resolved=tools.resolve(fresh.id);
  assert.equal(resolved.draftSnapshot.rules.freeBallNominee,7);assert.equal(fresh.targetId,7);
  assert.equal(calls.at(-1).scenario.cuePosition.x,position.x);
  assert.equal(resolved.snapshot.balls[0].x,position.x);
});
test('fouls and incomplete trials remain inspectable but cannot be selected or branched',async()=>{
  const {tools}=setup({simulate:(snapshot,shot,opts,result)=>({...result(snapshot,shot,opts),
    adjudication:{score:-4,foulCode:2,nextBallOn:2,continueBreak:false},nextSnapshot:undefined})});
  const c=await firstCandidate(tools);assert.equal(c.executable,false);assert.equal(c.outcome.penalty,4);
  assert.throws(()=>tools.resolve(c.id),{code:'illegal-candidate'});
  await assert.rejects(tools.call('branch',{parentId:c.id,count:1}),{code:'no-continuation'});
});
test('optional local search audit retains full accepted pool without changing output or local selection',async()=>{
  const snap={serial:{evolution:1},rules:{ballOn:2,playerIndex:0,nRounds:0}};
  const seeds=Array.from({length:6},(_,i)=>({kind:'attack',targetIndex:i+1,pocketIndex:0,shot:{direction:{x:1,z:0},power:.2+i*.05}}));
  const trial={snapshot:()=>clone(snap),getStatus:()=>({busy:false}),simulate:async()=>({status:'complete',stale:false,snapshot:clone(snap),
    potted:[1],nextBalls:[{i:0,n:0,x:0,y:0,z:0}],adjudication:{score:1,foulCode:0,nextBallOn:252,continueBreak:true}})};
  const search=Search.create({getTrial:()=>trial,getState:s=>({rules:s.rules}),geometry:{generate:()=>seeds,evaluate:(_s,c)=>({score:c.targetIndex,features:{}})}});
  let audit;const withAudit=await search.run({budgetMs:1000,riskSamples:0,onAudit:a=>audit=a});
  const without=await search.run({budgetMs:1000,riskSamples:0});
  assert.equal(audit.accepted.length,6);assert.equal(audit.outcomes.length,6);
  assert.deepEqual(withAudit.candidates,without.candidates);assert.equal(withAudit.selected.id,without.selected.id);
  audit.accepted[0].shot.power=999;assert.notEqual(withAudit.selected.shot.power,999);
});
