const test=require('node:test');
const assert=require('node:assert/strict');
const development=require('../src/development-search');
const geometry=require('../src/search-geometry');
const ball=(i,n,x,z)=>({i,n,x,z,r:.03,active:true});
function fixture(){
  // Colour travels north; incoming cue has an eastward tangent aimed past the red cluster edge.
  return {balls:[ball(0,0,-.3,-.36),ball(1,7,0,0),ball(2,1,.35,.01),ball(3,1,.35,.07)],rules:{ballOn:252,nominatedColour:7},pockets:[{x:0,z:1}]};
}
test('plausible tangent cannon produces bounded native-adapter seeds preserving pot aim',()=>{
  const state=fixture(),seeds=development.generate(state,geometry);
  assert.ok(seeds.length>0&&seeds.length<=16);
  const aim=geometry.attackRoutes(state,state.balls[0],geometry.targets(state))[0].direction;
  for(const seed of seeds){
    assert.deepEqual(seed.shot.direction,aim);assert.equal(seed.label,'借彩球轻拆');
    assert.deepEqual(seed.development.clusterIds,[2,3]);assert.equal(seed.shot.side,0);
    assert.equal(seed.shot.elevation,seed.shot.vertical<0?.025*Math.PI:0);
    assert.ok(seed.shot.power>=.08&&seed.shot.power<=.85);
  }
});
test('no cluster or opposite tangent corridor creates no development intentions',()=>{
  const state=fixture();state.balls.pop();assert.deepEqual(development.generate(state,geometry),[]);
  const wrong=fixture();wrong.balls[2].x=-.35;wrong.balls[3].x=-.35;
  assert.deepEqual(development.generate(wrong,geometry),[]);
});
test('free ball preserves explicit colour nomination and global generation cap',()=>{
  const state=fixture();state.balls[1].n=2;state.rules.freeBallNominee=1;
  const repeated={...geometry,attackRoutes:(s,c,t)=>geometry.attackRoutes(s,c,t).flatMap(r=>Array(30).fill(r))};
  const seeds=development.generate(state,repeated);
  assert.equal(seeds.length,16);assert.ok(seeds.every(s=>s.targetIndex===1&&s.nominatedColour===7));
});
test('dense 3-red pack unlocks high-power split seeds when tangent line runs into pack',()=>{
  const s=fixture();
  s.balls=[ball(0,0,-.3,-.36),ball(1,7,0,0),ball(2,1,.35,-.01),ball(3,1,.35,.05),ball(4,1,.40,.02)];
  const seeds=development.generate(s,geometry);
  assert.ok(seeds.some(c=>c.powerSplit===true&&c.shot.power>=.66));
});
