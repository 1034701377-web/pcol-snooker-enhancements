const test=require('node:test'),assert=require('node:assert/strict');
const Search=require('../src/candidate-search');
const seed=(kind,power=.2)=>({kind,targetIndex:1,label:kind,priority:1,
  shot:{direction:{x:1,z:0},power,side:0,vertical:0,elevation:0}});
const snapshot=()=>({serial:{evolution:1},rules:{ballOn:2,nRounds:0,playerIndex:0}});
const result=(overrides={})=>({status:'complete',stale:false,snapshot:snapshot(),potted:[1],firstHits:[1],
  nextBalls:[{n:0,x:0,y:0,z:0}],stroke:[1,2,3,4,5,6,7,8],compiled:{actual:{}},
  adjudication:{score:1,foulCode:0,nextBallOn:252,continueBreak:true},...overrides});
function setup(seeds,simulate,cancel=()=>{}) {
  const trial={snapshot,simulate,cancel,getStatus:()=>({busy:false})};
  const geometry={generate:()=>seeds,evaluate:()=>({score:10,features:{}})};
  return Search.create({getTrial:()=>trial,getState:s=>({rules:s.rules}),geometry});
}
test('settled legal outcomes are classified by result, including misses; repeated strokes reuse trials',async()=>{
  let calls=0;
  const outputs=[result({status:'incomplete'}),result({adjudication:{score:-4,foulCode:2}}),result({potted:[]}),result()];
  const search=setup([seed('attack',.1),seed('attack',.2),seed('attack',.3),seed('attack',.4),seed('escape',.4)],async()=>outputs[calls++]);
  const found=await search.run({budgetMs:1000});
  assert.equal(calls,4);assert.equal(found.counts.reused,1);
  assert.equal(found.candidates.length,2);assert.ok(found.candidates.some(c=>c.shot.power===.4));
});
test('deadline cancels an in-flight trial but keeps earlier verified choices',async()=>{
  let calls=0,rejectPending,cancelled=false;
  const search=setup([seed('attack',.2),seed('escape',.3)],()=>++calls===1?Promise.resolve(result()):new Promise((_,reject)=>{rejectPending=reject;}),()=>{cancelled=true;rejectPending(new Error('Trial cancelled'));});
  const found=await search.run({budgetMs:100});
  assert.equal(found.status,'budget-exhausted');assert.equal(cancelled,true);
  assert.equal(found.candidates.length,1);assert.equal(search.getStatus().busy,false);
});
test('stale results are discarded and configured budgets cannot exceed 90 seconds',async()=>{
  const search=setup([seed('attack')],async()=>result({stale:true}));
  const found=await search.run({budgetMs:200000});
  assert.equal(found.status,'stale');assert.equal(found.budgetMs,90000);assert.deepEqual(found.candidates,[]);
});
test('colour nomination is passed before trials and separates identical strokes in the cache',async()=>{
  const nominations=[],snap=()=>({...snapshot(),rules:{...snapshot().rules,ballOn:252}});
  const trial={snapshot:snap,getStatus:()=>({busy:false}),cancel(){},simulate:async(shot,options)=>{
    nominations.push(options.nominatedColour);
    return result({snapshot:snap(),adjudication:{score:0,foulCode:0,nextBallOn:2,continueBreak:false,ballOnUsed:options.nominatedColour}});
  }};
  const geometry={generate:()=>[2,3].map(n=>({...seed('escape'),nominatedColour:n})),evaluate:()=>({score:1,features:{}})};
  const search=Search.create({getTrial:()=>trial,getState:s=>({rules:s.rules}),geometry});
  const found=await search.run();
  assert.deepEqual(nominations,[2,3]);assert.equal(found.candidates.length,2);
  assert.deepEqual(found.candidates.map(c=>c.outcome.nominatedColour),[2,3]);
});
test('empty initial shortlist expands recovery and keeps a zero-point legal safety',async()=>{
  let calls=0;
  const trial={snapshot,getStatus:()=>({busy:false}),cancel(){},simulate:async()=>++calls===1?
    result({adjudication:{score:-4,foulCode:2}}):result({potted:[],adjudication:{score:0,foulCode:0,nextBallOn:2,continueBreak:false}})};
  const geometry={generate:()=>[seed('attack')],generateRecovery:()=>[seed('escape',.4)],evaluate:()=>({score:-2,features:{}})};
  const search=Search.create({getTrial:()=>trial,getState:s=>({rules:s.rules}),geometry});
  const found=await search.run();
  assert.equal(found.counts.recovery,1);assert.equal(found.counts.reasons.foul,1);
  assert.equal(found.candidates[0].kind,'escape');assert.equal(found.candidates[0].outcome.score,0);
});
test('risk trials rank actual fouls and misses without replacing the nominal playable stroke',async()=>{
  let calls=0;
  const nominal=result(),miss=result({potted:[],adjudication:{score:0,foulCode:0,nextBallOn:2,continueBreak:false}});
  const trial={snapshot,getStatus:()=>({busy:false}),cancel(){},simulate:async()=>[nominal,
    result({adjudication:{score:-4,foulCode:2}}),miss][calls++]};
  const geometry={generate:()=>[seed('attack')],evaluate:(_s,_c,r)=>({score:r.adjudication.score>0?20:r.adjudication.score<0?-4:-10,features:{}})};
  const skill={describe:()=>({level:'strong'}),perturb:shot=>({...shot,power:.21})};
  const search=Search.create({getTrial:()=>trial,getState:s=>({rules:s.rules}),geometry,skill});
  const found=await search.run({riskSamples:2}),c=found.candidates[0];
  assert.equal(c.risk.samples,2);assert.equal(c.risk.foulRate,.5);assert.equal(c.risk.potRate,0);
  assert.ok(c.score<0);assert.equal(c.shot.power,.2);assert.deepEqual(c.stroke,nominal.stroke);
  assert.equal(c.evidence.nominal.scoreBeforeBranches,20);
  assert.deepEqual(c.evidence.samples.map(s=>[s.legal,s.penalty,s.scoreBeforeBranches]),[[false,4,-4],[true,0,-10]]);
  assert.equal(c.evidence.aggregation.finalScore,c.score);
  assert.equal(c.evidence.aggregation.mean, -7);
});
test('continuation trials reuse the originating result and affect final ranking',async()=>{
  const roots=[],parents=[];
  const trial={snapshot,getStatus:()=>({busy:false}),cancel(){},simulate:async()=>{
    const r=result();roots.push(r);return r;
  },simulateFrom:async(parent)=>{parents.push(parent);return result();}};
  const geometry={generate:()=>[seed('attack',.2),seed('attack',.4)],evaluate:()=>({score:10,features:{}})};
  const continuation={evaluate:async({candidate,result:parent,simulateFrom})=>{
    await simulateFrom(parent,seed('attack'));
    return {scoreDelta:candidate.shot.power===.4?20:0,summary:{chainVerified:true,trials:1,coverage:'covered'}};
  }};
  const search=Search.create({getTrial:()=>trial,getState:s=>({rules:s.rules}),geometry,continuation});
  const found=await search.run();
  assert.equal(found.candidates[0].shot.power,.4);assert.equal(found.candidates[0].plan.chainVerified,true);
  assert.equal(found.counts.branchTrials,2);assert.deepEqual(parents,roots);
  assert.equal('nextSnapshot' in found.candidates[0],false);
});
test('a development seed label is not evidence of achieved development',async()=>{
  const ordinary=seed('attack',.2),dev={...seed('attack',.5),development:{clusterIds:[2,3],entryIndex:2}};
  let insured=false;
  const trial={snapshot,getStatus:()=>({busy:false}),cancel(){},simulateFrom:async()=>result(),
    simulate:async()=>result({contacts:[{ballIndex:1},{ballIndex:2}]})};
  const geometry={generate:()=>[ordinary],evaluate:()=>({score:10,features:{freedRedIds:[2]}})};
  const continuation={evaluate:async({candidate})=>({scoreDelta:candidate.development?40:0,summary:{insuranceVerified:insured}})};
  const search=Search.create({getTrial:()=>trial,getState:s=>({rules:s.rules}),geometry,continuation,development:{generate:()=>[dev]}});
  assert.equal((await search.run()).candidates.some(c=>c.effect==='development'),false);
  insured=true;assert.equal((await search.run()).candidates.some(c=>c.effect==='development'),false);
});
test('stale continuation clears the shortlist instead of keeping a nominal root shot',async()=>{
  const trial={snapshot,getStatus:()=>({busy:false}),cancel(){},simulate:async()=>result(),simulateFrom:async()=>result({stale:true})};
  const geometry={generate:()=>[seed('safety')],evaluate:()=>({score:0,features:{}})};
  const continuation={evaluate:async({result:parent,simulateFrom})=>{await simulateFrom(parent,seed('attack'));return {scoreDelta:0,summary:{}};}};
  const search=Search.create({getTrial:()=>trial,getState:s=>({rules:s.rules}),geometry,continuation});
  const found=await search.run();assert.equal(found.status,'stale');assert.deepEqual(found.candidates,[]);
});
test('mixed continuation coverage compares common shallow values, never missing zero against terminal loss',async()=>{
  const trial={snapshot,getStatus:()=>({busy:false}),cancel(){},simulate:async()=>result(),simulateFrom:async()=>result()};
  const geometry={generate:()=>[seed('attack',.2),seed('attack',.4)],evaluate:(_s,c)=>({score:c.shot.power===.2?10:9,features:{}})};
  const continuation={evaluate:async({candidate})=>({scoreDelta:candidate.shot.power===.2?-100000:0,
    summary:{trials:1,coverage:candidate.shot.power===.2?'covered':'unknown'}})};
  const found=await Search.create({getTrial:()=>trial,getState:s=>({rules:s.rules}),geometry,continuation}).run();
  assert.equal(found.selected.shot.power,.2);
  assert.equal(found.selected.score,10);assert.equal(found.selected.evidence.comparison.basis,'common-nominal');
  assert.equal(found.candidates.find(c=>c.shot.power===.4).horizon,'unknown');
});
test('visit plans propose alternatives without a primary-failure gate',async()=>{
  const trial={snapshot,getStatus:()=>({busy:false}),cancel(){},simulate:async()=>result()};
  const geometry={generate:()=>[seed('attack')],evaluate:()=>({score:10,features:{}})};
  const primaryIntent={task:'position',targetId:1},fallbackIntent={task:'contain',targetId:1};
  const brain={analyze:()=>({}),normalizePlan:()=>({primaryIntent,fallbackIntent}),directed:(_s,_seed,i)=>[seed('attack',i.task==='position'?.2:.4)],
    assess:(_s,_c,_r,i)=>({met:i.task==='contain',scoreDelta:0,features:{intentMet:i.task==='contain'}})};
  const found=await Search.create({getTrial:()=>trial,getState:s=>({rules:s.rules}),geometry,brain}).run();
  assert.equal(found.searchIntent.used,'unified');assert.equal(found.searchIntent.fallbackTriggered,false);
  assert.ok(found.candidates.some(c=>c.intent.task==='contain'));
  assert.ok(found.candidates.some(c=>c.intent.task==='position'));
});

