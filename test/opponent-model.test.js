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
