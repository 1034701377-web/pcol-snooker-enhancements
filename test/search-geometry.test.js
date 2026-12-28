const test=require('node:test');
const assert=require('node:assert/strict');
const geometry=require('../src/search-geometry');
const ball=(i,n,x,z)=>({i,n,x,z,y:0,r:.03,active:true});
const state=()=>({balls:[ball(0,0,0,0),ball(1,1,0,.5)],rules:{ballOn:2},pockets:[{x:0,z:1,r:.08}],bounds:{minX:-1,maxX:1,minZ:-1,maxZ:1}});

test('fully screened arena opening gains bounded multi-cushion recovery seeds',()=>{
  const positions=[[-1.4540386567534385,.36002268401905313],[.9122869677742278,.0021124242005216994],[.9578263793132414,-.028398813177993337],[.9589499779399465,.02876474859363984],[1.0051258576465387,-.0530534111818705],[1.0032687485805103,-.0005782626240141143],[1.0057203912759467,.052872537749427816],[1.0362205998210567,-.10499696954187389],[1.0509220194504716,-.027181703255521942],[1.0507098087933568,.02581229362556489],[1.050562316245863,.08092086398735239],[1.1371865200585938,-.12656969126455042],[1.1795658378485763,-.2218459910647555],[1.0987290285479199,-.0053939343012987355],[1.0980857768322139,.04843202535771046],[1.1185551591449572,.09966812387988809],[-1.04,-.29],[-1.04,.29],[-1.04,0],[0,0],[.8589469278345966,-.00001993069252217022],[1.42,0]];
  const s={balls:positions.map(([x,z],i)=>({...ball(i,i===0?0:i<=15?1:i-14,x,z),r:.02625})),rules:{ballOn:2},bounds:{minX:-1.7969,maxX:1.7969,minZ:-.8971,maxZ:.8971}};
  assert.equal(geometry.generate(s).length,0);
  assert.equal(geometry.generateRecovery(s).length,0);
  const seeds=geometry.generateRecovery(s,{multiCushion:true});
  assert.ok(seeds.length>0&&seeds.length<=96);
  assert.deepEqual(seeds.slice(0,2).map(c=>c.label),['两库解球','三库解球']);
  assert.ok(seeds.every(c=>['两库解球','三库解球'].includes(c.label)&&c.targetIndex>=1&&c.targetIndex<=15));
  assert.ok(seeds.every(c=>c.shot.side===0&&c.shot.vertical===0&&c.shot.elevation===0&&c.shot.power<=.85));
  assert.equal(new Set(seeds.map(c=>JSON.stringify(c.shot))).size,seeds.length);
});

test('thin safety can pass the edge when the centre line is blocked',()=>{
  const s=state();s.balls.push(ball(2,2,-.045,.25));
  assert.equal(geometry.clear(s,s.balls[0],s.balls[1],.03,[0,1]),false);
  assert.ok(geometry.generate(s).some(c=>c.kind==='safety'&&c.label==='薄球防守'));
});

test('thin contacts use the signed impact parameter and stop at the real collision',()=>{
  const cue=ball(0,0,0,0),red=ball(1,1,1,0),past=ball(21,7,1.015,.103);
  const s={balls:[cue,red,past]},r=cue.r+red.r;
  // Extending a straight segment to the offset at the centre of the red
  // would falsely reject this clip because the black lies past impact.
  assert.equal(geometry.clear(s,cue,{x:1,z:.82*r},cue.r,[0,1]),false);
  for(const k of [.82,-.82,.89,-.89,.945,-.945]){
    const hit=geometry.thinContact({balls:[cue,red]},cue,red,k);
    assert.ok(Math.abs(hit.direction.z-k*r)<1e-12);
    assert.ok(Math.abs(Math.hypot(hit.contact.x-red.x,hit.contact.z-red.z)-r)<1e-12);
    assert.ok(hit.contact.x<red.x);
  }
  assert.ok(geometry.thinContact(s,cue,red,.82));
  s.balls.push(ball(19,5,.5,.024));
  assert.equal(geometry.thinContact(s,cue,red,.82),null);
});