test('unsuccessful execution does not exclude independently proposed alternatives',async()=>{
  const trial={snapshot,getStatus:()=>({busy:false}),cancel(){},simulate:async shot=>result({power:shot.power})};
  const geometry={generate:()=>[],evaluate:(_s,c)=>({score:10-c.shot.power,features:{}})};
  const primaryIntent={task:'position',targetId:1},fallbackIntent={task:'contain',targetId:1};
  const brain={analyze:()=>({}),normalizePlan:()=>({primaryIntent,fallbackIntent}),
    directed:(_s,_seeds,i)=>(i.task==='position'?[.2,.3,.4]:[.5]).map(p=>seed('attack',p)),
    assess:(_s,_c,r,i)=>{const met=i.task==='contain'||Math.abs(r.power*10-Math.round(r.power*10))<1e-8;
      return {met,scoreDelta:0,features:{intentMet:met}};}};
  const skill={describe:()=>({}),perturb:shot=>({...shot,power:shot.power+.001})};
  const found=await Search.create({getTrial:()=>trial,getState:s=>({rules:s.rules}),geometry,brain,skill}).run({riskSamples:2});
  assert.equal(found.searchIntent.fallbackTriggered,false);
  assert.equal(found.searchIntent.achieved,false);assert.equal(found.selected.intent.task,'position');
  assert.ok(found.candidates.some(c=>c.intent.task==='contain')); // fallback contributes evidence, not mandatory priority
});

