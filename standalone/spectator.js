/* Spectator only: authoritative state and physics remain in the match host. */
(() => {
  'use strict';
  const byId = id => document.getElementById(id);
  const setText = (id, value) => { const node=byId(id),text=String(value??'—'); if(node.textContent!==text)node.textContent=text; };
  const number = value => Number.isFinite(value)?new Intl.NumberFormat('zh-CN',{maximumFractionDigits:0}).format(value):'—';
  const duration = value => Number.isFinite(value)?(value<1000?`${Math.round(value)} ms`:`${(value/1000).toFixed(1)} 秒`):'—';
  const modes = {balanced:'均衡',attack:'进攻',attacking:'进攻',offensive:'进攻',defense:'防守',defensive:'防守',safety:'防守',two_way:'打带跑','two-way':'打带跑','hit-and-run':'打带跑',hybrid:'打带跑'};
  const phases = {idle:'等待比赛开始',loading:'加载原始球桌',ready:'球桌已就绪',starting:'比赛启动中',preparing:'准备球桌',initializing:'准备球桌',connecting:'连接模型',decision:'正在观察与选杆',thinking:'正在观察与选杆',searching:'正在搜索候选',trial:'正在自主试打',physics:'正在出杆',playing:'对局进行中',running:'对局进行中',playback:'球正在运动','frame-complete':'本局结束','match-complete':'本场结束',paused:'比赛已暂停',pausing:'正在暂停并保存',complete:'首轮比赛完成',completed:'首轮比赛完成',failed:'比赛已暂停 · 出现异常',error:'比赛已暂停 · 出现异常'};
  const colours={0:'#f5f2df',1:'#bd302e',2:'#e6bf39',3:'#2f8355',4:'#92553b',5:'#3982bc',6:'#e7a5b6',7:'#252d2c'};
  const names={0:'白球',1:'红球',2:'黄球',3:'绿球',4:'棕球',5:'蓝球',6:'粉球',7:'黑球'};
  const viewStorageKey='pcol.spectator.view.v1',seenEvents=new Set();
  let preferredView='referee';
  try{const saved=localStorage.getItem(viewStorageKey);if(['native','referee','top'].includes(saved))preferredView=saved;}catch(_){}
  let state={},connected=false,commandBusy=false,view='top',events=[],pollTimer=null,sse=null,nativeAvailable=false,cameraApplied=null;
  let playback=null,lastPlaybackId=null,animation=0,displayBalls=null,canvasMap=null,lastSnapshot=null;
  let referee=null,refereeFrame=0,refereeLastTime=0,refereeDrag=null;
  const refereeKeys=new Set();
  const canvas=byId('table-canvas'),ctx=canvas.getContext('2d'),gameFrame=byId('game-frame');

  function connectStatus(ok) {
    connected=ok;
    byId('connection-dot').className=`status-dot ${ok?'connected':'offline'}`;
    setText('connection-text',ok?'本地服务已连接':'连接中断 · 正在重连');
    updateControls();
  }
  function updateControls() {
    const phase=state.phase||'idle',running=state.running===false?false:Boolean(state.busy||state.running||['starting','preparing','initializing','connecting','decision','thinking','searching','trial','physics','playing','running','playback','pausing','frame-complete','match-complete'].includes(phase));
    const complete=['complete','completed'].includes(phase),hasProgress=Boolean(state.resumable||state.lastDecision||state.snapshot?.rules?.nRounds||state.metrics?.modelCalls);
    const paused=['paused','failed','error','cancelled'].includes(phase)||(!running&&!complete&&hasProgress);
    byId('start-button').hidden=paused||running||complete;
    byId('resume-button').hidden=!paused;
    byId('start-button').disabled=!connected||commandBusy||phase==='loading';
    byId('resume-button').disabled=!connected||commandBusy||state.canResume===false;
    byId('pause-button').disabled=!connected||commandBusy||!running||phase==='pausing';
    byId('token-limit').disabled=running||paused||complete||commandBusy;
    setText('pause-button',phase==='pausing'?'暂停中…':'暂停');
    const description=complete?'本场比赛已结束，完整证据已保存。':paused?(state.pauseReason||'进度已保存。继续时从当前局面恢复。'):running?'双方自主选杆。暂停将保存当前进度。':'一场三局两胜，双方自主选杆。你只需观看。';
    setText('control-description',description);
  }
  async function control(action) {
    if(commandBusy)return;
    commandBusy=true;updateControls();
    const payload={action},limit=byId('token-limit').value.trim();
    if(action==='start'&&limit){const n=Number(limit);if(!Number.isSafeInteger(n)||n<1){notice('请输入正整数 token 上限。',true);commandBusy=false;updateControls();return;}payload.tokenLimit=n;}
    try{
      const response=await fetch('/api/control',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
      const data=await response.json();
      if(!response.ok||data.error)throw new Error(typeof data.error==='string'?data.error:data.error?.message||`操作失败 (${response.status})`);
      if(data.state)setState(data.state);
      else if(data.phase)setState(data);
      notice(data.message||(action==='pause'?'已请求暂停，正在保存进度。':action==='resume'?'已请求继续比赛。':'比赛启动中。'));
    }catch(error){notice(error.message,true);}
    finally{commandBusy=false;updateControls();}
  }
  function notice(message,error=false){const node=byId(error?'error-notice':'command-notice');node.textContent=message;node.hidden=!message;}

  function setState(next) {
    if(!next||typeof next!=='object')return;
    state=next;connectStatus(true);
    const snapshot=state.snapshot||state.position||{},rules=snapshot.rules||state.rules||{},match=state.match||{},settings=state.settings||{};
    const participants=state.participants||[],modelSeat=state.modelSeat??participants.findIndex(p=>p.engine==='codex'||p.provider==='codex');
    const ms=modelSeat>=0?modelSeat:0,ls=1-ms,model=participants[ms]||{},scores=rules.scores||state.scores||[0,0],wins=match.wins||state.wins||[0,0];
    const effort=match.effort||settings.reasoningEffort||settings.effort||model.effort||'medium',effortText=effort==='low'||effort==='light'?'Light':effort==='medium'?'Medium':effort;
    const modelSettings=settings.settings?.[effort]||settings;
    const mode=state.modelMode||state.mode||model.style||settings.modelMode||'balanced';
    const label=match.label||match.id||'A';
    setText('match-label',`比赛 ${String(label).replace(/^比赛\s*/, '')}`);
    setText('model-name',model.displayName||model.name||'GPT-6 Luna');setText('local-name',participants[ls]?.displayName||participants[ls]?.name||'本地 AI');
    setText('model-effort',effortText);setText('model-mode',modes[mode]||mode);setText('actual-mode',`${modes[mode]||mode} · 自主切换`);
    setText('model-score',number(scores[ms]));setText('local-score',number(scores[ls]));setText('model-wins',number(wins[ms]));setText('local-wins',number(wins[ls]));
    setText('model-break',number(state.breaks?.[ms]??0));setText('local-break',number(state.breaks?.[ls]??0));
    setText('frame-label',`第 ${match.frame??match.currentFrame??1} 局 / 最多 ${(match.winsRequired??2)*2-1} 局`);
    const running=!['idle','ready','paused','complete','completed','failed','error'].includes(state.phase||'idle'),seat=state.seat??rules.playerIndex;
    byId('model-turn').hidden=!(running&&seat===ms);byId('local-turn').hidden=!(running&&seat===ls);
    byId('model-player').classList.toggle('is-active',running&&seat===ms);byId('local-player').classList.toggle('is-active',running&&seat===ls);
    setText('phase-label',state.statusText||phases[state.phase]||state.phase||phases.idle);
    byId('live-dot').classList.toggle('running',running);
    setText('ball-on',ballOn(rules));setText('remaining-points',number(state.remainingPoints??snapshot.remainingPoints));setText('shot-count',number(state.shots??state.shotCount??rules.nRounds??0));
    const confirmation=state.modelConfirmation||state.confirmation||modelSettings.confirmation||{},resolved=modelSettings.resolved||confirmation.resolved||state.resolvedModel||{},reported=modelSettings.providerObserved||confirmation.reported||state.reportedModel||{};
    const confirmed=confirmation==='app-server-thread-settings'||confirmation.confirmed===true||confirmation.status==='confirmed'||state.modelConfirmed===true;
    const actualModel=reported.model||resolved.model||confirmation.model||settings.actualModel;
    const actualEffort=reported.reasoningEffort||reported.effort||resolved.reasoningEffort||resolved.effort||confirmation.reasoningEffort||confirmation.effort;
    const actualTier=reported.serviceTier||resolved.serviceTier||confirmation.serviceTier;
    const fast=reported.fast??resolved.fast??confirmation.fast??(actualTier?actualTier==='priority':null);
    setText('actual-model',actualModel||'尚未确认');setText('actual-effort',actualEffort?(actualEffort==='low'?'Light (low)':actualEffort==='medium'?'Medium':actualEffort):'尚未确认');
    setText('actual-fast',fast===true?(reported.serviceTier?'Fast · 服务已报告':'Fast · 已确认下发'):fast===false?'未启用 Fast':'尚未确认');setText('model-fast',fast===true?'Fast':fast===false?'非 Fast':'Fast 待确认');
    setText('verification-tag',confirmed?'已确认下发':'等待确认');byId('verification-tag').classList.toggle('verified',confirmed);
    const hasReported=Boolean(reported.model||reported.reasoningEffort||reported.serviceTier);
    setText('verification-detail',confirmation.note||(hasReported?'已记录服务报告；模型、档位和 Fast 分别核实。':actualModel?'Codex 已确认模型、档位和 Fast 的下发配置；提供方未返回实际服务档位收据。':'以服务返回的实际配置与确认记录为准。'));
    setText('execution-skill',settings.skill||settings.executionSkill||model.skill||'—');
    renderMetrics();renderDecision(state.lastDecision||{});renderSchedule(label,wins);renderActivity();
    const error=state.error;notice(typeof error==='string'?error:error?.message||'',true);
    if(state.phase==='paused'||state.phase==='complete'||state.phase==='completed')notice('');
    const checkpoint=state.checkpoint||{};setText('checkpoint-label',checkpoint.savedAt?'进度已保存':'自动保存进度');
    const logging=state.logging||state.recording||{};
    setText('recording-status',logging.active||logging.path||logging.directory?'记录中':'等待记录');
    const path=logging.path||logging.directory||state.logPath;setText('log-path',path||'完整证据由本地服务保存');byId('log-path').title=path||'完整证据日志的位置';
    syncNativeViews();
    if(snapshot.balls){lastSnapshot=snapshot;if(!playback)displayBalls=snapshot.balls;}
    const nextPlayback=state.playback;
    if(nextPlayback?.trace?.length&&nextPlayback.id!==lastPlaybackId)startPlayback(nextPlayback,snapshot);
    drawTable();updateControls();
  }
  function ballOn(rules){if(rules.nominatedColour)return names[rules.nominatedColour]||`球 ${rules.nominatedColour}`;const mask=rules.ballOn;if(mask===252)return '彩球';if(mask===0)return '本局结束';if(!Number.isFinite(mask))return '—';return Object.keys(names).filter(n=>Number(n)>0&&(mask&(1<<Number(n)))).map(n=>names[n]).join(' / ')||'—';}
  function renderMetrics(){
    const m=state.metrics||{},b=state.budget||{},usage=m.usage||state.usage||{},total=m.totalTokens??m.tokens??usage.totalTokens??usage.total_tokens??b.usedTokens;
    const limit=b.tokenLimit??b.maxTokens??state.tokenLimit??state.settings?.tokenLimit,pct=Number.isFinite(total)&&Number.isFinite(limit)&&limit>0?Math.min(100,total/limit*100):null;
    setText('tokens-total',number(total));setText('budget-caption',Number.isFinite(limit)?`上限 ${number(limit)} tokens`:state.tokenLimit===null?'本轮未设 token 上限':'尚未设置上限');setText('budget-percentage',pct==null?'—':`${pct.toFixed(1)}%`);
    byId('budget-fill').style.width=`${pct??0}%`;byId('budget-progress').setAttribute('aria-valuenow',String(pct??0));byId('budget-progress').classList.toggle('warning',pct>=85);
    if(Number.isFinite(limit)&&document.activeElement!==byId('token-limit'))byId('token-limit').value=String(limit);
    const model=m.model||{},local=m.local||{},shots=m.modelShots??model.shots,frames=m.completedFrames??m.frames;
    setText('tokens-per-shot',number(m.tokensPerShot??model.tokensPerShot??(shots>0&&Number.isFinite(total)?total/shots:null)));
    setText('tokens-per-frame',number(m.tokensPerFrame??(frames>0&&Number.isFinite(total)?total/frames:null)));
    setText('model-average-time',duration(m.modelAverageMs??model.averageDecisionMs??model.averageMs??(m.modelShots>0?m.modelDecisionMs/m.modelShots:null)));
    setText('local-average-time',duration(m.localAverageMs??local.averageDecisionMs??local.averageMs??(m.localShots>0?m.localDecisionMs/m.localShots:null)));
    const turn=state.turnBudget||b.turn||{},used=turn.toolCalls??m.currentToolCalls,max=turn.maxToolCalls??b.maxToolCalls;
    setText('tool-calls',Number.isFinite(used)?`${used}${Number.isFinite(max)?` / ${max}`:''}`:'—');
    setText('compute-time',duration(turn.computeMs??turn.elapsedMs??m.currentComputeMs));
  }
  function modelSeatIndex(){const found=(state.participants||[]).findIndex(p=>p.engine==='codex'||p.provider==='codex');return state.modelSeat??(found>=0?found:0);}
  function isLocalDecision(d){if(d.actor!=null)return state.participants?.[d.actor]?.engine==='local'||d.actor!==modelSeatIndex();return d.engine==='local'||d.source==='local';}
  function actorLabel(d){return d.actorLabel||(isLocalDecision(d)?'本地 AI':'GPT-6 Luna');}
  function decisionReason(d){
    if(!isLocalDecision(d))return d.reason||'比赛开始后，这里显示选杆理由。';
    return {'new-visit':'新一轮上手，按均衡策略选杆。','turn-changed':'轮次变化后，按均衡策略重新评估。','position-lost':'走位未达预期，按均衡策略重新选杆。'}[d.reason]||d.reason||'按固定均衡策略选择本杆。';
  }
  function renderDecision(d){
    setText('decision-actor',d.candidateId||d.id||d.actor!=null?actorLabel(d):'本杆选择');setText('decision-id',d.candidateId||d.id||'');setText('decision-reason',decisionReason(d));setText('decision-time',duration(d.elapsedMs??d.durationMs));
    const source={fallback:'本地回退','local-recovery':'本地回退',random:'随机选择',timeout:'模型超时',failure:'模型失败'}[d.source]||(d.fallback?'本地回退':d.random?'随机选择':'');
    setText('decision-source',source);byId('decision-source').hidden=!source;
  }
  function renderSchedule(label,wins){
    const matches=state.history||state.matches||state.series?.matches||[],current=String(label).replace(/^比赛\s*/,'');
    for(const letter of ['A']){
      const match=matches.find(m=>m.label===letter||m.id===letter)||{},isCurrent=current===letter,score=match.wins;
      byId(`schedule-${letter.toLowerCase()}`).classList.toggle('current',isCurrent);
      setText(`schedule-${letter.toLowerCase()}-result`,match.frames?.length||match.complete||match.phase==='complete'?`${(score||[0,0]).join(' : ')} 完赛`:isCurrent?(state.phase==='idle'?'待开始':`${wins.join(' : ')} · 当前`):'已结束');
    }
  }
  function renderActivity(){
    const supplied=state.events||state.activity;
    if(Array.isArray(supplied)){const unique=new Map();for(const event of supplied){const id=event.id||JSON.stringify([event.at||event.timestamp,event.message||event.text||event.kind]);unique.set(id,event);}events=[...unique.values()].slice(-8).reverse();}
    else{
      const d=state.lastDecision||{},o=state.lastOutcome||{},match=state.match||{},scope=`${match.label||match.id||'A'}:${match.frame??match.currentFrame??1}`;
      const add=(id,message)=>{if(seenEvents.has(id))return;seenEvents.add(id);events.unshift({id,message,at:new Date().toISOString()});events=events.slice(0,6);};
      const choice=d.decisionId||d.id||(d.candidateId&&JSON.stringify([d.actor,d.candidateId,d.elapsedMs??d.durationMs,d.reason]));
      // Decision elapsed time identifies the same selection across phase changes
      // and duplicate transports, including a previous selection at a new frame.
      if(choice)add(`choice:${match.label||match.id||'A'}:${choice}`,`${actorLabel(d)} 已选择 ${d.candidateId||d.id||'出杆'}`);
      if(o.round!=null||o.strokeId){const key=`outcome:${scope}:${o.strokeId??o.round}:${o.actor??''}`;
        if(o.foulCode)add(key,`${actorLabel(o)} 犯规${Number.isFinite(o.score)?` · ${Math.abs(o.score)} 分`:''}`);
        else if(Number.isFinite(o.score)&&o.score>0)add(key,`${actorLabel(o)} 得分 +${o.score}`);
      }
      if(state.phase==='paused')add(`paused:${scope}:${state.snapshot?.rules?.nRounds??state.shots??0}`,'比赛已暂停，进度已保存');
    }
    if(!events.length)return;
    const list=byId('activity-list');list.replaceChildren();
    for(const event of events){const row=document.createElement('li'),text=document.createElement('span'),time=document.createElement('time');text.textContent=event.message||event.text||event.kind||'球局更新';const at=event.at||event.timestamp;if(at){const date=new Date(at);if(!Number.isNaN(date.valueOf()))time.textContent=date.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false});}row.append(text,time);list.append(row);}
  }

  function nativeScene(){try{return gameFrame.contentWindow?.PCOLPatch?.codexHost?.game?._gView||null;}catch(_){return null;}}
  function initializeReferee(scene,bounds){
    if(referee?.scene===scene)return;
    const area=scene.playArea,center=area.position,track=scene.trackInfo||{},radius=track.radius||2.05,scaleX=track.scaleX||1.55;
    const target=scene.camera.position.clone();target.copyFromFloats(center.x,center.y+(scene.ballRadius||.02625)+.03,center.z);
    referee={scene,radius,scaleX,center:{x:center.x,y:center.y,z:center.z},target,
      angle:Math.atan2(bounds.minZ-.6-center.z,(bounds.minX-.9-center.x)/scaleX),height:1.7,heightTween:null,
      bounds:{minX:center.x-(area.size?.x||bounds.maxX-bounds.minX)/2,maxX:center.x+(area.size?.x||bounds.maxX-bounds.minX)/2,
        minZ:center.z-(area.size?.z||bounds.maxZ-bounds.minZ)/2,maxZ:center.z+(area.size?.z||bounds.maxZ-bounds.minZ)/2}};
  }
  function applyRefereeCamera(){
    if(!referee)return;
    const {scene,center,radius,scaleX,angle,height,target}=referee;
    scene.camera.position.copyFromFloats(center.x+Math.cos(angle)*radius*scaleX,height,center.z+Math.sin(angle)*radius);
    scene.camera.lockedTarget=target;scene.requireRender();
  }
  function animateReferee(now){
    refereeFrame=0;if(view!=='referee'||!referee)return;
    const dt=refereeLastTime?Math.min(.05,(now-refereeLastTime)/1000):0;refereeLastTime=now;
    const left=refereeKeys.has('KeyA')||refereeKeys.has('ArrowLeft'),right=refereeKeys.has('KeyD')||refereeKeys.has('ArrowRight');
    const turn=Number(right)-Number(left);if(turn)referee.angle+=turn*dt*.65;
    if(referee.heightTween){const tween=referee.heightTween,t=Math.min(1,(now-tween.start)/600),ease=t*t*(3-2*t);referee.height=tween.from+(tween.to-tween.from)*ease;if(t===1)referee.heightTween=null;}
    applyRefereeCamera();if(turn||referee.heightTween)refereeFrame=requestAnimationFrame(animateReferee);else refereeLastTime=0;
  }
  function scheduleReferee(){if(!refereeFrame&&view==='referee'){refereeLastTime=0;refereeFrame=requestAnimationFrame(animateReferee);}}
  function setCrouching(crouched){
    if(!referee)return;
    const height=crouched?1.0:1.7;
    if(referee.height!==height)referee.heightTween={from:referee.height,to:height,start:performance.now()};
    setText('referee-height-hint',crouched?'松开 X 站起':'按住 X 蹲下');scheduleReferee();
  }
  function releaseRefereeControls({leaving=false}={}){
    refereeKeys.clear();refereeDrag=null;byId('referee-overlay').classList.remove('dragging');
    if(leaving){cancelAnimationFrame(refereeFrame);refereeFrame=0;refereeLastTime=0;if(referee){referee.height=1.7;referee.heightTween=null;}setText('referee-height-hint','按住 X 蹲下');}
    else setCrouching(false);
  }
  function configureCamera(mode){
    const scene=nativeScene(),bounds=geometry().bounds,camera=scene?.camera;
    if(!camera||!bounds)return false;
    if(cameraApplied?.scene===scene&&cameraApplied.mode===mode)return true;
    try{
      const cx=(bounds.minX+bounds.maxX)/2,cz=(bounds.minZ+bounds.maxZ)/2,dx=bounds.maxX-bounds.minX,dz=bounds.maxZ-bounds.minZ;
      const balls=state.snapshot?.balls||lastSnapshot?.balls||[],ballY=balls.find(ball=>ball.n===0)?.y??balls[0]?.y??0;
      if(mode==='referee'){
        initializeReferee(scene,bounds);camera.fov=.70;applyRefereeCamera();
      }else{
        camera.fov=.68;
        const aspect=Math.max(.5,gameFrame.clientWidth/Math.max(1,gameFrame.clientHeight)),tan=Math.tan(camera.fov/2);
        const height=Math.max((dz+.3)/(2*tan),(dx+.3)/(2*tan*aspect))*1.08;
        camera.position.copyFromFloats(cx,ballY+height,cz+dz*.015);
        const target=camera.position.clone();target.copyFromFloats(cx,ballY,cz);camera.lockedTarget=target;
      }
      const lamp=scene._scene?.getMeshByName('MainLight');if(lamp)lamp.isVisible=false;
      scene.requireRender();cameraApplied={scene,mode};return true;
    }catch(error){notice(`视角切换失败：${error.message}`,true);return false;}
  }
  function syncNativeViews(){
    const available=Boolean((state.nativeSynced===true||state.nativeReady===true)&&nativeScene()?.camera),becameAvailable=available&&!nativeAvailable;
    nativeAvailable=available;
    for(const id of ['native-view','referee-view']){byId(id).disabled=!available;byId(id).title=available?'切换观赛相机，不影响比赛':'原生视图准备中，暂用编号俯视';}
    if(becameAvailable){cameraApplied=null;chooseView(preferredView,{persist:false});}
    else if(!available&&view!=='top')chooseView('top',{persist:false});
  }
  function chooseView(next,{persist=true}={}){
    if(!['native','referee','top'].includes(next))next='top';
    if(persist){preferredView=next;try{localStorage.setItem(viewStorageKey,next);}catch(_){}}
    if(next!=='top'&&(!nativeAvailable||!configureCamera(next)))next='top';
    if(view==='referee'&&next!=='referee'){releaseRefereeControls({leaving:true});if(next==='top')cameraApplied=null;}
    view=next;gameFrame.style.visibility='visible';gameFrame.style.pointerEvents='none';gameFrame.setAttribute('aria-hidden',String(view==='top'));canvas.hidden=view!=='top';byId('canvas-empty').hidden=view!=='top';
    for(const [id,value]of [['native-view','native'],['referee-view','referee'],['top-view','top']]){byId(id).classList.toggle('active',view===value);byId(id).setAttribute('aria-pressed',String(view===value));}
    byId('table-corner-label').hidden=view!=='top';byId('referee-overlay').hidden=view!=='referee';byId('show-numbers').disabled=view!=='top';drawTable();
  }
  function geometry(){return state.table||state.geometry||state.searchState||state.snapshot?.table||{};}
  function drawTable(exportOptions){
    const exporting=Boolean(exportOptions?.snapshot);
    if(view!=='top'&&!exporting)return;
    const canvas=exporting?exportOptions.canvas:byId('table-canvas'),ctx=canvas.getContext('2d');
    const g=exporting?exportOptions.table:geometry(),bounds=g.bounds,balls=exporting?exportOptions.snapshot.balls:displayBalls||lastSnapshot?.balls;
    const valid=bounds&&['minX','maxX','minZ','maxZ'].every(k=>Number.isFinite(bounds[k]))&&bounds.maxX>bounds.minX&&bounds.maxZ>bounds.minZ;
    if(!exporting)byId('canvas-empty').hidden=Boolean(valid&&balls);
    const rect=exporting?{width:canvas.width,height:canvas.height}:canvas.getBoundingClientRect(),dpr=exporting?1:Math.min(window.devicePixelRatio||1,2),w=rect.width,h=rect.height;
    if(!w||!h)return;
    if(canvas.width!==Math.round(w*dpr)||canvas.height!==Math.round(h*dpr)){canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr);}
    ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,w,h);if(!exporting)canvasMap=null;if(!valid||!balls)return;
    if(exporting){ctx.fillStyle='#122c24';ctx.fillRect(0,0,w,h);}
    const dx=bounds.maxX-bounds.minX,dz=bounds.maxZ-bounds.minZ,pad=Math.max(25,Math.min(w,h)*.09),scale=Math.min((w-2*pad)/dx,(h-2*pad)/dz),tw=dx*scale,th=dz*scale,left=(w-tw)/2,top=(h-th)/2;
    const p=(x,z)=>({x:left+(x-bounds.minX)*scale,y:top+(z-bounds.minZ)*scale});if(!exporting)canvasMap={p,scale,balls};
    const rail=Math.max(13,pad*.55);ctx.shadowColor='#0008';ctx.shadowBlur=15;ctx.shadowOffsetY=7;rounded(ctx,left-rail,top-rail,tw+2*rail,th+2*rail,rail*.55,'#795535');ctx.shadowBlur=0;ctx.shadowOffsetY=0;
    rounded(ctx,left-rail*.66,top-rail*.66,tw+rail*1.32,th+rail*1.32,8,'#263f28');
    const cloth=ctx.createLinearGradient(left,top,left,top+th);cloth.addColorStop(0,'#34714c');cloth.addColorStop(.6,'#326f48');cloth.addColorStop(1,'#2c6240');ctx.fillStyle=cloth;ctx.fillRect(left,top,tw,th);
    ctx.strokeStyle='#559061';ctx.lineWidth=1;ctx.strokeRect(left,top,tw,th);
    const d=g.dArea;if(d?.center&&Number.isFinite(d.radius)&&d.diameterDir&&d.arcDir){const c=p(d.center.x,d.center.z),r=d.radius*scale,normal=Math.atan2(d.arcDir.z,d.arcDir.x);ctx.strokeStyle='#b7c4a85c';ctx.lineWidth=1;ctx.beginPath();ctx.arc(c.x,c.y,r,normal-Math.PI/2,normal+Math.PI/2);ctx.stroke();const direction=d.diameterDir;if(Math.abs(direction.x)<.01){ctx.beginPath();ctx.moveTo(c.x,top);ctx.lineTo(c.x,top+th);ctx.stroke();}else if(Math.abs(direction.z)<.01){ctx.beginPath();ctx.moveTo(left,c.y);ctx.lineTo(left+tw,c.y);ctx.stroke();}}
    for(const pocket of g.pockets||[]){if(!Number.isFinite(pocket.x)||!Number.isFinite(pocket.z)||!Number.isFinite(pocket.r)||pocket.r<=0)continue;const at=p(pocket.x,pocket.z),r=pocket.r*scale;ctx.fillStyle='#0c1d14';ctx.beginPath();ctx.arc(at.x,at.y,r,0,Math.PI*2);ctx.fill();}
    const numbers=exporting||byId('show-numbers').checked;
    for(const ball of balls){if(ball.active===false||!Number.isFinite(ball.x)||!Number.isFinite(ball.z))continue;const at=p(ball.x,ball.z),r=Math.max(2,(ball.r||.02625)*scale),colour=colours[ball.n]||'#ddd';ctx.shadowColor='#0b1c1b9c';ctx.shadowBlur=3;ctx.shadowOffsetY=2;ctx.fillStyle=colour;ctx.beginPath();ctx.arc(at.x,at.y,r,0,Math.PI*2);ctx.fill();ctx.shadowBlur=0;ctx.shadowOffsetY=0;const shine=ctx.createRadialGradient(at.x-r*.3,at.y-r*.4,0,at.x,at.y,r);shine.addColorStop(0,'#ffffff8c');shine.addColorStop(.45,'#ffffff08');shine.addColorStop(1,'#0000003d');ctx.fillStyle=shine;ctx.fill();if(numbers){ctx.font=`600 ${Math.max(7,Math.min(11,r*1.05))}px "Segoe UI",sans-serif`;ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillStyle=ball.n===0||ball.n===2||ball.n===6?'#29352b':'#f5f7e7';ctx.fillText(String(ball.i),at.x,at.y+.5);}}
  }
  function rounded(ctx,x,y,w,h,r,fill){ctx.beginPath();ctx.roundRect(x,y,w,h,r);ctx.fillStyle=fill;ctx.fill();}
  function renderImage(snapshot,table){if(!snapshot?.balls||!table?.bounds)throw new Error('Complete snapshot and exact table bounds are required');const output=document.createElement('canvas');output.width=1400;output.height=760;drawTable({snapshot,table,canvas:output});return output.toDataURL('image/png');}
  function startPlayback(data,snapshot){
    if(animation)cancelAnimationFrame(animation);
    lastPlaybackId=data.id;const trace=data.trace.filter(row=>Array.isArray(row.balls));if(!trace.length)return;
    const seconds=data.simulatedSeconds??data.durationSeconds,durationMs=data.durationMs??(Number.isFinite(seconds)?seconds*1000:null);
    if(!Number.isFinite(durationMs)||durationMs<=0){displayBalls=data.finalSnapshot?.balls||snapshot.balls;playback=null;return;}
    const timestamps=trace.map(row=>Number.isFinite(row.seconds)?row.seconds*1000:Number.isFinite(row.timeMs)?row.timeMs:null);
    const hasTime=timestamps.every(t=>t!=null),serverStart=typeof data.startedAt==='string'?Date.parse(data.startedAt):data.startedAt,offset=Number.isFinite(serverStart)?Math.max(0,Date.now()-serverStart):0;
    playback={data,trace,start:performance.now()-Math.min(offset,durationMs),durationMs,cursor:0};
    const tick=now=>{if(!playback)return;const elapsed=Math.max(0,now-playback.start),ratio=Math.min(1,elapsed/durationMs);let index,fraction;
      if(hasTime){while(playback.cursor<trace.length-2&&timestamps[playback.cursor+1]<=elapsed)playback.cursor++;index=playback.cursor;const span=timestamps[index+1]-timestamps[index];fraction=span>0?Math.min(1,Math.max(0,(elapsed-timestamps[index])/span)):0;}
      else{const position=ratio*(trace.length-1);index=Math.floor(position);fraction=position-index;}
      const a=trace[index],b=trace[Math.min(index+1,trace.length-1)],end=new Map(b.balls.map(ball=>[ball.i,ball]));
      displayBalls=a.balls.map(ball=>{const next=end.get(ball.i);return next&&ball.active!==false&&next.active!==false?{...ball,x:ball.x+(next.x-ball.x)*fraction,y:ball.y+(next.y-ball.y)*fraction,z:ball.z+(next.z-ball.z)*fraction}:fraction>=1&&next?next:ball;});
      drawTable();if(ratio<1)animation=requestAnimationFrame(tick);else{displayBalls=data.finalSnapshot?.balls||lastSnapshot?.balls||b.balls;playback=null;animation=0;drawTable();}
    };animation=requestAnimationFrame(tick);
  }
  async function getState(){try{const response=await fetch('/api/state',{cache:'no-store'});if(!response.ok)throw new Error(`HTTP ${response.status}`);const data=await response.json();setState(data.state||data);}catch(_){connectStatus(false);}}
  function stream(){
    if(!window.EventSource){pollTimer=setInterval(getState,1500);return;}
    sse=new EventSource('/api/events');
    const receive=event=>{try{const data=JSON.parse(event.data);if(data.type==='heartbeat')return;setState(data.state||data);}catch(_){/* Ignore non-state diagnostics. */}};
    sse.onmessage=receive;sse.addEventListener('state',receive);
    sse.onopen=()=>{connectStatus(true);if(pollTimer){clearInterval(pollTimer);pollTimer=null;}getState();};
    sse.onerror=()=>{connectStatus(false);if(!pollTimer)pollTimer=setInterval(getState,2000);};
  }
  byId('start-button').addEventListener('click',()=>control('start'));byId('pause-button').addEventListener('click',()=>control('pause'));byId('resume-button').addEventListener('click',()=>control('resume'));
  byId('native-view').addEventListener('click',()=>chooseView('native'));byId('referee-view').addEventListener('click',()=>chooseView('referee'));byId('top-view').addEventListener('click',()=>chooseView('top'));byId('show-numbers').addEventListener('change',drawTable);
  const refereeOverlay=byId('referee-overlay');
  refereeOverlay.addEventListener('keydown',event=>{
    if(view!=='referee'||event.target!==refereeOverlay||!['KeyA','KeyD','ArrowLeft','ArrowRight','KeyX','KeyR'].includes(event.code))return;
    event.preventDefault();event.stopPropagation();
    if(event.code==='KeyR'){if(referee){referee.target.x=referee.center.x;referee.target.z=referee.center.z;applyRefereeCamera();}return;}
    const already=refereeKeys.has(event.code);refereeKeys.add(event.code);if(event.code==='KeyX'&&!already)setCrouching(true);else scheduleReferee();
  });
  refereeOverlay.addEventListener('keyup',event=>{if(!refereeKeys.has(event.code))return;event.preventDefault();event.stopPropagation();refereeKeys.delete(event.code);if(event.code==='KeyX')setCrouching(false);});
  refereeOverlay.addEventListener('blur',()=>releaseRefereeControls());
  window.addEventListener('blur',()=>releaseRefereeControls());
  document.addEventListener('visibilitychange',()=>{if(document.hidden)releaseRefereeControls();});
  refereeOverlay.addEventListener('pointerdown',event=>{if(view!=='referee'||event.button!==0)return;event.preventDefault();refereeOverlay.focus({preventScroll:true});refereeOverlay.setPointerCapture(event.pointerId);refereeDrag={id:event.pointerId,x:event.clientX,y:event.clientY};refereeOverlay.classList.add('dragging');});
  refereeOverlay.addEventListener('pointermove',event=>{
    if(view!=='referee'||!referee||refereeDrag?.id!==event.pointerId)return;
    const dx=event.clientX-refereeDrag.x,dy=event.clientY-refereeDrag.y;refereeDrag.x=event.clientX;refereeDrag.y=event.clientY;
    const eye=referee.scene.camera.position,target=referee.target,dist=Math.hypot(target.x-eye.x,target.z-eye.z);if(dist<1e-6)return;
    const fx=(target.x-eye.x)/dist,fz=(target.z-eye.z)/dist,b=referee.bounds;
    target.x=Math.max(b.minX,Math.min(b.maxX,target.x-fz*dx*.0025+fx*dy*.00375));
    target.z=Math.max(b.minZ,Math.min(b.maxZ,target.z+fx*dx*.0025+fz*dy*.00375));applyRefereeCamera();
  });
  const stopRefereeDrag=event=>{if(refereeDrag?.id!==event.pointerId)return;refereeDrag=null;refereeOverlay.classList.remove('dragging');if(refereeOverlay.hasPointerCapture(event.pointerId))refereeOverlay.releasePointerCapture(event.pointerId);};
  refereeOverlay.addEventListener('pointerup',stopRefereeDrag);refereeOverlay.addEventListener('pointercancel',stopRefereeDrag);refereeOverlay.addEventListener('lostpointercapture',stopRefereeDrag);
  refereeOverlay.addEventListener('wheel',event=>event.preventDefault(),{passive:false});
  refereeOverlay.addEventListener('contextmenu',event=>event.preventDefault());
  function toggleFullscreen(){const surface=byId('table-surface');(document.fullscreenElement?document.exitFullscreen():surface.requestFullscreen()).catch(error=>notice(error.message,true));}
  function syncFullscreen(){const active=document.fullscreenElement===byId('table-surface');byId('fullscreen-exit').hidden=!active;setText('fullscreen',active?'退出全屏':'⛶ 全屏');byId('fullscreen').title=active?'退出全屏（Esc）':'全屏球桌';byId('fullscreen').setAttribute('aria-label',active?'退出全屏':'全屏球桌');if(view==='native'){cameraApplied=null;configureCamera('native');}drawTable();}
  byId('fullscreen').addEventListener('click',toggleFullscreen);byId('fullscreen-exit').addEventListener('click',toggleFullscreen);document.addEventListener('fullscreenchange',syncFullscreen);
  canvas.addEventListener('pointermove',event=>{if(!canvasMap)return;const rect=canvas.getBoundingClientRect(),x=event.clientX-rect.left,y=event.clientY-rect.top,{p,balls,scale}=canvasMap;const ball=balls.find(b=>{if(b.active===false)return false;const at=p(b.x,b.z);return Math.hypot(at.x-x,at.y-y)<Math.max(9,(b.r||.02625)*scale);});canvas.title=ball?`${names[ball.n]||'球'} #${ball.i} · x ${ball.x.toFixed(5)}, z ${ball.z.toFixed(5)}`:'';});
  window.addEventListener('message',event=>{if(event.origin!==location.origin||event.source!==gameFrame.contentWindow)return;if(event.data?.type==='pcol:spectator-state')setState(event.data.state);if(event.data?.type==='pcol:spectator-view')syncNativeViews();});
  gameFrame.addEventListener('load',()=>{nativeAvailable=false;cameraApplied=null;releaseRefereeControls({leaving:true});referee=null;chooseView('top',{persist:false});syncNativeViews();});
  new ResizeObserver(drawTable).observe(byId('table-surface'));
  window.PCOLSpectator={setState,setView:chooseView,renderImage};
  window.addEventListener('beforeunload',()=>{sse?.close();clearInterval(pollTimer);cancelAnimationFrame(animation);cancelAnimationFrame(refereeFrame);});
  getState();stream();
})();
