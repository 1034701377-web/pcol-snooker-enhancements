'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const C=require('../src/rules-core.js');
const b=(i,n,x,z=0,extra={})=>({i,n,active:true,x,y:C.RADIUS,z,...extra});
const cue=b(0,0,0);
const set=[cue,b(1,1,1),b(2,1,1.1,.1),b(3,2,-1,-.3),b(4,3,-1,.3),b(5,4,-1),b(6,5,0,.7),b(7,6,.8,.5),b(8,7,1.3,.5)];
const shot=overrides=>C.adjudicate({ballOn:2,balls:set,firstHits:[1],...overrides});

test('pink respot prefers the top side even when the Baulk side is closer',()=>{
  const pink=b(20,6,.86,0,{active:false}),blocker=b(1,1,.885);
  const x=C.pinkRespotX([pink,blocker],pink,-1.77,1.77);
  assert.ok(Math.abs(x-(blocker.x+2*C.RADIUS+2*C.CONTACT_EPS))<1e-10);
  assert.ok(x-blocker.x>2*C.RADIUS+C.CONTACT_EPS);
});
test('pink respot uses the nearest Baulk-side gap only when the top side is full',()=>{
  const pink=b(20,6,.86,0,{active:false});
  const blockers=Array.from({length:13},(_,i)=>b(i+1,1,.89+i*.07));
  const x=C.pinkRespotX([pink,...blockers],pink,-1.77,1.77);
  assert.ok(Math.abs(x-(.89-2*C.RADIUS-2*C.CONTACT_EPS))<1e-10);
});

test('remaining maximum includes final colour after the last red',()=>{
  const colours=[cue,...[2,3,4,5,6,7].map((n,i)=>b(16+i,n,i))];
  assert.equal(C.remainingPoints([...colours,...Array.from({length:15},(_,i)=>b(i+1,1,i))],2),147);
  assert.equal(C.remainingPoints(colours,252),34);
  assert.equal(C.remainingPoints(colours,4),27);
  assert.equal(C.remainingPoints(colours.filter(v=>v.n===0||v.n>=6),64),13);
});
test('free ball adds possible points before deciding concession eligibility',()=>{
  const colours=[cue,...[2,3,4,5,6,7].map((n,i)=>b(16+i,n,i))];
  assert.equal(C.remainingPoints([...colours,b(1,1,1)],2,{freeBall:true}),43);
  assert.equal(C.remainingPoints(colours,4,{freeBall:true}),29);
  assert.equal(C.concessionStatus({balls:colours,ballOn:4,scores:[0,28],playerIndex:0,freeBall:true}).eligible,false);
});
test('custom concession is available at one over, not merely one behind',()=>{
  const colours=[cue,...[2,3,4,5,6,7].map((n,i)=>b(16+i,n,i))];
  const status=score=>C.concessionStatus({balls:colours,ballOn:4,scores:[0,score],playerIndex:0});
  assert.equal(status(1).eligible,false);assert.equal(status(27).eligible,false);
  assert.deepEqual(status(28),{eligible:true,playerIndex:0,remaining:27,deficit:28,excess:1,threshold:1});
  assert.equal(status(29).eligible,true);
  assert.equal(C.concessionStatus({balls:colours,ballOn:4,scores:[0,46],playerIndex:0,threshold:20}).eligible,false);
});
test('leader, practice and an already-ended frame cannot concede through this option',()=>{
  const args={balls:[cue,b(21,7,1)],ballOn:128,scores:[0,30],playerIndex:0};
  assert.equal(C.concessionStatus({...args,playerIndex:1}).eligible,false);
  assert.equal(C.concessionStatus({...args,ballOn:0}).eligible,false);
  assert.equal(C.concessionStatus({...args,ballOn:65535}).eligible,false);
  assert.equal(C.concessionStatus({...args,scores:[0]}).eligible,false);
});

test('custom early finish starts at seventeen over after the leader break ends',()=>{
  const balls=[cue,...[2,3,4,5,6,7].map((n,i)=>b(16+i,n,i))],base={balls,ballOn:4,actor:0,continueBreak:false};
  assert.equal(C.earlyFrameOutcome({...base,scores:[43,0]}),null);
  assert.deepEqual(C.earlyFrameOutcome({...base,scores:[44,0]}),
    {winner:0,loser:1,deficit:44,remaining:27,excess:17,threshold:17,reason:'excess-threshold'});
  assert.equal(C.earlyFrameOutcome({...base,scores:[44,0],continueBreak:true}),null);
  assert.equal(C.earlyFrameOutcome({...base,scores:[0,44],actor:1,continueBreak:true}),null);
  assert.equal(C.earlyFrameOutcome({...base,scores:[44,0],actor:1,continueBreak:true}).winner,0);
  assert.equal(C.earlyFrameOutcome({balls,ballOn:4,scores:[0,44]}).winner,1);
  // Settled foul points can bring an otherwise terminating lead below 17 over.
  assert.equal(C.earlyFrameOutcome({...base,scores:[44,4]}),null);
});

