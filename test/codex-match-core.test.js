'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const Match=require('../src/codex-match-core'),Core=require('../src/rules-core');
const copy=value=>structuredClone(value);
const ball=(i,n,x,z=0)=>({i,n,r:Core.RADIUS,mass:.14,active:true,x,y:Core.RADIUS,z,spot:{x,y:Core.RADIUS,z},transient:{rfPower:1}});
function start(rules={},balls=[ball(0,0,0),ball(1,1,.5),ball(2,1,.65,.2),ball(3,7,1.4)]) {
  return {sceneId:'snooker',serial:{evolution:1},balls,rules:{ballOn:2,scores:[0,0],playerIndex:0,nRounds:0,
    freeBallAvailable:false,freeBallNominee:null,nominatedColour:null,nominationSource:null,...rules}};
}
function resultFor(before,{firstHits=[1],potted=[],overrides={},...ruling}={}) {
  const verdict=Core.adjudicate({...before.rules,balls:before.balls,firstHits,potted,...ruling});
  const nextBalls=before.balls.map(b=>({...b,active:potted.includes(b.i)&&!verdict.respots.includes(b.i)?false:b.active}));
  if(verdict.requiresInHand)nextBalls[0].active=true;
  const scores=before.rules.scores.map((s,i)=>s+(verdict.score>0&&i===before.rules.playerIndex?verdict.score:verdict.score<0&&i!==before.rules.playerIndex?-verdict.score:0));
  const black=Core.blackFrameOutcome({...before.rules,balls:before.balls,score:verdict.score,scores});
  if(black){verdict.frameOutcome=black;verdict.continueBreak=false;}
  const nextContext={ballOn:verdict.nextBallOn,inHand:verdict.requiresInHand?2:0};
  if(black==='respot'){Object.assign(nextContext,{ballOn:128,inHand:2,respottedBlack:true,requiresDraw:true});nextBalls.forEach(b=>b.active=true);}
  return {status:'complete',adjudication:verdict,nextBalls,nextContext,potted,firstHits,simulatedSeconds:2,...overrides};
}
test('three frames maximum uses two wins and medium effort with a fixed balanced baseline',()=>{
  assert.equal(Match.CONFIG.winsRequired,2);assert.equal(Match.CONFIG.localStyle,'balanced');
  assert.deepEqual(Match.CONFIG.matches.map(m=>m.effort),['medium']);assert.equal(Match.CONFIG.skill,'strong');
});
test('legal red adds points exactly once, continues the visit, and uses authoritative physical continuation',()=>{
  const before=start(),original=copy(before),result=resultFor(before,{potted:[1]});
  result.nextSnapshot={...copy(before),serial:{evolution:456},balls:copy(result.nextBalls),
    rules:{...before.rules,ballOn:252,scores:[1,0],nRounds:1,playerIndex:0}};
  const next=Match.advance(before,result,{core:Core});
  assert.deepEqual(next.snapshot,result.nextSnapshot);assert.deepEqual(next.snapshot.rules.scores,[1,0]);
  assert.equal(next.pending,null);assert.deepEqual(before,original);
  next.snapshot.rules.scores[0]=999;assert.deepEqual(result.nextSnapshot.rules.scores,[1,0]);
});
test('legal safety switches the player and clears per-stroke declarations without inventing a score',()=>{
  const before=start({freeBallDeclined:true,nominatedColour:7,nominationSource:'manual'}),result=resultFor(before);
  const next=Match.advance(before,result,{core:Core});
  assert.deepEqual(next.snapshot.rules.scores,[0,0]);assert.equal(next.snapshot.rules.playerIndex,1);
  assert.equal(next.snapshot.rules.nRounds,1);assert.equal(next.snapshot.rules.freeBallNominee,null);
  assert.equal(next.snapshot.rules.nominatedColour,null);assert.equal(next.pending,null);
});