test('actual red-to-colour position keeps the visit plan, while position loss replans',()=>{
  const geometry=require('../src/search-geometry'),brain=require('../src/tactical-brain');
  const ball=(i,n,x,z)=>({i,n,x,z,r:.026,active:true});
  let state={balls:[ball(0,0,-.5,0),ball(1,1,-.2,.4),ball(2,7,.3,.4),ball(3,1,.7,-.3)],
    rules:{ballOn:2,playerIndex:0},scores:[0,0],pockets:[{x:-1,z:1},{x:1,z:1},{x:1,z:-1}],bounds:{minX:-1,maxX:1,minZ:-1,maxZ:1}};
  const brief=brain.analyze(state,geometry),intent=brief.defaultPrimary,sector=brief.sectors.find(s=>s.id===intent.sectorId);
  const nextBalls=state.balls.filter(b=>b.i!==intent.targetId).map(b=>b.n===0?{...b,...sector.centre}:b);
  const assessed=brain.assess(state,{}, {nextBalls,potted:[intent.targetId],adjudication:{score:1,nextBallOn:252,continueBreak:true},
    trace:[{x:sector.centre.x-sector.axis.x*.1,z:sector.centre.z-sector.axis.z*.1},sector.centre]},intent,geometry,brief);
  state={...state,balls:nextBalls,rules:{...state.rules,ballOn:252}};
  const search=Search.create({getTrial:()=>({snapshot:()=>({})}),getState:()=>state,geometry,brain});
  const previous={primaryIntent:intent,fallbackIntent:brief.defaultFallback,actor:0,objective:'build',expectedNext:assessed.expectedNext};
  const context={lastOutcome:{actor:0,score:1,foulCode:0}},continued=search.preparePlan(previous,context);
  assert.equal(continued.needsReplan,false);assert.equal(continued.continuedPlan.primaryIntent.targetId,intent.nextBallId);
  state.balls=state.balls.map(b=>b.n===0?{...b,x:-.95,z:-.95}:b);
  assert.equal(search.preparePlan(previous,context).needsReplan,false); // still a real route outside the old sector
  state.balls=state.balls.filter(b=>b.i!==previous.expectedNext.targetId);
  assert.equal(search.preparePlan(previous,context).reason,'position-lost');
});
test('search reuses root evaluation and defers next-plan generation until finalists are known',async()=>{
  const planOptions=[],intent={task:'position',targetId:1},expectedNext={targetId:2};let roots=0;
  const trial={snapshot,getStatus:()=>({busy:false}),cancel(){},simulate:async()=>result()};
  const geometry={generate:()=>[seed('attack')]};
  const policy={analyze:()=>({}),createEvaluator:()=>{roots++;return()=>({score:10,features:{effect:'attack'}});},
    evaluate:()=>assert.fail('root evaluator was bypassed'),classify:()=>assert.fail('effect was evaluated twice')};
  const brain={analyze:()=>({}),normalizePlan:()=>({primaryIntent:intent,fallbackIntent:intent}),
    directed:(_s,seeds)=>seeds,assess:(_s,_c,_r,_i,_g,_b,options)=>{
      planOptions.push(options.expectedNext);return {met:true,scoreDelta:0,features:{intentMet:true},expectedNext:options.expectedNext?expectedNext:null};
    }};
  const skill={describe:()=>({}),perturb:shot=>({...shot,power:shot.power+.01})};
  const search=Search.create({getTrial:()=>trial,getState:s=>({rules:s.rules}),geometry,policy,brain,skill});
  const found=await search.run({riskSamples:2});
  assert.equal(roots,1);assert.deepEqual(planOptions,[false,false,false,true]);
  assert.deepEqual(found.selected.expectedNext,expectedNext);assert.equal(found.selected.risk.potRate,1);
});