test('trailing player loses immediately when a low optional colour reduces remaining maximum',()=>{
  const balls=[cue,...[2,3,4,5,6,7].map((n,i)=>b(16+i,n,i))];
  assert.equal(C.remainingPoints(balls,252),34);
  assert.equal(C.earlyFrameOutcome({balls,ballOn:252,scores:[46,0]}),null);
  const result=C.adjudicate({balls,ballOn:252,nominatedColour:2,firstHits:[16],potted:[16]});
  assert.equal(result.score,2);assert.equal(result.nextBallOn,4);
  assert.equal(C.earlyFrameOutcome({balls,ballOn:result.nextBallOn,scores:[46,result.score],actor:1,continueBreak:result.continueBreak}).excess,17);
});

test('custom only-black finish waits for the trailing turn and uses score lead, not excess',()=>{
  const balls=[cue,b(21,7,1)],base={balls,ballOn:128,playerIndex:1,actor:0,continueBreak:false};
  assert.equal(C.earlyFrameOutcome({...base,scores:[7,0]}),null);
  assert.deepEqual(C.earlyFrameOutcome({...base,scores:[8,0]}),
    {winner:0,loser:1,deficit:8,remaining:7,excess:1,threshold:8,reason:'black-lead'});
  assert.equal(C.earlyFrameOutcome({...base,scores:[14,0],blackLeadThreshold:15}),null);
  assert.equal(C.earlyFrameOutcome({...base,scores:[15,0],blackLeadThreshold:15}).winner,0);
  assert.equal(C.earlyFrameOutcome({...base,ballOn:252,scores:[8,0]}),null);
  for(const lead of [8,40]){
    assert.equal(C.earlyFrameOutcome({...base,scores:[lead,0],playerIndex:0,continueBreak:true}),null);
    assert.equal(C.earlyFrameOutcome({...base,scores:[lead,0],playerIndex:0,actor:null}),null);
    assert.equal(C.earlyFrameOutcome({...base,scores:[0,lead],playerIndex:0}).winner,1);
  }
});

test('early finish includes free-ball points and defers uncertain or inactive frames',()=>{
  const balls=[cue,...[2,3,4,5,6,7].map((n,i)=>b(16+i,n,i))],base={balls,ballOn:4,scores:[44,0]};
  assert.equal(C.earlyFrameOutcome({...base,freeBall:true}),null);
  assert.equal(C.earlyFrameOutcome({...base,scores:[46,0],freeBall:true}).excess,17);
  assert.equal(C.earlyFrameOutcome({...base,freeBallReview:true}),null);
  assert.equal(C.earlyFrameOutcome({...base,freeBall:null}),null);
  for(const ballOn of [0,65535])assert.equal(C.earlyFrameOutcome({...base,ballOn}),null);
  assert.equal(C.earlyFrameOutcome({...base,scores:[44]}),null);
  assert.equal(C.earlyFrameOutcome({...base,scores:[44,NaN]}),null);
  assert.equal(C.earlyFrameOutcome({...base,scores:[44,44]}),null);
});

test('bitmasks enumerate red, optional colours, and final colour',()=>{
  assert.deepEqual(C.ballOnNumbers(2),[1]);assert.deepEqual(C.ballOnNumbers(252),[2,3,4,5,6,7]);assert.deepEqual(C.ballOnNumbers(128),[7]);
});
test('cushion alone cannot cause a snooker',()=>{
  const r=C.isSnookered([cue,b(1,1,1)],2,undefined,{cushions:[{x:.5,z:0}]});
  assert.equal(r.snookered,false);assert.deepEqual(r.clearTargets,[1]);
});
test('blocking only one extreme edge is a snooker but still a direct hit',()=>{
  const balls=[cue,b(1,1,1),b(2,7,.5,.045)];
  const r=C.isSnookered(balls,2);assert.equal(r.snookered,true);
  assert.notEqual(r.details[0].leftBlockedBy.length,r.details[0].rightBlockedBy.length);
  assert.equal(C.hasDirectHit(balls,2).hasDirectHit,true);
});
test('another visible red suffices, and reds do not snooker reds',()=>{
  assert.equal(C.isSnookered([cue,b(1,1,1),b(2,7,.5),b(3,1,1,.5)],2).snookered,false);
  assert.equal(C.isSnookered([cue,b(1,1,1),b(2,1,.5)],2).snookered,false);
  assert.equal(C.hasDirectHit([cue,b(1,1,1),b(2,1,.5)],2).target,2);
});
test('ball behind target cannot cause a snooker',()=>assert.equal(C.isSnookered([cue,b(1,1,1),b(2,7,1.2)],2).snookered,false));
test('central blocker has no direct contact route',()=>assert.equal(C.hasDirectHit([cue,b(1,1,1),b(2,7,.5)],2).hasDirectHit,false));
test('direct-hit witness first touches target and permits narrow visible edge',()=>{
  const balls=[cue,b(1,1,2),b(2,7,1,.0266)];
  assert.equal(C.isSnookered(balls,2).snookered,true);
  const r=C.hasDirectHit(balls,2);assert.equal(r.hasDirectHit,true);assert.equal(r.target,1);assert.ok(r.direction.z<0);
});
test('D sampling cannot prove an in-hand snooker',()=>{
  for(const f of [C.isSnookered,C.hasDirectHit]){
    const r=f([cue,b(1,1,1),b(2,7,.5)],2,undefined,{inHand:true,positions:[cue]});
    assert.equal(r.indeterminate,true);assert.equal('snookered' in r?r.snookered:r.hasDirectHit,null);
  }
});
test('touching cue-target geometry is referred for a touching-ball ruling',()=>{
  assert.equal(C.isSnookered([cue,b(1,1,2*C.RADIUS)],2).snookered,null);
  assert.equal(C.hasDirectHit([cue,b(1,1,2*C.RADIUS)],2).hasDirectHit,null);
});