test('coverage brackets both pack edges with centre-ball pace and retains direct pot lines',()=>{
  const s={bounds:{minX:-1.7969,maxX:1.7969,minZ:-.8971,maxZ:.8971},
    rules:{ballOn:2,playerIndex:1,nRounds:4},pockets:[],
    balls:[[0,0,-1.56,.44],[2,1,.961,-.026],[3,1,.961,.026],[7,1,1.052,-.079],
      [11,1,1.097,-.105],[15,1,1.097,.105],[19,5,0,0],[21,7,1.42,0]]
      .map(row=>({...ball(...row),r:.02625}))};
  const generated=geometry.generate(s),short=generated.slice(0,36).filter(c=>c.baulkProbe==='thin');
  assert.ok(generated.length<=96&&short.length<=10);
  for(const [i,sign] of [[11,-1],[15,1]]){
    for(const [k,p] of [[.82,.54],[.82,.61],[.89,.54],[.945,.46],[.945,.54]]){
      const c=short.find(c=>c.targetIndex===i&&c.thin===sign*k&&c.shot.power===p);
      assert.ok(c);assert.equal(c.shot.side,0);assert.equal(c.shot.vertical,0);
    }
  }
  assert.ok(geometry.generate({...s,rules:{...s.rules,inHand:1}}).every(c=>!c.baulkProbe));
  s.balls=[ball(0,0,-.63,.45),ball(1,1,1.07,-.21),ball(2,1,1.20,-.2)];
  s.pockets=[{x:1.8,z:-.92,r:.054},{x:1.8,z:.92,r:.054}];
  const seeds=geometry.generate(s).slice(0,36),pots=seeds.filter(c=>c.baulkProbe==='pot');
  assert.ok(pots.length&&pots.length<=2);
  for(const pot of pots){
    const plain=seeds.find(c=>!c.baulkProbe&&c.kind==='attack'&&c.targetIndex===pot.targetIndex&&c.pocketIndex===pot.pocketIndex);
    assert.ok(plain);assert.deepEqual(pot.shot.direction,plain.shot.direction);
    assert.ok(plain.shot.power<pot.shot.power);assert.equal(pot.shot.side,0);
  }
});

test('return pace is adjusted from two legal leaves on the same line only',()=>{
  const s={bounds:{minX:-1.7969,maxX:1.7969,minZ:-.8971,maxZ:.8971},
    dArea:{center:{x:-1.04,z:0}},rules:{ballOn:2,playerIndex:1,nRounds:9},
    balls:[ball(0,0,-.63,.45),ball(1,1,1.07,-.21),ball(2,1,1.2,-.2)]};
  function line(power,x){
    const seed=geometry.generate(s).find(c=>c.targetIndex===1&&c.thin===-.82&&c.shot.power===power);
    return {...seed,id:String(power),outcome:{firstHits:[1],score:0,foulCode:0,cue:{x,z:.55}}};
  }
  const lo=line(.54,.73),hi=line(.61,-.15);
  const extra=geometry.returnPace(s,[lo,hi]);
  assert.equal(extra.length,1);
  assert.ok(extra[0].shot.power>.67&&extra[0].shot.power<.71);
  assert.deepEqual(extra[0].shot.direction,hi.shot.direction);
  assert.equal(extra[0].shot.side,0);assert.equal(extra[0].shot.vertical,0);
  const inside=geometry.returnPace(s,[line(.54,-.93),line(.61,-1.76)]);
  assert.equal(inside.length,1);assert.ok(inside[0].shot.power>.54&&inside[0].shot.power<.61);
  assert.deepEqual(geometry.returnPace(s,[lo,{...hi,thin:.82}]),[]);
  assert.deepEqual(geometry.returnPace(s,[lo,{...hi,outcome:{...hi.outcome,foulCode:8}}]),[]);
  assert.deepEqual(geometry.returnPace(s,[lo,line(.61,.8)]),[]);
});