test('two-way shot with safe miss discounts downside risk and strong pot beats zero-point contain fallback',async()=>{
  let calls=0;
  const pot=result({adjudication:{score:7,foulCode:0,nextBallOn:2,continueBreak:true}});
  const safeMiss=result({potted:[],adjudication:{score:0,foulCode:0,nextBallOn:2,continueBreak:false}});
  const trial={snapshot,getStatus:()=>({busy:false}),cancel(){},simulate:async shot=>shot.power<.35?(calls++<2?pot:safeMiss):safeMiss};
  const geometry={generate:()=>[seed('attack',.25),seed('safety',.5)],evaluate:(_s,_c,r)=>({score:r.adjudication.score>0?9:1.5,features:{safeMiss:r.adjudication.score===0,twoWayPotential:r.adjudication.score>0}})};
  const primaryIntent={task:'position',targetId:1},fallbackIntent={task:'contain',targetId:1};
  const brain={analyze:()=>({}),normalizePlan:()=>({primaryIntent,fallbackIntent}),
    directed:(_s,_seeds,i)=>[i.task==='position'?seed('attack',.25):seed('safety',.5)],
    assess:(_s,_c,r,i)=>({met:i.task==='contain'&&r.adjudication.score===0,scoreDelta:0,features:{intentMet:i.task==='contain'&&r.adjudication.score===0}})};
  const skill={describe:()=>({}),perturb:shot=>({...shot,power:shot.power+.01})};
  const found=await Search.create({getTrial:()=>trial,getState:s=>({rules:s.rules}),geometry,brain,skill}).run({riskSamples:2});
  assert.equal(found.selected.kind,'attack');
  assert.equal(found.selected.risk.twoWay,true);
});


test('a scoring return on the same pocket line gets paired trials against a costly miss',async()=>{
  const shots=[.2,.21,.22,.23,.24,.25,.57].map((power,i)=>({...seed('attack',power),targetIndex:power===.57?1:i+1,pocketIndex:0}));
  shots.push(seed('safety',.28));
  const trial={snapshot,cancel(){},simulate:async shot=>{
    const running=shot.power===.57,safety=shot.power===.28,pot=!safety&&(!shot.side||running&&shot.side>0);
    const safe=!pot&&(running||safety);
    return result({potted:pot?[1]:[],adjudication:{score:pot?1:0,foulCode:0,nextBallOn:pot?252:2,continueBreak:pot},
      value:pot?(running?2:6):safe?.4:-2,features:{safeMiss:safe,costlyMiss:!pot&&!safe,
        twoWayPotential:pot&&running,cueBaulk:running?.85:.27,effect:pot?'attack':safe?'contain':'exposure'}});
  }};
  const geometry={generate:()=>shots,evaluate:(_s,_c,r)=>({score:r.value,features:r.features})};
  const skill={describe:()=>({}),perturb:(shot,_profile,random)=>({...shot,side:random()-.5})};
  const found=await Search.create({getTrial:()=>trial,getState:s=>({rules:s.rules}),geometry,skill}).run({riskSamples:2});
  assert.equal(found.selected.shot.power,.57);assert.equal(found.selected.risk.twoWay,true);
  assert.equal(found.selected.risk.potRate,.5);assert.equal(found.selected.risk.safeMissRate,.5);
  assert.equal(found.selected.features.twoWayBonus,0);
  assert.ok(found.counts.riskTrials<=16);
});