const missRuling=(balls,{ballOn=2,nominatedColour=null,freeBallNominee=null,firstHits=[],potted=[],inHand=0,needsSnookers=false,repeat=false}={})=>{
  const touching=C.touchingStatus({balls,ballOn,nominatedColour,freeBallNominee});
  const result=C.adjudicate({balls,ballOn,nominatedColour,freeBallNominee,firstHits,potted,touchingAtStart:touching.indices});
  return C.assessMiss({before:{balls,context:{ballOn,inHand},nominatedColour,freeBallNominee,touching},result:{...result,firstHits},needsSnookers,repeat});
};
test('miss ruling separates a full ball, a thin direct hit, an obstructed escape, and score exceptions',()=>{
  const open=[cue,b(1,1,1)],thin=[...open,b(2,7,.5,.045)],hidden=[...open,b(2,7,.5)];
  assert.deepEqual(missRuling(open),{miss:true,reviewMiss:false,fullBall:true});
  assert.deepEqual(missRuling(thin),{miss:true,reviewMiss:false,fullBall:false});
  assert.equal(missRuling(hidden).reviewReason,'effort');
  assert.equal(missRuling(hidden,{inHand:2}).reviewReason,'in-hand');
  for(const table of [open,thin,hidden])assert.deepEqual(missRuling(table,{needsSnookers:true}),{miss:false,reviewMiss:false,fullBall:false});
  assert.deepEqual(missRuling(open,{needsSnookers:true,repeat:true}),{miss:true,reviewMiss:false,fullBall:true});
});
test('miss ruling uses selectable colours for visibility and requires failure to hit the actual nominated ball',()=>{
  const col=[cue,b(1,1,.45),b(2,7,1),b(3,2,-1)];
  assert.equal(missRuling(col,{ballOn:252,nominatedColour:7,firstHits:[3]}).fullBall,true);
  assert.equal(missRuling([cue,b(1,1,.45),b(2,7,1)],{ballOn:128,firstHits:[1]}).reviewReason,'effort');
  const touching=[cue,b(1,2,2*C.RADIUS),b(2,7,1),b(3,1,.45)];
  assert.equal(missRuling(touching,{ballOn:252,nominatedColour:7,firstHits:[3]}).fullBall,true);
  const free=[cue,b(1,1,.6),b(2,7,-1),b(3,2,1,.5)];
  assert.equal(missRuling(free,{freeBallNominee:2,firstHits:[1]}).miss,true);
  for(const shot of [{firstHits:[1,3]},{firstHits:[1],potted:[3]},{freeBallNominee:2,firstHits:[1,2],potted:[3]}])
    assert.deepEqual(missRuling(free,{...shot,repeat:true}),{miss:false,reviewMiss:false,fullBall:false});
  const legalTouch=[cue,b(1,1,2*C.RADIUS),b(2,7,.5)];
  assert.equal(missRuling(legalTouch,{firstHits:[2],potted:[2],repeat:true}).miss,false);
});

test('automatic colour nomination uses the first reachable ball, not colours behind it',()=>{
  const bs=[cue,b(19,5,1),b(20,6,2),b(21,7,3)];
  assert.deepEqual(C.inferColour(bs,{x:8,z:0}),{colour:5,ballIndex:19,reason:'direct'});
  assert.equal(C.inferColour(bs,{x:-1,z:0}).colour,null);
});

test('automatic nomination accepts a thin visible edge but asks about exact tangency',()=>{
  assert.equal(C.inferColour([cue,b(19,5,1,2*C.RADIUS-1e-6)],{x:1,z:0}).colour,5);
  assert.equal(C.inferColour([cue,b(19,5,1,2*C.RADIUS)],{x:1,z:0}).reason,'ambiguous');
});

