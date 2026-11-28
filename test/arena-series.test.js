const test=require('node:test'),assert=require('node:assert/strict');
const {create}=require('../src/arena');
test('series alternates the break, varies seeds, and stops on exactly five wins',async()=>{
  const starts=[];let calls=0;
  const arena=create({capture:()=>({balls:[],rules:{ballOn:128,scores:[0,0],nRounds:0,playerIndex:0}}),
    getState:s=>s,core:{earlyFrameOutcome:()=>null},skill:{perturb:s=>s},
    getTrial:()=>({createSession:s=>({dispose(){},simulateScenario:async()=>({status:'complete',nextBalls:[],
      adjudication:{score:s.rules.playerIndex===0?7:-7,frameOutcome:'end'}})})}),
    makeSearch:()=>({cancel(){}}),createClient:()=>({cancel(){},decide:async()=>{
      calls++;return {source:'local-plan',candidate:{id:'shot',shot:{}}};}}),
    createRecorder:()=>({startFrame(meta){starts.push(meta);},event(){},endFrame(){},flush:async()=>{},getStatus:()=>({frameId:'f'+starts.length})})});
  const result=await arena.runSeries({players:[{engine:'local'},{engine:'local'}],winsRequired:5,seed:42});
  assert.deepEqual(result.series.wins,[5,0]);assert.equal(result.series.phase,'complete');
  assert.equal(calls,5);assert.equal(starts.length,5);
  assert.deepEqual(starts.map(s=>s.series.breaker),[0,1,0,1,0]);
  assert.equal(new Set(starts.map(s=>s.seed)).size,5);
});
test('resumed series preserves the unfinished frame and stops at the fifth win',async()=>{
  const starts=[];let calls=0;
  const initial={balls:[],rules:{ballOn:128,scores:[0,0],nRounds:0,playerIndex:0}};
  const arena=create({getState:s=>s,core:{earlyFrameOutcome:()=>null},skill:{perturb:s=>s},
    getTrial:()=>({createSession:()=>({dispose(){},simulateScenario:async()=>({status:'complete',nextBalls:[],adjudication:{score:7,frameOutcome:'end'}})})}),
    makeSearch:()=>({cancel(){}}),createClient:()=>({cancel(){},decide:async()=>{calls++;return {source:'local-plan',candidate:{id:'shot',shot:{}}};}}),
    createRecorder:()=>({startFrame(meta){starts.push(meta);},event(){},endFrame(){},flush:async()=>{},getStatus:()=>({frameId:'resumed'})})});
  const result=await arena.runSeries({players:[{engine:'local'},{engine:'local'}],resume:{initial,
    series:{id:'existing',seed:42,winsRequired:5,wins:[4,0],frames:[1,2,3,4].map(index=>({index,complete:true}))},
    frame:{snapshot:{...initial,rules:{...initial.rules,scores:[8,0],nRounds:4}},frameId:'original',shots:4,segments:['original'],randomState:12}}});
  assert.equal(calls,1);assert.deepEqual(result.series.wins,[5,0]);assert.equal(result.series.id,'existing');
  assert.deepEqual(starts[0].position.rules.scores,[8,0]);assert.equal(starts[0].series.index,5);
  assert.deepEqual(result.series.frames[4].scores,[15,0]);assert.equal(result.series.frames[4].shots,5);
  assert.deepEqual(result.series.frames[4].segments,['original','resumed']);
});
