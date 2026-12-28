const test=require('node:test'),assert=require('node:assert/strict');
const Model=require('../src/opponent-model'),skill=require('../src/shot-skill'),geometry=require('../src/search-geometry');
const Policy=require('../src/tactical-policy');
const table={bounds:{minX:-1.8,maxX:1.8,minZ:-.9,maxZ:.9},pockets:[{x:1.8,z:0,r:.05}]};
const before={rules:{ballOn:2,playerIndex:0},balls:[{i:0,n:0,active:true,x:-1,y:.90625,z:0,r:.02625},{i:1,n:1,active:true,x:1,y:.90625,z:0,r:.02625}]};
const observation=(id,potted=[],extra={})=>({id,actor:0,controller:'human',guideMode:'cue-only',before,stroke:[-1.02625,.90625,0,1,0,0,20,.005],power:.3,potted,foulCode:0,...extra});
const create=checkpoint=>Model.create({checkpoint,playerIndex:0,guideMode:'cue-only',geometry,skill});

test('profile keeps opportunity dimensions and robust pace; adaptive levels preserve power/spin',()=>{
  const m=Model.create({playerIndex:0,guideMode:'cue-only',geometry,skill,policy:Policy});
  for(let i=1;i<=12;i++)m.observe(observation(i,[1],{points:1,after:before,thinkMs:i===12?100000:8000}),table);
  const p=m.profile();assert.equal(p.kind,'player-profile');assert.equal(p.dimensions.position.samples,12);
  assert.equal(p.tempo.trimmedMeanMs,8000);assert.equal(p.tempo.targetMs,8000);
  const levels=['easy','matched','challenge'].map(k=>Model.execution(p,k));
  assert.ok(levels[0].angle>levels[1].angle&&levels[1].angle>levels[2].angle);
  for(const level of levels){assert.equal(level.power,.00972);assert.equal(level.vertical,.0216);}
  assert.deepEqual(Model.create({checkpoint:m.checkpoint(),playerIndex:0,guideMode:'cue-only',geometry,skill,policy:Policy}).profile(),p);
});

test('only human observations with a clear attack enter the model; misses use the same intent gate',()=>{
  const model=create(),initial=model.profile();
  assert.equal(model.observe(observation(1,[],{controller:'local',actor:1}),table),null);
  assert.equal(model.observe(observation(2,[],{power:.05}),table).used,false);
  assert.equal(model.observe(observation(3,[],{stroke:[-1.02625,.90625,0,0,0,1,20,.005]}),table).used,false);
  const hit=model.observe(observation(4,[1]),table),miss=model.observe(observation(5,[]),table);
  assert.equal(hit.used,true);assert.equal(miss.used,true);assert.equal(hit.targetIndex,miss.targetIndex);
  assert.equal(model.profile().attempts,2);assert.equal(model.observe(observation(5,[]),table),null);
  assert.ok(model.profile().angle/initial.angle<2);
  const ambiguous={...table,pockets:[...table.pockets,{x:1.8,z:.001,r:.05}]};
  assert.equal(model.observe(observation(6),ambiguous).reason,'ambiguous-target-or-pocket');
});

test('long-pot evidence adapts slowly, responds to recovery and survives a worker restart',()=>{
  const model=create(),initial=model.profile();
  for(let i=1;i<=20;i++)model.observe(observation(i,[]),table);
  const weak=model.profile();assert.ok(weak.longAngle>initial.longAngle);assert.ok(weak.longAngle>=weak.angle);
  const resumed=create(model.checkpoint());assert.deepEqual(resumed.profile(),weak);
  for(let i=21;i<=45;i++)resumed.observe(observation(i,[1]),table);
  assert.ok(resumed.profile().longAngle<weak.longAngle);
  const changed=Model.create({checkpoint:resumed.checkpoint(),playerIndex:0,guideMode:'native',geometry,skill});
  assert.equal(changed.profile().attempts,0);
});

test('human estimates affect opponent routes without changing AI execution or retaining stale layout caches',()=>{
  const human={kind:'human-estimate',playerIndex:0,angle:.0005,longAngle:.0005,power:.00972,vertical:.0216};
  const state={...table,...before,skill:'club',skillPlayerIndex:1,rootPlayerIndex:1,opponentModel:human};
  const candidate={targetIndex:1,pocketIndex:0,shot:{direction:{x:1,z:0},power:.3}};
  assert.equal(skill.forPlayer(state),human);
  assert.equal(skill.forPlayer({...state,rules:{...state.rules,playerIndex:1}}),'club');
  const session=Policy.createSession(geometry),strong=session.layout(state).best;
  const weak=session.layout({...state,opponentModel:{...human,angle:.006,longAngle:.006}}).best;
  assert.ok(strong>weak);
  assert.deepEqual(skill.describe(state,candidate,'club'),skill.describe({...state,opponentModel:null},candidate,'club'));
});