test('a red blocker or a cushion-first aim cannot nominate an unrelated visible colour',()=>{
  assert.equal(C.inferColour([cue,b(1,1,.5),b(19,5,1),b(20,6,0,1)],{x:1,z:0}).reason,'blocked-by-red');
  assert.equal(C.inferColour([cue,b(19,5,0,1)],{x:1,z:0}).reason,'no-direct-target');
});

test('simultaneous first candidates and touching balls require a declaration',()=>{
  assert.equal(C.inferColour([cue,b(19,5,1,.03),b(20,6,1,-.03)],{x:1,z:0}).reason,'ambiguous');
  assert.equal(C.inferColour([cue,b(19,5,2*C.RADIUS)],{x:1,z:0}).reason,'touching');
  assert.equal(C.inferColour([cue,b(19,5,1)],{x:0,z:0}).reason,'invalid-aim');
});

const touchingSet=[cue,b(1,1,2*C.RADIUS),b(13,1,1.5),b(21,7,-1)];
const touchingShot=args=>C.adjudicate({ballOn:2,balls:touchingSet,touchingAtStart:[1],...args});
test('touching detection uses contact distance rather than visibly nearby balls',()=>{
  const info=C.touchingStatus({balls:touchingSet,ballOn:2});assert.deepEqual(info.indices,[1]);assert.equal(info.deemedHit,true);
  assert.equal(C.touchingStatus({balls:[cue,b(1,1,2*C.RADIUS+.001)],ballOn:2}).deemedHit,false);
  assert.equal(C.touchingStatus({balls:[cue,b(1,1,2*C.RADIUS+.0001880119535681915)],ballOn:2}).deemedHit,true);
  assert.equal(C.touchingStatus({balls:[cue,b(1,1,2*C.RADIUS+.000201)],ballOn:2}).deemedHit,false);
});
test('an observed second cue-tip strike is a foul, independent of how close object balls are',()=>{
  assert.equal(touchingShot({cueStrikes:1}).foulCode,0);
  const twice=touchingShot({cueStrikes:2});assert.equal(twice.score,-4);assert.ok(twice.foulCode&C.FOUL.DOUBLE_HIT);
  assert.equal(C.adjudicate({ballOn:128,balls:[cue,b(21,7,1)],firstHits:[21],cueStrikes:2}).score,-7);
});
test('playing away from a touching red satisfies first contact even with no later hit',()=>{
  const result=touchingShot({});assert.equal(result.foulCode,0);assert.equal(result.score,0);assert.equal(result.touching.deemedHit,true);
});
test('a touching red permits the black-red plant; pocketing the black remains illegal',()=>{
  const result=touchingShot({firstHits:[21],potted:[13]});assert.equal(result.foulCode,0);assert.equal(result.score,1);assert.equal(result.nextBallOn,252);
  assert.equal(touchingShot({firstHits:[21],potted:[21,13]}).score,-7);
});
test('touching a non-target does not exempt missing or hitting the wrong ball',()=>{
  assert.equal(touchingShot({touchingAtStart:[21]}).score,-4);
  const result=touchingShot({touchingAtStart:[21],firstHits:[21]});assert.equal(result.score,-7);assert.ok(result.foulCode&C.FOUL.FIRST_HIT);
});
test('a touching colour requires declaration; only the chosen touching colour is deemed hit',()=>{
  const bs=[cue,b(17,3,2*C.RADIUS),b(21,7,-1)];
  const args={balls:bs,ballOn:252,touchingAtStart:[17]};
  assert.equal(C.touchingStatus({...args,nominatedColour:7}).requiresColourDeclaration,true);
  assert.equal(C.adjudicate({...args,nominatedColour:3}).score,0);
  assert.equal(C.adjudicate({...args,nominatedColour:7}).score,-7);
  assert.equal(C.adjudicate({...args,nominatedColour:7,firstHits:[21],potted:[21]}).score,7);
});
test('touching the nominated free ball counts; touching only the original target does not',()=>{
  const args={balls:[...touchingSet,b(19,5,.5)],ballOn:2,freeBallNominee:19};
  assert.equal(C.adjudicate({...args,touchingAtStart:[19],firstHits:[21],potted:[13]}).score,1);
  const result=C.adjudicate({...args,touchingAtStart:[1]});assert.equal(result.score,-4);assert.equal(result.touching.deemedHit,false);
});
test('initially pushing touching balls incurs the highest relevant penalty',()=>{
  const red=touchingShot({firstHits:[1],pushedTouching:[1]});assert.equal(red.score,-4);assert.ok(red.foulCode&C.FOUL.PUSH);
  const black=touchingShot({touchingAtStart:[1,21],firstHits:[21],pushedTouching:[1,21]});assert.equal(black.score,-7);assert.ok(black.foulCode&C.FOUL.PUSH);
});

