/* Independent competition controller. Runs only on the dedicated loopback host. */
(()=>{'use strict';
 const sleep=ms=>new Promise(r=>setTimeout(r,ms)),copy=x=>structuredClone(x),C=PCOLCodexMatch.CONFIG;
 let host,session,trial,search,toolkit,toolHandler,localClient,busy=false,stopped=false,view={},events=[],version,nativeSynced=false;
 const post=async(route,data)=>{const response=await fetch('/api/'+route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});const result=await response.json();if(result.accounting&&session)session.metrics.tokens=result.accounting.tokens;if(!response.ok)throw Object.assign(new Error(result.error||response.statusText),{code:result.code,playerMetadata:result.playerMetadata,accounting:result.accounting});return result;};
 const get=async route=>{const response=await fetch('/api/'+route),data=await response.json();if(!response.ok)throw new Error(data.error||response.statusText);return data;};
 const metrics=()=>session.metrics;
 function currentView(extra={}){const match=C.matches[session.matchIndex];const s=host.getState(session.snapshot);return {phase:view.phase||'ready',tokenLimit:null,match:{...match,winsRequired:C.winsRequired,wins:session.wins,frame:session.finished?session.frames.length:session.frames.length+1},participants:[{name:C.modelName,engine:'codex',style:session.modelMode,skill:C.skill},{name:'本地 AI',engine:'local',style:'balanced',skill:C.skill}],snapshot:{balls:session.snapshot.balls,rules:session.snapshot.rules},remainingPoints:s.remainingPoints,table:{bounds:s.bounds,pockets:s.pockets,dArea:s.dArea},metrics:metrics(),breaks:session.breaks||[0,0],history:session.results,lastDecision:session.lastDecision,lastOutcome:session.lastOutcome,settings:session.settings,version,...extra};}
 async function emit(kind,data={},extra={},save=true){if(!extra.playback)renderNative(session.snapshot.balls);view=currentView({nativeSynced,...extra});window.parent.postMessage({type:'pcol:spectator-state',state:view},location.origin);const result=await post('event',{kind,data,state:view,...(save?{checkpoint:{session:copy(session),view}}:{})});stopped=!result.running;return result;}
 function renderNative(balls){if(!nativeSynced)return;const v=host.game._gView;for(const b of balls){const mesh=v.ballMeshes[b.i];if(!mesh)continue;mesh.isVisible=b.active!==false;mesh.position.copyFromFloats(b.x,b.y,b.z);mesh.shadow.copyPositionXYZ(b.x,0,b.z);mesh.shadow.alpha=mesh.isVisible&&b.y>=v.playArea.position.y?mesh.shadow.displayAlpha:0;}const bar=host.game._uiLayer.getRegisteredUI('scoreBar');bar?.syncResults(session.snapshot.rules.scores.map((pts,i)=>({pts,penalty:0,brk:session.breaks?.[i]||0})),session.snapshot.rules.playerIndex,session.snapshot.rules.ballOn);v.requireRender();}
 function configureNative(){try{const g=host.game,v=g._gView,s=host.getState(session.snapshot),b=s.bounds,cx=(b.minX+b.maxX)/2,cz=(b.minZ+b.maxZ)/2,len=Math.max(b.maxX-b.minX,b.maxZ-b.minZ);g._subControl.inHand._closeTip();g._uiLayer.closeMessage('iht');v.hideRespotIcons();v.gunsight.alpha=0;v.powerUI.autoAlpha=0;const lamp=v._scene.getMeshByName('MainLight');if(lamp)lamp.isVisible=false;v.camera.fov=0.5;v.camera.position.copyFromFloats(cx,(session.snapshot.balls[0]?.y||0)+len*1.25,cz+(b.maxZ-b.minZ)*.20);const target=v.camera.position.clone();target.copyFromFloats(cx,session.snapshot.balls[0]?.y||0,cz);v.camera.lockedTarget=target;g._uiLayer.getRegisteredUI('scoreBar').resetPlayers([{displayName:C.modelName},{displayName:'Local AI'}]);nativeSynced=true;renderNative(session.snapshot.balls);}catch(error){nativeSynced=false;console.warn('Native spectator view unavailable:',error.message);}}
 async function playNative(playback){if(!nativeSynced||!playback.trace.length){await sleep(Math.min(30000,Math.max(1000,playback.durationMs)));return;}const rows=playback.trace,start=performance.now(),duration=Math.min(30000,Math.max(1000,playback.durationMs));await new Promise(resolve=>{let index=0;function step(){const elapsed=performance.now()-start,targetSeconds=Math.min(1,elapsed/duration)*playback.durationMs/1000;while(index<rows.length-2&&(rows[index+1].seconds??0)<targetSeconds)index++;const a=rows[index],b=rows[Math.min(rows.length-1,index+1)],span=(b.seconds??0)-(a.seconds??0),f=span>0?Math.max(0,Math.min(1,(targetSeconds-a.seconds)/span)):0;renderNative((a.balls||[]).map(ball=>{const next=b.balls?.find(n=>n.i===ball.i);return next&&ball.active&&next.active?{...ball,x:ball.x+(next.x-ball.x)*f,y:ball.y+(next.y-ball.y)*f,z:ball.z+(next.z-ball.z)*f}:ball;}));if(elapsed>=duration){renderNative(session.snapshot.balls);resolve();}else requestAnimationFrame(step);}requestAnimationFrame(step);});}
 function bind(){search?.cancel();trial?.dispose();const raw=host.getTrial().createSession(session.snapshot);trial={...raw,simulate:(shot,options={})=>raw.simulateScenario({balls:session.snapshot.balls,rules:session.snapshot.rules},shot,options)};const native=host.makeSearch(trial);search={...native,run:options=>native.run({...options,snapshot:session.snapshot,state:{...host.getState(session.snapshot),skill:C.skill,style:'balanced'},budgetMs:C.searchBudgetMs,onAudit:a=>events.push({kind:'baseline.full-ranking',data:a})})};}
 function setupLocal(){localClient=host.createClient({getSearch:()=>search,getTrial:()=>trial,getContext:()=>({...session.snapshot.rules,...host.getState(session.snapshot),lastOutcome:session.lastOutcome,style:'balanced'}),onEvent:(kind,data)=>events.push({kind:'baseline.'+kind,data})});localClient.setPlan?.(session.localPlan||null);}
 async function flushEvents(){for(const e of events.splice(0))await post('event',{kind:e.kind,data:{decisionId:session.decisionId,...e.data}});}
 async function localChoice(){bind();setupLocal();let prepared=null,committed=false,error;
  const state=()=>({...host.getState(session.snapshot),style:'balanced',skill:C.skill});
  const s=state(),r=session.snapshot.rules,needs=session.pending||r.inHand>0||(r.freeBallAvailable&&r.freeBallNominee==null&&!r.freeBallDeclined)||s.touching?.requiresColourDeclaration;
  if(needs){const manager=host.createTurnManager({getState:state,getPending:()=>session.pending,getTrial:()=>trial,options:host.turnOptions,geometry:host.geometry,policy:host.policy,skill:host.skill,
    choose:request=>localClient.chooseTurn(request),onEvent:(kind,data)=>events.push({kind:'baseline.'+kind,data}),onError:e=>{error=e;},
    commit:(choice,kind,reason,source)=>{committed=true;if(kind==='foul'){session.snapshot=PCOLCodexMatch.install(session.snapshot,{...choice.state,...(choice.action==='restore'?{serial:session.pending.before.serial}:{})});session.pending=null;}
     else{session.snapshot=PCOLCodexMatch.install(session.snapshot,choice.state);session.snapshot.rules.inHand=0;if(choice.candidate?.nominatedColour)Object.assign(session.snapshot.rules,{nominatedColour:choice.candidate.nominatedColour,nominationSource:'manual'});prepared=choice.candidate?{candidate:choice.candidate,reason,source}:null;}}});
   await manager.run();if(error)throw error;if(!committed)throw new Error('Local turn option did not commit');if(session.pending===null&&needs&&typeof needs==='object')return {turnOnly:true};bind();}
  const result=prepared||await localClient.decide({budgetMs:C.searchBudgetMs});session.localPlan=localClient.getPlan?.()||null;return result;
 }
 function image(snapshot){if(window.parent.PCOLSpectator?.renderImage)return window.parent.PCOLSpectator.renderImage(snapshot,currentView().table);return undefined;}
 function addUsage(decision){const u=decision.usage?.total||decision.usage?.last||decision.usage||{};const count=u.totalTokens??u.total_tokens??((u.inputTokens||0)+(u.outputTokens||0));session.metrics.tokens=decision.accounting?.tokens??(session.metrics.tokens+(Number(count)||0));session.metrics.modelCalls++;session.metrics.modelMs+=decision.timing?.elapsedMs||decision.elapsedMs||0;session.metrics.usage.push({decisionId:session.decisionId,match:session.matchIndex,frame:session.frames.length+1,usage:decision.usage,timing:decision.timing});}
 async function ask(observation,tools,handler){toolHandler=handler;const t=performance.now();try{const result=await post('decide',{decisionId:session.decisionId,effort:C.matches[session.matchIndex].effort,observation,image:image(session.snapshot),tools});result.elapsedMs=performance.now()-t;addUsage(result);session.settings=result.settings;return result;}finally{toolHandler=null;}}
 async function foulChoice(){const choices=host.turnOptions.foulChoices(host.getState(session.snapshot),session.pending).map(c=>({...c,id:crypto.randomUUID()}));
  const publicChoices=choices.map(c=>({candidateId:c.id,action:c.action,balls:c.state.balls,rules:c.state.rules}));
  const result=await ask({kind:'foul-choice',instruction:'选择接手、让对方再打或复位重打。候选 ID 对应规则决定；只输出候选 ID 与一句理由。',rules:session.snapshot.rules,balls:session.snapshot.balls,pending:{offender:session.pending.offender,miss:session.pending.miss,result:session.pending.result},choices:publicChoices},[],()=>{throw new Error('No tool for this rule choice');});
  const choice=choices.find(c=>c.id===result.candidateId);if(!choice)throw new Error('Unknown foul choice');session.snapshot=PCOLCodexMatch.install(session.snapshot,{...choice.state,...(choice.action==='restore'?{serial:session.pending.before.serial}:{})});session.pending=null;await emit('model.foul-choice',{...result,action:choice.action},{phase:'decision'});
 }
 async function modelChoice(){
  if(session.pending){await foulChoice();return {turnOnly:true};}
  // Run the exact local path against the same position, then restore it. Never send its results to Codex.
  const basis=copy(session.snapshot),pending=copy(session.pending),plan=copy(session.localPlan);
  const baselineStart=performance.now();let baseline,baselineError;try{baseline=await localChoice();}catch(error){baselineError=error.message;}finally{session.snapshot=basis;session.pending=pending;session.localPlan=plan;}
  const baselineMs=performance.now()-baselineStart;
  await flushEvents();await emit('baseline.original-choice',{decisionId:session.decisionId,candidate:baseline?.candidate||null,error:baselineError||null},{phase:'decision'});
  const sampleRandom=PCOLCodexMatch.randomFor((session.randomState^0x5a17b19d)>>>0);
  bind();toolkit=PCOLCodexTools.create({snapshot:basis,getTrial:()=>trial,getCurrentSnapshot:()=>session.snapshot,getState:host.getState,geometry:host.geometry,policy:host.policy,skill:host.skill,brain:host.brain,development:host.development,turnOptions:host.turnOptions,skillLevel:C.skill,initialMode:session.modelMode,lastOutcome:session.lastOutcome,random:sampleRandom,budget:{...C.toolBudget,maxWallMs:C.toolBudget.maxWallMs??C.toolBudget.maxMs},onEvent:(kind,data)=>events.push({kind:'tool.'+kind,data})});
  let audited=false;try{
   const result=await ask({...toolkit.observation(),match:C.matches[session.matchIndex],history:{lastOutcome:session.lastOutcome},instruction:'你是完整选杆玩家。开局均衡，上手可进攻，风险大或需要防守可防守或打带跑；自主切模式。自行浏览目标球和袋，试打后选择实际候选。不接收本地评分。'},PCOLCodexTools.toolDefinitions,async(name,args)=>{try{return await toolkit.call(name,args);}finally{await flushEvents();}});
   const candidate=toolkit.resolve(result.candidateId);if(JSON.stringify(session.snapshot)!==JSON.stringify(basis))throw new Error('Position changed during model choice');
   const audit=toolkit.hiddenAudit({includeResults:false});await flushEvents();await emit('model.trial-audit',{decisionId:session.decisionId,audit},{phase:'decision'});audited=true;
   session.modelMode=toolkit.observation().mode||audit.mode||session.modelMode;
   const chosenSnapshot=candidate.draftSnapshot||basis;session.snapshot=copy(chosenSnapshot);
   const comparison=PCOLCodexMatch.compareShots(baseline?.candidate,candidate),{differing}=comparison;
   if(differing){session.metrics.disagreements++;await emit('comparison.disagreement',{decisionId:session.decisionId,...comparison,before:basis,baseline:baseline.candidate,model:candidate,reason:result.reason,evaluation:'unlabelled; selection or success alone is not evidence of superiority'},{phase:'decision'});}
   return {candidate,reason:result.reason,source:result.selectionKind||'model',model:result,baselineMs};
  }finally{if(toolkit&&!audited){await flushEvents();await post('event',{kind:'model.incomplete-trial-audit',data:{decisionId:session.decisionId,audit:toolkit.hiddenAudit({includeResults:false}),executed:false}});}toolkit?.dispose();toolkit=null;}
 }
 function assessFreeBall(){const s=host.getState(session.snapshot),r=session.snapshot.rules;let assessment=host.core.isSnookered(s.balls,r.ballOn,undefined,{inHand:r.inHand>0});if(r.inHand>0)for(const p of host.turnOptions.placements(s)){const t=host.core.isSnookered(s.balls,r.ballOn,{...p,r:s.balls.find(b=>b.n===0)?.r});if(t.snookered===false){assessment=t;break;}}
  r.freeBallAvailable=assessment.snookered===true;r.freeBallReview=assessment.snookered==null;return {assessment,available:r.freeBallAvailable,review:r.freeBallReview,experimental:assessment.snookered==null,policy:'arena-experimental-v1'};
 }
 async function finishEarly(){const outcome=PCOLCodexMatch.earlyOutcome(session.snapshot,{core:host.core,pending:session.pending,lastOutcome:session.lastOutcome});if(!outcome)return false;await emit('ruling.early-frame',outcome);await finishFrame(outcome.winner,'custom-'+outcome.reason);return true;}
 function newFrame(){const index=session.frames.length;session.snapshot=copy(session.initial);session.snapshot.rules.playerIndex=(index+session.matchIndex)%2;session.wins=session.wins||[0,0];session.frameShots=0;session.pending=null;session.localPlan=null;session.modelMode='balanced';session.breaks=[0,0];session.breakActor=null;session.lastOutcome=null;session.randomState=(session.seed+Math.imul(session.matchIndex*10+index+1,0x9e3779b9))>>>0;}
 async function finishFrame(winner,reason){session.awaitingFrameEnd=null;session.wins[winner]++;const frame={match:C.matches[session.matchIndex].label,index:session.frames.length+1,winner,reason,scores:copy(session.snapshot.rules.scores),shots:session.frameShots,tokens:session.metrics.tokens-session.frameStartTokens};session.frames.push(frame);let matchResult=null;if(Math.max(...session.wins)>=C.winsRequired){matchResult={...C.matches[session.matchIndex],wins:copy(session.wins),frames:copy(session.frames)};session.results.push(matchResult);if(session.matchIndex===C.matches.length-1)session.finished=true;else{session.matchIndex++;session.wins=[0,0];session.frames=[];}}
  if(!session.finished){newFrame();session.frameStartTokens=session.metrics.tokens;}
  await emit('frame.complete',frame,{phase:session.finished?'complete':'ready',lastCompletedFrame:frame});
  if(matchResult)await emit('match.complete',matchResult,{},false);
  if(session.finished)await emit('series.complete',{results:session.results,metrics:session.metrics},{phase:'complete'});
 }
 async function shot(){if(session.awaitingFrameEnd){await finishFrame(session.awaitingFrameEnd.winner,session.awaitingFrameEnd.reason);return;}if(session.pendingExecution){await executePrepared();return;}const actor=session.snapshot.rules.playerIndex;
  if(session.snapshot.rules.freeBallReview)throw Object.assign(new Error('Free-ball assessment needs a settled ruling; position saved'),{code:'free-ball-needs-ruling'});
  if(await finishEarly())return;
  if(session.frameShots>=C.maxShots)throw new Error('Per-frame shot safety limit reached; position saved');
  session.decisionId='m'+session.matchIndex+'-f'+(session.frames.length+1)+'-r'+session.snapshot.rules.nRounds+'-'+crypto.randomUUID().slice(0,8);
  const beforeDecision=copy(session.snapshot),start=performance.now();await emit('decision.start',{decisionId:session.decisionId,actor,position:beforeDecision},{phase:'decision',seat:actor,error:null});
  const decision=actor===0?await modelChoice():await localChoice();await flushEvents();if(decision.turnOnly){if(await finishEarly())return;await emit('turn.resolved',{actor},{phase:'ready'});return;}
  const elapsed=performance.now()-start-(decision.baselineMs||0);
  const control=await get('state');if(!control.running){session.snapshot=beforeDecision;stopped=true;await emit('decision.paused',{actor,executed:false},{phase:'paused'});return;}
  if(await finishEarly())return;
  const concession=actor===1?host.policy.concession?.({...host.getState(session.snapshot),pending:session.pending},decision,host.geometry):null;
  if(concession?.action==='concede'){await emit('concession',{actor,...concession,source:'local-policy'});await finishFrame(1-actor,'concession');return;}
  const c=decision.candidate;if(!c?.shot)throw new Error('No executable candidate');const before=copy(session.snapshot);bind();
  const random=PCOLCodexMatch.randomFor(session.randomState),uncertainty=c.skill||host.skill.describe({...host.getState(before),skill:C.skill},c,C.skill),actual=host.skill.perturb(c.shot,uncertainty,random);
  session.randomState=random.state();session.lastDecision={actor,candidateId:c.id,reason:decision.reason||'本地均衡策略',source:decision.source,mode:actor===0?session.modelMode:'balanced',elapsedMs:elapsed};
  session.pendingExecution={actor,c,before,actual,uncertainty,elapsed,reason:decision.reason,source:decision.source};
  await emit('stroke.prepared',{decisionId:session.decisionId,actor,candidate:c,nominalShot:c.shot,actualShot:actual,uncertainty,reason:decision.reason,source:decision.source},{phase:'physics'});
  await executePrepared();
 }
 async function executePrepared(){const {actor,c,before,actual,elapsed}=session.pendingExecution;session.snapshot=copy(before);bind();const random=PCOLCodexMatch.randomFor(session.randomState);
  const result=await trial.simulate(actual,{nominatedColour:c.nominatedColour,maxSteps:100000,maxWallMs:60000,trace:true});
  const transition=PCOLCodexMatch.advance(before,result,{core:host.core,random,candidate:c});session.randomState=random.state();session.snapshot=transition.snapshot;session.pending=transition.pending;session.frameShots++;
  session.pendingExecution=null;session.metrics[actor===0?'modelDecisionMs':'localDecisionMs']+=elapsed;session.metrics[actor===0?'modelShots':'localShots']++;
  if(transition.complete)session.awaitingFrameEnd={winner:transition.winner,reason:transition.reason||'frame-end'};
  if(result.adjudication.score>0){if(session.breakActor!==actor)session.breaks=[0,0];session.breaks[actor]+=result.adjudication.score;session.breakActor=actor;}else{session.breaks=[0,0];session.breakActor=null;}
  session.lastOutcome={actor,round:before.rules.nRounds,score:result.adjudication.score,foulCode:result.adjudication.foulCode,potted:result.potted,continueBreak:result.adjudication.continueBreak};
  const freeBall=session.pending?assessFreeBall():null;
  const trace=result.trace||[],stride=Math.max(1,Math.floor(trace.length/1200)),playback={id:session.decisionId,trace:trace.filter((_,i)=>i%stride===0||i===trace.length-1),durationMs:result.simulatedSeconds*1000,finalSnapshot:{balls:session.snapshot.balls,rules:session.snapshot.rules}};
  await emit('stroke.complete',{decisionId:session.decisionId,before,actual,result,ruling:transition.ruling,freeBall,earlyOutcome:transition.earlyOutcome,after:session.snapshot},{phase:'playing',playback});
  await playNative(playback);await emit('stroke.displayed',{decisionId:session.decisionId},{phase:'ready',playback:null});
  if(transition.complete)await finishFrame(transition.winner,transition.reason||'frame-end');
 }
 async function toolLoop(){while(true){try{const task=await get('tool/poll');if(task.id){try{if(!toolHandler)throw new Error('No active model decision');await post('tool/result',{id:task.id,result:await toolHandler(task.name,task.args||{})});}catch(e){await post('tool/result',{id:task.id,error:e.message});}}}catch(_){await sleep(1000);}}}
 async function verifyPhysics(){bind();const probe=PCOLCodexTools.create({snapshot:session.snapshot,getTrial:()=>trial,getState:host.getState,geometry:host.geometry,policy:host.policy,skill:host.skill,brain:host.brain,turnOptions:host.turnOptions,skillLevel:C.skill,budget:{maxCalls:4,maxTrials:2,maxWallMs:15000}});
  try{const o=probe.observation(),placement=o.turnOptions.placements[0];if(placement)await probe.call('prepare_turn',{placementId:placement.id});const result=await probe.call('trial',{tactic:'safety',count:2});if(!result.candidates.some(c=>c.outcome?.status==='complete'||c.evidence?.status==='complete'||c.executable))throw new Error('Initial physics validation returned no settled result');session.verified=true;await emit('validation.native-physics',{count:result.candidates.length,results:result,modelRequests:0,changesToMatch:0},{phase:'ready'});}finally{probe.dispose();trial.dispose();}
 }
 async function main(){
  while(!window.PCOLPatch?.codexHost)await sleep(250);host=PCOLPatch.codexHost;
  while(!PCOLPatch.startHotseat())await sleep(250);
  let initial;while(!initial){try{initial=host.captureInitial();}catch(_){await sleep(250);}}
  while(host.game.state!==3||!host.game._activeSubControl)await sleep(100);host.freeze();host.game._activeSubControl.deactivate();for(const ctl of host.game._playerCtls)ctl.deactivate();host.game._uiLayer._bMsgBox.element.style.setProperty('display','none','important');host.game._uiLayer.getRegisteredUI('gControl').deactivate(true);const bootstrap=await get('bootstrap');version=bootstrap.version;
  session=bootstrap.checkpoint?.session||{initial:copy(initial),snapshot:copy(initial),seed:20261017,matchIndex:0,wins:[0,0],frames:[],results:[],frameShots:0,frameStartTokens:0,modelMode:'balanced',pending:null,localPlan:null,metrics:{tokens:0,modelCalls:0,modelMs:0,modelDecisionMs:0,localDecisionMs:0,modelShots:0,localShots:0,disagreements:0,usage:[]}};
  session.metrics.tokens=bootstrap.accounting?.tokens??session.metrics.tokens;if(!bootstrap.checkpoint)newFrame();configureNative();toolLoop();if(!session.verified)await verifyPhysics();await emit('controller.ready',{restored:!!bootstrap.checkpoint,build:host.build},{phase:session.finished?'complete':'ready'});if(nativeSynced)window.parent.postMessage({type:'pcol:spectator-view',view:'native'},location.origin);
  while(!session.finished){const control=await get('state');if(!control.running){await sleep(700);continue;}if(busy){await sleep(700);continue;}busy=true;stopped=false;
   try{if(!session.settings){session.settings=await post('preflight',{});await emit('model.verified',session.settings,{phase:'ready'});}while(!stopped&&!session.finished)await shot();}
   catch(error){await post('control',{action:'pause'});await emit('controller.failure',{error:error.message,stack:error.stack,classification:error.code||'controller-failure',fallback:false},{phase:'paused',error:error.message});}
   finally{busy=false;toolkit?.dispose();trial?.dispose();}
  }
 }
 // A second spectator tab subscribes to the same match without creating a second player loop.
 navigator.locks.request('pcol-codex-match-engine',{ifAvailable:true},async lock=>{if(lock)await main();})
  .catch(error=>post('event',{kind:'controller.startup-failure',data:{error:error.message},state:{phase:'failed',error:error.message}}));
})();
