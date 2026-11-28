const test=require('node:test'),assert=require('node:assert/strict');
const g=require('../src/search-geometry'),brain=require('../src/tactical-brain');
const ball=(i,n,x,z)=>({i,n,x,z,r:.026,active:true});
const state=()=>({balls:[ball(0,0,-.5,0),ball(1,1,-.2,.4),ball(2,7,.3,.4),ball(3,1,.7,-.3)],rules:{ballOn:2,playerIndex:0},scores:[0,0],pockets:[{x:-1,z:1},{x:1,z:1},{x:1,z:-1}],bounds:{minX:-1,maxX:1,minZ:-1,maxZ:1}});
test('bounded local graph alternates red and colour and sanitizes incompatible intent',()=>{
 const s=state(),b=brain.analyze(s,g);assert.ok(b.transitionGraph.length>0&&b.transitionGraph.length<=24);
 for(const e of b.transitionGraph){const from=s.balls.find(x=>x.i===e.fromId),to=s.balls.find(x=>x.i===e.toId);assert.notEqual(from.n===1,to.n===1);assert.equal(e.sector.targetId,e.toId);}
 const p=brain.normalizePlan({task:'invented',targetId:999,sectorId:'bad',preserveIds:[999,2]},b).primaryIntent;
 assert.ok(b.allowedTasks.includes(p.task));assert.ok(b.targetIds.includes(p.targetId));assert.deepEqual(p.preserveIds,[2]);
});
test('sector distance, angle and actual arrival are separate evidence',()=>{
 const sector={origin:{x:0,z:0},axis:{x:1,z:0},centre:{x:.4,z:0},minDistance:.3,maxDistance:.5,angleTolerance:.2,arrivalTolerance:.4,pocketIndex:0};
 assert.equal(g.sectorCheck({x:0,z:.4},sector).met,false);
 const absent=g.sectorCheck({x:.4,z:0},sector);assert.equal(absent.met,true);assert.equal(absent.arrivalAligned,false);
 assert.equal(g.sectorCheck({x:.4,z:0},sector,[{x:.2,z:0},{x:.4,z:0}]).arrivalAligned,true);
 assert.equal(g.sectorCheck({x:.4,z:0},sector,[{x:.4,z:.2},{x:.4,z:0}]).arrivalAligned,false);
});
test('position achievement uses actual continuation while preserving separate arrival evidence',()=>{
 const s=state(),b=brain.analyze(s,g),intent=b.defaultPrimary,sector=b.sectors.find(x=>x.id===intent.sectorId);assert.ok(sector);
 const balls=s.balls.filter(x=>x.i!==intent.targetId).map(x=>x.n===0?{...x,...sector.centre}:x),result={nextBalls:balls,potted:[intent.targetId],adjudication:{score:1,nextBallOn:252,continueBreak:true}};
 const untraced=brain.assess(s,{},result,intent,g,b);assert.equal(untraced.met,true);assert.equal(untraced.features.arrivalAligned,false);
 result.trace=[{x:sector.centre.x-sector.axis.x*.1,z:sector.centre.z-sector.axis.z*.1},sector.centre];
 const evaluated=brain.assess(s,{},result,intent,g,b);assert.equal(evaluated.met,true);assert.ok(evaluated.expectedNext);
 const next={...s,balls,rules:{ballOn:252}};assert.equal(brain.compliance(next,evaluated.expectedNext,g).met,true);
 next.balls=next.balls.filter(x=>x.i!==intent.nextBallId);assert.equal(brain.compliance(next,evaluated.expectedNext,g).met,false);
 result.adjudication.foul=true;assert.equal(brain.assess(s,{},result,intent,g,b).met,false);
});
test('directed pot seeds use no side spin; bank escapes get bounded moderate variants',()=>{
 const s=state(),b=brain.analyze(s,g),intent=b.defaultPrimary,seeds=g.generate(s),out=brain.directed(s,seeds,intent,g,b);
 assert.ok(out.length);assert.ok(out.every(c=>c.shot.side===0&&c.requiresTrace));
 const escape={kind:'escape',targetIndex:intent.targetId,label:'一库解球',shot:{direction:{x:1,z:0},power:.4,side:0,vertical:0,elevation:0}};
 assert.deepEqual(brain.directed(s,[escape],{...intent,task:'escape'},g,b).filter(c=>c.shot.side).map(c=>c.shot.side),[-.18,.18]);
});

