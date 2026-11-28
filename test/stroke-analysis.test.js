const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const Analysis=require('../src/stroke-analysis'),Intent=require('../src/shot-intent'),Core=require('../src/rules-core');
const Geometry=require('../src/search-geometry'),Skill=require('../src/shot-skill'),Brain=require('../src/tactical-brain');
const Worker=require('../src/decision-worker');
const table={bounds:{minX:-1.8,maxX:1.8,minZ:-.9,maxZ:.9},pockets:[{x:1.8,z:0,r:.05}]};
const before={rules:{ballOn:2,playerIndex:0},balls:[{i:0,n:0,active:true,x:-1,y:.90625,z:0,r:.02625},
  {i:1,n:1,active:true,x:1,y:.90625,z:0,r:.02625}]};
const input=()=>({observation:{before,stroke:[-1.02625,.90625,0,1,0,0,20,.005],power:.3,potted:[1]},
  table,after:before,actor:0,result:{score:1,foulCode:0},expectedNext:{targetId:1}});

test('post-stroke analysis retains the existing intent, success, snooker and plan evaluators',()=>{
  const data=input(),actual=Analysis.analyze(data);
  assert.deepEqual(actual.intent,Intent.classify(data.observation,table,Geometry,Skill));
  assert.equal(actual.potSuccess,true);
  assert.equal(actual.snookered,Core.isSnookered(before.balls,before.rules.ballOn,null,{inHand:false}).snookered);
  assert.deepEqual(actual.planCompliance,Brain.compliance({...table,...before},data.expectedNext,Geometry));
  assert.equal(Analysis.analyze({...data,result:{foulCode:4}}).potSuccess,false);
  const ended=Analysis.analyze({...data,after:{...before,rules:{ballOn:0}},expectedNext:null});
  assert.equal(ended.snookered,null);assert.equal(ended.planCompliance,null);
});

test('practice strokes remain outside attack statistics',()=>{
  const data=input();data.observation.practice=true;
  const actual=Analysis.analyze(data);
  assert.deepEqual(actual.intent,{reason:'practice'});assert.equal(actual.potSuccess,null);
});

test('decision worker handles pure analysis before any native runtime initialization',async()=>{
  const messages=[],self={postMessage:message=>messages.push(message)};
  const unexpected=()=>assert.fail('native physics must not initialize during stroke analysis');
  const context={self,PCOLTrialWorker:()=>({init:unexpected,createCompiler:unexpected}),
    PCOLComputeScheduler:require('../src/compute-scheduler'),PCOLSearch:{create:()=>({})},PCOLLocalAI:{create:()=>({})},
    PCOLContinuation:{create:()=>({})},PCOLStrokeAnalysis:Analysis,PCOLSearchGeometry:Geometry,PCOLTacticalPolicy:{},
    PCOLTacticalBrain:Brain,PCOLShotSkill:Skill,PCOLDevelopment:{},PCOLCore:Core};
  vm.runInNewContext('('+Worker.toString()+')()',context);
  await self.onmessage({data:{type:'analyze-stroke',id:7,input:input()}});
  assert.equal(messages.length,1);assert.equal(messages[0].id,7);assert.equal(messages[0].type,'result');
  assert.deepEqual(messages[0].result.intent,Analysis.analyze(input()).intent);
  assert.deepEqual(Object.keys(messages[0].result),['intent']);
  await self.onmessage({data:{type:'analyze-stroke',id:8,input:input(),diagnostics:true}});
  assert.deepEqual(messages[1].result,Analysis.analyze(input()));
});

test('ordinary worker decisions keep profile, selected shot and concession evidence without diagnostic events',async()=>{
  const candidate={id:'a',score:3,targetIndex:1,risk:{samples:2},evidence:{samples:[{value:1}]}};
  async function decide(diagnostics){
    const messages=[],self={postMessage:m=>messages.push(m)};
    const context={self,structuredClone,performance,PCOLTrialWorker:()=>({init(){},createCompiler:()=>({}),cancel(){}}),
      PCOLComputeScheduler:require('../src/compute-scheduler'),PCOLSearch:{create:()=>({cancel(){},run:async()=>({
        status:'complete',candidates:[candidate,{...candidate,id:'b'}],categoryBest:{attack:3}})})},
      PCOLLocalAI:require('../src/local-ai-client'),PCOLContinuation:{create:()=>({})},
      PCOLSearchGeometry:Geometry,PCOLTacticalPolicy:{},PCOLTacticalBrain:Brain,PCOLShotSkill:Skill,PCOLDevelopment:{},PCOLCore:Core,
      PCOLOpponentModel:{create:()=>({profile:()=>({revision:1}),observe:o=>o,checkpoint:()=>({lastId:1})})}};
    vm.runInNewContext('('+Worker.toString()+')()',context);
    await self.onmessage({data:{type:'init',id:1,runtime:{},diagnostics}});
    await self.onmessage({data:{type:'decide',id:2,diagnostics,payload:{snapshot:before,state:{opponentPlayerIndex:1},
      options:{},context:{playerIndex:0,balls:before.balls},humanOpponent:{observations:[{id:1}]}}}});
    return messages;
  }
  const quiet=await decide(false),verbose=await decide(true);
  assert.ok(quiet.every(m=>m.type!=='event'&&!('sentAt' in m)));
  assert.equal(quiet.find(m=>m.type==='opponent').throughId,1);
  assert.deepEqual(quiet.find(m=>m.type==='opponent').checkpoint,{lastId:1});
  assert.equal(quiet.at(-1).result.candidate.id,'a');
  assert.deepEqual(quiet.at(-1).result.shortlist,verbose.find(m=>m.kind==='search.complete').data.candidates);
  assert.deepEqual(quiet.at(-1).result.search.categoryBest,verbose.at(-1).result.search.categoryBest);
});