const jb=(i,n,x,z=0)=>b(i,n,x,z,{r:.1,y:.1});
const jumpBalls=[jb(0,0,0),jb(1,7,1)];
const tr=points=>points.map(([x,y,z=0],t)=>({t,x,y,z,balls:jumpBalls.map(v=>({...v}))}));
const over=tr([[0,.1],[.6,.1],[.8,.5],[1,.5],[1.2,.5],[1.5,.1]]);
test('legal airborne stroke without passing over any ball is not a jump foul',()=>{
  const trace=tr([[0,.1],[.5,.5,1],[1,.5,1],[1.5,.1,1]]);
  assert.equal(C.evaluateJump(trace,jumpBalls,[],.1).foul,false);
});
test('cue passing above an obstacle without contact is a jump foul',()=>{
  const r=C.evaluateJump(over,jumpBalls,[],.1);assert.equal(r.foul,true);assert.deepEqual(r.offendingBalls,[1]);
});
test('swept geometry catches crossing between samples',()=>{
  const r=C.evaluateJump(tr([[0,.1],[.6,.5],[1.4,.5],[1.5,.1]]),jumpBalls,[],.1);assert.equal(r.foul,true);
});
test('jump over a different ball after first contact is excepted',()=>{
  const balls=[...jumpBalls,jb(2,1,-.5)];
  const r=C.evaluateJump(over,balls,[{t:.2,ballIndex:2,legal:true}],.1);assert.equal(r.foul,false);assert.ok(r.details.some(d=>d.exception.startsWith('20(a)')));
});
test('a touching ball cannot be used as contact-first jump exception',()=>{
  const balls=[...jumpBalls,jb(2,1,-.2)];assert.equal(C.evaluateJump(over,balls,[{t:.2,ballIndex:2,legal:true}],.1).foul,true);
});
test('airborne contact and near-side landing is legal',()=>{
  const trace=tr([[0,.1],[.7,.5],[.9,.35],[.7,.35],[.5,.1]]);
  const r=C.evaluateJump(trace,jumpBalls,[{t:2,ballIndex:1}],.1);assert.equal(r.foul,false);assert.ok(r.details.some(d=>d.exception.startsWith('20(b)')));
});
test('airborne contact and definite far-side landing is illegal',()=>assert.equal(C.evaluateJump(over,jumpBalls,[{t:3,ballIndex:1}],.1).foul,true));
test('moving object current landing position is used for exception 20(b)',()=>{
  const trace=over.map(s=>({...s,balls:s.balls.map(v=>v.i===1?{...v,x:s.t>=3?1+(s.t-3)*.5:1}:v)}));
  const r=C.evaluateJump(trace,jumpBalls,[{t:2.5,ballIndex:1}],.1);assert.equal(r.foul,false);assert.ok(r.details.some(d=>d.exception && d.exception.startsWith('20(b)')));
});
test('no moving ball position at landing yields review instead of a false foul',()=>{
  const r=C.evaluateJump(over.map(({balls,...s})=>s),jumpBalls,[{t:3,ballIndex:1}],.1);assert.equal(r.foul,false);assert.equal(r.indeterminate,true);
});
test('legal hit then cushion then jump over same ball is excepted',()=>{
  const r=C.evaluateJump(over,jumpBalls,[{t:.2,ballIndex:1,legal:true},{t:.4,kind:'cushion'}],.1);assert.equal(r.foul,false);assert.ok(r.details.some(d=>d.exception.startsWith('20(c)')));
});
test('object that moves away from the projected path is not falsely jumped',()=>{
  const trace=over.map(s=>({...s,balls:s.balls.map(v=>v.i===1?{...v,z:s.t>=1?1:0}:v)}));assert.equal(C.evaluateJump(trace,jumpBalls,[],.1).foul,false);
});
test('jump history preserves first matching IDs in unordered, missing and inactive rows',()=>{
  const foul={foul:true,offendingBalls:[1],reason:'Illegal jump over an object ball.',indeterminate:false,details:[{ballIndex:1,t:3,foul:true,reason:'Cue passed above an object ball without a recorded exception.'}]};
  const clear={foul:false,offendingBalls:[],reason:'No illegal jump found.',indeterminate:false,details:[]};
  const variants=[
    [row=>row.slice().reverse(),foul],
    [row=>[row[0],{...row[1],z:1},row[1]],clear],
    [row=>[row[0],{...row[1],active:false},row[1]],clear],
    [row=>row.filter(v=>v.i!==1),clear],
    [row=>row.map(v=>v.i===1?{...v,active:false}:v),clear]
  ];
  for(const [map,expected] of variants)assert.deepEqual(C.evaluateJump(over.map(s=>({...s,balls:map(s.balls)})),jumpBalls,[],.1),expected);
  const sparseIds=jumpBalls.map(v=>({...v,i:v.i===1?17:v.i}));
  const sparseTrace=over.map(s=>({...s,balls:s.balls.map(v=>({...v,i:v.i===1?17:v.i}))}));
  assert.deepEqual(C.evaluateJump(sparseTrace,sparseIds,[],.1),{...foul,offendingBalls:[17],details:[{...foul.details[0],ballIndex:17}]});
  assert.deepEqual(C.evaluateJump(over,jumpBalls.map(v=>v.i===1?{...v,i:'1'}:v),[],.1),clear);
});
test('cloth-bound cue above a ball descending inside the pocket is not a jump',()=>{
  const trace=over.map(s=>({...s,y:.1,balls:s.balls.map(v=>v.i===1?{...v,y:-.3}:v)}));
  const result=C.evaluateJump(trace,jumpBalls,[],.1);
  assert.equal(result.foul,false);assert.deepEqual(result.offendingBalls,[]);
  assert.equal(result.indeterminate,false);
});