test('a scratch on a pack edge cannot discard a safer pace on the same red',async()=>{
  const shots=[.54,.61,.23,.24,.25,.27,.29].map((power,i)=>({...seed('safety',power),targetIndex:i<2?1:i+1}));
  const trial={snapshot,cancel(){},simulate:async shot=>{
    const back=shot.power>.5,scratch=shot.power===.54&&shot.side>0;
    return result({potted:scratch?[0]:[],adjudication:{score:scratch?-4:0,foulCode:scratch?8:0,nextBallOn:2,continueBreak:false},
      value:scratch?-4:shot.power===.54?.85:back?.72:shot.side?.2:.78,
      features:{longReturn:back,protectedReturn:back&&!scratch,safeMiss:back&&!scratch,effect:'contain'}});
  }};
  const geometry={generate:()=>shots,evaluate:(_s,_c,r)=>({score:r.value,features:r.features})};
  const skill={describe:()=>({}),perturb:(shot,_profile,random)=>({...shot,side:random()-.5})};
  const found=await Search.create({getTrial:()=>trial,getState:s=>({rules:s.rules}),geometry,skill}).run({riskSamples:2});
  assert.equal(found.selected.shot.power,.61);assert.equal(found.selected.risk.foulRate,0);
  assert.equal(found.selected.risk.potRate,0);assert.equal(found.selected.risk.safeMissRate,1);
  assert.equal(found.selected.risk.twoWay,false);assert.ok(found.counts.riskTrials<=16);
});

test('an incomplete third line cannot erase a scratch measured on a fully paired candidate',async()=>{
  const shots=[.20,.30,.40].map((power,i)=>({...seed('safety',power),targetIndex:i+1}));
  const trial={snapshot,cancel(){},simulate:async shot=>{
    const high=shot.side>0;
    if(high&&shot.power===.40)return result({status:'incomplete'});
    const foul=high&&shot.power===.20;
    return result({potted:foul?[0]:[],adjudication:{score:foul?-4:0,foulCode:foul?8:0,nextBallOn:2,continueBreak:false},
      value:foul?-4:shot.power===.20?.9:shot.power===.30?.65:.1});
  }};
  const geometry={generate:()=>shots,evaluate:(_s,_c,r)=>({score:r.value,features:{effect:'contain'}})};
  const skill={describe:()=>({}),perturb:(shot,_profile,random)=>({...shot,side:random()-.5})};
  trial.simulateFrom=async()=>result();
  const continuation={evaluate:async()=>({scoreDelta:0,summary:{coverage:'covered',depth:1}})};
  const found=await Search.create({getTrial:()=>trial,getState:s=>({rules:s.rules}),geometry,skill,continuation}).run({riskSamples:2});
  assert.equal(found.selected.shot.power,.30);
  assert.deepEqual(found.selected.evidence.comparison.sampleIndices,[0,1]);
  const risky=found.candidates.find(c=>c.shot.power===.20);
  assert.equal(risky.risk.foulRate,.5);assert.ok(risky.score<0);
  assert.ok(found.counts.riskTrials<=16);
});

test('earlier verified route survives optimistic new variants and their failed samples',async()=>{
 const primaryIntent={task:'position',targetId:4},fallbackIntent={task:'contain',targetId:6};
 const shot=(target,power)=>({...seed('attack',power),targetIndex:target,pocketIndex:1});
 const trial={snapshot,getStatus:()=>({busy:false}),cancel(){},simulate:async s=>{
  const perturbed=Math.abs(s.power*10-Math.round(s.power*10))>1e-6;
  const points=perturbed&&s.power>.3?0:1;
  return result({power:s.power,adjudication:{score:points,foulCode:0,nextBallOn:points?252:2,continueBreak:!!points}});
 }};
 const geometry={generate:()=>[shot(6,.4),shot(8,.6)],evaluate:(_s,c,r)=>({score:r.adjudication.score?(c.shot.power<.3?5:20): -2,features:{}})};
 const brain={analyze:()=>({}),normalizePlan:()=>({primaryIntent,fallbackIntent}),directed:(_s,_seeds,i)=>[shot(i.targetId,i.task==='position'?.2:.5)],
  assess:()=>({met:false,scoreDelta:1000,features:{}})};
 const skill={describe:()=>({}),perturb:s=>({...s,power:s.power+.001})};let audit;
 const found=await Search.create({getTrial:()=>trial,getState:s=>({rules:s.rules}),geometry,brain,skill}).run({riskSamples:2,onAudit:a=>audit=a});
 assert.equal(found.selected.targetIndex,4);assert.equal(found.selected.risk.potRate,1);
 assert.equal(found.selected.nominalScore,5); // intention bonus cannot override physical evidence
 assert.ok(audit.ranking.some(c=>c.targetIndex===6&&c.risk.potRate===0));
 assert.ok(found.counts.riskTrials<=16);assert.ok(found.counts.branchTrials<=24);
});