test('custom seventeen-over finish preserves a leading scoring visit and ends at its first interruption',()=>{
  const colours=[ball(0,0,0),...[2,3,4,5,6,7].map((n,i)=>ball(i+1,n,.4+i*.15))];
  const before=start({ballOn:4,scores:[44,0]},colours);
  let next=Match.advance(before,resultFor(before,{firstHits:[1],potted:[1]}),{core:Core});
  assert.equal(next.complete,undefined);assert.deepEqual(next.snapshot.rules.scores,[46,0]);
  next=Match.advance(next.snapshot,resultFor(next.snapshot,{firstHits:[2]}),{core:Core});
  assert.equal(next.complete,true);assert.equal(next.winner,0);assert.equal(next.reason,'custom-excess-threshold');
  assert.equal(next.earlyOutcome.excess,21);
  const sixteen=start({ballOn:4,scores:[43,0]},colours);
  assert.equal(Match.advance(sixteen,resultFor(sixteen,{firstHits:[1]}),{core:Core}).complete,undefined);
});

test('a trailing optional yellow pot can terminate the frame while the trailing player continues scoring',()=>{
  const before=start({ballOn:252,nominatedColour:2,playerIndex:1,scores:[46,0]},
    [ball(0,0,0),...[2,3,4,5,6,7].map((n,i)=>ball(i+1,n,.4+i*.15))]);
  const next=Match.advance(before,resultFor(before,{firstHits:[1],potted:[1]}),{core:Core});
  assert.equal(next.complete,true);assert.equal(next.winner,0);assert.equal(next.earlyOutcome.remaining,27);
  assert.deepEqual(next.snapshot.rules.scores,[46,2]);assert.equal(next.earlyOutcome.excess,17);
});

test('potting the final pink preserves the leading players black attempt, then a miss ends the frame',()=>{
  const before=start({ballOn:64,scores:[2,0]},[ball(0,0,0),ball(1,6,.7),ball(2,7,1.4)]);
  const next=Match.advance(before,resultFor(before,{firstHits:[1],potted:[1]}),{core:Core});
  assert.equal(next.complete,undefined);assert.equal(Match.earlyOutcome(next.snapshot,{core:Core}),null);
  assert.deepEqual(next.snapshot.rules.scores,[8,0]);assert.equal(next.snapshot.rules.ballOn,128);
  const miss=Match.advance(next.snapshot,resultFor(next.snapshot,{firstHits:[2]}),{core:Core});
  assert.equal(miss.complete,true);assert.equal(miss.winner,0);assert.equal(miss.reason,'custom-black-lead');
  const trailing={...next.snapshot,rules:{...next.snapshot.rules,playerIndex:1}};
  assert.equal(Match.earlyOutcome(trailing,{core:Core}).winner,0);
});