test('cloth-bound compact trajectories are adjudicated without decoding object positions',()=>{
  const Trace=require('../src/shot-trace');
  const native=Array.from({length:22},(_,i)=>({index:i,number:i?1:0,radius:.1,active:true,position:{x:i,y:.1,z:0}}));
  const initial=native.map(v=>({i:v.index,n:v.number,r:v.radius,active:v.active,...v.position}));
  const trace=Trace.create(native,{cap:256,chunkSize:64});
  for(let k=0;k<256;k++){native[0].position.x=k/100;trace.sample(native);}
  let reads=0;const original=trace.readBall;trace.readBall=(...args)=>{reads++;return original(...args);};
  assert.deepEqual(C.evaluateJump(trace,initial,[],.1),{foul:false,offendingBalls:[],reason:'No illegal jump found.',indeterminate:false,details:[]});
  assert.equal(reads,0);
  assert.equal(trace.length,256);
  trace.release();
});

test('height rejection is equivalent to the original swept geometry at boundaries and moving targets',()=>{
  // Keep the pre-optimization oracle independent of the new height guard.
  const lerp=(a,b,u)=>({x:a.x+(b.x-a.x)*u,y:a.y+(b.y-a.y)*u,z:a.z+(b.z-a.z)*u});
  function original(a,b,objectA,objectB,rr,eps) {
    const px=a.x-objectA.x,py=a.y-objectA.y,pz=a.z-objectA.z;
    const vx=b.x-objectB.x-px,vy=b.y-objectB.y-py,vz=b.z-objectB.z-pz;
    const limit2=(rr-eps)*(rr-eps),A=vx*vx+vz*vz,B=2*(px*vx+pz*vz),C=px*px+pz*pz-limit2;
    let lo=0,hi=1;
    if(A<eps*eps){if(C>=0)return null;}
    else {
      const D=B*B-4*A*C;if(D<=0)return null;
      lo=Math.max(0,(-B-Math.sqrt(D))/(2*A));hi=Math.min(1,(-B+Math.sqrt(D))/(2*A));
      if(lo>hi)return null;
    }
    const near=A>0?Math.max(lo,Math.min(hi,-B/(2*A))):(lo+hi)/2;
    for(let i=0;i<4;i++){
      const u=i===0?near:i===1?(lo+hi)/2:i===2?lo+(hi-lo)*1e-4:hi-(hi-lo)*1e-4;
      const qx=px+u*vx,qy=py+u*vy,qz=pz+u*vz,horizontal2=qx*qx+qz*qz;
      if(qy>eps&&horizontal2<limit2&&horizontal2+qy*qy>=limit2)return {u,position:lerp(a,b,u)};
    }
    return null;
  }
  // Exercise the private helper without adding a production test-only API.
  const source=require('node:fs').readFileSync(require.resolve('../src/rules-core'),'utf8');
  const helper=source.slice(source.indexOf('  function sweptOver('),source.indexOf('\n  /** Physics-step trace;'));
  let roots=0;const instrumented=Math;const math=Object.create(instrumented);
  math.sqrt=value=>{roots++;return instrumented.sqrt(value);};
  const swept=new Function('lerp','Math',helper+'; return sweptOver;')(lerp,math);
  const p=(x,y,z=0)=>({x,y,z}),eps=.0002;
  const cases=[
    [p(-1,0),p(1,0),p(0,0),p(0,0)],
    [p(-1,eps),p(1,eps),p(0,0),p(0,0)],
    [p(-1,-.1),p(1,eps),p(0,0),p(0,0)],
    [p(-1,eps),p(1,-.1),p(0,0),p(0,0)],
    [p(-1,eps+Number.EPSILON),p(1,eps+Number.EPSILON),p(0,0),p(0,0)],
    [p(-1,.4),p(1,.4),p(0,0),p(0,0)],
    [p(-1,0),p(1,.4),p(0,0),p(0,0)],
    [p(-1,.4),p(1,0),p(0,0),p(0,0)],
    [p(-1,.4),p(1,.4),p(1,0),p(-1,0)],
    [p(-1,0),p(1,0),p(0,0),p(0,-.4)],
    [p(-1,0),p(1,0),p(0,-.4),p(0,0)],
    [p(0,.4),p(0,.4),p(0,0),p(0,0)],
    [p(-1,-1e100),p(1,eps),p(0,0),p(0,0)],
    [p(-1,NaN),p(1,.4),p(0,0),p(0,0)],
    [p(-1,Infinity),p(1,.4),p(0,0),p(0,0)],
    [p(-1,0),p(1,NaN),p(0,0),p(0,0)],
    [p(NaN,0),p(1,0),p(0,0),p(0,0)],
    [p(-1,.4),p(Infinity,.4),p(0,0),p(0,0)]
  ];
  for(const [i,args] of cases.entries())assert.deepEqual(swept(...args,.2,eps),original(...args,.2,eps),'case '+i);
  roots=0;assert.equal(swept(...cases[0],.2,eps),null);assert.equal(roots,0,'cloth-height segment skips square roots');
});