test('achieved primary still covers other target balls and development with geometry',async()=>{
 const intent={task:'position',targetId:1};let generated=false;
 const geometry={generate:()=>[{...seed('attack',.4),targetIndex:2}],evaluate:()=>({score:1,features:{}})};
 const brain={analyze:()=>({}),normalizePlan:()=>({primaryIntent:intent,fallbackIntent:intent}),directed:()=>[seed('attack',.2)],assess:()=>({met:true,features:{intentMet:true}})};
 const development={generate:(_s,g)=>{assert.equal(g,geometry);generated=true;return [{...seed('attack',.6),targetIndex:3,development:{clusterIds:[4,5]}}];}};
 const trial={snapshot,getStatus:()=>({busy:false}),cancel(){},simulate:async()=>result()};let audit;
 const found=await Search.create({getTrial:()=>trial,getState:s=>({rules:s.rules}),geometry,brain,development}).run({onAudit:a=>audit=a});
 assert.equal(found.searchIntent.fallbackTriggered,false);assert.equal(generated,true);
 assert.deepEqual(new Set(audit.accepted.map(c=>c.targetIndex)),new Set([1,2,3]));
});

test('an unrelated unknown horizon does not discard comparable covered peer evidence',async()=>{
 const trial={snapshot,getStatus:()=>({busy:false}),cancel(){},simulate:async()=>result(),simulateFrom:async()=>result()};
 const geometry={generate:()=>[.2,.4,.6].map(p=>seed('attack',p)),evaluate:(_s,c)=>({score:c.shot.power<.3?10:c.shot.power<.5?9:1,features:{}})};
 const continuation={evaluate:async({candidate:c})=>({scoreDelta:c.shot.power===.4?5:0,summary:{trials:1,depth:1,coverage:c.shot.power===.6?'unknown':'covered'}})};
 const found=await Search.create({getTrial:()=>trial,getState:s=>({rules:s.rules}),geometry,continuation}).run();
 assert.equal(found.selected.shot.power,.4);assert.equal(found.selected.score,9);assert.equal(found.selected.continuationScore,14);
 assert.equal(found.selected.evidence.comparison.basis,'common-bounded-horizon');
});


test('a nominal pot with only sampled misses earns no two-way pot bonus',async()=>{
 const trial={snapshot,getStatus:()=>({busy:false}),cancel(){},simulate:async s=>result({adjudication:{score:s.power===.2?1:0,foulCode:0,continueBreak:s.power===.2}})};
 const geometry={generate:()=>[seed('attack')],evaluate:(_s,_c,r)=>({score:r.adjudication.score?10:1,features:{safeMiss:!r.adjudication.score,twoWayPotential:true}})};
 const skill={describe:()=>({}),perturb:s=>({...s,power:.21})};
 const found=await Search.create({getTrial:()=>trial,getState:s=>({rules:s.rules}),geometry,skill}).run();
 assert.equal(found.selected.risk.potRate,0);assert.equal(found.selected.risk.twoWay,false);assert.equal(found.selected.score,1);
});

const boundarySkill={describe:()=>({powerSigma:.02,angleSigma:0,verticalSigma:0}),
  perturb:(shot,_descriptor,random)=>{random();const coordinate=random();random();return {...shot,power:shot.power+(coordinate*2-1)*Math.sqrt(3)*.02};}};