test('colour seeds carry nomination and bounded recovery and refinement preserve adapter limits',()=>{
  const s=state();s.rules.ballOn=252;s.balls[1].n=3;s.balls.push(ball(2,7,.4,.5));
  const seeds=geometry.generate(s);
  assert.ok(seeds.length&&seeds.every(c=>c.nominatedColour===s.balls.find(b=>b.i===c.targetIndex).n));
  s.rules.nominatedColour=7;s.rules.freeBallNominee=1;
  assert.ok(geometry.generate(s).every(c=>c.nominatedColour===7&&c.targetIndex===1));
  const recovery=geometry.generateRecovery(s);
  assert.ok(recovery.length>0&&recovery.length<=96);
  assert.equal(new Set(recovery.map(c=>JSON.stringify(c.shot))).size,recovery.length);
  for(const c of [...seeds,...recovery,...geometry.refine(s,seeds.find(c=>c.kind==='attack'))]){
    assert.equal(c.shot.side,0);assert.equal(c.shot.elevation,c.shot.vertical<0?.025*Math.PI:0);
    assert.ok(c.shot.power>=.08&&c.shot.power<=.85);
  }
});
test('clear route creates bounded normalized attack variants',()=>{
  const candidates=geometry.generate(state());
  assert.ok(candidates.some(c=>c.kind==='attack'&&c.targetIndex===1&&c.pocketIndex===0));
  assert.ok(candidates.length<=96);
  for(const c of candidates)assert.ok(Math.abs(Math.hypot(c.shot.direction.x,c.shot.direction.z)-1)<1e-9);
});

test('refinement compares adequate speed with several draw amounts and keeps the old alternatives',()=>{
  const c={kind:'attack',id:'parent',targetIndex:1,pocketIndex:0,
    shot:{direction:{x:0,z:1},power:.21,side:0,vertical:.5,elevation:0}};
  const refined=geometry.refine(state(),c);
  assert.deepEqual(refined.slice(0,3).map(v=>[Number(v.shot.power.toFixed(2)),v.shot.vertical]),[[.27,0],[.31,-.2],[.33,-.5]]);
  for(const [power,vertical] of [[.15,0],[.27,0],[.18,-.5],[.25,-.5],[.18,.5],[.25,.5]])
    assert.ok(refined.some(v=>Math.abs(v.shot.power-power)<1e-9&&v.shot.vertical===vertical));
  assert.ok(refined.every(v=>v.parentCandidateId==='parent'&&v.targetIndex===1&&v.pocketIndex===0));
});
test('blocked ghost lane excludes attack but allows a one bank escape',()=>{
  const s=state();s.balls.push(ball(2,2,0,.25));
  const candidates=geometry.generate(s);
  assert.equal(candidates.some(c=>c.kind==='attack'),false);
  assert.ok(candidates.some(c=>c.kind==='escape'&&c.label==='一库解球'));
});
test('terminal opportunities follow next colour mask and incoming actor',()=>{
  const s=state(),nextBalls=[ball(0,0,0,0),ball(2,2,0,.5)];
  const retained=geometry.evaluate(s,{}, {nextBalls,adjudication:{score:1,nextBallOn:252,continueBreak:true}});
  assert.ok(retained.features.nextChance>0);assert.equal(retained.features.opponentChance,0);
  const incoming=geometry.evaluate(s,{}, {nextBalls,adjudication:{score:0,nextBallOn:2}});
  assert.equal(incoming.features.nextChance,0);assert.equal(incoming.features.opponentChance,0);
  assert.ok(Number.isFinite(incoming.score));
});
test('free ball nominee is seeded and final black gives no next opportunity',()=>{
  const s=state();s.rules.freeBallNominee=2;s.balls.push(ball(2,2,.4,.5));
  assert.ok(geometry.generate(s).some(c=>c.targetIndex===2));
  assert.ok(geometry.generate(s).every(c=>c.targetIndex===2));
  const result=geometry.evaluate(s,{}, {nextBalls:s.balls,adjudication:{score:7,nextBallOn:0}});
  assert.equal(result.features.nextChance,0);
  s.rules={ballOn:252,nominatedColour:2};
  s.balls.push(ball(3,7,-.4,.5));
  assert.ok(geometry.generate(s).some(c=>c.targetIndex===2));
  assert.equal(geometry.generate(s).some(c=>c.targetIndex===3),false);
  const next=geometry.evaluate(s,{}, {nextBalls:[ball(0,0,0,0),ball(3,7,0,.5)],adjudication:{score:1,nextBallOn:252,continueBreak:true}});
  assert.ok(next.features.nextChance>0);
});
test('plantRoutes detects dual ghost-ball combination shots and dead plants',()=>{
  const s={balls:[ball(0,0,0,-.4),ball(1,1,0,.1),ball(2,1,0,.165)],rules:{ballOn:2},pockets:[{x:0,z:1,r:.08}],bounds:{minX:-1,maxX:1,minZ:-1,maxZ:1}};
  const plants=geometry.plantRoutes(s,s.balls[0],geometry.targets(s));
  assert.ok(plants.length>=1);
  const best=plants.find(p=>p.targetIndex===1&&p.potTargetIndex===2);
  assert.ok(best);assert.equal(best.plant,true);assert.equal(best.deadPlant,true);
  assert.ok(geometry.attackRoutes(s,s.balls[0],geometry.targets(s)).some(r=>r.plant&&r.targetIndex===1&&r.potTargetIndex===2));
});
test('doubleRoutes detects cushion mirror bank shots with compensation variants',()=>{
  const s={balls:[ball(0,0,-.4,-.2),ball(1,1,0,-.55)],rules:{ballOn:2},pockets:[{x:0,z:.95,r:.08},{x:1,z:.95,r:.08}],bounds:{minX:-1.8,maxX:1.8,minZ:-.9,maxZ:.9}};
  const doubles=geometry.doubleRoutes(s,s.balls[0],geometry.targets(s));
  assert.ok(doubles.length>=1);
  assert.equal(doubles[0].doubleShot,true);
  assert.ok(doubles[0].aimVariants.length>=2);
});
test('transitionGraph on colour phase finds pocketable reds even when cue is blocked from reds',()=>{
  const s={balls:[ball(0,0,-.8,-.6),ball(5,5,-.75,-.52),ball(21,7,.5,.3),ball(3,1,.6,.6)],
    rules:{ballOn:252,playerIndex:0},pockets:[{x:-1,z:-1},{x:1,z:1}],bounds:{minX:-1,maxX:1,minZ:-1,maxZ:1}};
  assert.equal(geometry.attackRoutes(s,s.balls[0],[s.balls[3]]).length,0);
  const graph=geometry.transitionGraph(s,12);
  assert.ok(graph.some(e=>e.fromId===21&&e.toId===3));
});