test('compact full-precision trajectories preserve jump, moving-target and contact-boundary rulings',()=>{
  const Trace=require('../src/shot-trace');
  function compact(rows) {
    // Deliberately non-indexed object IDs/order exercise identity lookup.
    const native=rows[0].balls.map(v=>({index:v.i,number:v.n,radius:v.r,active:v.active,position:{x:v.x,y:v.y,z:v.z}}));
    const trace=Trace.create(native,{chunkSize:2});
    for(const row of rows) {
      for(const ball of native) {
        const point=row.balls.find(v=>v.i===ball.index);
        Object.assign(ball.position,point.n===0?{x:row.x,y:row.y,z:row.z}:{x:point.x,y:point.y,z:point.z});
        ball.active=point.active;
      }
      trace.sample(native);
    }
    return trace;
  }
  const moving=over.map(s=>({...s,balls:s.balls.map(v=>v.i===1?{...v,x:s.t>=3?1+(s.t-3)*.5:1}:v)}));
  const falling=over.map(s=>({...s,y:.1,balls:s.balls.map(v=>v.i===1?{...v,y:-.3}:v)}));
  const near=tr([[0,.1],[.7,.5],[.9,.35],[.7,.35],[.5,.1]]);
  const repeated=[...over,...over.map((row,k)=>({...row,t:k+over.length}))];
  assert.deepEqual(C.evaluateJump(compact(repeated),jumpBalls,[],.1).details.map(d=>d.t),[3,9]);
  for(const [rows,contacts] of [[over,[]],[over,[{t:3,ballIndex:1}]],[moving,[{t:2.5,ballIndex:1}]],
    [near,[{t:2,ballIndex:1}]],[over,[{t:.2,ballIndex:1,legal:true},{t:.4,kind:'cushion'}]],
    [over.slice(0,-1),[{t:3,ballIndex:1}]],[falling,[]]]) {
    assert.deepEqual(C.evaluateJump(compact(rows),jumpBalls,contacts,.1),C.evaluateJump(rows,jumpBalls,contacts,.1));
  }
  const sparse=jumpBalls.map(v=>({...v,i:v.i===1?17:v.i}));
  const rows=over.map(s=>({...s,balls:s.balls.map(v=>({...v,i:v.i===1?17:v.i}))}));
  assert.deepEqual(C.evaluateJump(compact(rows),sparse,[],.1),C.evaluateJump(rows,sparse,[],.1));
});