test('native low-power diagnostics propose a stronger pot without changing the common execution scale or route coverage',async()=>{
  const Geometry=require('../src/search-geometry'),attempts=[];
  const a={...seed('attack',.21),pocketIndex:0},b={...seed('attack',.4),targetIndex:2,pocketIndex:1,shot:{...seed('attack',.4).shot,direction:{x:0,z:1}}};
  const trial={snapshot,getStatus:()=>({busy:false}),cancel(){},simulate:async shot=>{
    attempts.push(shot);const target=shot.direction.x===1?1:2,pot=target===2||shot.power>=.2;
    return result({firstHits:pot?[target]:[],potted:pot?[target]:[],adjudication:{score:pot?1:0,foulCode:pot?0:4,continueBreak:pot}});
  }};
  const geometry={generate:()=>[a,b],routeKey:Geometry.routeKey,refine:Geometry.refine,
    evaluate:(_s,c,r)=>({score:r.adjudication.score?(c.targetIndex===1?10-Math.abs(c.shot.power-.21)*5:8):-10,features:{}})};
  let audit;
  const found=await Search.create({getTrial:()=>trial,getState:s=>({rules:s.rules}),geometry,skill:boundarySkill}).run({onAudit:a=>audit=a});
  assert.ok(found.selected.shot.power>.21);assert.equal(found.selected.risk.potRate,1);
  const parent=audit.accepted.find(c=>c.targetIndex===1&&c.shot.power===.21);
  assert.equal(parent.evidence.robustness.goalVerified,false);
  assert.ok(Math.abs(parent.evidence.robustness.testedPower-(.21-Math.sqrt(3)*.02))<1e-12);
  assert.equal(parent.evidence.robustness.interpretation,'boundary diagnostic, excluded from execution mean');
  assert.ok(audit.ranking.some(c=>c.targetIndex===2));assert.ok(audit.accepted.includes(parent));
  for(const c of audit.ranking){
    assert.deepEqual(c.evidence.samples.slice(0,2).map(e=>e.powerUniformCoordinate),[.25,.75]);
    assert.equal(c.evidence.comparison.sampleIndices.length,2);
  }
  assert.ok(found.counts.refined>=6&&found.counts.tried<=96);assert.equal(found.counts.boundaryTrials,2);
});

test('repeated restored misses repair only the matching stroke and keep the original candidate',async()=>{
  const Geometry=require('../src/search-geometry'),s=seed('safety',.21);
  const failure={shot:s.shot,targetIndex:1,actualShot:{...s.shot,power:.185},count:2,result:{score:-4,foulCode:4,firstHits:[]}};
  const trial={snapshot,getStatus:()=>({busy:false}),cancel(){},simulate:async shot=>result({potted:[],firstHits:shot.power>=.2?[1]:[],
    adjudication:{score:shot.power>=.2?0:-4,foulCode:shot.power>=.2?0:4,continueBreak:false}})};
  const geometry={generate:()=>[s],refine:Geometry.refine,evaluate:(_s,c,r)=>({score:r.adjudication.foulCode?-20:10-c.shot.power,features:{}})};
  let audit;
  const search=Search.create({getTrial:()=>trial,getState:s=>({rules:s.rules}),geometry,skill:boundarySkill});
  const repaired=await search.run({failureEvidence:[failure],onAudit:a=>audit=a});
  assert.ok(repaired.selected.shot.power>.21);assert.equal(repaired.selected.executionRepair.failureCount,2);
  assert.equal(repaired.selected.risk.legalRate,1);assert.ok(audit.accepted.some(c=>c.shot.power===.21));
  assert.equal(audit.accepted.find(c=>c.shot.power===.21).evidence.restoredFailures.count,2);
  const unrelated=await search.run({failureEvidence:[{...failure,targetIndex:2}]});
  assert.ok(unrelated.selected.shot.power>.21);assert.equal(unrelated.selected.executionRepair.source,'native-power-boundary');
  assert.equal(unrelated.selected.executionRepair.failureCount,undefined);
  assert.equal(unrelated.selected.evidence.restoredFailures,undefined);
});

test('close independent routes share additional error pairs within the original sixteen-trial cap',async()=>{
  const skill=require('../src/shot-skill'),policy=require('../src/tactical-policy');
  const seeds=[1,2,3,4].map(i=>({...seed('attack',.2+i*.1),targetIndex:i,pocketIndex:0}));
  const trial={snapshot,getStatus:()=>({busy:false}),cancel(){},simulate:async shot=>result({power:shot.power})};
  const geometry={generate:()=>seeds,evaluate:(_s,c,r)=>({score:10+(r.power-c.shot.power)*200,features:{}})};
  let audit;
  const found=await Search.create({getTrial:()=>trial,getState:s=>({rules:s.rules,balls:[],skill:'strong'}),geometry,skill,
    policy:{analyze:policy.analyze,aggregate:policy.aggregate,evaluate:geometry.evaluate}}).run({onAudit:a=>audit=a});
  assert.equal(found.counts.riskTrials,16);
  const extended=audit.ranking.filter(c=>c.evidence.samples.length===6);
  assert.equal(extended.length,2);
  for(const c of extended){assert.deepEqual(c.evidence.comparison.sampleIndices,[0,1]);assert.equal(c.risk.samples,2);assert.equal(c.risk.availableSamples,6);}
});

