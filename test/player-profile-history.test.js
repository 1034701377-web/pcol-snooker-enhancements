const test=require('node:test'),assert=require('node:assert/strict');
const {powerFromSpeed,reconstruct,mergeAim,evaluate}=require('../scripts/player-profile-history');
const Model=require('../src/opponent-model'),geometry=require('../src/search-geometry'),skill=require('../src/shot-skill');

test('historical reconstruction recovers native power, respotted colours and misses without using the result as intent',()=>{
  for(const p of [0,.16,.5,1])assert.ok(Math.abs(powerFromSpeed((.5+11*p)*(3.2+6*p))-p)<1e-12);
  const balls=[{i:0,n:0,x:0,y:.90625,z:0,r:.02625,active:true},{i:21,n:7,x:1,y:.90625,z:0,r:.02625,active:true}];
  const start={turnId:'4',data:{actor:0,controller:'human',before:{balls,rules:{ballOn:252}},stroke:[-.026,.90625,0,1,0,0,40,.005]}};
  const end={turnId:'4',data:{actor:0,result:{score:7,foulCode:0,respots:[21]},after:{balls,rules:{ballOn:2}}}};
  assert.deepEqual(reconstruct(start,end).observation.potted,[21]);
  const noCue=structuredClone(start);noCue.data.before.balls.shift();
  assert.equal(reconstruct(noCue,end).reason,'incomplete-balls');
  const damaged=structuredClone(end);damaged.data.after.balls[1]=null;
  assert.equal(reconstruct(start,damaged).reason,'incomplete-balls');
  const miss=structuredClone(end);Object.assign(miss.data.result,{score:0,respots:[]});
  assert.deepEqual(reconstruct(start,miss).observation.potted,[]);
  miss.data.result.foulCode=16;assert.equal(reconstruct(start,miss).reason,'off-table-pot-ambiguous');
});

test('offline scoring uses the live angular model and counts an in-off as a failed attack',()=>{
  const table={bounds:{minX:-1.8,maxX:1.8,minZ:-.9,maxZ:.9},pockets:[{x:1.8,z:0,r:.05}]};
  const before={rules:{ballOn:2,playerIndex:0},balls:[{i:0,n:0,active:true,x:-1,y:.90625,z:0,r:.02625},{i:1,n:1,active:true,x:1,y:.90625,z:0,r:.02625}]};
  const o={id:1,actor:0,controller:'human',guideMode:'native',before,stroke:[-1.02625,.90625,0,1,0,0,20,.005],power:.3,potted:[1,0],foulCode:8};
  const evidence=require('../src/shot-intent').classify(o,table,geometry,skill);
  assert.equal(evidence.range,'long');
  const model=Model.create({playerIndex:0,guideMode:'native',geometry,skill});
  const p=Model.potLikelihood(model.profile().longAngle,evidence);
  const {cold,history}=evaluate([], [o],table);
  assert.equal(cold.all.samples,1);assert.equal(cold.all.pots,0);
  assert.equal(cold.long.brier,p**2);assert.equal(cold.long.logLoss,-Math.log(1-p));
  assert.deepEqual(cold,history);
});

test('historical merge equals chronological aim learning and retains live IDs, dimensions, tempo and balance',()=>{
  const table={bounds:{minX:-1.8,maxX:1.8,minZ:-.9,maxZ:.9},pockets:[{x:1.8,z:0,r:.05}]};
  const before={rules:{ballOn:2,playerIndex:0},balls:[{i:0,n:0,active:true,x:-1,y:.90625,z:0,r:.02625},{i:1,n:1,active:true,x:1,y:.90625,z:0,r:.02625}]};
  const create=()=>Model.create({playerIndex:0,guideMode:'native',geometry,skill});
  const history=create(),current=create(),full=create();
  for(let id=1;id<=20;id++){
    const o={id,actor:0,controller:'human',guideMode:'native',before,stroke:[-1.02625,.90625,0,1,0,0,20,.005],power:.3,potted:id%3?[1]:[],foulCode:0};
    full.observe(o,table);if(id<=12)history.observe(o,table);else current.observe({...o,id:id-12},table);
  }
  const checkpoint=current.checkpoint();checkpoint.tempo=[8000,12000];checkpoint.dimensions={position:{sum:1,weight:2,recent:.1,attempts:4}};
  const saved={checkpoint,profile:current.profile(),balance:-.012};
  const merged=mergeAim(saved,{seed:history.checkpoint(),fingerprint:'test',boundary:{at:'test'},createdAt:'test'});
  for(const key of ['global','standard','long']){
    for(const field of ['slow','recent'])for(let i=0;i<5;i++)assert.ok(Math.abs(merged.checkpoint[key][field][i]-full.checkpoint()[key][field][i])<1e-12);
    for(const field of ['weight','attempts','pots','fouls'])assert.ok(Math.abs(merged.checkpoint[key][field]-full.checkpoint()[key][field])<1e-12);
  }
  assert.equal(merged.checkpoint.lastId,8);assert.equal(merged.balance,saved.balance);
  assert.deepEqual(merged.checkpoint.tempo,checkpoint.tempo);assert.deepEqual(merged.checkpoint.dimensions,checkpoint.dimensions);
  assert.equal(saved.checkpoint.historyImport,undefined);
  assert.throws(()=>mergeAim(merged,{seed:history.checkpoint()}),/already applied/);
});
