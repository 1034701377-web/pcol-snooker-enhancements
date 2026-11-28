'use strict';
const PCOLCodexMatch=(()=>{
 const copy=x=>structuredClone(x);
 const CONFIG=Object.freeze({model:'gpt-6-luna',modelName:'GPT-6 Luna',serviceTier:'priority',skill:'strong',localStyle:'balanced',winsRequired:2,searchBudgetMs:30000,maxShots:240,toolBudget:{maxCalls:36,maxTrials:180,maxMs:180000},matches:[{label:'A',effort:'medium'}]});
 function install(previous,next){return {...copy(previous),...(next.serial?{serial:copy(next.serial)}:{}),rules:copy(next.rules),balls:previous.balls.map(b=>{const found=next.balls.find(v=>v.i===b.i);if(!found)throw new Error('Missing ball in next position');const merged={...b,...copy(found)};delete merged.transient;return merged;})};}
 // The user-customised finish is evaluated only after foul choices and review
 // settle. Older checkpoints can recover a live scoring visit from score.
 function earlyOutcome(snapshot,{core,pending=null,lastOutcome=null}={}) {
  const r=snapshot.rules;
  if(pending||r.freeBallReview)return null;
  const continuing=lastOutcome?.actor===r.playerIndex&&lastOutcome?.score>0&&!lastOutcome?.foulCode&&lastOutcome?.continueBreak!==false;
  return core.earlyFrameOutcome({balls:snapshot.balls,ballOn:r.ballOn,scores:r.scores,playerIndex:r.playerIndex,
   actor:lastOutcome?.actor,continueBreak:continuing,freeBall:!!r.freeBallAvailable&&!r.freeBallDeclined,freeBallReview:!!r.freeBallReview});
 }
 function advance(before,result,{core,random=()=>.5,candidate}={}){
  if(result.status!=='complete'||!result.adjudication||!result.nextBalls)throw new Error('Physics result has no complete ruling');
  const v=result.adjudication,actor=before.rules.playerIndex;
  const scores=before.rules.scores.map((s,i)=>s+(v.score>0&&i===actor?v.score:v.score<0&&i!==actor?-v.score:0));
  let next=install(before,{balls:result.nextBalls,rules:{...before.rules,...result.nextContext,ballOn:result.nextContext?.ballOn??v.nextBallOn,scores,nRounds:(before.rules.nRounds||0)+1,playerIndex:v.continueBreak?actor:1-actor,nominatedColour:null,nominationSource:null,freeBallNominee:null,freeBallAvailable:false,freeBallReview:false,freeBallDeclined:false}});
  if(v.frameOutcome==='end'||!next.rules.ballOn)return {snapshot:next,winner:scores[0]===scores[1]?null:scores[0]>scores[1]?0:1,complete:scores[0]!==scores[1],pending:null,reason:v.frameOutcome==='end'?'black-frame-end':'frame-end'};
  if(v.frameOutcome==='respot'){next.rules.playerIndex=random()<.5?0:1;next.rules.requiresDraw=false;return {snapshot:next,pending:null,draw:true};}
  if(v.foulCode){
   const mask=before.rules.ballOn===252&&before.rules.nominatedColour?1<<before.rules.nominatedColour:before.rules.ballOn;
   // A free-ball declaration designates one exact index, including when the
   // nominee is one of several reds. Preserve every blocker in the geometric
   // direct-hit test but make only that nominated index the test's target.
   const nominee=before.balls.find(b=>b.i===before.rules.freeBallNominee&&b.active!==false&&b.n>0);
   const directBalls=nominee?before.balls.map(b=>({...b,n:b.n===0?0:b.i===nominee.i?1:2})):before.balls;
   const direct=core.hasDirectHit(directBalls,nominee?2:mask),needsSnookers=Math.abs(before.rules.scores[0]-before.rules.scores[1])>core.remainingPoints(before.balls,before.rules.ballOn)||Math.abs(scores[0]-scores[1])>core.remainingPoints(result.nextBalls,v.nextBallOn);
   const raw=candidate?.result,nominal=raw?.adjudication||candidate?.outcome;
   const completeNominal=!!candidate?.shot&&!!nominal&&Number.isFinite(nominal.score)&&Number.isFinite(nominal.nextBallOn)&&
    (raw?raw.status==='complete'&&raw.stale!==true&&Array.isArray(raw.nextBalls)&&Array.isArray(raw.firstHits)&&Number.isFinite(raw.simulatedSeconds)&&raw.simulatedSeconds>=0:
      Array.isArray(nominal.firstHits)&&Number.isFinite(nominal.simulatedSeconds)&&nominal.simulatedSeconds>=0);
   const nominalLegal=completeNominal&&nominal.foulCode===0;
   const miss=Boolean(v.foulCode&3)&&!needsSnookers&&(direct.hasDirectHit===true||nominalLegal===true);
   return {snapshot:next,pending:{offender:actor,before:copy(before),result:copy(v),miss},ruling:{experimental:true,policy:'arena-experimental-v1',miss,needsSnookers,direct:direct.hasDirectHit??null,nominalLegal:!!nominalLegal}};
  }
  if(result.nextSnapshot)next=copy(result.nextSnapshot);
  const early=earlyOutcome(next,{core,lastOutcome:{actor,score:v.score,foulCode:v.foulCode,continueBreak:v.continueBreak}});
  if(early)return {snapshot:next,pending:null,complete:true,winner:early.winner,reason:'custom-'+early.reason,earlyOutcome:early};
  return {snapshot:next,pending:null};
 }
 function compareShots(a,b) {
  if(!a||!b)return {routeDifference:null,parameterDifference:null,differing:null};
  const route=c=>[c.targetIndex??null,c.potTargetIndex??c.targetIndex??null,c.pocketIndex??null,c.nominatedColour??null];
  const params=c=>[c.shot?.direction?.x,c.shot?.direction?.z,c.shot?.power,c.shot?.side??0,c.shot?.vertical??0,c.shot?.elevation??0];
  const routeDifference=route(a).some((v,i)=>v!==route(b)[i]);
  const parameterDifference=params(a).some((v,i)=>{const w=params(b)[i];return Number.isFinite(v)&&Number.isFinite(w)?Math.abs(v-w)>1e-8:v!==w;});
  return {routeDifference,parameterDifference,differing:routeDifference||parameterDifference};
 }
 function randomFor(state){let n=state>>>0;const random=()=>{n=(Math.imul(n,1664525)+1013904223)>>>0;return (n+.5)/4294967296;};random.state=()=>n;return random;}
 return {CONFIG,install,advance,earlyOutcome,randomFor,compareShots};
})();
if(typeof module!=='undefined')module.exports=PCOLCodexMatch;