test('soft contact keeps a demonstrated reach margin rather than executing the lowest successful midpoint',async()=>{
  const s={...seed('safety',.14),softContact:true};
  const trial={snapshot,getStatus:()=>({busy:false}),cancel(){},simulate:async shot=>result({potted:[],firstHits:shot.power>=.2?[1]:[],
    adjudication:{score:shot.power>=.2?0:-4,foulCode:shot.power>=.2?0:4,continueBreak:false}})};
  const geometry={generate:()=>[],softContacts:()=>[s],evaluate:(_s,c,r)=>({score:r.adjudication.foulCode?-20:10-c.shot.power,features:{}})};
  const found=await Search.create({getTrial:()=>trial,getState:s=>({rules:s.rules}),geometry,skill:boundarySkill}).run();
  assert.ok(found.selected.shot.power>.21);assert.equal(found.selected.executionRepair.source,'native-contact-bracket');
  assert.ok(found.selected.executionRepair.lowErrorPower>=.21);assert.equal(found.selected.risk.legalRate,1);
  assert.equal(found.counts.tried,4);
});

test('cooperative pauses preserve candidates and trial counts without spending the search budget',async()=>{
  const seeds=Array.from({length:12},(_,i)=>seed('attack',.1+i*.02));
  const search=setup(seeds,async()=>result());
  const direct=await search.run({budgetMs:100,cooperativeYield:false});
  const paced=await search.run({budgetMs:100,cooperativeYield:{sliceMs:0,delayMs:12}});
  assert.deepEqual(paced.candidates,direct.candidates);
  const {trialMs:directTiming,...directCounts}=direct.counts,{trialMs:pacedTiming,...pacedCounts}=paced.counts;
  assert.deepEqual(pacedCounts,directCounts);assert.equal(pacedCounts.tried,12);
  assert.equal(paced.status,'complete');assert.equal(paced.scheduling.yields>0,true);
  assert.ok(paced.scheduling.waitMs>=100);assert.ok(paced.elapsedMs>paced.budgetMs);
  assert.ok(paced.scheduling.budgetElapsedMs<paced.budgetMs);
  assert.equal(direct.scheduling.yields,0);
});

test('virtual pacing beyond the old wall multiplier keeps the fixed candidate coverage',async t=>{
  const Scheduler=require('../src/compute-scheduler');let time=0;t.mock.method(performance,'now',()=>time);
  const scheduler=Scheduler.create({now:()=>time,setTimer:(callback,ms)=>setTimeout(()=>{if(ms<=64)time+=ms;callback();},ms<=64?0:ms),clearTimer:clearTimeout});
  const seeds=Array.from({length:30},(_,i)=>seed('attack',.1+i*.02));
  const trial={snapshot,getStatus:()=>({busy:false}),cancel(){},simulate:async()=>{time++;return result();}};
  const search=Search.create({scheduler,getTrial:()=>trial,getState:s=>({rules:s.rules}),geometry:{generate:()=>seeds,evaluate:()=>({score:10,features:{}})}});
  const direct=await search.run({budgetMs:100,cooperativeYield:false});
  const paced=await search.run({budgetMs:100,cooperativeYield:{sliceMs:0,delayMs:64}});
  assert.deepEqual(paced.candidates,direct.candidates);assert.equal(paced.counts.tried,30);
  assert.equal(paced.completion,'complete');assert.equal(paced.limitKind,null);
  assert.ok(paced.elapsedMs>paced.budgetMs*4+1000);assert.equal(paced.scheduling.budgetElapsedMs,30);
});

test('a trial wall limit invalidates earlier verified candidates instead of selecting them',async()=>{
  let calls=0;const search=setup([seed('attack',.2),seed('escape',.3)],async()=>++calls===1?result():result({status:'incomplete',limitKind:'wall'}));
  const found=await search.run({cooperativeYield:false});
  assert.equal(found.status,'wall-limit');assert.equal(found.completion,'failed');assert.equal(found.limitKind,'wall');
  assert.equal(found.counts.trialLimits.wall,1);assert.deepEqual(found.candidates,[]);assert.equal(found.selected,null);
});

test('cancellation wakes a cooperative pause before submitting another trial',async()=>{
  let submitted=0,cancelledTrial=0;
  const search=setup([seed('attack')],async()=>{submitted++;return result();},()=>cancelledTrial++);
  const pending=search.run({cooperativeYield:{sliceMs:0,delayMs:16}});
  setTimeout(()=>search.cancel(),0);
  const found=await pending;
  assert.equal(found.status,'cancelled');assert.deepEqual(found.candidates,[]);
  assert.equal(submitted,0);assert.equal(cancelledTrial,0);assert.equal(search.getStatus().busy,false);
  const next=await search.run({cooperativeYield:false});
  assert.equal(next.status,'complete');assert.equal(submitted,1);
});