test('red pot, colour pot, then red selection use game bitmasks',()=>{
  assert.deepEqual([shot({potted:[1]}).score,shot({potted:[1]}).nextBallOn],[1,252]);
  const colour=shot({ballOn:252,nominatedColour:7,firstHits:[8],potted:[8]});assert.equal(colour.score,7);assert.equal(colour.nextBallOn,2);assert.deepEqual(colour.respots,[8]);
});
test('last red still permits a colour before final yellow',()=>{
  const balls=set.filter(v=>v.i!==2);const red=shot({balls,potted:[1]});assert.equal(red.nextBallOn,252);
  const colour=shot({balls:balls.map(v=>v.i===1?{...v,active:false}:v),ballOn:252,nominatedColour:7,firstHits:[8],potted:[8]});assert.equal(colour.nextBallOn,4);
});
test('nominated no-contact colour gets its correct foul value',()=>{
  assert.equal(shot({ballOn:252,nominatedColour:5,firstHits:[]}).score,-5);
  assert.equal(shot({ballOn:252,nominatedColour:7,firstHits:[]}).score,-7);
  assert.equal(shot({ballOn:252,firstHits:[]}).score,-7);
});
test('multiple fouls award the highest penalty, not their sum',()=>{
  const r=shot({firstHits:[6],potted:[0],outOfBounds:[8],jumpFoul:true});assert.equal(r.score,-7);assert.equal(r.foulCode,2|8|16|32);assert.equal(r.requiresInHand,true);assert.deepEqual(r.respots,[8]);
});
test('ordinary miss, wrong pot and legal safety are distinguished',()=>{
  assert.equal(shot({firstHits:[]}).foulCode,1);assert.equal(shot({potted:[8]}).score,-7);assert.equal(shot({}).score,0);assert.equal(shot({}).nextBallOn,2);
});
test('simultaneous reds are legal; red and colour are not',()=>{
  assert.equal(shot({firstHits:[1,2]}).foulCode,0);assert.equal(shot({firstHits:[1,8]}).score,-7);
});
test('free ball and real red score separately, nominee respots',()=>{
  const r=shot({freeBallNominee:8,firstHits:[8],potted:[1,8]});assert.equal(r.score,2);assert.equal(r.nextBallOn,252);assert.deepEqual(r.respots,[8]);
});
test('free ball can cannon a real red in; real red first alone is a foul',()=>{
  assert.equal(shot({freeBallNominee:8,firstHits:[8],potted:[1]}).score,1);
  assert.equal(shot({freeBallNominee:8,firstHits:[1],potted:[1]}).score,-4);
  assert.equal(shot({freeBallNominee:8,firstHits:[1,8],potted:[1]}).score,1);
});
test('nominated free ball acquires canonical value for penalties',()=>{
  const r=shot({freeBallNominee:8,firstHits:[8],outOfBounds:[8]});assert.equal(r.score,-4);assert.deepEqual(r.respots,[8]);
});
test('free ball plus real final colour count only once and advance',()=>{
  const r=shot({ballOn:4,freeBallNominee:8,firstHits:[8],potted:[3,8]});assert.equal(r.score,2);assert.equal(r.nextBallOn,8);assert.deepEqual(r.respots,[8]);
});
test('free ball alone does not advance the final colour sequence',()=>{
  const r=shot({ballOn:4,freeBallNominee:8,firstHits:[8],potted:[8]});assert.equal(r.score,2);assert.equal(r.nextBallOn,4);assert.deepEqual(r.respots,[8]);
});
test('real final colour only remains off-table and advances',()=>{
  const r=shot({ballOn:4,freeBallNominee:8,firstHits:[8],potted:[3]});assert.equal(r.score,2);assert.equal(r.nextBallOn,8);assert.deepEqual(r.respots,[]);
});
test('illegal final colour pot is respotted; reds pocketed on foul stay off',()=>{
  const r=shot({ballOn:4,firstHits:[3],potted:[3,0]});assert.equal(r.score,-4);assert.equal(r.nextBallOn,4);assert.deepEqual(r.respots,[3]);
  assert.deepEqual(shot({potted:[1,8]}).respots,[8]);
});
test('free-ball safety behind effective nominated ball incurs foul',()=>{
  const r=shot({balls:[cue,b(1,1,1),b(8,7,.5)],firstHits:[8],freeBallNominee:8});assert.equal(r.foulCode,64);assert.equal(r.score,-4);
});
test('each obstructed extreme edge retains its own nearest blocker for free-ball snooker rulings',()=>{
  const split=[cue,b(1,1,1,0),b(7,6,.4,.05),b(5,4,.7,.06),b(8,7,.6,-.05)];
  const info=C.isSnookered(split,2);
  assert.equal(info.snookered,true);
  assert.deepEqual(info.effectiveSnookeringBalls,[7,8]);
  const foul=shot({balls:split,firstHits:[8],freeBallNominee:8});
  assert.equal(foul.foulCode,64);assert.equal(foul.score,-4);
  const shadowed=[cue,b(1,1,1,0),b(7,6,.4,0),b(8,7,.7,0)];
  assert.deepEqual(C.isSnookered(shadowed,2).effectiveSnookeringBalls,[7]);
  assert.equal(shot({balls:shadowed,firstHits:[8],freeBallNominee:8}).foulCode,0);
});
test('different effective snookering balls do not falsely incriminate nominee',()=>{
  const r=shot({balls:[cue,b(1,1,1),b(2,1,0,1),b(8,7,.5),b(7,6,0,.5)],firstHits:[8],freeBallNominee:8});assert.equal(r.foulCode,0);assert.deepEqual(r.freeBallSafety.effectiveSnookeringBalls,[]);
});
test('two remaining colours including black permit free-ball snooker',()=>{
  const r=shot({ballOn:64,balls:[cue,b(7,6,1),b(8,7,.5)],firstHits:[8],freeBallNominee:8});assert.equal(r.foulCode,0);
});
test('all helpers leave their inputs unchanged',()=>{
  const original=JSON.stringify(set);shot({freeBallNominee:8,potted:[1,8],firstHits:[8]});C.isSnookered(set,2);C.hasDirectHit(set,2);assert.equal(JSON.stringify(set),original);
});
