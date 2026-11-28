const test=require('node:test');
const assert=require('node:assert/strict');
const Skill=require('../src/shot-skill');
test('one coherent sample preserves native constraints and the original shot',()=>{
  const shot={direction:{x:1,z:0},power:.5,vertical:0,side:.5,elevation:0};
  const descriptor=Skill.describe({balls:[]},{shot});
  let draws=0;
  const sampled=Skill.perturb(shot,descriptor,()=>{draws++;return .25;});
  assert.equal(draws,3);assert.equal(sampled.side,.5);assert.equal(sampled.elevation,.025*Math.PI);
  assert.ok(sampled.power<shot.power);assert.ok(sampled.direction.z<0);assert.equal(shot.vertical,0);
});
test('difficulty increases errors for distance, cut and rail restriction',()=>{
  const candidate={targetIndex:1,pocketIndex:0,shot:{direction:{x:1,z:0},power:.5}};
  const state={bounds:{minX:0,maxX:4,minZ:0,maxZ:2},balls:[{i:0,n:0,x:1,z:1},{i:1,n:1,x:1.5,z:1}],pockets:[{x:4,z:1}]};
  const easy=Skill.describe(state,candidate),hard=Skill.describe({...state,balls:[{i:0,n:0,x:.03,z:.03},{i:1,n:1,x:3,z:1}],pockets:[{x:3,z:2}]},candidate);
  assert.ok(hard.angleSigma>easy.angleSigma);assert.ok(hard.powerSigma>easy.powerSigma);
  assert.ok(Skill.describe(state,candidate,'expert').angleSigma<easy.angleSigma);
});

test('common execution pairs cover distinct three-axis combinations without changing delivery profiles',()=>{
  const rows=Array.from({length:6},(_,i)=>Skill.coordinates(i));
  for(let i=0;i<6;i+=2)for(let axis=0;axis<3;axis++)assert.ok(Math.abs(rows[i][axis]+rows[i+1][axis]-1)<1e-12);
  for(let axis=0;axis<3;axis++)assert.equal(new Set(rows.map(r=>Math.floor(r[axis]*6))).size,6);
  assert.notDeepEqual(rows[0],rows[2]);
});
