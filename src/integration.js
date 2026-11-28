(() => {
  'use strict';
  const VERSION = __PCOL_VERSION__;
  const DEVELOPMENT = __PCOL_DEVELOPMENT__;
  const BUILD_ID = __PCOL_BUILD_ID__;
  const LOCAL_SYNC_KEY='pcol-local-sync';
  const RECORD_SHOTS_KEY='pcol-record-player-shots';
  if (window.PCOLPatch?.version === VERSION) return;
  const COLOURS = ['Cue Ball', 'Red', 'Yellow', 'Green', 'Brown', 'Blue', 'Pink', 'Black'];
  const FOULS = [[1, 'Missed ball on'], [2, 'Wrong ball first'], [4, 'Wrong ball potted'], [8, 'In-off'], [16, 'Ball off table'], [32, 'Jump foul'], [64, 'Free ball snooker'], [128, 'Push stroke'], [256, 'Double hit']];
  const patches = [];
  let active = null;
  const clone = x => JSON.parse(JSON.stringify(x));
  const description = code => FOULS.filter(([bit]) => code & bit).map(([, text]) => text).join(' · ');
  function wrap(object, key, make, scope = patches) {
    const own = Object.prototype.hasOwnProperty.call(object, key);
    const original = object[key];
    const replacement = make(original);
    object[key] = replacement;
    scope.push(() => { if (object[key] === replacement) { if (own) object[key] = original; else delete object[key]; } });
  }
  function clearSceneHooks(s) {
    for (const undo of s.scenePatches.splice(0).reverse()) undo();
    s.aiHooks=new WeakSet();s.refHooks=new WeakSet();s.deliveryHooks=new WeakSet();
    s.aimGuide=null;
  }
  function syncAimGuide(s) {
    const sight=s.g._gView?.gunsight;
    if(!sight)return;
    sight.needsUpdate=true;s.g._gView.requireRender();
  }
  function releaseStrokeHistory(s) {
    s.shot?.trace?.release?.();s.lastTrace?.release?.();
    s.shot=null;s.lastTrace=[];s.lastContacts=[];s.lastBefore=null;s.lastResult=null;
    s.practiceBefore=null;s.preparedShot=null;
  }
  function balls(g) {
    return g._simulator.getBalls().map(b => ({ i: b.index, n: b.number, active: b.active, x: b.position.x, y: b.position.y, z: b.position.z, r: b.radius }));
  }
  function finishProfileFrame(s,reason) {
    if(s.recording&&(reason==='finished'||s.conceded||s.frameEnd)&&!s.adaptiveFrameDone&&s.opponent?.getStatus().enabled){
      s.adaptiveFrameDone=true;
      const points=scores(s.g._model),human=s.g._fpc.gPlayerIndex;
      s.getLocalAI().recordMatch({humanScore:points[human],aiScore:points[1-human],difficulty:s.aiSettings.difficulty,
        aiWon:s.frameEnd?.reason==='three-miss'?s.frameEnd.winner!==human:undefined});
    }
  }
  function hookColourRespots(s) {
    const ref=s.g._model._locRef;
    if(!ref||s.refHooks.has(ref))return;
    s.refHooks.add(ref);
    wrap(ref,'_liveRespotColorBalls',original=>function(list,sim){
      if(!list.some(b=>b.number===6))return original.call(this,list,sim);
      const clearance=1.05*sim.ballRadius,reserved=new Set();
      // Preserve the author's own-spot and highest-available-spot stages.
      for(let i=list.length-1;i>=0;i--){
        const b=list[i];reserved.add(b.number);
        if(!sim.touchBalls(b.index,b.spot,clearance)){list.splice(i,1);sim.respotIndexDefault(b.index);}
      }
      list.sort((a,b)=>a.number-b.number);
      const colours=sim.getBalls().filter(b=>b.number>=2).sort((a,b)=>b.number-a.number);
      for(const spotBall of colours){
        if(!list.length)break;
        const b=list[list.length-1];
        if(!reserved.has(spotBall.number)&&!sim.touchBalls(b.index,spotBall.spot,clearance))sim.resetBallPosition(list.pop(),spotBall.spot);
      }
      // At this point all spots are unavailable. Higher colours go first.
      while(list.length){
        const b=list.pop();
        if(b.number!==6){original.call(this,[b],sim);continue;}
        const ground=sim.ground,margin=sim.ballRadius+2*PCOLCore.CONTACT_EPS;
        const minX=ground.centerPosition.x-ground.size.x/2+margin,maxX=ground.centerPosition.x+ground.size.x/2-margin;
        const bs=sim.getBalls().map(b=>({i:b.index,active:b.active,x:b.position.x,y:b.position.y,z:b.position.z,r:b.radius}));
        const x=PCOLCore.pinkRespotX(bs,{i:b.index,...b.spot,r:b.radius},minX,maxX);
        if(x===null)throw new Error('No legal pink-ball respot position');
        sim.resetBallXYZ(b,x,b.spot.y,b.spot.z);
      }
    },s.scenePatches);
  }
  function scores(m) { return m._players.map((p, i, ps) => p.pts - (ps.length > 1 ? ps[(i + 1) % ps.length].penalty : 0)); }
  function actor(s) { return s.hotseat ? `Player ${s.g._model._gContext.playerIndex + 1}` : 'You'; }
  function startHotseat(s) {
    const home = s.app._controllers.home;
    if (!home || s.app._currentController !== home || home.state !== 3 || s.app._uiLayer?.isBlocked || s.requestedHotseat) return false;
    home._model.setSelectedAIIndex(-1);
    s.requestedHotseat = true;
    s.app.changeController('game');
    return true;
  }
  function startEnhancedGame(s) {
    const home=s.app._controllers.home;
    if(s.app._currentController!==home||home.state!==3||s.app._uiLayer?.isBlocked)return false;
    home._model.setSelectedAIIndex(2);
    s.requestedEnhanced=true;
    s.app.changeController('game');
    return true;
  }
  function syncHotseat(s) {
    if (!s.hotseat) return;
    const g = s.g, fpc = g._fpc, index = g._model._gContext.playerIndex;
    if (!g._playerCtls.includes(fpc)) return;
    // The stock setup resets and appends the same human controller for each USER.
    // Collapse those entries before enter/bind and before any response is dispatched.
    for (const c of new Set(g._playerCtls)) if (c !== fpc) { c.deactivate(); c.release(); }
    g._playerCtls.splice(0, g._playerCtls.length, fpc);
    if (fpc.gPlayerIndex !== index) {
      fpc._gPlayerIndex = index;
      fpc.gotoState0(true);
      fpc.markForceUpdate();
    }
  }
  function ballOnLabel(mask) {
    if (mask === 252) return 'Colour';
    const targets = PCOLCore.ballOnNumbers(mask);
    return targets.length === 1 ? COLOURS[targets[0]] : 'Ball On';
  }
  function currentTouching(s) {
    const ctx=s.g._model._gContext,evolution=s.g._simulator.evolution,cached=s.touchingCache;
    if(cached&&cached.evolution===evolution&&cached.ballOn===ctx.ballOn&&cached.colour===s.nominatedColour&&cached.freeBall===s.freeBallNominee)return cached.value;
    const value=PCOLCore.touchingStatus({balls:balls(s.g),ballOn:ctx.ballOn,nominatedColour:s.nominatedColour,freeBallNominee:s.freeBallNominee});
    s.touchingCache={evolution,ballOn:ctx.ballOn,colour:s.nominatedColour,freeBall:s.freeBallNominee,value};return value;
  }
  function touchingState(s) {
    if(s.conceded||s.frameEnd||s.g._model._gState!==4||!s.g._model._gContext.ballOn||s.g._model._gContext.ballOn===65535)return null;
    const info=currentTouching(s);
    if(!info.indices.length)return null;
    const numbers=[...new Set(info.indices.map(i=>s.g._simulator.getBallAtIndex(i).number))];
    const names=numbers.map(n=>COLOURS[n]).join(', ');
    const needsNomination=Boolean(info.requiresColourDeclaration&&s.nominationSource!=='manual');
    const text=names+' · '+(needsNomination?'Nominate colour':info.deemedHit?'Play away':'Play away & hit ball on');
    return {text,ball:numbers.length===1?numbers[0]:null,needsNomination};
  }
  function turnInstruction(s) {
    const ctx=s.g._model._gContext;
    if(s.missReplay?.warned)return 'Next miss loses frame';
    if(s.blackDecider)return 'Re-spotted Black';
    if(ctx.inHand===2)return 'Ball in hand · D';
    if(s.nominatedColour)return 'On '+COLOURS[s.nominatedColour];
    if(ctx.ballOn===252)return 'On any colour';
    return 'On '+ballOnLabel(ctx.ballOn);
  }
  function enablePanelDrag(s) {
    function bind(surface, anchor, storageKey, handleSelector, isMessage=false) {
      let position=null, drag=null, suppressClick=false;
      const props=['left','top','bottom','position','transform','width','maxWidth','touchAction','userSelect','cursor'];
      const initialStyle=Object.fromEntries(props.map(name=>[name,anchor.style[name]]));
      const isHome=()=>!isMessage&&surface.getAttribute('data-mode')==='home';
      try {
        const saved=JSON.parse(window.localStorage.getItem(storageKey));
        if(isMessage){
          if(Number.isFinite(saved?.x)&&Number.isFinite(saved?.y))position={x:saved.x,y:saved.y};
        }else if(Number.isFinite(saved?.x)&&Number.isFinite(saved?.bottom)){
          position={x:saved.x,bottom:saved.bottom};
        }else if(saved!=null){
          window.localStorage.removeItem?.(storageKey);
        }
      } catch (_) { /* Position remains session-local when storage is disabled. */ }
      if(isMessage)Object.assign(anchor.style,{touchAction:'none',userSelect:'none',cursor:'grab'});
      function resetAnchorStyle() {
        for(const key of ['left','top','bottom','position','transform','width','maxWidth'])anchor.style[key]=initialStyle[key];
      }
      function applyPosition() {
        if(!isMessage)surface.setAttribute('data-dragged',String(!isHome()&&Boolean(position)));
        if(isHome()||!position){resetAnchorStyle();return;}
        const rect=surface.getBoundingClientRect();
        if(!rect.width||!rect.height)return;
        const effX=Math.max(8,Math.min(position.x,window.innerWidth-rect.width-8));
        if(isMessage){
          const effY=Math.max(8,Math.min(position.y,window.innerHeight-rect.height-8));
          Object.assign(anchor.style,{position:'fixed',transform:'none',width:'max-content',maxWidth:'calc(100% - 16px)',left:effX+'px',top:effY+'px',bottom:'auto'});
        }else{
          const effBottom=Math.max(8,Math.min(position.bottom,window.innerHeight-rect.height-8));
          Object.assign(anchor.style,{left:effX+'px',bottom:effBottom+'px',top:'auto'});
        }
      }
      function down(e) {
        if(isHome()||!e.isPrimary||e.button!==0)return;
        suppressClick=false;
        if(!e.target.closest?.(handleSelector)||e.target.closest?.('.close-button'))return;
        const rect=surface.getBoundingClientRect();
        drag={id:e.pointerId,x:e.clientX,y:e.clientY,left:rect.left,top:rect.top,bottom:window.innerHeight-rect.bottom,moved:false};
        e.target.setPointerCapture?.(e.pointerId);
      }
      function move(e) {
        if(!drag||drag.id!==e.pointerId)return;
        const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
        if(!drag.moved&&Math.hypot(dx,dy)<6)return;
        drag.moved=true;
        const rect=surface.getBoundingClientRect();
        if(!rect.width||!rect.height)return;
        const x=Math.max(8,Math.min(drag.left+dx,window.innerWidth-rect.width-8));
        position=isMessage
          ?{x,y:Math.max(8,Math.min(drag.top+dy,window.innerHeight-rect.height-8))}
          :{x,bottom:Math.max(8,Math.min(drag.bottom-dy,window.innerHeight-rect.height-8))};
        applyPosition();
      }
      function finish(e) {
        if(!drag||drag.id!==e.pointerId)return;
        suppressClick=drag.moved;drag=null;
        if(!suppressClick)return;
        try { window.localStorage.setItem(storageKey,JSON.stringify(position)); } catch (_) {}
        if(s.app._currentController===s.g)s.g._gView.canvas.focus();
      }
      function click(e) {
        if(suppressClick&&e.detail){e.preventDefault();e.stopImmediatePropagation();}
      }
      function reset(e) {
        if(isHome()||!e.target.closest?.(isMessage?'.box-head':'.drag,.hud-copy'))return;
        position=null;
        applyPosition();
        try { window.localStorage.removeItem?.(storageKey); } catch (_) {}
      }
      const listeners=[['pointerdown',down],['pointermove',move],['pointerup',finish],['pointercancel',finish],
        ['lostpointercapture',finish],['click',click,true],['dblclick',reset]];
      for(const [name,fn,capture] of listeners)surface.addEventListener(name,fn,capture);
      const resize=()=>{if(position&&!isHome())applyPosition();};
      const observer=new window.ResizeObserver(resize);
      observer.observe(surface);window.addEventListener('resize',resize);
      patches.push(()=>{
        observer.disconnect();window.removeEventListener('resize',resize);
        for(const [name,fn,capture] of listeners)surface.removeEventListener(name,fn,capture);
        Object.assign(anchor.style,initialStyle);
      });
      return applyPosition;
    }
    s.syncPanelPosition=bind(s.ui.bar,s.host,'pcol-rules-patch:panel-position','.drag,.hud-head,.hud-tools');
    const message=(s.app._uiLayer||s.g._uiLayer)?._bMsgBox?.element;
    if(message)bind(message,message,'pcol-rules-patch:message-position','.message-box',true);
    patches.push(()=>window.cancelAnimationFrame(s.renderFrame));
  }
  function ensureNativeStyle(s) {
    if(!s.homeStyleEl&&document.head){
      const st=document.createElement('style');st.id='pcol-home-native-style';
      st.textContent=homeNativeCSS(typeof PCOLUITokens==='string'?PCOLUITokens:'');
      document.head.append(st);s.homeStyleEl=st;patches.push(()=>st.remove());
    }
  }
  function mount(s) {
    if(s.host)return;
    ensureNativeStyle(s);
    const host=document.createElement('div');host.id='pcol-rules-patch';
    const shadow=host.attachShadow({mode:'open'}),style=document.createElement('style');
    style.textContent=PCOLUIStyle+PCOLTableHUD.style+PCOLTurnCue.style+PCOLDialogUI.style;shadow.append(style);
    document.documentElement.appendChild(host);
    s.host=host;s.shadow=shadow;
    const ui=s.ui=PCOLTableHUD.create(document,shadow);
    s.turnCue=PCOLTurnCue.create(document,window,shadow);
    patches.push(()=>s.turnCue.destroy());
    const nativeUI=s.app._uiLayer||s.g._uiLayer;
    for(const key of ['popBox','_onBoxClosed'])if(typeof nativeUI?.[key]==='function'){
      wrap(nativeUI,key,original=>function(...args){if(key==='popBox')s.celebration?.clear();const result=original.apply(this,args);requestRender(s);return result;});
    }
    const toolAction=action=>()=>{s.toolsOpen=false;action();render(s);};
    ui.hotseat.onclick=toolAction(()=>startHotseat(s));
    ui.ai.onclick=ui['opponent-settings'].onclick=toolAction(()=>showOpponent(s));
    ui.practice.onclick=toolAction(()=>choosePractice(s));
    ui.recording.onclick=()=>s.setRecording(!s.recording);
    ui.retry.onclick=()=>retryPractice(s);ui.choose.onclick=()=>chooseBall(s);
    ui.concede.onclick=toolAction(()=>s.pending?concedeFrame(s):showConcession(s));
    ui['foul-toggle'].onclick=()=>{if(s.pending){s.pending.folded=!s.pending.folded;render(s);s.g._gView.canvas.focus();}};
    if(ui['concession-toggle'])ui['concession-toggle'].onclick=()=>{if(s.concessionPrompt){s.concessionPrompt.folded=!s.concessionPrompt.folded;render(s);s.g._gView.canvas.focus();}};
    if(ui['concession-continue'])ui['concession-continue'].onclick=()=>{if(s.concessionPrompt){s.concessionPrompt.dismissed=true;render(s);s.g._gView.canvas.focus();}};
    if(ui['concession-concede'])ui['concession-concede'].onclick=()=>concedeFrame(s);
    ui['hud-more'].onclick=()=>{s.toolsOpen=!s.toolsOpen;render(s);};
    // PCOL binds game keys directly to its canvas. A pointer-operated tool
    // can keep that focus while still receiving its normal click or drag.
    shadow.addEventListener('mousedown',e=>{
      if(!s.modal&&s.app._currentController===s.g&&e.button===0&&e.target.closest('button'))e.preventDefault();
    },true);
    ui.bar.addEventListener('click',e=>{
      if(e.detail&&!s.modal&&s.app._currentController===s.g&&!nativeUI?.isBlocked)s.g._gView.canvas.focus({preventScroll:true});
    });
    const nativeMessage=nativeUI?._bMsgBox?.element;
    if(nativeMessage){
      const onClose=e=>{
        if(e.target.closest('.close-button')&&!s.modal&&!nativeUI.isBlocked)s.g._gView.canvas.focus({preventScroll:true});
      };
      nativeMessage.addEventListener('click',onClose);
      patches.push(()=>nativeMessage.removeEventListener('click',onClose));
    }
    shadow.addEventListener('keydown',e=>{e.stopPropagation();if(e.key==='Escape'&&s.toolsOpen&&!s.modal){
      s.toolsOpen=false;render(s);s.g._gView.canvas.focus();
    }});
    shadow.addEventListener('pointerdown',e=>e.stopPropagation());
    enablePanelDrag(s);render(s);
  }
  function requestRender(s) {
    if(s.renderFrame!=null)return;
    s.renderFrame=window.requestAnimationFrame(()=>{
      s.renderFrame=null;
      if(s.host?.isConnected)render(s);
    });
  }
  const setUI=(node,key,value)=>{if(node&&node[key]!==value)node[key]=value;};
  function render(s) {
    if(!s.host){mount(s);return;}
    if(s.renderFrame!=null){window.cancelAnimationFrame(s.renderFrame);s.renderFrame=null;}
    const ui=s.ui,g=s.g,model=g._model,ctx=model._gContext;
    ui.recording.setAttribute('aria-checked',String(s.recording));setUI(ui['record-state'],'textContent',s.recording?'ON':'OFF');
    const live=s.app._currentController===g&&model._gState!==1;
    const home=s.app._currentController===s.app._controllers.home&&s.app._controllers.home?.state===3;
    if(home)s.syncHomeNativeUI?.();
    const custom=s.practice==='custom',replay=live&&g._activeSubControl?.name==='replay';
    const nativeUI=s.app._uiLayer||g._uiLayer,nativeBox=!!nativeUI?._activeBoxStack?.length;
    if(g._paused||nativeBox||s.modal)s.celebration?.clear();
    const controlsVisible=live&&custom&&!replay&&!nativeBox&&model._gState===4&&!s.shot&&!s.practiceControlsHidden&&!s.modal;
    const human=live&&ctx.playerIndex===g._fpc.gPlayerIndex,pending=human?s.pending:null;
    const ended=live&&(s.frameEnd||s.conceded||!ctx.ballOn);
    const opp=s.opponent?.getStatus();
    setUI(s.host.style,'display',live||home?'block':'none');
    setUI(ui.bar,'hidden',!!(s.modal||nativeBox||ended||replay||live&&custom&&!controlsVisible));
    const mode=home?'home':s.practice?'practice':'match';
    const modeChanged=s.hudMode!==mode;
    ui.bar.setAttribute('data-mode',mode);
    if(modeChanged||pending&&s.foulPanelFor!==pending||s.modal){s.toolsOpen=false;s.hudMode=mode;}
    if(modeChanged)s.syncPanelPosition?.();
    if(s.foulPanelFor!==pending){
      ui['foul-options'].replaceChildren();s.foulPanelFor=pending;if(pending)buildFoulChoices(s,pending);
    }
    const info=live?concessionInfo(s):{available:false,deficit:0,remaining:0,excess:0};
    const promptActive=Boolean(human&&info.available&&s.concessionPrompt&&s.concessionPrompt.round===ctx.nRounds&&s.concessionPrompt.playerIndex===ctx.playerIndex&&!s.concessionPrompt.dismissed);
    const concessionCard=Boolean(!pending&&promptActive);
    const concessionOpen=Boolean(concessionCard&&!s.concessionPrompt.folded);
    ui.bar.setAttribute('data-foul',String(!!pending));
    ui.bar.setAttribute('data-concession',String(concessionCard));
    ui.bar.setAttribute('data-folded',String(Boolean(pending?pending.folded:concessionCard&&s.concessionPrompt.folded)));
    ui.bar.setAttribute('data-warn',String(!!s.missReplay?.warned));
    const foulOpen=!!pending&&!pending.folded;
    setUI(ui['hud-copy'],'hidden',!(foulOpen||concessionOpen));
    if(foulOpen){
      setUI(ui['hud-phase'],'textContent',`FOUL +${pending.result.penalty}${s.hotseat?' · P'+(ctx.playerIndex+1):''}`);
      setUI(ui.status,'textContent','Play on '+ballOnLabel(pending.result.nextBallOn));
    }else if(concessionOpen){
      setUI(ui['hud-phase'],'textContent','SNOOKERS REQUIRED');
      setUI(ui.status,'textContent','Play on or concede');
      setUI(ui['concession-deficit'],'textContent',String(info.deficit));
      setUI(ui['concession-remaining'],'textContent',String(info.remaining));
      setUI(ui['concession-excess'],'textContent','+'+info.excess);
    }
    const touchInfo=live?touchingState(s):null,touching=touchInfo?touchInfo.text:'';
    const free=live&&!ended&&model._gState===4&&ctx.ballOn&&ctx.ballOn!==65535
      ?(s.freeBallReview?'Referee decision':s.freeBallNominee!=null?COLOURS[g._simulator.getBallAtIndex(s.freeBallNominee).number]:s.freeBallAvailable?(s.freeBallDeclined?'Declined':'Select colour'):''):'';
    if(human&&model._gState===4&&!custom&&!ended&&!s.shot&&!s.pending&&!concessionOpen&&!replay&&!s.modal&&!nativeBox&&!nativeUI?.isBlocked&&!g._paused&&!s.toolsOpen){
      const warning=s.missReplay?.warned;
      const label=warning?'FINAL WARNING':s.hotseat?'PLAYER '+(ctx.playerIndex+1):s.practice?'PRACTICE':'YOUR TURN';
      const ball=ctx.inHand===2?0:s.freeBallNominee!=null?g._simulator.getBallAtIndex(s.freeBallNominee).number:
        s.nominatedColour||(ctx.ballOn===252?'colours':PCOLCore.ballOnNumbers(ctx.ballOn)[0]);
      s.turnCue.show(ctx.nRounds+':'+ctx.playerIndex,{label,ball,tone:warning?'warning':null,title:turnInstruction(s)});
    }else s.turnCue.quiet();
    if(ui['touch-orb']){
      setUI(ui['touch-orb'],'hidden',!touchInfo||touchInfo.ball==null);
      if(touchInfo?.ball!=null)ui['touch-orb'].setAttribute('data-ball',String(touchInfo.ball));
    }
    ui['touch-rule'].setAttribute('data-action-needed',String(Boolean(touchInfo?.needsNomination)));
    setUI(ui['touch-rule'],'hidden',!touching);setUI(ui['touch-detail'],'textContent',touching);
    setUI(ui['free-rule'],'hidden',!free);setUI(ui['free-detail'],'textContent',free);
    const showBanner=Boolean(live&&!ended&&!replay&&!s.shot&&!s.modal&&!nativeBox&&!g._paused&&(touching||free));
    setUI(ui['rule-banner'],'hidden',!showBanner);
    setUI(ui['foul-toggle'],'hidden',!pending);
    setUI(ui['foul-toggle'],'textContent',pending?.folded?'Foul Options':'Hide');
    ui['foul-toggle'].setAttribute('aria-expanded',String(foulOpen));
    setUI(ui['foul-options'],'hidden',!pending||!!pending.folded||s.modal);
    setUI(ui['concession-toggle'],'hidden',!concessionCard);
    setUI(ui['concession-toggle'],'textContent',s.concessionPrompt?.folded?'Snookers Req.':'Hide');
    ui['concession-toggle']?.setAttribute('aria-expanded',String(concessionOpen));
    setUI(ui['concession-panel'],'hidden',!concessionOpen||!!s.modal);
    const eligible=human&&model._gState===4&&(s.freeBallAvailable||s.freeBallReview||ctx.ballOn===252);
    setUI(ui.choose,'hidden',!eligible);
    setUI(ui.choose,'textContent',s.freeBallReview?'Ruling':'Nominate');
    setUI(ui.hotseat,'hidden',!home);setUI(ui.practice,'hidden',!home);setUI(ui.ai,'hidden',!home);
    setUI(ui.retry,'hidden',!(live&&s.practice));setUI(ui.retry,'disabled',!canRetryPractice(s));
    setUI(ui['hud-main'],'hidden',!home&&!s.practice&&!pending&&!concessionCard&&!eligible);
    setUI(ui['opponent-settings'],'hidden',!live||!opp?.enabled||!!s.hotseat||!!s.practice);
    setUI(ui['foul-toggle'],'title','Toggle foul options');
    const canConcede=human&&!s.modal&&info.available;
    setUI(ui.concede,'hidden',!canConcede);
    const canRecord=home||live&&!s.hotseat&&!s.practice;
    setUI(ui.recording,'hidden',!canRecord);
    const more=live&&(!ui['opponent-settings'].hidden||canConcede||canRecord);
    setUI(ui['hud-more'],'hidden',!more);
    setUI(ui['hud-tools'],'hidden',!home&&!(more&&s.toolsOpen));
    ui['hud-more'].setAttribute('aria-expanded',String(more&&s.toolsOpen));
    ui.bar.setAttribute('data-open',String(more&&s.toolsOpen));
    if(live&&!more&&ui['hud-main'].hidden)setUI(ui.bar,'hidden',true);
    if(s.editor){s.editor.setVisible(controlsVisible);if(controlsVisible)s.editor.update(editableBalls(s),s.placement?.selectedIndex??null,Boolean(s.placement));}
  }
  function thinkingAllowed(s) {
    return !s.modal&&!s.g._paused;
  }
  function shotThinkingTime(s,stop=false){
    const g=s.g,ctx=g._model._gContext;
    const running=!stop&&!s.shot&&!s.modal&&!g._paused&&!document.hidden&&!g._uiLayer?.isBlocked&&
      s.app._currentController===g&&g._model._gState===4;
    return s.resultStats.time(performance.now(),ctx.nRounds,ctx.playerIndex,running);
  }
  function closeModal(s) {
    s.shadow?.querySelector('.modal').replaceChildren();
    if (s.modal) s.g._paused = s.pausedBeforeModal;
    s.modal = false;s.modalKind=null;
    const trigger=s.modalTrigger;s.modalTrigger=null;
    if (s.app._currentController === s.app._controllers.home) s.app._controllers.home._homeMainMenu?.activate();
    render(s);
    if(s.app._currentController!==s.g&&trigger?.isConnected&&!trigger.hidden&&!trigger.closest?.('[hidden]'))trigger.focus({preventScroll:true});
    else s.g._gView?.canvas?.focus();
  }
  function dialog(s, spec) {
    shotThinkingTime(s,true);
    mount(s);
    s.turnCue.quiet();
    s.celebration?.clear();
    if (!s.modal) {s.pausedBeforeModal=s.g._paused;s.modalTrigger=['difficulty','practice'].includes(spec.kind)?s.shadow.activeElement:null;}
    s.modal=true;s.modalKind=spec.kind||'ruling';s.g._paused=true;
    const ui=PCOLDialogUI.open(document,{...spec,close:spec.dismissible?()=>closeModal(s):undefined});
    s.shadow.querySelector('.modal').replaceChildren(ui.veil);
    ui.heading.focus({preventScroll:true});
    return ui;
  }
  function concessionInfo(s) {
    const m = s.g._model, ctx = m._gContext;
    const info = PCOLCore.concessionStatus({ balls: balls(s.g), ballOn: ctx.ballOn, scores: scores(m), playerIndex: ctx.playerIndex, freeBall: (s.freeBallAvailable || s.freeBallReview) && !s.freeBallDeclined });
    const turn = s.concessionTurn;
    return { ...info, available: info.eligible && m._gState === 4 && !s.shot && !s.freeBallReview && !s.conceded && !s.frameEnd && turn?.round === ctx.nRounds && turn.playerIndex === ctx.playerIndex };
  }
  function concedeFrame(s,reason='player-choice') {
    const info = concessionInfo(s);
    if (!info.available) return false;
    const m = s.g._model, playerIndex = m._gContext.playerIndex;
    s.conceded = { playerIndex, winnerIndex: 1-playerIndex, round: m._gContext.nRounds, score: scores(m), remaining: info.remaining, excess: info.excess,reason };
    if(s.pending){commitMissChoice(s,s.pending,'continue');s.pending=null;}
    s.concessionTurn = null; s.concessionPrompt = null;
    closeModal(s);
    resetTurn(s);
    s.opponent?.reset();
    m._gContext.ballOn = 0;
    m._gContext.inHand = 0;
    syncResponse(s);
    return true;
  }
  function considerAIConcession(s,state,decision) {
    if(s.pending||s.freeBallReview)return false;
    const ctx=s.g._model._gContext,info=concessionInfo(s),mark=ctx.nRounds+':'+ctx.playerIndex;
    if(!info.eligible||s.aiConcessionMark===mark)return false;
    s.aiConcessionMark=mark;
    const assessment=PCOLTacticalPolicy.concession(state,decision,PCOLSearchGeometry);
    if(assessment.action!=='concede')return false;
    s.concessionTurn={round:ctx.nRounds,playerIndex:ctx.playerIndex};
    concedeFrame(s,assessment.reason);
    return true;
  }
  function awardEarlyFrame(s,actor,continueBreak=false,judgement) {
    const m=s.g._model,ctx=m._gContext;
    const result=PCOLCore.earlyFrameOutcome({balls:balls(s.g),ballOn:ctx.ballOn,scores:scores(m),playerIndex:ctx.playerIndex,actor,continueBreak,
      freeBall:s.freeBallAvailable&&!s.freeBallDeclined,freeBallReview:s.freeBallReview});
    if(!result)return false;
    s.frameEnd={...result,round:ctx.nRounds,scores:scores(m)};
    s.pending=null;s.concessionTurn=null;s.concessionPrompt=null;resetTurn(s);s.opponent?.reset();
    if(s.modal)closeModal(s);
    ctx.ballOn=0;ctx.inHand=0;syncResponse(s,judgement);return true;
  }
  // Rule 3.14(d): only an actual replacement carries the sequence into the next stroke.
  function commitMissChoice(s,p,action){
    s.missReplay=action==='restore'&&p.miss&&p.fullBall?{offender:p.offender,failures:p.missFailures,warned:false}:null;
    return !!s.missReplay&&s.missReplay.failures>=2;
  }
  function showMissWarning(s){
    const chain=s.missReplay;
    dialog(s,{kind:'miss-warning',tone:'warning',kicker:'MISS · FINAL WARNING',title:'Next Miss Loses Frame',
      message:`Player ${chain.offender+1} missed twice from this spot. One more miss loses the frame.`,
      choices:[['Understood',()=>{chain.warned=true;closeModal(s);},true]]});
  }
  function confirmFreeBall(s,available) {
    s.freeBallReview=false;s.freeBallAvailable=available;
    if(s.pending?.withFreeBall){
      const p=s.pending;
      if(available)Object.assign(p,p.withFreeBall);
      delete p.withFreeBall;s.foulPanelFor=null;
    }
    closeModal(s);
    if(s.pending){offerConcession(s,s.pending.offender);return false;}
    if(awardEarlyFrame(s,s.lastBefore?.context.playerIndex,false))return true;
    offerConcession(s,s.lastBefore?.context.playerIndex);
    return false;
  }
  function showConcession(s) {
    const info = concessionInfo(s), ctx = s.g._model._gContext;
    if (!info.available || s.modal || ctx.playerIndex !== s.g._fpc.gPlayerIndex) return;
    s.concessionPrompt = { round: ctx.nRounds, playerIndex: ctx.playerIndex, folded: false, dismissed: false };
    render(s);
  }
  function offerConcession(s, previousPlayer) {
    const ctx = s.g._model._gContext;
    if (!ctx.ballOn || ctx.ballOn === 65535 || ctx.playerIndex === previousPlayer) return;
    s.concessionTurn = { round: ctx.nRounds, playerIndex: ctx.playerIndex };
    if (concessionInfo(s).available && ctx.playerIndex === s.g._fpc.gPlayerIndex) {
      s.concessionPrompt = { round: ctx.nRounds, playerIndex: ctx.playerIndex, folded: false, dismissed: false };
    }
    render(s);
  }
  function chooseBall(s, needsDeclaration = false) {
    const m = s.g._model;
    if (m._gState !== 4 || m._gContext.playerIndex !== s.g._fpc.gPlayerIndex) return;
    if (s.freeBallReview) {
      dialog(s,{kind:'free-verdict',kicker:'REFEREE · D AREA',title:'FREE BALL',message:'Is the ball on snookered from every legal spot in the D?',choices:[
        ['No Free Ball', () => confirmFreeBall(s,false), true],
        ['Award Free Ball', () => { if(!confirmFreeBall(s,true)&&!s.modal)chooseBall(s); }]
      ]});
    } else if (s.freeBallAvailable) {
      const on = PCOLCore.ballOnNumbers(m._gContext.ballOn);
      const candidates = balls(s.g).filter(b => b.active && b.n > 0 && !on.includes(b.n));
      dialog(s,{kind:'free-ball',kicker:'NOMINATE',title:'FREE BALL',layout:'balls',message:`Select any ball to play as ${ballOnLabel(m._gContext.ballOn)}.`,dismissible:true,choices:[
        ...candidates.map(b => [COLOURS[b.n], () => { s.freeBallNominee = b.i; s.freeBallDeclined = false; closeModal(s); },false,{ball:b.n,selected:s.freeBallNominee===b.i}]),
        ['Play ball on instead', () => { s.freeBallNominee = null; s.freeBallDeclined = true; closeModal(s); },false,{role:'alternative'}]
      ]});
    } else if (m._gContext.ballOn === 252) {
      const choices = balls(s.g).filter(b => b.active && b.n > 1).map(b => [COLOURS[b.n], () => { s.nominatedColour = b.n; s.nominationSource = 'manual'; closeModal(s); },false,{ball:b.n,selected:s.nominatedColour===b.n}]);
      if(!needsDeclaration)choices.push(['Auto-detect from aim', () => { s.nominatedColour = null; s.nominationSource = null; closeModal(s); },false,{role:'alternative'}]);
      const touching=needsDeclaration==='touching';
      dialog(s,{kind:touching?'touching':'nomination',kicker:touching?'DECLARATION REQUIRED':'BALL ON',title:touching?'TOUCHING BALL':'Nominate Colour',layout:'balls',dismissible:true,
        message:touching?'Cue ball is touching a colour. Nominate your target first.':needsDeclaration?'Aim is ambiguous. Select your intended colour.':'Choose the colour to strike first.',choices});
    }
  }
  function takeSnapshot(s) {
    const g = s.g, m = g._model, w = g._simulator._world;
    return { serial: clone(w.serialize({ balls: [] })), context: { ...m._gContext }, balls: balls(g), scores: scores(m), players: m._players.map(p => ({pts:p.pts,penalty:p.penalty,brk:p.brk,maxbrk:p.maxbrk,shootingCount:p.shootingCount,scoreCount:p.scoreCount})), refResult: {...m._refResult}, nominatedColour: s.nominatedColour, nominationSource: s.nominationSource, freeBallNominee: s.freeBallNominee, freeBallAvailable:s.freeBallAvailable,freeBallDeclined:s.freeBallDeclined,touching:currentTouching(s) };
  }
  function choosePractice(s) {
    if (s.modal) return;
    dialog(s,{kind:'practice',title:'PRACTICE',layout:'rows',dismissible:true,cancelLabel:'CANCEL',choices:[
      ['Standard Frame',()=>{closeModal(s);startPractice(s,'standard');},false,{detail:'Full rack · official snooker scoring'}],
      ['Free Table',()=>{closeModal(s);startPractice(s,'custom');},false,{detail:'Custom ball placement · instant retry'}]
    ]});
  }
  function startPractice(s, mode) {
    const home = s.app._controllers.home;
    if (!['custom','standard'].includes(mode) || s.app._currentController !== home || home.state !== 3 || s.app._uiLayer?.isBlocked) return false;
    home._model.setSelectedAIIndex(-1);
    s.requestedPractice = mode;
    s.app.changeController('game');
    return true;
  }
  function practiceReady(s) {
    return Boolean(s.practice && s.app._currentController === s.g && s.g._model._gState === 4 && !s.shot && !s.g._uiLayer.isBlocked && s.g._activeSubControl?.name !== 'replay');
  }
  function canRetryPractice(s) { return practiceReady(s) && !s.placement && Boolean(s.practiceBefore); }
  function showPracticeResult(s) {
    const g=s.g,m=g._model,choices=[];
    if(canRetryPractice(s))choices.push(['Retry Last Shot',()=>retryPractice(s)]);
    choices.push(['New Rack',()=>{closeModal(s);m.reqReset(g._simulator);}]);
    choices.push(['Quit',()=>{closeModal(s);g._onQuitConfirm();}]);
    dialog(s,{kind:'practice-result',title:'Practice Complete',layout:'practice-actions',
      stats:[['SCORE',m._players[0].pts],['HIGH BREAK',m._players[0].maxbrk]],choices});
  }
  function practiceBounds(s) {
    // The stock model projects the ball centre onto the actual cloth polygon,
    // including the cut corners. Do not enlarge pocket openings with guessed circles.
    return {contains:(x,z)=>s.g._model.pointProjectionOnTable(x,s.g._simulator.spotY,z)};
  }
  function editableBalls(s) {
    return balls(s.g).map(b=>({...b,spot:{...s.g._simulator.getBallAtIndex(b.i).spot}}));
  }
  function placePracticeLayout(s, layout) {
    const sim = s.g._simulator;
    for (const b of layout) sim.resetBallPosition(sim.getBallAtIndex(b.i), b.active ? {x:b.x,y:sim.spotY,z:b.z} : null);
    sim.reset(false, true);
    sim._world.accumulator = 0;
  }
  function ensurePracticePanel(s) {
    if(s.editor)return;
    const changeLayout=layout=>{
      if(!practiceReady(s))return;
      if(!s.placement)openPracticeEditor(s);
      placePracticeLayout(s,layout);s.placement.changed=true;syncResponse(s);refreshPlacement(s);
    };
    s.editor=PCOLPractice.createEditor({document,window,container:s.shadow.querySelector('.practice-controls'),balls:editableBalls(s),
      onSelect:n=>{if(!s.placement&&!openPracticeEditor(s))return;selectPlacementBall(s,n);},
      onClear:()=>changeLayout(editableBalls(s).map(b=>({...b,active:b.n===0}))),
      onStandard:()=>changeLayout(editableBalls(s).map(b=>({...b,...b.spot,active:true}))),
      onCancel:()=>finishPracticeEditor(s,false)
    });
    const shortcut=e=>{
      if((e.key==='w'||e.key==='W'||e.key==='ArrowUp')&&practiceReady(s)&&!s.modal){
        e.preventDefault();e.stopImmediatePropagation();s.g._fpc.gotoState1();s.g._gView.canvas.focus();
      }else if(e.key==='Escape'&&s.placement){e.preventDefault();e.stopImmediatePropagation();finishPracticeEditor(s,false);}
    };
    const canvas=s.g._gView.canvas;
    canvas.addEventListener('keydown',shortcut,true);s.shadow.addEventListener('keydown',shortcut,true);
    s.removePracticeKeys=()=>{canvas.removeEventListener('keydown',shortcut,true);s.shadow.removeEventListener('keydown',shortcut,true);};
  }
  function destroyPracticePanel(s) {
    if(!s.editor)return;
    s.removePracticeKeys();s.editor.destroy();s.editor=null;
  }
  function openPracticeEditor(s) {
    if (s.practice !== 'custom' || !practiceReady(s) || s.modal || s.placement) return false;
    ensurePracticePanel(s);
    s.celebration.clear();s.practiceControlsHidden=false;
    s.placement={before:takeSnapshot(s),bounds:practiceBounds(s),selectedIndex:0,changed:false};
    const hand=s.g._subControl.inHand;
    hand._closeTip();hand._tipPopped=true;hand._firstLookToSet=true;
    s.g._activateSubControl('inHand');
    selectPlacementBall(s,1);
    render(s);
    return true;
  }
  function selectPlacementBall(s,number,index=null) {
    const bs=balls(s.g);
    const b=number===1?(index==null?bs.find(b=>b.n===1&&!b.active)||bs.find(b=>b.n===1):bs.find(b=>b.i===index)):bs.find(b=>b.n===number);
    s.placement.selectedIndex=b.i;
    refreshPlacement(s);
    s.g._gView.canvas.focus();
  }
  function refreshPlacement(s) {
    const b=s.g._simulator.getBallAtIndex(s.placement.selectedIndex),hand=s.g._subControl.inHand,view=s.g._gView;
    if(b.active)view.showRespotIcons(b.position);else view._respotIcon0.alpha=0;
    hand._needsUpdate=true;hand._isValidSpot=false;
    s.editor.update(editableBalls(s),b.index,true);
    view.requireRender();
  }
  function placeSelectedBall(s,position) {
    if(!practiceReady(s))return false;
    const bs=balls(s.g),b=bs.find(b=>b.i===s.placement.selectedIndex),candidate={...b,x:position.x,z:position.z};
    if(PCOLPractice.placementError(bs,candidate,s.placement.bounds))return false;
    const sim=s.g._simulator;
    sim.respotIndexXYZ(b.i,position.x,sim.spotY,position.z);
    sim.reset(false,true);
    s.placement.changed=true;
    syncResponse(s);
    // Continue taking reds from the tray until all fifteen are on the table.
    if(b.n===1&&!b.active&&sim.getBalls().some(b=>b.number===1&&!b.active))selectPlacementBall(s,1);else refreshPlacement(s);
    return true;
  }
  function finishPracticeEditor(s,keep) {
    const edit=s.placement;
    if(!edit)return false;
    s.placement=null;s.practiceControlsHidden=keep;
    if(!keep){restoreSnapshot(s,edit.before);return true;}
    if(edit.changed){
      s.practiceLayout=editableBalls(s);s.practiceBefore=null;s.lastResult=null;s.lastBefore=null;
      resetTurn(s);
      for(const p of s.g._model._players)p.clearScores();
      Object.assign(s.g._model._gContext,{playerIndex:0,nRounds:0,ballOn:65535,inHand:1});
      Object.assign(s.g._model._refResult,{score:0,foulCode:0});
      s.g._movieClip.erase();
    }
    s.g._gView.canvas.focus();
    syncResponse(s);
    return true;
  }
  function retryPractice(s) {
    if (!canRetryPractice(s)) return false;
    const before = s.practiceBefore;
    closeModal(s);
    s.celebration.clear(); s.practiceBefore = null; s.lastResult = null;
    s.g._movieClip.erase();
    restoreSnapshot(s,before);
    return true;
  }
  function restoreSnapshot(s,before) {
    const g=s.g,m=g._model,sim=g._simulator;
    resetTurn(s);
    sim._world.restore(before.serial);
    sim._world.accumulator = 0;
    sim._nPhxAwakened = sim._world.nAwakened;
    for (const b of sim.getBalls()) b.syncStates(0);
    sim.clearResult();
    Object.assign(m._gContext,before.context);
    Object.assign(m._refResult,before.refResult);
    before.players.forEach((p,i)=>{
      const target=m._players[i];
      target.pts=p.pts;target.penalty=p.penalty;target.brk=p.brk;target._maxBrk=p.maxbrk;target.shootingCount=p.shootingCount;target.scoreCount=p.scoreCount;
    });
    s.nominatedColour=before.nominatedColour;s.nominationSource=before.nominationSource;s.freeBallNominee=before.freeBallNominee;
    s.freeBallAvailable=Boolean(before.freeBallAvailable);s.freeBallDeclined=Boolean(before.freeBallDeclined);
    g._fpc.gotoState0(true);g._fpc.markForceUpdate();
    g._gView.syncBalls(sim.getBalls(),sim.evolution);
    syncResponse(s);
  }
  function completeStroke(s,shot,result) {
    const actor=shot.before.context.playerIndex,potted=[...s.g._simulator.result.pottedIndices],stats=s.resultStats;
    stats.stroke(actor,{thinkMs:shot.thinkMs,intent:null,potted,foulCode:result.foulCode});
    if(shot.localAI)s.recordAIOutcome?.(result);
    if(s.lastTrace!==shot.trace)s.lastTrace?.release?.();
    s.lastTrace=shot.trace;s.lastContacts=shot.contacts;s.lastBefore=shot.before;s.lastResult=result;
    if(s.practice)s.practiceBefore=shot.before;
    if(s.practice==='custom')s.practiceControlsHidden=false;
    if(!s.practice){
      const observation={...shot.observation,potted,foulCode:result.foulCode,points:result.score,thinkMs:shot.thinkMs};
      const after={balls:balls(s.g),rules:{...s.g._model._gContext,nominatedColour:s.nominatedColour,
        freeBallNominee:s.freeBallNominee,freeBallAvailable:s.freeBallAvailable,freeBallReview:s.freeBallReview},
        scores:scores(s.g._model),settings:{...s.aiSettings}};
      // The decision Worker classifies shot intent for the scorecard and learns from human shots.
      s.getLocalAI().analyzeStroke({observation,table:s.analysisTable(observation.before),after,actor,result}).then(analysis=>{
        stats.analyzeStroke(actor,{intent:analysis.intent,potted,foulCode:result.foulCode});
        if(s.resultStats===stats&&s.resultBox)PCOLFrameResult.render(s.resultBox,s.g._model._players,stats.snapshot());
      },()=>{});
    }
    s.shot=null;resetTurn(s);
  }
  function finishFreePractice(s) {
    const m=s.g._model,sim=s.g._simulator,shot=s.shot;
    shot.physical=false;
    const pottedCount=sim.result.pottedIndices.filter(i=>sim.getBallAtIndex(i).number>0).length;
    if(!sim.getBallAtIndex(0).active)m._locRef._liveRespotCueBall(sim);
    sim.reset(false,false);
    m._gContext.nRounds++;m._gContext.ballOn=65535;m._gContext.inHand=1;
    Object.assign(m._refResult,{score:0,foulCode:0});
    completeStroke(s,shot,{score:0,foulCode:0,pottedCount});
    syncResponse(s,m._refResult);
    return m;
  }
  function sample(s) {
    const shot = s.shot;
    if (!shot?.physical || s.predicting) return null;
    const sim=s.g._simulator,bs=sim.getBalls(),q=bs[0],p=q.position;
    const row=shot.trace.sample(bs);
    if (!row) { shot.overflow = true; return null; }
    for (const [index,watch] of shot.touchWatches) {
      if (!watch.initial) continue;
      const b=sim.getBallAtIndex(index);
      if (!b?.active || Math.hypot(p.x-b.position.x,p.y-b.position.y,p.z-b.position.z)>q.radius+b.radius+PCOLCore.TOUCH_EPS*2) watch.initial=false;
    }
    return row;
  }
  function recordSolvedContact(s, contact, ix, iy, iz, jx, jy, jz, closeSpeed) {
    const shot=s.shot;
    if (!shot?.physical || s.predicting || !(closeSpeed < -1e-6)) return;
    const q=contact.bi.number===0?contact.bi:contact.isSS && contact.bj.number===0?contact.bj:null;
    if (!contact.isSS) {
      const normal=contact.normal || contact.bj.normal;
      if (!q || contact.bj.end || contact.bj.tunnel || !normal || Math.abs(normal.y)>=.7) return;
      const gained=(q.v.x-ix)*normal.x+(q.v.y-iy)*normal.y+(q.v.z-iz)*normal.z;
      if (!(gained>1e-7)) return;
      const row=sample(s); if (!row) return;
      shot.contacts.push({t:row.t,kind:'cushion',evolution:s.g._simulator._world.evolution,x:row.x,y:row.y,z:row.z});
      for (const item of shot.touchWatches.values()) item.initial=false;
      return;
    }
    if (!q) {
      // A later ball can move the originally touching object without making
      // the initial play-away a push stroke. Track the source of the motion.
      const i=contact.bi,j=contact.bj;
      if(Math.hypot(i.v.x-ix,i.v.y-iy,i.v.z-iz)>1e-7){const watch=shot.touchWatches.get(i.index);if(watch)watch.initial=false;}
      if(Math.hypot(j.v.x-jx,j.v.y-jy,j.v.z-jz)>1e-7){const watch=shot.touchWatches.get(j.index);if(watch)watch.initial=false;}
      return;
    }
    const cueIsI=q===contact.bi,obj=cueIsI?contact.bj:contact.bi;
    const dx=obj.position.x-q.position.x,dy=obj.position.y-q.position.y,dz=obj.position.z-q.position.z;
    const length=Math.hypot(dx,dy,dz);
    const gained=length?((obj.v.x-(cueIsI?jx:ix))*dx+(obj.v.y-(cueIsI?jy:iy))*dy+(obj.v.z-(cueIsI?jz:iz))*dz)/length:0;
    if (!(gained>1e-7)) return;
    const row=sample(s); if (!row) return;
    const watch=shot.touchWatches.get(obj.index);
    const initialPush=watch?.initial;
    if (initialPush && !shot.pushedTouching.includes(obj.index)) shot.pushedTouching.push(obj.index);
    const before=shot.before;
    const target=before.context.ballOn===252 && before.nominatedColour?2**before.nominatedColour:before.context.ballOn;
    const allowed=before.touching.deemedHit || obj.index===before.freeBallNominee || PCOLCore.ballOnNumbers(target).includes(obj.number);
    const firstLegal=!shot.contacts.some(c=>c.ballIndex!=null && c.legal===false);
    shot.contacts.push({t:row.t,ballIndex:obj.index,evolution:s.g._simulator._world.evolution,x:row.x,y:row.y,z:row.z,legal:allowed && firstLegal});
    // Any subsequent rebound/cannon is no longer the initial striking action.
    if (!initialPush) for (const item of shot.touchWatches.values()) item.initial=false;
  }
  function aiColour(s, controller) {
    const m = s.g._model;
    if (m._gContext.ballOn !== 252) return;
    if(s.opponent?.getStatus().enabled && s.nominatedColour)return;
    const chosen = s.aiTarget;
    if (chosen != null && s.g._simulator.getBallAtIndex(chosen)?.number > 1) {
      s.nominatedColour = s.g._simulator.getBallAtIndex(chosen).number; return;
    }
    const dir = controller.getKissDir(), cue = s.g._simulator.getCueBallPosition();
    const choices = balls(s.g).filter(b => b.active && b.n > 1);
    choices.sort((a, b) => {
      const cost = p => { const dx = p.x - cue.x, dz = p.z - cue.z, l = Math.hypot(dx, dz); return 1 - (dx * dir.x + dz * dir.z) / (l || 1); };
      return cost(a) - cost(b);
    });
    s.nominatedColour = choices[0]?.n || 7;
  }
  function hookAI(s, ai) {
    if (!ai || s.aiHooks.has(ai)) return ai;
    s.aiHooks.add(ai);
    if (ai.checkRestart) wrap(ai,'checkRestart',original=>function(...args){
      const changed=original.apply(this,args);
      if(changed)s.opponent?.reset();
      return changed;
    },s.scenePatches);
    wrap(ai, 'step', original => function (...args) {
      if(s.opponent?.getStatus().enabled && s.ensureAITurn?.())return null;
      const result = s.getOpponent().step(this,original,args);
      if(result&&s.opponent.getStatus().enabled){
        const ctl=s.g._playerCtls.find(c=>c._ai===this);
        if(ctl&&!s.deliveryHooks.has(ctl)){
          s.deliveryHooks.add(ctl);
          // The native AI hardcodes setTipPercent(0,fbSpin). Render the prepared
          // side spin and launch the exact compiled vector used by the trial.
          wrap(ctl._stickCtl,'setTipPercent',original=>function(side,vertical){
            return original.call(this,s.opponent.getDelivery()?.shot.side??side,vertical);
          },s.scenePatches);
          wrap(ctl,'getStrokeVars',original=>function(...args){
            return s.opponent.getDelivery()?.stroke.slice()||original.apply(this,args);
          },s.scenePatches);
        }
      }
      if (result) s.aiTarget = Number.isInteger(result.ballBIndex) ? result.ballBIndex : null;
      return result;
    },s.scenePatches);
    return ai;
  }
  function restartAI(s) {
    const g=s.g;
    if(g._model._gState!==4)return;
    for(const ctl of g._playerCtls)if(ctl._ai && ctl.gPlayerIndex===g._model._gContext.playerIndex){
      ctl._shootingDelay=-1;ctl._aiThinkingRandomDelay=0;
      ctl.gotoState0(true);ctl._ai._simEvolution=-1;ctl._ai.checkRestart(g._simulator,g._model);
    }
  }
  function enableLocalAI(s,enabled) {
    s.getOpponent().setEnabled(enabled);
    syncAimGuide(s);
    s.turnManager?.cancel();s.preparedShot=null;s.aiPreparedMark=null;
    if(!enabled && s.pending && s.g._model._gContext.playerIndex!==s.g._fpc.gPlayerIndex)resolveFoul(s,'continue');
    if(!s.shot)restartAI(s);render(s);
    return enabled;
  }
  function localAIError(s,error) {
    if(/position changed|decision is stale/i.test(error.message)){
      s.turnManager?.cancel();s.opponent?.reset();restartAI(s);return;
    }
    if(s.modal || s.app._currentController!==s.g)return;
    const ui=dialog(s,{kind:'opponent-error',tone:'warning',kicker:'LOCAL AI',title:'Shot Selection Interrupted',choices:[
      ['Retry',()=>{closeModal(s);s.turnManager?.cancel();s.opponent.reset();restartAI(s);s.ensureAITurn?.();},true],
      ['Return to Table',()=>closeModal(s)]
    ]});
    const detail=PCOLDialogUI.details(document,'Details');detail.append(PCOLDialogUI.make(document,'p',null,error.message));ui.body.append(detail);
  }
  function showOpponent(s) {
    const fromHome=s.app._currentController===s.app._controllers.home;
    const profile=s.getLocalAI().getStatus().profile;
    const ui=dialog(s,{kind:'difficulty',title:'OPPONENT',dismissible:true,
      message:profile?'Local AI adapts to your recent shot profile.':'Adapts to your scoring & safety tempo.',choices:[
        [fromHome?'Start Match':'Resume',()=>{closeModal(s);if(fromHome)startEnhancedGame(s);},true]
      ]});
    const group=PCOLDialogUI.make(document,'div','difficulty-options');group.setAttribute('role','group');group.setAttribute('aria-label','Opponent level');
    const rows=[];
    function refresh(){for(const [button,value] of rows)button.setAttribute('aria-pressed',String(s.aiSettings.difficulty===value));syncAimGuide(s);render(s);}
    for(const [value,label,detail] of [['easy','Easy','Below your level'],['matched','Matched','Matches your level'],['challenge','Challenge','Above your level']]){
      const button=PCOLDialogUI.make(document,'button','difficulty-option');button.type='button';
      button.append(PCOLDialogUI.make(document,'strong',null,label),PCOLDialogUI.make(document,'small',null,detail));
      button.onclick=()=>{if(s.aiSettings.difficulty===value)return;s.aiSettings.difficulty=value;s.turnManager?.cancel();s.opponent?.reset();s.preparedShot=null;s.aiPreparedMark=null;if(!s.shot)restartAI(s);refresh();};
      rows.push([button,value]);group.append(button);
    }
    ui.body.append(group);refresh();
  }
  function resetTurn(s) { s.turnManager?.cancel();s.aiPreparedMark=null;s.preparedShot=null;s.nominatedColour = null; s.nominationSource = null; s.freeBallNominee = null; s.freeBallAvailable = false; s.freeBallReview = false; s.freeBallDeclined = false; s.aiTarget = null; }
  function updateFreeBall(s, result) {
    if (!(result.score < 0) || !s.g._model._gContext.ballOn) return;
    const m = s.g._model, sim = s.g._simulator;
    const options = m._gContext.inHand > 0 ? { inHand: true } : {};
    const bs = balls(s.g);
    let test = PCOLCore.isSnookered(bs, m._gContext.ballOn, undefined, options);
    if (options.inHand) {
      const d = m._locRef._dArea, radius = sim.ballRadius;
      // A single legal clear position disproves a snooker in hand. Failure to
      // find one is NOT proof; that case remains an explicit referee decision.
      search: for (let ring = 0; ring <= 8; ring++) for (let j = 0; j <= 32; j++) {
        const angle = -Math.PI / 2 + j * Math.PI / 32, distance = d._radius * ring / 8;
        const cue = { x: d._center.x + distance * (d._arcDir.x * Math.cos(angle) + d._diameterDir.x * Math.sin(angle)), y: d._center.y + radius, z: d._center.z + distance * (d._arcDir.z * Math.cos(angle) + d._diameterDir.z * Math.sin(angle)), r: radius };
        if (bs.some(b => b.active && b.n > 0 && Math.hypot(b.x-cue.x,b.z-cue.z) <= 2 * radius + 1e-6)) continue;
        const candidate = PCOLCore.isSnookered(bs, m._gContext.ballOn, cue);
        if (candidate.snookered === false) { test = { ...candidate, inHandWitness: cue }; break search; }
      }
    }
    s.freeBallAvailable = test.snookered === true;
    s.freeBallReview = test.snookered == null;
    s.freeBallAssessment = test;
  }
  function syncResponse(s, result) {
    const m = s.g._model, sim = s.g._simulator;
    m._response(sim, result);
  }
  function startBlackDecider(s) {
    const g=s.g,m=g._model,sim=g._simulator;
    const black=sim.getBalls().find(b=>b.number===7);
    // Move White first so it cannot occupy the Black spot during re-spotting.
    m._locRef._liveRespotCueBall(sim);
    sim.respotIndexDefault(black.index);
    for(const player of m._players)player.brk=0;
    Object.assign(m._gContext,{ballOn:128,inHand:2});
    s.concessionTurn=null;s.concessionPrompt=null;
    const drawWinnerIndex=Math.random()<.5?0:1;
    s.blackDecider={drawWinnerIndex,firstPlayerIndex:null};
    showBlackDecider(s,drawWinnerIndex,firstPlayerIndex=>{
      s.blackDecider.firstPlayerIndex=firstPlayerIndex;
      m._gContext.playerIndex=firstPlayerIndex;
      s.opponent?.reset();
      for(const ctl of g._playerCtls)if(ctl._ai)ctl._ai._simEvolution=-1;
      closeModal(s);
      syncResponse(s);
    });
  }
  function showBlackDecider(s,drawWinnerIndex,start){
    const g=s.g,m=g._model;
    const label=index=>s.hotseat?`Player ${index+1}`:index===g._fpc.gPlayerIndex?'You':'Opponent';
    const humanChooses=s.hotseat || drawWinnerIndex===g._fpc.gPlayerIndex;
    const choices=humanChooses?[
      [s.hotseat?`${label(drawWinnerIndex)} Plays First`:'Play First',()=>start(drawWinnerIndex),true],
      [s.hotseat?`${label(1-drawWinnerIndex)} Plays First`:'Pass First',()=>start(1-drawWinnerIndex)]
    ]:[['Start Decider',()=>start(drawWinnerIndex),true]];
    dialog(s,{kind:'tie-break',kicker:'RE-SPOTTED BLACK',title:'Re-spotted Black',
      message:`${scores(m).join(' – ')} tied. ${label(drawWinnerIndex)} won the toss${humanChooses?' to choose break.':' and plays first.'}`,choices});
  }
  function resolveFoul(s, action) {
    const pending = s.pending;
    if (!pending || (action==='restore'&&!pending.miss)) return false;
    const g=s.g,m=g._model,sim=g._simulator,ctx=m._gContext;
    if(action==='continue'&&ctx.playerIndex===g._fpc.gPlayerIndex){
      ctx.ballOn=pending.result.nextBallOn;
      if(!s.freeBallReview&&awardEarlyFrame(s,pending.offender,false)){commitMissChoice(s,pending,'continue');return true;}
      pending.folded=true;render(s);
      if(!s.modal)g._gView.canvas.focus();
      return true;
    }
    if(!['again','restore','continue'].includes(action))throw new Error('Unknown foul decision');
    const warn=commitMissChoice(s,pending,action);
    s.pending=null;
    if(s.modal)closeModal(s);
    s.concessionTurn=null;s.concessionPrompt=null;
    if(action!=='continue')resetTurn(s);
    if(action==='restore'){
      sim._world.restore(pending.before.serial);
      sim._world.accumulator=0;sim._nPhxAwakened=sim._world.nAwakened;
      for(const b of sim.getBalls())b.syncStates(0);
      g._gView.syncBalls(sim.getBalls(),sim.evolution);sim.clearResult();
      ctx.playerIndex=pending.offender;ctx.ballOn=pending.before.context.ballOn;
      // The actual position from which the previous stroke was played is fixed.
      ctx.inHand=0;
    }else{
      ctx.ballOn=pending.result.nextBallOn;
      if(action==='again'){
        ctx.playerIndex=pending.offender;ctx.inHand=pending.result.requiresInHand?2:0;
        // A D placement made solely for inspection belongs to the incoming player.
        if(pending.handSpot){const {x,y,z}=pending.handSpot;sim.respotIndexXYZ(0,x,y,z);g._gView.syncBalls(sim.getBalls(),sim.evolution);}
      }
    }
    for(const c of g._playerCtls)if(c._ai)c._ai._simEvolution=-1;
    const pts=scores(m),leader=pts[0]===pts[1]?null:pts[0]>pts[1]?0:1;
    if(!s.missReplay&&(action==='continue'||ctx.playerIndex!==leader)&&awardEarlyFrame(s,pending.offender,false))return true;
    if(warn){
      const paused=g._paused;g._paused=true;syncResponse(s);g._paused=paused;
      showMissWarning(s);
    }else{syncResponse(s);offerConcession(s,pending.offender);}
    return true;
  }
  function buildFoulChoices(s,p) {
    const panel=s.ui['foul-options'],group=document.createElement('div');group.className='choices';
    group.setAttribute('aria-label','Foul options');
    const cause=document.createElement('p');cause.className='foul-cause';
    for(const reason of description(p.result.foulCode).split(' · ')){
      const part=document.createElement('span');part.textContent=reason;cause.append(part);
    }
    function choice(key,label,detail,action){
      const b=document.createElement('button'),title=document.createElement('strong'),hint=document.createElement('small');
      b.type='button';b.setAttribute('data-action',key);title.textContent=label;hint.textContent=detail;b.append(title,hint);
      b.onclick=()=>{if(s.pending===p&&!s.modal)action();};group.append(b);
    }
    choice('continue','Play On','Confirm on stroke',()=>resolveFoul(s,'continue'));
    choice('again','Play Again',s.hotseat?'Player '+(p.offender+1):'Opponent',()=>resolveFoul(s,'again'));
    if(p.miss)choice('restore','Replace','Reset position',()=>resolveFoul(s,'restore'));
    if(p.reviewMiss){
      choice('review','Call Miss','Replace balls',()=>{p.miss=true;resolveFoul(s,'restore');});
    }
    panel.append(cause,group);
    const warning=p.fullBall&&p.miss&&p.missFailures>=2?'Final warning: next miss loses frame.':'';
    const review=p.reviewMiss?(p.reviewReason==='in-hand'?'Check if a clear shot exists from the D.':'Confirm whether full effort was made.'):'';
    if(warning||review){const note=document.createElement('div');note.className='foul-notice';note.textContent=warning||review;panel.append(note);}
  }
  function offerFoul(s) {
    const p=s.pending,g=s.g;
    if(g._model._gContext.playerIndex!==g._fpc.gPlayerIndex){
      if(s.opponent?.getStatus().enabled){s.ensureAITurn();return;}
      resolveFoul(s,'continue');return;
    }
    if(p.result.requiresInHand){const {x,y,z}=g._simulator.getBallAtIndex(0).position;p.handSpot={x,y,z};}
    if(!s.freeBallReview)offerConcession(s,p.offender);
    else render(s);
  }
  function finishStroke(s, jumpDecision) {
    const g = s.g, m = g._model, sim = g._simulator, shot = s.shot;
    if (!shot) throw new Error('No pre-stroke snapshot');
    if(!shot.rulingEvidence){
      sample(s);shot.physical=false;
      const firstContact=shot.contacts.find(c=>c.ballIndex!=null);
      const firstHits=firstContact?[...new Set(shot.contacts.filter(c=>c.ballIndex!=null&&c.evolution===firstContact.evolution&&Math.hypot(c.x-firstContact.x,c.y-firstContact.y,c.z-firstContact.z)<1e-5).map(c=>c.ballIndex))]:[];
      shot.rulingEvidence={firstHits,jump:PCOLCore.evaluateJump(shot.trace,shot.before.balls,shot.contacts,sim.ballRadius),
        balls:balls(g),potted:[...sim.result.pottedIndices],outOfBounds:[...sim.result.outOfBoundsIndices]};
    }
    const evidence=shot.rulingEvidence;
    let firstHits=evidence.firstHits,jump={...evidence.jump};
    const oldMask = shot.before.context.ballOn;
    if ((jump.indeterminate || shot.overflow) && !jump.foul && jumpDecision === undefined) {
      dialog(s,{kind:'jump-verdict',kicker:'REFEREE',title:'Jump Foul?',choices:[
        ['Legal Shot', () => { closeModal(s); finishStroke(s, false); }, true],
        ['Call Jump Foul', () => { closeModal(s); finishStroke(s, true); }]
      ]});
      return m;
    }
    if(jumpDecision!==undefined)jump.refereeDecision=jumpDecision;
    if(!shot.adjudication||shot.adjudication.jumpDecision!==jumpDecision)shot.adjudication={jumpDecision,result:PCOLCore.adjudicate({
      ballOn:oldMask,nominatedColour:shot.before.nominatedColour,freeBallNominee:shot.before.freeBallNominee,
      balls:evidence.balls,firstHits,potted:evidence.potted,outOfBounds:evidence.outOfBounds,jumpFoul:jump.foul||jumpDecision===true,
      touchingAtStart:shot.before.touching.indices,pushedTouching:shot.pushedTouching,cueStrikes:shot.cueStrikes})};
    let result={...shot.adjudication.result};
    if(shot.reviewResult?.status==='corrected'){result={...shot.reviewResult.result};jump=shot.reviewResult.jump;firstHits=shot.reviewResult.firstHits;}
    if(result.foulCode&&!shot.rulingAccepted&&shot.before.context.playerIndex===g._fpc.gPlayerIndex&&!s.practice&&!s.hotseat&&s.opponent?.getStatus().enabled){
      const resume=()=>{if(s.shot!==shot||shot.rulingAccepted)return;shot.rulingAccepted=true;closeModal(s);finishStroke(s,jumpDecision);};
      const names=firstHits.map(i=>COLOURS[shot.before.balls.find(b=>b.i===i).n]).join(', ')||'None';
      const pots=sim.result.pottedIndices.map(i=>COLOURS[shot.before.balls.find(b=>b.i===i).n]).join(', ')||'None';
      const show=()=>dialog(s,{kind:'foul-verdict',kicker:'FOUL',title:`Penalty ${result.penalty}`,message:description(result.foulCode),
        stats:[['BALL ON',COLOURS[result.ballOnUsed]||ballOnLabel(oldMask)],['FIRST HIT',names],['POTTED',pots]],choices:[['Accept',resume,true],...(!shot.appealed?[
        ['Appeal',async()=>{
          if(shot.appealed||s.shot!==shot)return;
          shot.appealed=true;
          dialog(s,{kind:'review',kicker:'REFEREE REVIEW',title:'Reviewing Shot',message:'Replaying physics trace…',busy:true});
          const evidence={snapshot:shot.before.replay,stroke:shot.actualStroke,original:result,
            balls:balls(g),potted:[...sim.result.pottedIndices],outOfBounds:[...sim.result.outOfBoundsIndices]};
          let review;
          try{review=await s.getLocalAI().reviewRuling(evidence);}
          catch(error){review={status:'inconclusive',reason:'Review inconclusive; original ruling stands.',error:error.message};}
          if(s.shot!==shot)return;
          shot.reviewResult=review;
          dialog(s,{kind:'review-result',kicker:'REFEREE REVIEW',title:review.status==='corrected'?'Ruling Corrected':'Original Ruling Stands',
            message:review.reason,choices:[['Continue',resume,true]]});
        }]
      ]:[])]});
      show();return m;
    }
    const ctx = m._gContext, offender = ctx.playerIndex, breakBefore = m._players[offender].brk;
    ctx.ballOn = result.nextBallOn;
    ctx.inHand = result.requiresInHand ? 2 : 0;
    sim._world.useStrictMode = true;
    if (result.respots.length) m._locRef._liveRespot(result.respots, [], sim);
    if (result.requiresInHand) m._locRef._liveRespotCueBall(sim);
    // Rebuild contact islands after spotting, exactly as the simulator's normal response does.
    const judgement = m._refResult;
    judgement.score = result.score; judgement.foulCode = result.foulCode;
    ctx.nRounds++;
    if (result.score > 0) { m._players[offender].pts += result.score; m._players[offender].brk += result.score; m._players[offender].scoreCount++; }
    else { m._players[offender].penalty += result.score; m._players[offender].brk = 0; ctx.playerIndex = (offender + 1) % m._players.length; }
    const breakScore=m._players[offender].brk;
    s.resultStats.score(offender,breakBefore,breakScore);
    if ((breakBefore < 100 && breakScore >= 100) ||
        (breakScore === 147 && breakBefore < 147) || (breakScore === 155 && breakBefore < 155)) {
      s.celebration.show({ playerLabel: s.hotseat ? `Player ${offender + 1}` : m._players[offender].displayName, breakScore });
    }
    const blackFrame=PCOLCore.blackFrameOutcome({ballOn:oldMask,balls:shot.before.balls,score:result.score,scores:scores(m),respottedBlack:!!s.blackDecider});
    if(blackFrame){
      result.frameOutcome=blackFrame;
      result.continueBreak=false;
      if(blackFrame==='respot'){
        result.nextBallOn=ctx.ballOn=128;
        result.requiresInHand=true;ctx.inHand=2;
      }else{ctx.ballOn=0;ctx.inHand=0;s.blackDecider=null;}
    }
    completeStroke(s,shot,{...result,jump,firstHits});
    const replay=s.missReplay?.offender===offender?s.missReplay:null;
    s.missReplay=null;
    if(blackFrame==='respot'){startBlackDecider(s);requestRender(s);return m;}
    if(result.score>=0&&awardEarlyFrame(s,offender,result.continueBreak,judgement)){requestRender(s);return m;}
    if (result.score < 0 && ctx.ballOn && m._players.length > 1) {
      updateFreeBall(s,result);
      const maximum = PCOLCore.remainingPoints(shot.before.balls,oldMask,{freeBall:shot.before.freeBallAvailable&&!shot.before.freeBallDeclined});
      const beforeDiff = Math.abs(shot.before.scores[0] - shot.before.scores[1]);
      const afterScores = scores(m), afterDiff = Math.abs(afterScores[0] - afterScores[1]);
      const settled=balls(g),afterMaximum=PCOLCore.remainingPoints(settled,ctx.ballOn,{freeBall:s.freeBallAvailable});
      const needsSnookers = beforeDiff > maximum || afterDiff > afterMaximum;
      // The straight segment between these endpoints stays inside the convex playing bed.
      // At a pocket jaw leave an unproven path for the referee instead of awarding a frame.
      const interior=p=>Math.abs(p.x-sim.ground.centerPosition.x)+sim.ballRadius<sim.ground.size.x/2&&
        Math.abs(p.z-sim.ground.centerPosition.z)+sim.ballRadius<sim.ground.size.z/2&&
        [-1,1].every(dx=>[-1,1].every(dz=>m.pointProjectionOnTable(p.x+dx*sim.ballRadius,sim.spotY,p.z+dz*sim.ballRadius)));
      const evidence={before:shot.before,result:{...result,firstHits},repeat:!!replay,isPathClear:(from,to)=>interior(from)&&interior(to)};
      const ruling=PCOLCore.assessMiss({...evidence,needsSnookers});
      if(!replay&&s.freeBallReview&&beforeDiff<=maximum&&afterDiff>afterMaximum&&afterDiff<=PCOLCore.remainingPoints(settled,ctx.ballOn,{freeBall:true})){
        ruling.withFreeBall=PCOLCore.assessMiss({...evidence,needsSnookers:false});
      }
      if(replay?.warned&&ruling.miss){
        s.frameEnd={reason:'three-miss',winner:1-offender,loser:offender,round:ctx.nRounds,scores:afterScores};
        s.pending=null;s.concessionTurn=null;s.concessionPrompt=null;s.opponent?.reset();ctx.ballOn=0;ctx.inHand=0;
        syncResponse(s,judgement);requestRender(s);return m;
      }
      s.pending={offender,before:shot.before,result,...ruling,fullBall:replay?true:ruling.fullBall,missFailures:replay?replay.failures+1:1};
      // Bind the incoming controller before inspecting the table; the native foul message is closed below.
      const previousPaused = g._paused;
      g._paused = true;
      syncResponse(s, judgement);
      g._paused = previousPaused;
      offerFoul(s);
      g._uiLayer?.closeMessage();
    } else { syncResponse(s, judgement); offerConcession(s, offender); }
    requestRender(s);
    return m;
  }
  const HOME_TIERS=[
    ['ai1','easy','EASY',3.5,'Relaxed pace · forgiving play','easy'],
    ['ai2','matched','MATCHED',6.5,'Adapts to your standard','normal'],
    ['ai3','challenge','CHALLENGE',9,'Sharper potting & safety','hard']
  ];
  const homeNativeCSS=tokens=>`
    .pcol-dif-box,.game-box.message-box{${tokens}}
    .game-box.message-box{background:var(--pc-slab-solid);color:var(--pc-text);border-radius:var(--pc-r);box-shadow:0 18px 46px rgb(0 0 0 / 54%),inset 0 0 0 1px var(--pc-line-soft)}
    .game-box.message-box:has(>.box-head.error-copy){box-shadow:inset 0 2px var(--pc-foul),0 18px 46px rgb(0 0 0 / 54%),inset 0 0 0 1px var(--pc-line-soft)}
    .game-box.message-box:has(>.box-head.error-copy) :is(.box-head,.box-body-copy){text-align:center}
    .game-box.message-box>.box-head.error-copy{color:var(--pc-foul-text);letter-spacing:.08em}
    .game-box.message-box .box-body-copy{color:var(--pc-text-strong);letter-spacing:.03em}
    @media(max-height:560px){.game-side-menu.pcol-side-menu{top:12%}.game-side-menu.pcol-side-menu>:not(:last-child){margin-bottom:.85rem}.game-side-menu.pcol-side-menu .label-div-420{font-size:3.2rem;line-height:3.2rem}}
    .game-box.pcol-dif-box{width:min(29.25rem,calc(100% - 24px));background:var(--pc-slab-solid);border-radius:2px;box-shadow:0 24px 60px rgb(0 0 0 / 58%),inset 0 0 0 1px var(--pc-line-soft)}
    .pcol-dif-box>.box-head{padding:20px 24px 15px;text-align:center;color:var(--pc-text-strong);border-bottom:1px solid var(--pc-line)}
    .pcol-dif-box>.box-body{height:auto;max-height:min(68dvh,24rem)}
    .pcol-dif-box .difficulty-item{position:relative;display:flex;align-items:center;justify-content:space-between;gap:16px;height:88px;padding:0 28px;transition:background-color .15s ease,box-shadow .15s ease}
    .pcol-dif-box .difficulty-item:nth-child(odd){background:rgb(255 248 232 / 3%)}
    .pcol-dif-box .difficulty-item+.difficulty-item{border-top:1px solid var(--pc-line-soft)}
    .pcol-dif-box .difficulty-item .ai-name{position:static;display:flex;align-items:center;font:700 32px/1 var(--pc-display);letter-spacing:.05em;text-transform:uppercase}
    .pcol-dif-box .difficulty-item .easy{color:var(--pc-level-1)}.pcol-dif-box .difficulty-item .normal{color:var(--pc-level-2)}.pcol-dif-box .difficulty-item .hard{color:var(--pc-level-3)}
    .pcol-dif-box .difficulty-item .diff-label{position:static;display:grid;justify-items:end;gap:6px;pointer-events:none;min-width:0}
    .pcol-dif-box .diff-dot{color:var(--pc-muted);border-color:currentColor}
    .pcol-dif-box .diff-dot-full{background:currentColor}
    .pcol-dif-box .diff-dot-half{background:linear-gradient(to right,currentColor 50%,transparent 50%) border-box}
    .pcol-dif-box .difficulty-item .diff-desp{font:500 14px/1.25 var(--pc-font);color:var(--pc-soft);letter-spacing:.03em}
    .pcol-dif-box .difficulty-item[data-selected="true"]{background:rgb(240 168 48 / 7%);box-shadow:inset 3px 0 var(--pc-amber)}
    @media(hover:hover){.pcol-dif-box .difficulty-item:not(.disabled):hover{background:rgb(255 244 218 / 9%);color:var(--pc-text-strong);box-shadow:inset 3px 0 var(--pc-amber)}}
    .pcol-dif-box>.box-foot{padding:15px 24px 16px;border-top:1px solid var(--pc-line)}
    .pcol-dif-box>.box-foot>.default-button{border-radius:2px;background:var(--pc-key);color:var(--pc-on-key);transition:background-color .14s ease,color .14s ease}
    @media(hover:hover){.pcol-dif-box>.box-foot>.default-button:enabled:hover{background:#0b0a05;color:var(--pc-key);box-shadow:inset 0 0 0 1px var(--pc-line)}}
    @media(max-width:440px){.pcol-dif-box .difficulty-item{height:78px;padding:0 16px;gap:10px}.pcol-dif-box .difficulty-item .ai-name{font-size:26px}.pcol-dif-box .diff-dot{width:13px;height:13px}.pcol-dif-box .diff-dots>:not(:last-child){margin-right:3px}.pcol-dif-box .difficulty-item .diff-desp{font-size:13px}}
    @media(pointer:coarse){.pcol-dif-box>.box-foot>.default-button{min-height:44px}}
  `;
  function syncHome(s,uiLayer){
    const homeCtl=s.app._controllers?.home;
    if(!uiLayer)return;
    ensureNativeStyle(s);
    const menu=uiLayer.getRegisteredUI?.('hmMainMenu')||homeCtl?._homeMainMenu;
    if(menu&&!menu.__pcolEnhanced&&Array.isArray(menu._bns)&&menu._bns.length===3&&menu.element){
      const Bn=menu._bns[0]?.constructor;
      if(typeof Bn==='function'){
        menu.__pcolEnhanced=true;
        const duo=new Bn(menu,'duo play',3,false);
        menu.element.classList.add('pcol-side-menu');
        menu.element.insertBefore(duo.element,menu._bns[1].element);
        menu._bns.splice(1,0,duo);
        const rebuildTween=()=>{
          menu._tween=menu._createTween();
          menu._tween.onUpdateRequired(()=>menu.requireUpdate());
          if(menu.isActive)menu._tween.play();
        };
        rebuildTween();
        patches.push(()=>{
          delete menu.__pcolEnhanced;menu.element.classList.remove('pcol-side-menu');duo.element.remove();
          const idx=menu._bns.indexOf(duo);if(idx>=0)menu._bns.splice(idx,1);
          rebuildTween();
        });
      }
    }
    const difBox=uiLayer.getRegisteredBox?.('hmDifBox')||uiLayer._registeredBox?.hmDifBox;
    if(difBox?.element){
      const el=difBox.element,body=el.querySelector?.('.box-body');
      if(body&&!el.__pcolEnhanced){
        const saved=body.innerHTML;el.__pcolEnhanced=true;el.classList.add('pcol-dif-box');
        for(const [sid,,label,lvl,desc,tone] of HOME_TIERS){
          const row=body.querySelector(`section[data-sid="${sid}"]`);
          if(!row)continue;
          const nameEl=row.querySelector('.ai-name'),dotsEl=row.querySelector('.diff-dots'),despEl=row.querySelector('.diff-desp');
          if(nameEl){nameEl.className=`ai-name ${tone}`;nameEl.textContent=label;}
          if(dotsEl){let h='',rem=lvl;for(let i=0;i<10;i++,rem--)h+=rem>.5?'<div class="diff-dot diff-dot-full"></div>':rem>0?'<div class="diff-dot diff-dot-half"></div>':'<div class="diff-dot"></div>';dotsEl.innerHTML=h;}
          if(despEl)despEl.textContent=desc;
        }
        patches.push(()=>{delete el.__pcolEnhanced;el.classList.remove('pcol-dif-box');body.innerHTML=saved;});
      }
      for(const [sid,key] of HOME_TIERS){
        const row=el.querySelector?.(`section[data-sid="${sid}"]`);
        if(row)row.setAttribute('data-selected',String(s.aiSettings.difficulty===key));
      }
    }
  }

  function attach(app, require) {
    if (active?.app === app) return active;
    if (active) throw new Error('A different PCOL instance is already attached');
    if (app.constructor.VERSION !== '0.1.0.03152018') throw new Error('Unsupported PCOL build');
    const g = app._controllers.game, m = g._model, sim = g._simulator, world = sim._world;
    if (!m.reportPlayerStroke || !world.serialize || !world.restore || !world.internalStep) throw new Error('PCOL structure changed');
    const s = active = { app, g, hotseat: false, requestedHotseat: false, shot: null, predicting: 0, nominatedColour: null, freeBallNominee: null, freeBallAvailable: false, freeBallDeclined: false, pending: null, modal: false, conceded: null, concessionTurn: null, concessionPrompt: null, blackDecider: null, aiHooks: new WeakSet(), lastTrace: [], lastContacts: [] };
    s.celebration = PCOLCelebration.create({ document, window, host: document.documentElement });
    s.resultStats=PCOLFrameResult.create();
    s.practice=null;s.requestedPractice=null;s.practiceBefore=null;s.practiceLayout=null;s.openEditorOnReady=false;s.placement=null;s.practiceControlsHidden=false;s.refHooks=new WeakSet();s.deliveryHooks=new WeakSet();
    s.scenePatches=[];
    hookColourRespots(s);
    API.app = app;
    let trial = null, search = null, localAI = null;
    s.aiSettings={skill:'strong',difficulty:'matched',engine:'local'};s.requestedEnhanced=false;
    s.computePacing={sliceMs:8,delayMs:2};
    s.localSync=window.localStorage?.getItem(LOCAL_SYNC_KEY)==='1';
    s.recording=typeof GM_getValue==='function'?GM_getValue(RECORD_SHOTS_KEY,true):window.localStorage?.getItem(RECORD_SHOTS_KEY)!=='0';
    s.setRecording=enabled=>{
      s.recording=!!enabled;
      if(typeof GM_setValue==='function')GM_setValue(RECORD_SHOTS_KEY,s.recording);
      else window.localStorage?.setItem(RECORD_SHOTS_KEY,s.recording?'1':'0');
      render(s);
    };
    const getTrial = () => {
      if(trial)return trial;
      trial=PCOLTrial.create({game:g,factories:require.m,
      isReady:() => app._currentController===g && m._gState===4 && !s.shot && !s.modal && !s.placement && (!s.pending||s.turnManager?.getStatus().busy) && !s.conceded && !s.frameEnd,
      getRules:() => ({...m._gContext,nominatedColour:s.nominatedColour,nominationSource:s.nominationSource,freeBallNominee:s.freeBallNominee,
        freeBallAvailable:s.freeBallAvailable,freeBallReview:s.freeBallReview,freeBallDeclined:s.freeBallDeclined,scores:scores(m),respottedBlack:!!s.blackDecider})});
      if(s.computePacing)trial.setPacing(s.computePacing);
      return trial;
    };
    API.trial = {snapshot:() => getTrial().snapshot(),compile:shot => getTrial().compile(shot),
      simulate:(shot,options) => getTrial().simulate(shot,options),simulateAim:options => getTrial().simulateAim(options),
      simulateFrom:(parent,shot,options) => getTrial().simulateFrom(parent,shot,options),
      cancel:() => trial?.cancel(),getStatus:() => trial?.getStatus() || {busy:false,initialized:false,lastResult:null}};
    const getSearchState=before => {
        const ground=sim.ground;
        const d=m._locRef._dArea;
        const current=before.balls.map(b=>({i:b.i,n:b.n,r:b.r,active:b.active,x:b.x,y:b.y,z:b.z}));
        return {balls:current,rules:before.rules,touching:PCOLCore.touchingStatus({balls:current,...before.rules}),
          ...s.aiSettings,scores:before.rules.scores,remainingPoints:PCOLCore.remainingPoints(current,before.rules.ballOn,{freeBall:!!before.rules.freeBallAvailable&&!before.rules.freeBallDeclined}),
          skillPlayerIndex:!s.practice&&!s.hotseat&&s.opponent?.getStatus().enabled?1-g._fpc.gPlayerIndex:undefined,
          opponentPlayerIndex:!s.practice&&!s.hotseat&&s.opponent?.getStatus().enabled?g._fpc.gPlayerIndex:null,
          opponentGuideMode:'native',
          dArea:d&&{center:{x:d._center.x,y:sim.spotY,z:d._center.z},arcDir:{x:d._arcDir.x,z:d._arcDir.z},diameterDir:{x:d._diameterDir.x,z:d._diameterDir.z},radius:d._radius},
          pockets:g._gView.playArea.pockets.map(p=>({x:p.position.x,z:p.position.z,r:p.radius,
            normal:{x:p.normal.x,z:p.normal.z},maxHalfOpen:p.maxHalfOpen})),
          bounds:{minX:ground.centerPosition.x-ground.size.x/2,maxX:ground.centerPosition.x+ground.size.x/2,
            minZ:ground.centerPosition.z-ground.size.z/2,maxZ:ground.centerPosition.z+ground.size.z/2}};
      };
    s.analysisTable=getSearchState;
    const makeSearch = adapter => PCOLSearch.create({getTrial:()=>adapter||getTrial(),geometry:PCOLSearchGeometry,
      policy:PCOLTacticalPolicy,brain:PCOLTacticalBrain,skill:PCOLShotSkill,getState:getSearchState,development:PCOLDevelopment,
      continuation:PCOLContinuation.create({geometry:PCOLSearchGeometry,policy:PCOLTacticalPolicy,core:PCOLCore,development:PCOLDevelopment,skill:PCOLShotSkill})});
    // The standalone localhost arena owns its controller; no new player logic runs on the original site.
    if(DEVELOPMENT && ['127.0.0.1','localhost'].includes(window.location.hostname) && new URLSearchParams(window.location.search).has('codexArena'))
      API.codexHost={version:VERSION,build:BUILD_ID,getTrial,makeSearch,getState:getSearchState,
        captureInitial:()=>{if(m._players.length!==2||m._gContext.ballOn!==2||!sim.ground)throw new Error('Initial table not ready');
          return PCOLTrial.create({game:g,factories:require.m,isReady:()=>true,
            getRules:()=>({...m._gContext,scores:scores(m),nominatedColour:null,nominationSource:null,freeBallNominee:null,freeBallAvailable:false,freeBallReview:false,freeBallDeclined:false,respottedBlack:false})}).snapshot();},
        skill:PCOLShotSkill,core:PCOLCore,geometry:PCOLSearchGeometry,policy:PCOLTacticalPolicy,brain:PCOLTacticalBrain,
        development:PCOLDevelopment,turnOptions:PCOLTurnOptions.create({geometry:PCOLSearchGeometry,core:PCOLCore}),
        createClient:PCOLLocalAI.create,createTurnManager:PCOLTurnManager.create,
        freeze:()=>{g._paused=true;s.host?.remove();},game:g};
    const getSearch = () => search || (search = makeSearch());
    API.search = {run:options=>getSearch().run(options),cancel:()=>search?.cancel(),
      getStatus:()=>search?.getStatus() || {busy:false,lastResult:null}};
    const localTools=DEVELOPMENT && ['127.0.0.1','localhost'].includes(window.location.hostname);
    if(localTools)API.bench=PCOLBench.create({version:VERSION,getTrial,makeSearch,getState:getSearchState,skill:PCOLShotSkill,
      capture:()=>{const snapshot=getTrial().snapshot();return {snapshot,state:getSearchState(snapshot)};}});
    if(localTools)API.arena=PCOLArena.create({version:VERSION,build:BUILD_ID,getTrial,makeSearch,getState:getSearchState,
      capture:()=>({snapshot:getTrial().snapshot()}),skill:PCOLShotSkill,core:PCOLCore,geometry:PCOLSearchGeometry,policy:PCOLTacticalPolicy,
      turnOptions:PCOLTurnOptions.create({geometry:PCOLSearchGeometry,core:PCOLCore}),
      createRecorder:PCOLMatchRecorder.create,createClient:PCOLLocalAI.create,createTurnManager:PCOLTurnManager.create});
    s.recordAIOutcome=result=>localAI?.recordOutcome(result);
    const profileStore=PCOLPlayerProfileStore.createBrowser({version:VERSION,storage:window.localStorage,syncEnabled:s.localSync,onChange:()=>requestRender(s)});
    s.setLocalSync=value=>{s.localSync=!!value;window.localStorage?.setItem(LOCAL_SYNC_KEY,s.localSync?'1':'0');
      void profileStore.setSyncEnabled(s.localSync);requestRender(s);};
    s.getLocalAI = () => localAI || (localAI = PCOLDecisionClient.create({getTrial,getState:getSearchState,onChange:()=>requestRender(s),
      savedProfile:profileStore.get(),loadProfile:()=>profileStore.ready,
      onProfile:profile=>profileStore.save(profile),
      getContext:()=>({ballOn:m._gContext.ballOn,playerIndex:m._gContext.playerIndex,nRounds:m._gContext.nRounds,scores:scores(m),
        nominatedColour:s.nominatedColour,freeBall:{available:s.freeBallAvailable,nominee:s.freeBallNominee},
        skill:s.aiSettings.skill,lastOutcome:s.lastResult&&{actor:s.lastBefore?.context.playerIndex,round:m._gContext.nRounds,score:s.lastResult.score,foulCode:s.lastResult.foulCode},
        remainingPoints:PCOLCore.remainingPoints(balls(g),m._gContext.ballOn,{freeBall:!!s.freeBallAvailable&&!s.freeBallDeclined}),breakScore:m._players[m._gContext.playerIndex]?.brk||0,
        balls:balls(g).filter(b=>b.active).map(b=>({i:b.i,n:b.n,x:b.x,z:b.z}))})}));
    s.getOpponent = () => s.opponent || (s.opponent = PCOLLocalOpponent.create({game:g,
      decide:async()=>{
        let result;
        if(s.preparedShot){result=s.preparedShot;s.preparedShot=null;}
        else result=await s.getLocalAI().decide({cooperativeYield:true});
        considerAIConcession(s,getSearchState(getTrial().snapshot()),result);
        return result;
      },getSnapshot:()=>getTrial().snapshot(),cancelDecision:()=>localAI?.cancel(),
      prepareCandidate:candidate=>{
        const shot=PCOLShotSkill.perturb(candidate.shot,candidate.skill);
        const compiled=getTrial().compile(shot);
        s.getLocalAI().rememberDelivery(getTrial().snapshot(),candidate,shot);
        return {...candidate,shot,stroke:compiled.stroke,actual:compiled.actual};
      },
      nominate:candidate=>{
        if(m._gContext.ballOn===252){s.nominatedColour=candidate.nominatedColour||candidate.outcome.nominatedColour;s.nominationSource='manual';}
      },
      canThink:()=>app._currentController===g && m._gState===4 && thinkingAllowed(s) && !s.pending && !s.conceded && !s.frameEnd && !s.hotseat && !s.turnManager?.getStatus().busy &&
        m._gContext.playerIndex!==g._fpc.gPlayerIndex && !sim.getBalls().some(b=>b.active&&!b.asleep),
      canDeliver:()=>app._currentController===g && m._gState===4 && !g._paused && !s.modal && !s.pending && !s.conceded && !s.frameEnd &&
        !s.hotseat && m._gContext.playerIndex!==g._fpc.gPlayerIndex && !sim.getBalls().some(b=>b.active&&!b.asleep),
      onChange:()=>requestRender(s),onError:error=>localAIError(s,error)}));
    s.turnManager=s.getLocalAI().createTurnManager({getPending:()=>s.pending,
      commit:(choice,kind,reason,source)=>{
        if(kind==='foul'){resolveFoul(s,choice.action);return;}
        if(choice.position){
          const p=choice.position;
          if(!m._locRef.projectionInSideValidRegion(p.x,p.y,p.z)||sim.touchBalls(0,p))throw new Error('AI cue placement is no longer legal');
          m.reqRespotCueball({x:p.x,y:sim.spotY,z:p.z},sim);
        }
        s.freeBallNominee=choice.nominee??null;s.freeBallDeclined=choice.nominee==null;
        if(choice.state.rules.nominatedColour){s.nominatedColour=choice.state.rules.nominatedColour;s.nominationSource='manual';}
        if(choice.candidate?.nominatedColour){s.nominatedColour=choice.candidate.nominatedColour;s.nominationSource='manual';}
        s.aiPreparedMark=m._gContext.nRounds+':'+m._gContext.playerIndex;
        if(choice.candidate)s.preparedShot={candidate:choice.candidate,reason,source};
        restartAI(s);
      },onError:error=>localAIError(s,error),onChange:()=>requestRender(s)});
    localAI.setPacing(s.computePacing);
    if(API.codexHost)API.codexHost.getDecisionClient=()=>s.getLocalAI();
    s.ensureAITurn=()=>{
      // Most ticks belong to human observation or live physics. Exit before
      // allocating status snapshots or looking up any turn geometry.
      if(app._currentController!==g||m._gState!==4||s.shot||m._gContext.playerIndex===g._fpc.gPlayerIndex||s.hotseat||s.conceded||s.frameEnd||!thinkingAllowed(s)||!s.opponent?.getStatus().enabled)return false;
      const turn=s.turnManager.getStatus();
      if(turn.busy||turn.failed)return true;
      if(s.freeBallReview){
        dialog(s,{kind:'free-verdict',kicker:'OPPONENT IN HAND · D',title:'FREE BALL',message:'Is the ball on snookered from every legal spot in the D?',choices:[
          ['No Free Ball',()=>confirmFreeBall(s,false),true],
          ['Award Free Ball',()=>confirmFreeBall(s,true)]
        ]});return true;
      }
      const mark=m._gContext.nRounds+':'+m._gContext.playerIndex;
      const needs=s.pending||(m._gContext.inHand>0&&s.aiPreparedMark!==mark)||
        (s.freeBallAvailable&&s.freeBallNominee==null&&!s.freeBallDeclined)||
        (currentTouching(s).requiresColourDeclaration&&s.nominationSource!=='manual');
      if(needs){s.turnManager.run();return true;}return false;
    };
    API.ai={setEnabled:enabled=>enableLocalAI(s,enabled),decide:options=>s.getLocalAI().decide(options),
      cancel:()=>{s.turnManager.cancel();s.opponent?.reset();localAI?.cancel();},
      getStatus:()=>({...(localAI?.getStatus()||{busy:false,phase:'idle'}),profileStorage:profileStore.getStatus(),turn:s.turnManager.getStatus(),settings:{...s.aiSettings},opponent:s.opponent?.getStatus()||{enabled:false}})};
    API.profile={getStatus:()=>({...profileStore.getStatus(),recording:s.recording}),exportLog:()=>profileStore.exportLog(),
      setRecording:s.setRecording,setSyncEnabled:s.setLocalSync};
    s.getOpponent().setEnabled(false);
    patches.push(() => {API.arena?.cancel();finishProfileFrame(s,'uninstalled');
      profileStore.dispose();
      s.turnManager.cancel();s.opponent?.reset();localAI?.dispose({permanent:true});search?.cancel();trial?.dispose();
      clearSceneHooks(s);releaseStrokeHistory(s);});
    if (require?.c?.[30]?.exports) wrap(require.c[30].exports, 'getFoulDescription', () => description);
    wrap(app, 'onCurrentControllerStateChanged', original => function (...args) { const r = original.apply(this, args); if (app._currentController !== g) s.celebration.clear(); render(s); return r; });
    wrap(g, '_activateSubControl', original => function (...args) {
      if(s.placement && args[0]!=='inHand'){
        finishPracticeEditor(s,args[0]==='gaming');
        if(args[0]==='gaming')return;
      }
      syncAimGuide(s);
      const r = original.apply(this,args); if (args[0] === 'replay') s.celebration.clear();
      if(s.practice==='custom')render(s);else requestRender(s);return r;
    });
    wrap(g,'_onModelResponse',original=>function(...args){
      if(s.placement){g._gView.syncBalls(sim.getBalls(),sim.evolution);g._gView.requireRender();return;}
      return original.apply(this,args);
    });
    wrap(g,'exit',original=>function(...args){API.arena?.cancel();finishProfileFrame(s,'exited');s.turnManager.cancel();s.opponent?.reset();localAI?.dispose();search?.cancel();trial?.dispose();trial=null;search=null;
      if(s.placement)finishPracticeEditor(s,false);destroyPracticePanel(s);releaseStrokeHistory(s);clearSceneHooks(s);return original.apply(this,args);});
    wrap(g._fpc,'gotoState1',original=>function(...args){
      if(s.practice==='custom'){if(s.placement)finishPracticeEditor(s,true);s.practiceControlsHidden=true;render(s);}
      return original.apply(this,args);
    });
    wrap(g._fpc,'gotoState0',original=>function(...args){
      const r=original.apply(this,args);
      if(s.practice==='custom'&&m._gState===4&&!s.shot&&!s.placement){s.practiceControlsHidden=false;render(s);}
      return r;
    });
    const hand=g._subControl.inHand;
    // The turn cue or the practice shelf already owns placement instructions.
    wrap(hand,'_showTip',()=>function(){this._tipPopped=true;});
    wrap(hand,'_onActvate',original=>function(...args){
      const r=original.apply(this,args);this._tipPopped=true;
      if(s.placement)this._firstLookToSet=true;
      return r;
    });
    wrap(m,'isValidInHandPositionUnderRay',original=>function(origin,direction,simulator,spot){
      if(!s.placement)return original.call(this,origin,direction,simulator,spot);
      if(!this._locRef.intersectionRayValidRegionPlane(origin,direction,spot))return false;
      spot.y=simulator.spotY;
      const bs=balls(s.g),b=bs.find(b=>b.i===s.placement.selectedIndex);
      return !PCOLPractice.placementError(bs,{...b,x:spot.x,z:spot.z},s.placement.bounds);
    });
    wrap(m,'reqRespotCueball',original=>function(position,simulator){
      s.touchingCache=null;
      return s.placement?placeSelectedBall(s,position):original.call(this,position,simulator);
    });
    wrap(g,'updateActing',original=>function(...args){
      shotThinkingTime(s);s.ensureAITurn();
      const r=original.apply(this,args);
      // Wait until the stock first-play controls dialog has been closed.
      if(s.openEditorOnReady && practiceReady(s)){s.openEditorOnReady=false;ensurePracticePanel(s);render(s);}
      return r;
    });
    s.syncHomeNativeUI=()=>syncHome(s,app._uiLayer);
    const home=app._controllers.home;
    if (home) {
      if(typeof home.action==='function')wrap(home,'action',original=>function(...args){s.syncHomeNativeUI();return original.apply(this,args);});
      if(typeof home._onDifficultyItemClick==='function')wrap(home,'_onDifficultyItemClick',original=>function(sid){
        const hit=HOME_TIERS.find(t=>t[0]===sid);
        if(hit){s.aiSettings.difficulty=hit[1];s.requestedEnhanced=true;return original.call(this,'ai3');}
        return original.call(this,sid);
      });
      wrap(home,'_confirmMenuClick',original=>function(...args){
        if(this._homeMainMenu.clickedIndex===3)return startHotseat(s);
        if(this._homeMainMenu.clickedIndex===1)return choosePractice(s);
        if(this._homeMainMenu.clickedIndex===0)s.syncHomeNativeUI();
        return original.apply(this,args);
      });
    }
    wrap(m, 'asyncLaunch', original => function (ready) {
      s.celebration.clear();
      s.turnCue.reset();
      s.missReplay=null;
      finishProfileFrame(s,'restarted');
      s.resultStats=PCOLFrameResult.create();s.resultBox=null;
      clearSceneHooks(s);releaseStrokeHistory(s);
      localAI?.clearPlan();localAI?.resetExperience();s.aiConcessionMark=null;s.adaptiveFrameDone=false;
      s.hotseat = s.requestedHotseat;
      s.requestedHotseat = false;
      s.getOpponent().setEnabled(s.requestedEnhanced);s.requestedEnhanced=false;
      destroyPracticePanel(s);s.practiceControlsHidden=false;
      s.practiceBefore=null;s.practiceLayout=null;s.openEditorOnReady=false;
      return original.call(this, payload => {
        if (s.hotseat) {
          const first = this._players[0], Player = first.constructor;
          const info = { ...first._userInfo };
          // Copy profile data: changing these frame labels must not rename the saved user.
          first._userInfo = { ...info, displayName: 'Player 1' };
          this._players.push(new Player({ ...info, userId: 'pcol-local-player-2', displayName: 'Player 2' }, Player.PLAYER_TYPE_USER));
        } else if (this._players.length > 1 && s.opponent?.getStatus().enabled && this._players[1]?._userInfo) {
          const hit = HOME_TIERS.find(t => t[1] === s.aiSettings.difficulty);
          if (hit) this._players[1]._userInfo = { ...this._players[1]._userInfo, displayName: hit[2] + ' AI' };
        }
        s.practice=this._players.length===1?(s.requestedPractice||'standard'):null;
        s.requestedPractice=null;s.openEditorOnReady=s.practice==='custom';
        hookColourRespots(s);
        for(const c of g._playerCtls)hookAI(s,c._ai);
        ready(payload);
      });
    });
    wrap(g, '_showResult', original => function (...args) {
      finishProfileFrame(s,'finished');
      if(s.practice)return showPracticeResult(s);
      const r = original.apply(this, args);
      s.resultBox=this._uiLayer._registeredBox.duoResultBox;
      const pts=scores(m),winner=s.frameEnd?.winner??s.conceded?.winnerIndex??(pts[0]===pts[1]?null:pts[0]>pts[1]?0:1);
      PCOLFrameResult.render(s.resultBox,m._players,s.resultStats.snapshot(),{
        winner,reason:s.frameEnd?.reason||(s.conceded?'concession':null),hotseat:s.hotseat,human:g._fpc.gPlayerIndex
      });
      return r;
    });
    wrap(m, 'getLocalAIInstance', original => function (...args) { return hookAI(s, original.apply(this, args)); });
    for (const c of g._playerCtls) hookAI(s, c._ai);
    wrap(m, 'getContext', original => function (key) {
      if (key === 'ballOn' && this._gState === 4) {
        if (s.freeBallNominee != null) return 2 ** sim.getBallAtIndex(s.freeBallNominee).number;
        if (this._gContext.ballOn === 252 && s.nominatedColour) return 2 ** s.nominatedColour;
      }
      return original.call(this, key);
    });
    wrap(m, 'reportPlayerStroke', original => function (player) {
      // Always re-read live geometry at the authoritative execution boundary.
      s.touchingCache=null;
      if (s.modal || s.placement || s.conceded || !this._gContext.ballOn || this._gState !== 4 || this._gContext.playerIndex !== player) return false;
      const takeover=s.pending;
      if(takeover){
        if(g._paused||player!==g._fpc.gPlayerIndex)return false;
        this._gContext.ballOn=takeover.result.nextBallOn;
      }
      const controller = g._playerCtls.find(c => c.gPlayerIndex === player);
      if (player === g._fpc.gPlayerIndex) {
        if (s.freeBallReview || (s.freeBallAvailable && s.freeBallNominee == null && !s.freeBallDeclined)) { chooseBall(s); return false; }
        if (currentTouching(s).requiresColourDeclaration && s.nominationSource !== 'manual') { s.nominatedColour=null; s.nominationSource=null; chooseBall(s,'touching'); return false; }
        if (this._gContext.ballOn === 252 && !s.nominatedColour) {
          const inferred = PCOLCore.inferColour(balls(g),controller?.getKissDir?.());
          if (inferred.colour == null) { chooseBall(s,true); return false; }
          s.nominatedColour = inferred.colour; s.nominationSource = 'auto';
        }
      } else {
        if(s.opponent?.getStatus().enabled && !s.opponent.verifyStroke(controller))return false;
        aiColour(s, controller);
      }
      const thinkMs=shotThinkingTime(s,true),before = takeSnapshot(s);
      if(player===g._fpc.gPlayerIndex&&s.opponent?.getStatus().enabled&&!s.practice&&!s.hotseat){
        before.replay={sceneId:sim.sceneId,serial:before.serial,
          rules:{...before.context,scores:before.scores,nominatedColour:before.nominatedColour,nominationSource:before.nominationSource,
            freeBallNominee:before.freeBallNominee,freeBallAvailable:s.freeBallAvailable,freeBallDeclined:s.freeBallDeclined,respottedBlack:!!s.blackDecider},
          balls:sim.getBalls().map(b=>({i:b.index,n:b.number,r:b.radius,mass:b.mass,active:b.active,
            x:b.position.x,y:b.position.y,z:b.position.z,spot:{x:b.spot.x,y:b.spot.y,z:b.spot.z},
            transient:{rfPower:b.rfPower,rfDir:{x:b.rfDir.x,y:b.rfDir.y,z:b.rfDir.z},penetration:b.penetration,
              peneOffset:{x:b.peneOffset.x,y:b.peneOffset.y,z:b.peneOffset.z},collisionMask:b.collisionMask}}))};
      }
      const accepted = original.call(this, player);
      if (accepted) { if(takeover){commitMissChoice(s,takeover,'continue');s.pending=null;}
        s.celebration.clear(); s.concessionTurn = null; s.concessionPrompt = null; s.shot = { before, trace: PCOLShotTrace.create(sim.getBalls(),{cap:15001}), contacts: [], physical: false, localAI:player!==g._fpc.gPlayerIndex&&!s.hotseat&&!!s.opponent?.getStatus().enabled, touchWatches:new Map(before.touching.indices.map(i=>[i,{initial:true}])), pushedTouching:[] };
        if(before.replay)s.shot.actualStroke=Array.from(controller.getStrokeVars());
        s.shot.thinkMs=thinkMs;
        const observation={actor:player,controller:s.recording&&player===g._fpc.gPlayerIndex&&!s.hotseat&&!s.practice?'human':'other',guideMode:'native',practice:!!s.practice,
          before:{balls:before.balls,rules:{...before.context,nominatedColour:before.nominatedColour,freeBallNominee:before.freeBallNominee}},
          stroke:Array.from(controller.getStrokeVars()),power:controller.strokePower};
        s.shot.observation=observation;
        render(s); }
      return accepted;
    });
    wrap(sim, 'stroke', original => function (...args) {
      const r = original.apply(this, args);
      if (!s.predicting && s.shot) {
        s.shot.physical = true;
        const cue=this.getBallAtIndex(0);
        for (const [i,watch] of s.shot.touchWatches) {
          const obj=this.getBallAtIndex(i),dx=obj.position.x-cue.position.x,dy=obj.position.y-cue.position.y,dz=obj.position.z-cue.position.z;
          const distance=Math.hypot(dx,dy,dz);
          if (distance && (cue.v.x*dx+cue.v.y*dy+cue.v.z*dz)/distance < -1e-6) watch.initial=false;
        }
        sample(s);
      }
      return r;
    });
    // Existing resting contacts bypass presolve. Actual solver impulses detect
    // both first physical hits and directly pushing an initially touching ball.
    wrap(world.solver,'solveContact',original=>function (contact) {
      if(!s.shot||s.predicting)return original.call(this,contact);
      // The native engine emits one instantaneous tip impulse. Count actual
      // additional impulses, never infer a second strike from ball proximity.
      if(s.shot&&!s.predicting&&contact===world.tipContact&&contact.getCloseSpeed() < -1e-6)s.shot.cueStrikes=(s.shot.cueStrikes||0)+1;
      const recording=s.shot.physical && (contact.bi.number===0 || contact.isSS&&(contact.bj.number===0||s.shot.touchWatches.size>0));
      if(!recording)return original.call(this,contact);
      const i=contact.bi.v,j=contact.isSS?contact.bj.v:null;
      const ix=i.x,iy=i.y,iz=i.z,jx=j?.x,jy=j?.y,jz=j?.z,closeSpeed=contact.getCloseSpeed();
      const r=original.call(this,contact);
      recordSolvedContact(s,contact,ix,iy,iz,jx,jy,jz,closeSpeed);
      return r;
    });
    wrap(world, 'predict', original => function (...args) { s.predicting++; try { return original.apply(this, args); } finally { s.predicting--; } });
    wrap(world, 'internalStep', original => function (...args) { const r = original.apply(this, args); if(s.shot?.physical&&!s.predicting)sample(s); return r; });
    // Native _rebuildEnvironment copies __internalStep__ into internalStep;
    // it does not call one through the other. Hook both entry references so
    // scene reloads keep exactly one end-of-step sample, as before.
    wrap(world, '__internalStep__', original => function (...args) { const r = original.apply(this, args); if(s.shot?.physical&&!s.predicting)sample(s); return r; });
    wrap(m, '_locRoundResultResponse', original => function (...args) {
      if (s.practice==='custom' && s.shot) return finishFreePractice(s);
      if (this._gContext.ballOn === 65535 || !s.shot) return original.apply(this, args);
      return finishStroke(s);
    });
    wrap(m, '_onResetResponse', original => function (...args) {
      s.turnCue.reset();
      s.missReplay=null;
      finishProfileFrame(s,'restarted');
      s.resultStats=PCOLFrameResult.create();s.resultBox=null;
      s.opponent?.reset();localAI?.cancel();localAI?.clearPlan();localAI?.resetExperience();s.adaptiveFrameDone=false;
      if(s.placement)finishPracticeEditor(s,false);
      s.practiceControlsHidden=false;
      s.celebration.clear();
      releaseStrokeHistory(s);s.aiConcessionMark=null;
      s.pending = null; s.shot = null; s.conceded = null;s.frameEnd=null; s.concessionTurn = null; s.concessionPrompt = null; s.blackDecider=null; resetTurn(s); if (s.modal) closeModal(s);
      return original.apply(this,args);
    });
    // Refresh the available table actions after placement or a turn change.
    wrap(m, '_response', original => function (...args) {
      s.touchingCache=null;
      if(args[1]==='restart' && s.practice==='custom'){
        const layout=s.practiceLayout||editableBalls(s).map(b=>({...b,active:b.n===0}));
        placePracticeLayout(s,layout);
        this._gContext.ballOn=65535;this._gContext.inHand=1;
      }
      syncHotseat(s); const r = original.apply(this, args);
      if(s.practice==='custom')render(s);else requestRender(s);return r;
    });
    mount(s);
    return s;
  }
  const API = window.PCOLPatch = {
    version: VERSION, core: PCOLCore, attach,
    getStatus: () => active ? { attached: true, version: VERSION, mode: active.hotseat ? 'hotseat' : active.g._model._players.length > 1 ? 'ai' : 'practice', practice:active.practice, canRetryPractice:canRetryPractice(active), context: { ...active.g._model._gContext }, score: scores(active.g._model), pending: active.pending && { offender: active.pending.offender, miss: active.pending.miss, reviewMiss: active.pending.reviewMiss }, freeBallAvailable: active.freeBallAvailable, freeBallReview: active.freeBallReview, freeBallAssessment: active.freeBallAssessment, nominatedColour: active.nominatedColour, nominationSource: active.nominationSource, freeBallNominee: active.freeBallNominee, touching:currentTouching(active), concession: concessionInfo(active), conceded: active.conceded, frameEnd: active.frameEnd || null, lastResult: active.lastResult, traceSamples: active.lastTrace.length } : { attached: false, version: VERSION },
    startHotseat: () => active && startHotseat(active),
    startPractice: mode => active && startPractice(active,mode),
    editPractice: () => active && openPracticeEditor(active),
    retryPractice: () => active && retryPractice(active),
    chooseBall: () => active && chooseBall(active),
    resolveFoul: action => active && resolveFoul(active, action),
    concede: () => active && concedeFrame(active),
    uninstall: () => { if(active?.placement)finishPracticeEditor(active,false);if(active)destroyPracticePanel(active);if (active?.modal) closeModal(active); active?.celebration.destroy(); active?.host?.remove(); for (const undo of patches.reverse()) undo(); active = null; delete window.PCOLPatch; }
  };
  function instrument(chunk) {
    const modules = chunk?.[1], original = modules?.[10];
    if (typeof original !== 'function' || original.__pcolRuleHook) return;
    const factory = function (module, exports, require) {
      const result = original.apply(this, arguments), App = exports.default;
      if (App?.prototype?.launch && !App.prototype.launch.__pcolRuleHook) {
        const launch = App.prototype.launch;
        const hooked = function (...args) { try { attach(this, require); } catch (e) { console.error('[PCOL rules patch]', e); } return launch.apply(this, args); };
        hooked.__pcolRuleHook = true; App.prototype.launch = hooked;
        patches.push(() => { if (App.prototype.launch === hooked) App.prototype.launch = launch; });
      }
      return result;
    };
    factory.__pcolRuleHook = true;
    factory.__pcolNativeSource = original.toString();
    modules[10] = factory;
    patches.push(() => { if (modules[10] === factory) modules[10] = original; });
  }
  const queue = window.webpackJsonp = window.webpackJsonp || [];
  queue.forEach(instrument);
  let downstream = queue.push;
  const descriptor = Object.getOwnPropertyDescriptor(queue, 'push');
  Object.defineProperty(queue, 'push', {
    configurable: true,
    get() {
      // Capture each downstream value: webpack keeps a reference to the old push.
      const next = downstream;
      return function (...chunks) { chunks.forEach(instrument); return next.apply(this, chunks); };
    },
    set(value) { downstream = value; }
  });
  patches.push(() => { if (descriptor) Object.defineProperty(queue, 'push', { ...descriptor, value: downstream }); else { delete queue.push; queue.push = downstream; } });
})();