test('feedback refinement uses actual cue miss and restricts side to observed cushions',()=>{
 const s=state(),brief=brain.analyze(s,g),intent=brief.defaultPrimary,sector=brief.sectors.find(x=>x.id===intent.sectorId),seed=g.generate(s).find(x=>x.targetIndex===intent.targetId&&x.kind==='attack');
 const start=s.balls[0],dx=sector.centre.x-start.x,dz=sector.centre.z-start.z,result={nextBalls:[ball(0,0,start.x+dx*.5,start.z+dz*.5)],contacts:[]};
 const refined=brain.refineIntent(s,seed,result,intent,g,brief);assert.equal(refined.length,6);assert.ok(refined[0].shot.power>seed.shot.power);assert.ok(refined.every(c=>c.shot.side===0&&c.destinationDistance>0));
 result.contacts=[{kind:'cushion'}];assert.deepEqual(brain.refineIntent(s,seed,result,intent,g,brief).filter(c=>c.shot.side).map(c=>c.shot.side),[-.16,.16]);
});
test('position seeds preserve independent pot lanes before varying power or spin',()=>{
 const s=state(),brief=brain.analyze(s,g),intent=brief.defaultPrimary,seeds=g.generate(s),out=brain.directed(s,seeds,intent,g,brief),lanes=[...new Set(seeds.filter(c=>c.kind==='attack'&&c.targetIndex===intent.targetId).map(c=>c.pocketIndex))];
 assert.ok(out.every(c=>c.kind==='attack'));assert.deepEqual(out.slice(0,Math.min(4,lanes.length)).map(c=>c.pocketIndex),lanes.slice(0,4));
 assert.ok(out.slice(0,Math.min(4,lanes.length)).every(c=>c.shot.vertical===0));
});
test('non-scoring contact and apparent new access cannot label defensive shot as development',()=>{
 const s=state(),brief=brain.analyze(s,g),intent={...brief.defaultFallback,task:'contain'},candidate={development:{clusterIds:[3],insuranceIds:[1]}},result={nextBalls:s.balls.map(b=>b.i===3?{...b,x:b.x-.3}:b),contacts:[{ballIndex:3}],potted:[],firstHits:[intent.targetId],adjudication:{score:0,nextBallOn:2,continueBreak:false}};
 assert.equal(brain.assess(s,candidate,result,intent,g,brief).features.problemHandled,false);
});
test('hanging jaw red is excluded from preserveIds and dynamic insurance waives respotted colours',()=>{
 const s=state();s.balls.push(ball(9,1,-.92,.92));
 const brief=brain.analyze(s,g);
 assert.ok(brief.roles.hangingIds.includes(9));
 assert.equal(brief.preserveIds.includes(9),false);
 const norm=brain.normalizePlan({task:'position',targetId:1,preserveIds:[9,2]},brief).primaryIntent;
 assert.deepEqual(norm.preserveIds,[2]);
 const assessed=brain.assess(s,{potTargetIndex:9},{nextBalls:s.balls.filter(b=>b.i!==9),potted:[9],adjudication:{score:1,nextBallOn:252,continueBreak:true}},{...norm,targetId:1,preserveIds:[9,2]},g,brief);
 assert.equal(assessed.features.preserveConsumed,0);
 assert.ok(assessed.expectedNext);
});
test('risk-only assessment retains the score and features without building a successor plan',()=>{
 const s=state(),brief=brain.analyze(s,g),intent=brief.defaultPrimary,sector=brief.sectors.find(x=>x.id===intent.sectorId);
 const result={nextBalls:s.balls.filter(x=>x.i!==intent.targetId).map(x=>x.n===0?{...x,...sector.centre}:x),potted:[intent.targetId],adjudication:{score:1,nextBallOn:252,continueBreak:true}};
 let graphCalls=0;const tracked={...g,transitionGraph(...args){graphCalls++;return g.transitionGraph(...args);}};
 const full=brain.assess(s,{},result,intent,tracked,brief);assert.ok(full.expectedNext);assert.equal(graphCalls,1);
 graphCalls=0;const riskOnly=brain.assess(s,{},result,intent,tracked,brief,{expectedNext:false});
 assert.deepEqual(riskOnly,{...full,expectedNext:null});assert.equal(graphCalls,0);
});


test('defensive directed budget retains original low-power safety before attack variants',()=>{
 const s=state(),b=brain.analyze(s,g),target=b.defaultPrimary.targetId;
 const attack={kind:'attack',targetIndex:target,pocketIndex:0,shot:{direction:{x:1,z:0},power:.3,vertical:0}};
 const safety={kind:'safety',targetIndex:target,shot:{direction:{x:1,z:0},power:.28,vertical:0}};
 const low={...safety,shot:{...safety.shot,power:.18,vertical:-.35}};
 const out=brain.directed(s,[attack,safety,low],{task:'contain',targetId:target},g,{...b,shadowZones:[]});
 assert.ok(out.length);assert.ok(out.every(c=>c.kind==='safety'));assert.equal(out[0],low);
});