test('stable custom finish waits for foul choices and free-ball review and preserves old checkpoint scoring visits',()=>{
  const snapshot=start({ballOn:4,scores:[44,0]},[ball(0,0,0),...[2,3,4,5,6,7].map((n,i)=>ball(i+1,n,.4+i*.15))]);
  assert.equal(Match.earlyOutcome(snapshot,{core:Core}).winner,0);
  assert.equal(Match.earlyOutcome(snapshot,{core:Core,pending:{offender:0}}),null);
  assert.equal(Match.earlyOutcome({...snapshot,rules:{...snapshot.rules,freeBallReview:true}},{core:Core}),null);
  assert.equal(Match.earlyOutcome({...snapshot,rules:{...snapshot.rules,freeBallAvailable:true}},{core:Core}),null);
  assert.equal(Match.earlyOutcome(snapshot,{core:Core,lastOutcome:{actor:0,score:1,foulCode:0}}),null);
  const foul=Match.advance(snapshot,resultFor(snapshot,{firstHits:[]}),{core:Core});
  assert.equal(foul.complete,undefined);assert.deepEqual(foul.snapshot.rules.scores,[44,4]);assert.ok(foul.pending);
  assert.equal(Match.earlyOutcome(foul.snapshot,{core:Core}),null);
});
test('foul penalty goes only to opponent, preserves restore position, and cue foul creates in-hand',()=>{
  const before=start({scores:[12,8]}),result=resultFor(before,{potted:[0]});
  const next=Match.advance(before,result,{core:Core});
  assert.deepEqual(next.snapshot.rules.scores,[12,12]);assert.equal(next.snapshot.rules.playerIndex,1);
  assert.equal(next.snapshot.rules.inHand,2);assert.equal(next.pending.offender,0);assert.equal(next.pending.miss,false);
  assert.deepEqual(next.pending.before,before);assert.equal(next.pending.result.foulCode&Core.FOUL.CUE_POTTED,Core.FOUL.CUE_POTTED);
  next.pending.before.balls[0].x=99;assert.equal(before.balls[0].x,0);
});
test('foul-and-miss relies on settled legal nominal evidence when no direct hit is proven',()=>{
  const before=start(),result=resultFor(before,{firstHits:[]});
  const uncertainCore={...Core,hasDirectHit:()=>({hasDirectHit:false})};
  const nominal=resultFor(before),candidate={shot:{direction:{x:1,z:0},power:.3},result:nominal};
  const next=Match.advance(before,result,{core:uncertainCore,candidate});
  assert.equal(next.pending.miss,true);assert.equal(next.ruling.nominalLegal,true);
  const partial=Match.advance(before,result,{core:uncertainCore,candidate:{outcome:{score:0,foulCode:0}}});
  assert.equal(partial.pending.miss,false);assert.equal(partial.ruling.nominalLegal,false);
  const incomplete=Match.advance(before,result,{core:uncertainCore,candidate:{shot:candidate.shot,result:{...nominal,status:'incomplete'}}});
  assert.equal(incomplete.pending.miss,false);
});
test('a needed-snookers position is not marked Miss even when a direct hit exists',()=>{
  const before=start({scores:[0,100]}),next=Match.advance(before,resultFor(before,{firstHits:[]}),{core:Core});
  assert.equal(next.ruling.needsSnookers,true);assert.equal(next.pending.miss,false);
});
test('free-ball miss assessment checks the nominated index rather than visible original reds',()=>{
  const before=start({freeBallAvailable:true,freeBallNominee:3},[ball(0,0,0),ball(1,1,1),ball(2,5,0,.5),ball(3,7,0,1)]);
  assert.equal(Core.hasDirectHit(before.balls,2).hasDirectHit,true);
  const next=Match.advance(before,resultFor(before,{firstHits:[]}),{core:Core});
  assert.equal(next.ruling.direct,false);assert.equal(next.pending.miss,false);
});
test('a nominated red alone is tested when another red is visible on a colour turn',()=>{
  const before=start({ballOn:252,nominatedColour:7,nominationSource:'manual',freeBallAvailable:true,freeBallNominee:1},
    [ball(0,0,0),ball(1,1,0,1),ball(2,1,1),ball(3,5,0,.5),ball(4,7,1.4)]);
  const next=Match.advance(before,resultFor(before,{firstHits:[]}),{core:Core});
  assert.equal(next.ruling.direct,false);assert.equal(next.pending.miss,false);
});
test('a legal free-ball red and real red both score and nomination clears for the next colour',()=>{
  const before=start({freeBallAvailable:true,freeBallNominee:3}),result=resultFor(before,{firstHits:[3],potted:[1,3]});
  const next=Match.advance(before,result,{core:Core});
  assert.deepEqual(next.snapshot.rules.scores,[2,0]);assert.equal(next.snapshot.rules.ballOn,252);
  assert.equal(next.snapshot.balls.find(b=>b.i===3).active,true);assert.equal(next.snapshot.balls.find(b=>b.i===1).active,false);
  assert.equal(next.snapshot.rules.freeBallAvailable,false);assert.equal(next.snapshot.rules.freeBallNominee,null);
});
test('last black pot ends non-tied frame and final black foul awards seven before choosing winner',()=>{
  const balls=[ball(0,0,0),ball(1,7,1)];
  let before=start({ballOn:128,scores:[20,18]},balls),result=resultFor(before,{potted:[1]});
  let next=Match.advance(before,result,{core:Core});
  assert.equal(next.complete,true);assert.equal(next.winner,0);assert.deepEqual(next.snapshot.rules.scores,[27,18]);
  assert.equal(next.snapshot.rules.ballOn,0);
  before=start({ballOn:128,scores:[20,18]},balls);result=resultFor(before,{firstHits:[]});next=Match.advance(before,result,{core:Core});
  assert.equal(next.complete,true);assert.equal(next.winner,1);assert.deepEqual(next.snapshot.rules.scores,[20,25]);assert.equal(next.pending,null);
});
test('tied final black respots, draws next player with resumable random and remains in hand',()=>{
  const before=start({ballOn:128,scores:[0,7]},[ball(0,0,0),ball(1,7,1)]),result=resultFor(before,{potted:[1]});
  const next=Match.advance(before,result,{core:Core,random:()=>.8});
  assert.equal(next.draw,true);assert.equal(next.complete,undefined);assert.deepEqual(next.snapshot.rules.scores,[7,7]);
  assert.equal(next.snapshot.rules.ballOn,128);assert.equal(next.snapshot.rules.respottedBlack,true);
  assert.equal(next.snapshot.rules.inHand,2);assert.equal(next.snapshot.rules.playerIndex,1);assert.equal(next.snapshot.rules.requiresDraw,false);
  const second=Match.advance(next.snapshot,resultFor(next.snapshot,{firstHits:[],potted:[]}),{core:Core});
  assert.equal(second.complete,true);assert.equal(second.winner,0);assert.deepEqual(second.snapshot.rules.scores,[14,7]);
});
test('incomplete physics cannot advance scores or silently become a legal stroke',()=>{
  const before=start(),original=copy(before),result=resultFor(before);
  for(const altered of [{...result,status:'incomplete'},{...result,adjudication:null},{...result,nextBalls:null}])
    assert.throws(()=>Match.advance(before,altered,{core:Core}),/complete ruling/);
  assert.deepEqual(before,original);
});
test('install preserves full ball identities and physical constants while replacing settled positions',()=>{
  const before=start(),next={rules:{...before.rules,scores:[1,0]},serial:{evolution:2},balls:before.balls.map(b=>({i:b.i,n:b.n,x:b.x+.1,y:b.y,z:b.z,active:b.active}))};
  const installed=Match.install(before,next);
  assert.equal(installed.balls[1].mass,.14);assert.deepEqual(installed.balls[1].spot,before.balls[1].spot);
  assert.equal(installed.balls[1].transient,undefined);assert.equal(installed.serial.evolution,2);
  assert.throws(()=>Match.install(before,{...next,balls:next.balls.slice(1)}),/Missing ball/);
});
test('seeded random checkpoint resumes the exact execution-error sequence',()=>{
  const a=Match.randomFor(123);a();a();const saved=a.state(),expected=[a(),a(),a()];
  const restored=Match.randomFor(saved);assert.deepEqual([restored(),restored(),restored()],expected);
});


test('shot comparison ignores object order and separates route from parameter differences',()=>{
 const {compareShots}=require('../src/codex-match-core');
 const a={targetIndex:4,pocketIndex:2,shot:{direction:{x:1,z:0},power:.3,side:0,vertical:0}};
 const b={pocketIndex:2,targetIndex:4,shot:{power:.3,direction:{z:0,x:1},elevation:0}};
 assert.deepEqual(compareShots(a,b),{routeDifference:false,parameterDifference:false,differing:false});
 assert.deepEqual(compareShots(a,{...b,shot:{...b.shot,power:.31}}),{routeDifference:false,parameterDifference:true,differing:true});
 assert.deepEqual(compareShots(a,{...b,pocketIndex:3}),{routeDifference:true,parameterDifference:false,differing:true});
});