test('transitionGraph keeps pocket obstruction specific to the departing ball',()=>{
  const s={balls:[ball(0,0,-.8,-.8),ball(1,1,0,.5),ball(2,1,.6,.1),ball(21,7,0,0)],
    rules:{ballOn:252},pockets:[{x:0,z:1}],bounds:{minX:-1,maxX:1,minZ:-1,maxZ:1}};
  const graph=geometry.transitionGraph(s,100);
  // Red 1 obstructs black's pocket lane until that specific red has been potted.
  assert.ok(graph.some(e=>e.fromId===1&&e.toId===21));
  assert.equal(graph.some(e=>e.fromId===2&&e.toId===21),false);
  assert.deepEqual(geometry.transitionGraph({...s,balls:s.balls.slice(1)},100),[]);
});

test('shadowZones excludes centres with either target edge visible',()=>{
  const s={balls:[ball(0,0,0,0),ball(1,1,0,.5),ball(2,2,-.045,.25),ball(3,1,-.1,.5)],
    rules:{ballOn:2},bounds:{minX:-1,maxX:1,minZ:-1,maxZ:1}};
  const blocker=s.balls[2],target=s.balls[1],length=Math.hypot(blocker.x-target.x,blocker.z-target.z);
  const exposedCue={...s.balls[0],x:blocker.x+(blocker.x-target.x)/length*.22,z:blocker.z+(blocker.z-target.z)/length*.22};
  assert.equal(geometry.visibleEdges(s,exposedCue,target),0);
  assert.equal(geometry.visibleEdges(s,exposedCue,s.balls[3]),1);
  const shadows=geometry.shadowZones(s);
  assert.deepEqual(shadows.map(q=>q.id),['shadow-2-1-0.1','shadow-2-3-0.1']);
  for(const shadow of shadows)for(const on of geometry.targets(s))assert.equal(geometry.visibleEdges(s,{...s.balls[0],...shadow.centre},on),0);
});