test('valid stroke analysis intent is reused; incomplete cached evidence falls back to normal classification',()=>{
  const intent=require('../src/shot-intent').classify(observation(1,[1]),table,geometry,skill);
  let classifications=0;
  const countedGeometry={...geometry,attackRoutes(...args){classifications++;return geometry.attackRoutes(...args);}};
  const model=Model.create({playerIndex:0,guideMode:'cue-only',geometry:countedGeometry,skill}),baseline=create();
  const cached=observation(1,[1],{intentSchema:1,intent});
  assert.deepEqual(model.observe(cached,table),baseline.observe(observation(1,[1]),table));
  assert.deepEqual(model.profile(),baseline.profile());assert.equal(classifications,0);
  model.observe(observation(2,[],{intentSchema:1,intent:{...intent,factor:undefined}}),table);
  assert.equal(classifications,1);assert.equal(model.profile().attempts,2);
  model.observe(observation(3,[],{intentSchema:1,intent:{reason:'unknown-cache'}}),table);
  assert.equal(classifications,2);assert.equal(model.profile().attempts,3);
});

test('in-offs do not count as successful pots or provide false aim evidence',()=>{
  const model=create(),initial=model.profile();
  const result=model.observe(observation(1,[1,0],{foulCode:8,points:-4}),table);
  assert.equal(result.used,true);
  assert.equal(result.potted,false);
  const {global,long}=model.checkpoint();
  for(const c of [global,long]){
    assert.equal(c.attempts,1);assert.equal(c.pots,0);assert.equal(c.fouls,1);
  }
  assert.equal(model.profile().confidence,0);
  assert.equal(model.profile().longAngle,initial.longAngle);
});

test('a routine tap-in carries much less evidence than missing the same ball',()=>{
  const easy=structuredClone(before);
  easy.balls[0].x=1.3;easy.balls[1].x=1.5;
  const made=create(),missed=create(),regular=create();
  for(let id=1;id<=30;id++){
    const shot={before:easy,stroke:[1.27375,.90625,0,1,0,0,12,.005]};
    made.observe(observation(id,[1],shot),table);
    missed.observe(observation(id,[],shot),table);
    regular.observe(observation(id,[1]),table);
  }
  const a=made.profile(),b=missed.profile(),c=regular.profile();
  assert.equal(a.attempts,30);assert.equal(a.longAttempts,0);
  assert.ok(a.confidence<.1);assert.ok(b.confidence>3*a.confidence);
  assert.ok(c.confidence>3*a.confidence);
  assert.ok(Model.execution(b,'matched').angle>Model.execution(a,'matched').angle);
  assert.equal(missed.checkpoint().global.pots,0);
  assert.deepEqual(create(missed.checkpoint()).profile(),b);
});

test('practice and malformed observations cannot poison the live watermark or a control dimension',()=>{
  const model=Model.create({playerIndex:0,guideMode:'cue-only',geometry,skill,policy:Policy});
  for(const obs of [observation(1,[],{practice:true}),observation(NaN),observation(2,[],{before:null}),
    observation(3,null),observation(4,[],{stroke:[0,0,0,Infinity,0,0,20,.005]}),
    observation(5,[NaN]),observation(6,[],{before:{...before,balls:[null]}}),
    observation(7,[],{before:{...before,balls:before.balls.slice(1)}}),
    observation(8,[],{stroke:{some:1}})]){
    assert.equal(model.observe(obs,table),null);
  }
  assert.equal(model.observe(observation(9,[1]),{...table,pockets:[{x:1.8,z:0}]}),null);
  assert.equal(model.checkpoint().lastId,0);
  model.observe(observation(1,[],{power:.1,after:{rules:{ballOn:2},balls:[]}}),table);
  assert.equal(model.profile().dimensions.safety,undefined);
  assert.ok(model.observe(observation(2,[1]),table).used);
  assert.equal(model.profile().attempts,1);
  assert.deepEqual(JSON.parse(JSON.stringify(model.checkpoint())),model.checkpoint());
});

test('damaged angle fields cannot propagate a non-finite delivery or collapse the difficulty order',()=>{
  for(const values of [{angle:-1,longAngle:0,confidence:1},{angle:NaN,longAngle:Infinity,confidence:-1}]){
    const profile={...create().profile(),...values};
    const levels=['easy','matched','challenge'].map(level=>Model.execution(profile,level,NaN));
    for(const k of ['angle','longAngle']){
      assert.ok(levels[0][k]>levels[1][k]&&levels[1][k]>levels[2][k]&&levels[2][k]>0);
    }
  }
});
