'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),{EventEmitter}=require('node:events');
const core=require('../src/rules-core');
const practice=require('../src/practice-editor');
const modelSource=require('./fixtures/pcol-model');
const {version}=require('../package.json');
// Execute the original game model; stub only rendering and stationary physics.
const Model=vm.runInNewContext('('+modelSource+')',{f:EventEmitter,Te:{a:{NO_GAME:1,PENDING:2,READY:4,SIMULATING:8,JUDGING:16,ERROR:32}},o:{a:{makeGContext:()=>({ballOn:2,inHand:0,nRounds:0,playerIndex:1}),makeRefResult:()=>({score:0,foulCode:0})}}});
class Element{
  constructor(tag='div'){this.tag=tag;this.children=[];this.style={setProperty(k,v){this[k]=v;}};this.dataset={};this.hidden=false;this.text='';}
  get isConnected(){return !this.removed;}
  get textContent(){return this.text+this.children.map(e=>e.textContent).join('');}
  set textContent(v){this.text=String(v);this.children=[];}
  append(...es){for(const e of es){e.parentElement=this;this.children.push(e);}}appendChild(e){this.append(e);return e;}replaceChildren(...es){this.children=[];this.text='';this.append(...es);}
  setAttribute(name,value){this[name]=value;}getAttribute(name){return this[name]??null;}addEventListener(){}removeEventListener(){}focus(){}remove(){this.removed=true;if(this.parentElement)this.parentElement.children=this.parentElement.children.filter(e=>e!==this);}
  contains(element){return this===element||this.children.some(child=>child.contains(element));}
  attachShadow(){return this.shadow=new Element();}
  querySelectorAll(selector){const match=e=>selector.startsWith('.')?(e.className||'').split(' ').includes(selector.slice(1)):e.tag===selector;return this.children.flatMap(e=>[...(match(e)?[e]:[]),...e.querySelectorAll(selector)]);}
  querySelector(selector){return this.querySelectorAll(selector)[0]||null;}
}
function setup(score=36,random=Math.random,development=false){
  const model=new Model(),players=[0,1].map(i=>({pts:i?score:0,penalty:0,brk:0,scoreCount:0,shootingCount:0,clearScores(){this.pts=this.penalty=this.brk=this.scoreCount=this.shootingCount=0;}}));model._players=players;model._gState=4;
  const bs=[0,1,2,3,4,5,6,7].map((n,i)=>({index:i,number:n,active:true,radius:.02625,v:{x:0,y:0,z:0},position:{x:n===0?-.8:n===1?.8:(i-4)*.1,y:.90625,z:n<=1?0:.5},syncStates(){this.states={position:{...this.position}};}}));
  for(const b of bs){b.spot={...b.position};b.mass=.14;b.rfDir={x:0,y:0,z:0};b.peneOffset={x:0,y:0,z:0};}
  const world={nAwakened:0,evolution:1,serialize(){return {balls:bs.map(b=>({index:b.index,active:b.active,position:{...b.position}}))};},restore(serial){for(const b of serial.balls){Object.assign(bs[b.index],{active:b.active,position:{...b.position}});}},internalStep(){},__internalStep__(){},predict(){},touchPresolveHandler(){}};
  // Native World copies this entry reference when the environment is rebuilt.
  world.internalStep=world.__internalStep__;
  world.solver={solveContact(c){for(const [b,delta]of [[c.bi,c.deltaI],[c.bj,c.deltaJ]])if(delta)for(const axis of ['x','y','z'])b.v[axis]+=delta[axis]||0;}};
  const sim={_world:world,_nPhxAwakened:0,nAwakened:0,evolution:1,ballRadius:.02625,result:{pottedIndices:[],outOfBoundsIndices:[]},getBalls:()=>bs,getBallAtIndex:i=>bs[i],getCueBallPosition:()=>bs[0].position,stroke(velocity){if(velocity)Object.assign(bs[0].v,velocity);},clearResult(){this.result.pottedIndices=[];this.result.outOfBoundsIndices=[];},save(){},reset(){this.clearResult();return this;}};
  Object.assign(sim,{spotY:.90625,ground:{centerPosition:{x:0,z:0},size:{x:3.5938,z:1.7942},edges:[{va:{x:-1.7969,z:-.8966}},{va:{x:1.7969,z:.8966}}]},sidePolyGroups:{polys:[]},
    respotIndexXYZ(i,x,y,z){bs[i].active=true;bs[i].position={x,y,z};},respotIndexDefault(i){this.resetBallPosition(bs[i],bs[i].spot);},resetBallPosition(b,p){b.active=Boolean(p);if(p)b.position={...p};},touchBalls(i,p){return bs.some(b=>b.active&&b.index!==i&&Math.hypot(p.x-b.position.x,p.z-b.position.z)<2*b.radius);}});
  model._locRef={_liveRespot(){},_liveRespotCueBall(){},resetGContext(ctx){ctx.ballOn=2;ctx.inHand=0;}};
  Object.assign(model._locRef,{_dArea:{_center:{x:-1.04},_radius:.29},intersectionRayValidRegionPlane(origin,dir,out){Object.assign(out,origin);return true;},projectionInSideValidRegion(x){return x<=-1;},projectionOnTable(x,y,z){return Math.abs(x)<=1.7969&&Math.abs(z)<=.8971&&Math.abs(x)+Math.abs(z)<=2.6617;}});
  let endings=0;model.on('response',()=>{if(model._gContext.ballOn===0)endings++;});
  const fpc={_gPlayerIndex:0,get gPlayerIndex(){return this._gPlayerIndex;},gotoState0(){this._state=0;},gotoState1(){this._state=1;},markForceUpdate(){}},g={_model:model,_simulator:sim,_fpc:fpc,_playerCtls:[fpc,{gPlayerIndex:1,deactivate(){},release(){}}],_paused:false,_gView:{canvas:{focus(){}},syncBalls(){}},_movieClip:{erase(){}},_uiLayer:{closeMessage(){}}};
  for(const ctl of g._playerCtls){ctl.getStrokeVars=()=>[0,0,0,0,0,0,0,0];ctl.strokePower=.3;}
  g._gView.playArea={pockets:[]};
  Object.assign(model._locRef._dArea,{_arcDir:{x:-1,z:0},_diameterDir:{x:0,z:1}});
  Object.assign(g._gView,{showRespotIcons(){},requireRender(){},_respotIcon0:{alpha:0}});
  Object.assign(g._gView.canvas,{addEventListener(){},removeEventListener(){}});
  g._subControl={inHand:{name:'inHand',_closeTip(){},_showTip(){},_onActvate(){}},gaming:{name:'gaming'}};
  g._activateSubControl=function(name){this._activeSubControl=this._subControl[name];this._activeSubControl._onActvate?.();};
  g._onModelResponse=function(){const ctx=model._gContext;this._activateSubControl(ctx.playerIndex===fpc.gPlayerIndex&&ctx.inHand===2?'inHand':'gaming');};model.on('response',()=>g._onModelResponse());
  const app={constructor:{VERSION:'0.1.0.03152018'},_controllers:{game:g},_currentController:g,onCurrentControllerStateChanged(){}};
  let renderingScale=0.75;
  class Canvas { getContext(){} }
  const nativeGetContext=Canvas.prototype.getContext;
  app._engine={webGLVersion:2,_gl:{getContextAttributes:()=>({antialias:true})},getCaps:()=>({timerQuery:null}),
    getGlInfo:()=>({renderer:'test',vendor:'test',version:'test'}),getRenderingCanvas:()=>({clientWidth:1280,clientHeight:720}),
    getHardwareScalingLevel:()=>renderingScale,setHardwareScalingLevel:value=>{renderingScale=value;},getRenderWidth:()=>1280/renderingScale,getRenderHeight:()=>720/renderingScale};
  let nextFrame=0;const animationFrames=new Map();
  const events=new EventTarget();
  const window={performance,location:{hostname:'example.com'},HTMLCanvasElement:Canvas,
    localStorage:{getItem:key=>key==='pcol-render-quality'?'native-noaa':null},
    addEventListener:events.addEventListener.bind(events),removeEventListener:events.removeEventListener.bind(events),
    requestAnimationFrame:callback=>{animationFrames.set(++nextFrame,callback);return nextFrame;},cancelAnimationFrame:id=>animationFrames.delete(id),
    ResizeObserver:class{observe(){}disconnect(){}}},document={documentElement:new Element(),createElement:tag=>new Element(tag)};
  const integration=fs.readFileSync(require.resolve('../src/integration.js'),'utf8').replaceAll('__PCOL_VERSION__',JSON.stringify(version))
    .replaceAll('__PCOL_DEVELOPMENT__',String(development)).replaceAll('__PCOL_BUILD_ID__','"test"');
  const celebrations=[];
  let editorOptions,paletteVisible=false;
  let compiled=0;
  const trial={create:({isReady,getRules})=>({setPacing(){},snapshot(){assert.equal(isReady(),true);return {balls:bs.map(b=>({i:b.index,n:b.number,active:b.active,r:b.radius,...b.position})),rules:getRules()};},compile(){compiled++;return {stroke:[1,2,3,4,5,6,7,8]};}})};
  let jumpEvaluations=0,adjudications=0;
  const decision={create:options=>({...require('../src/decision-client').create(options),analyzeStroke:input=>Promise.resolve().then(()=>require('../src/stroke-analysis').analyze(input))})};
  const countedCore={...core,evaluateJump(...args){jumpEvaluations++;return core.evaluateJump(...args);},adjudicate(...args){adjudications++;return core.adjudicate(...args);}};
  vm.runInNewContext(integration,{PCOLUIStyle:require('../src/ui-style'),PCOLTableHUD:require('../src/table-hud'),PCOLTurnCue:require('../src/turn-cue'),PCOLDialogUI:require('../src/dialog-ui'),window,document,performance,setTimeout,clearTimeout,Math:Object.assign(Object.create(Math),{random}),PCOLDecisionClient:decision,PCOLPlayerProfileStore:{createBrowser:()=>({get:()=>null,ready:Promise.resolve(null),save(){},getStatus:()=>({}),dispose(){}})},PCOLTrial:trial,PCOLShotIntent:require('../src/shot-intent'),PCOLFrameResult:require('../src/frame-result'),PCOLCore:countedCore,PCOLShotTrace:require('../src/shot-trace'),PCOLLocalOpponent:require('../src/local-ai-opponent'),PCOLTurnManager:require('../src/turn-manager'),PCOLTurnOptions:require('../src/turn-options'),PCOLSearchGeometry:require('../src/search-geometry'),PCOLTacticalPolicy:require('../src/tactical-policy'),PCOLTacticalBrain:require('../src/tactical-brain'),PCOLShotSkill:require('../src/shot-skill'),PCOLPractice:{...practice,createEditor:options=>{editorOptions=options;return{update(){},setVisible(v){paletteVisible=v;},destroy(){paletteVisible=false;}};}},PCOLCelebration:{create:()=>({show:data=>celebrations.push(data),clear(){},destroy(){}})},console});
  const s=window.PCOLPatch.attach(app,{c:{}}),api=window.PCOLPatch;
  function stroke({player=1,pot=false,miss=false}={}){
    model._gContext.playerIndex=player;if(s.hotseat)model._response(sim);assert.equal(model.reportPlayerStroke(player),true);
    const q=bs[0].position;s.shot.trace=[{t:0,...q},{t:1,...q}];
    if(!miss)s.shot.contacts=[{t:0,ballIndex:1,evolution:1,...q,legal:true}];
    if(pot){bs[1].active=false;sim.result.pottedIndices.push(1);}
    assert.equal(model.reqRoundResult(sim),model);
  }
  const buttons=()=>{const panel=s.shadow.querySelector('.panel');return panel?.querySelector('.choices')?.children||[];};
  const foulButtons=()=>s.ui['foul-options'].querySelector('.choices')?.children||[];
  const paint=()=>{const frames=[...animationFrames.values()];animationFrames.clear();for(const callback of frames)callback();};
  return {s,api,g,model,sim,players,events,stroke,nativeGraphicsUntouched:()=>Canvas.prototype.getContext===nativeGetContext&&renderingScale===0.75,buttons,foulButtons,celebrations,animationFrames,paint,rulingCounts:()=>({jumpEvaluations,adjudications}),compiled:()=>compiled,editor:()=>editorOptions,paletteVisible:()=>paletteVisible,endings:()=>endings};
}

test('a turn cue retires on table input or timeout and stays quiet through repeated renders and menus',context=>{
  context.mock.timers.enable({apis:['setTimeout']});
  const t=setup(0),ctx=t.model._gContext,cue=t.s.shadow.querySelector('.turn-cue');
  const render=()=>t.s.app.onCurrentControllerStateChanged();
  const state=()=>cue.getAttribute('data-state');
  assert.equal(state(),'quiet'); // The opponent starts.
  Object.assign(ctx,{playerIndex:0,inHand:2});render();
  assert.equal(state(),'visible');assert.equal(cue.querySelector('.cue-line').textContent,'Ball in hand · D');
  const action=new Event('pointerdown',{cancelable:true});t.events.dispatchEvent(action);
  assert.equal(action.defaultPrevented,false);assert.equal(state(),'leaving');
  render();assert.equal(state(),'leaving');
  t.g._uiLayer._activeBoxStack=[{}];render();assert.equal(state(),'quiet');
  t.g._uiLayer._activeBoxStack=[];render();assert.equal(state(),'quiet');
  ctx.nRounds++;ctx.inHand=0;render();assert.equal(state(),'visible');
  context.mock.timers.tick(1800);assert.equal(state(),'leaving');
  ctx.nRounds++;render();assert.equal(state(),'visible');
  assert.equal(t.model.reportPlayerStroke(0),true);assert.equal(state(),'quiet');
  t.api.uninstall();
});

test('foul appeal pauses before committing points, allows one review and commits the corrected verdict once',async()=>{
  const t=setup(0,Math.random,true);let reviews=0;
  t.s.opponent={getStatus:()=>({enabled:true}),reset(){}};t.s.ensureAITurn=()=>false;
  t.g._fpc.getStrokeVars=()=>[0,0,0,1,0,0,20,.005];
  const corrected=core.adjudicate({ballOn:2,balls:t.sim.getBalls().map(b=>({i:b.index,n:b.number,active:b.active,...b.position})),firstHits:[1]});
  const client=t.s.getLocalAI();t.s.getLocalAI=()=>({...client,reviewRuling:async()=>{reviews++;return {status:'corrected',result:corrected,jump:{foul:false},firstHits:[1],reason:'corrected'};}});
  t.stroke({player:0,miss:true});assert.equal(t.model._gContext.nRounds,0);assert.equal(t.players[0].penalty,0);
  const appeal=t.buttons().find(b=>b.textContent==='Appeal');await appeal.onclick();await appeal.onclick();assert.equal(reviews,1);
  const resume=t.buttons().find(b=>b.textContent==='Continue');resume.onclick();resume.onclick();
  assert.equal(t.model._gContext.nRounds,1);assert.equal(t.players[0].penalty,0);assert.equal(t.s.lastResult.foulCode,0);
  assert.deepEqual(t.rulingCounts(),{jumpEvaluations:1,adjudications:1});
});

test('AI fouls commit immediately and offer normal foul choices without an appeal confirmation',()=>{
  const t=setup(0);t.s.opponent={getStatus:()=>({enabled:true}),verifyStroke:()=>true,reset(){}};
  t.stroke({player:1,miss:true});
  assert.equal(t.players[1].penalty,-4);assert.equal(t.model._gContext.nRounds,1);
  assert.ok(t.s.pending);assert.ok(t.foulButtons().some(b=>b.textContent.includes('Play On')));
  assert.ok(!t.buttons().some(b=>b.textContent==='Appeal'||b.textContent==='Accept'));
  assert.deepEqual(t.rulingCounts(),{jumpEvaluations:1,adjudications:1});
});

test('late stroke analysis updates the completed frame stats without changing the new game',async()=>{
  const t=setup(0,Math.random,true),client=t.s.getLocalAI();let resolve;
  t.s.getLocalAI=()=>({...client,analyzeStroke:()=>new Promise(r=>resolve=r)});
  t.stroke({pot:true});const stats=t.s.resultStats;
  t.model._onResetResponse(t.sim,false,0,0);
  assert.notEqual(t.s.resultStats,stats);
  resolve({intent:{route:{targetIndex:1},range:'long'},potSuccess:true,snookered:false,planCompliance:null});
  await new Promise(r=>setImmediate(r));
  assert.equal(stats.snapshot()[1].pots,1);assert.equal(t.s.resultStats.snapshot()[1].pots,0);
});

test('old graphics preferences leave native rendering intact and ordinary play starts no match recorder',()=>{
  const t=setup(0,Math.random,true);
  assert.equal(t.s.shadow.querySelector('.graphics'),null);
  assert.equal(t.s.ui.recording.getAttribute('role'),'switch');
  assert.equal(t.api.profile.getStatus().recording,true);
  assert.equal(t.s.shadow.querySelector('.mark'),null);
  assert.equal(t.api.graphics,undefined);
  assert.equal(t.api.recording,undefined);
  t.stroke({pot:true});
  assert.equal(t.nativeGraphicsUntouched(),true);
});

test('AI status notifications coalesce without synchronous panel measurement',()=>{
  const t=setup(0);let measurements=0;
  t.s.panelPosition={x:16,y:14};t.s.shadow.querySelector('.bar').getBoundingClientRect=()=>{measurements++;return {width:300,height:40};};
  t.s.getOpponent().setEnabled(true);t.s.getOpponent().setEnabled(false);
  assert.equal(t.animationFrames.size,1);assert.equal(measurements,0);
  const callbacks=[...t.animationFrames.values()];t.animationFrames.clear();for(const callback of callbacks)callback();
  assert.equal(measurements,0);assert.equal(t.s.renderFrame,null);
  t.s.getOpponent().setEnabled(true);assert.equal(t.animationFrames.size,1);t.api.uninstall();assert.equal(t.animationFrames.size,0);
});

test('a human can inspect the table, aim, reopen the foul options, and commit takeover only on an accepted stroke',()=>{
  const t=setup(0);t.stroke({miss:true});
  const p=t.s.pending,ui=t.s.ui;
  assert.ok(p);assert.equal(t.s.modal,false);assert.equal(t.g._paused,false);
  assert.equal(t.g._activeSubControl.name,'gaming');assert.equal(ui['foul-options'].hidden,false);
  t.g._fpc.gotoState1();t.foulButtons()[0].onclick();
  assert.equal(t.s.pending,p);assert.equal(t.g._fpc._state,1);assert.equal(ui['foul-options'].hidden,true);
  ui['foul-toggle'].onclick();assert.equal(ui['foul-options'].hidden,false);assert.equal(t.g._fpc._state,1);
  assert.equal(t.model.reportPlayerStroke(1),false);assert.equal(t.s.pending,p);
  let responses=0;t.model.on('response',()=>responses++);const count=t.players[0].shootingCount;
  assert.equal(t.model.reportPlayerStroke(0),true);
  assert.equal(responses,0);assert.equal(t.s.pending,null);assert.equal(t.players[0].shootingCount,count+1);assert.equal(t.g._fpc._state,1);
});

test('the foul options show a free ball before takeover and carry a nomination through an accepted shot',()=>{
  const t=setup(0);t.sim.getBallAtIndex(3).position={x:0,y:t.sim.spotY,z:0};t.stroke({miss:true});
  assert.equal(t.s.freeBallAvailable,true);assert.equal(t.s.ui['rule-banner'].hidden,false);assert.equal(t.s.ui['free-rule'].hidden,false);assert.equal(t.s.ui['free-tag'].textContent,'FREE BALL');
  const p=t.s.pending;
  assert.equal(t.model.reportPlayerStroke(0),false);assert.equal(t.s.pending,p);
  const blue=t.buttons().find(b=>b.getAttribute('aria-label')==='Blue');assert.ok(blue);blue.onclick();
  assert.equal(t.s.pending,p);assert.equal(t.model.getContext('ballOn'),32);
  assert.equal(t.model.reportPlayerStroke(0),true);assert.equal(t.s.shot.before.freeBallNominee,5);
  assert.equal(t.s.pending,null);
});

test('after inspecting and placing White in the D, play-again restores the post-foul hand to the offender',()=>{
  const t=setup(0);t.s.hotseat=true;t.model._gContext.playerIndex=1;t.model._response(t.sim);
  t.model._locRef._liveRespotCueBall=sim=>sim.respotIndexXYZ(0,-1.15,sim.spotY,.15);
  assert.equal(t.model.reportPlayerStroke(1),true);
  const cue=t.sim.getBallAtIndex(0);t.s.shot.trace=[{t:0,...cue.position},{t:1,...cue.position}];
  t.sim.result.pottedIndices=[0];t.model.reqRoundResult(t.sim);
  assert.equal(t.model._gContext.inHand,2);assert.ok(t.s.pending);
  t.model.reqRespotCueball({x:-1.1,y:t.sim.spotY,z:-.1},t.sim);assert.equal(t.model._gContext.inHand,1);
  t.api.resolveFoul('again');
  assert.equal(t.model._gContext.inHand,2);assert.equal(t.model._gContext.playerIndex,1);
  assert.equal(t.g._activeSubControl.name,'inHand');assert.deepEqual(cue.position,{x:-1.15,y:t.sim.spotY,z:.15});assert.equal(t.s.freeBallAvailable,false);
});

test('pink respot hook preserves own and alternate spots before using the top-side line',()=>{
  for(const scenario of ['own','alternate','line']){
    const t=setup(0),bs=t.sim.getBalls(),pink=bs.find(b=>b.number===6),green=bs.find(b=>b.number===3);
    Object.assign(t.sim.ground,{centerPosition:{x:0},size:{x:3.5938}});
    t.sim.resetBallXYZ=(b,x,y,z)=>{b.active=true;b.position={x,y,z};};
    t.sim.respotIndexDefault=i=>t.sim.resetBallPosition(bs[i],bs[i].spot);
    pink.active=false;pink.spot={x:.86,y:.90625,z:0};
    if(scenario!=='own')bs.push({index:bs.length,number:1,active:true,radius:.02625,position:{x:.885,y:.90625,z:0}});
    if(scenario==='alternate')green.active=false;
    t.model._locRef._liveRespotColorBalls([pink],t.sim);
    if(scenario==='own')assert.deepEqual(pink.position,pink.spot);
    else if(scenario==='alternate')assert.deepEqual(pink.position,green.spot);
    else{assert.ok(pink.position.x>pink.spot.x);assert.equal(pink.position.z,0);}
  }
});

test('3D practice placement moves the selected colour across the table, rejects overlaps and cancels cleanly',()=>{
  const t=setup(0);t.players.splice(1);t.s.practice='custom';Object.assign(t.model._gContext,{ballOn:65535,playerIndex:0});
  const before=t.sim._world.serialize();assert.equal(t.api.editPractice(),true);assert.equal(t.g._paused,false);
  t.editor().onSelect(5);const pos={x:1.2,y:.90625,z:0};
  assert.equal(t.model.isValidInHandPositionUnderRay(pos,{},t.sim,{}),true);
  assert.equal(t.model.reqRespotCueball(pos,t.sim),true);assert.deepEqual(t.sim.getBallAtIndex(5).position,pos);
  const lip={x:1.75,y:.90625,z:-.83};
  assert.equal(t.model.isValidInHandPositionUnderRay(lip,{},t.sim,{}),true);
  assert.equal(t.model.reqRespotCueball(lip,t.sim),true);assert.deepEqual(t.sim.getBallAtIndex(5).position,lip);
  const pocket={x:1.78,y:.90625,z:-.89};
  assert.equal(t.model.isValidInHandPositionUnderRay(pocket,{},t.sim,{}),false);
  assert.equal(t.model.reqRespotCueball(pocket,t.sim),false);
  assert.deepEqual(t.sim.getBallAtIndex(0).position,before.balls[0].position);assert.equal(t.g._activeSubControl.name,'inHand');
  assert.equal(t.model.reqRespotCueball(t.sim.getBallAtIndex(0).position,t.sim),false);assert.equal(t.model.reportPlayerStroke(0),false);
  t.editor().onCancel();assert.equal(t.s.placement,null);assert.deepEqual(t.sim._world.serialize(),before);assert.equal(t.g._activeSubControl.name,'gaming');
  assert.equal(t.model.isValidInHandPositionUnderRay(pos,{},t.sim,{}),false);
});

test('3D practice placement commits a new layout and clears prior shot retry statistics',()=>{
  const t=setup(0);t.players.splice(1);t.s.practice='custom';Object.assign(t.model._gContext,{ballOn:65535,playerIndex:0});
  t.players[0].pts=20;t.s.practiceBefore={};t.api.editPractice();t.editor().onSelect(7);
  t.model.reqRespotCueball({x:1.3,y:.90625,z:.2},t.sim);t.g._fpc.gotoState1();
  assert.equal(t.s.placement,null);assert.equal(t.s.practiceBefore,null);assert.equal(t.players[0].pts,0);
  assert.equal(t.s.practiceLayout.find(b=>b.n===7).x,1.3);assert.equal(t.g._activeSubControl.name,'gaming');
});

test('practice controls hide on aim, return after the stroke, and select a colour without a separate edit button',()=>{
  const t=setup(0);t.players.splice(1);t.s.practice='custom';Object.assign(t.model._gContext,{ballOn:65535,playerIndex:0});
  t.api.editPractice();assert.equal(t.paletteVisible(),true);
  t.g._fpc.gotoState1();assert.equal(t.paletteVisible(),false);assert.equal(t.s.shadow.querySelector('.bar').hidden,true);assert.equal(t.s.placement,null);
  t.stroke({player:0,pot:true});assert.equal(t.paletteVisible(),true);assert.equal(t.s.ui.retry.hidden,false);assert.equal(t.s.ui['hud-copy'].hidden,true);
  assert.equal(t.s.placement,null);assert.equal(t.api.getStatus().canRetryPractice,true);
  const retry=t.s.practiceBefore;t.editor().onSelect(7);assert.equal(t.s.placement.selectedIndex,7);assert.equal(t.s.practiceBefore,retry);
  t.editor().onCancel();assert.equal(t.paletteVisible(),true);assert.equal(t.s.practiceBefore,retry);assert.equal(t.model._gContext.nRounds,1);
  t.api.uninstall();assert.equal(t.paletteVisible(),false);
});

test('a century is celebrated on the scoring stroke once, never on response or foul',()=>{
  const t=setup(0);t.players[1].brk=99;t.stroke({pot:true});
  assert.equal(t.celebrations.length,1);assert.equal(t.celebrations[0].breakScore,100);
  t.model._response(t.sim);assert.equal(t.celebrations.length,1);
  t.model._gContext.ballOn=2;t.sim.getBallAtIndex(1).active=true;t.sim.clearResult();t.stroke({pot:true});
  assert.equal(t.players[1].brk,101);assert.equal(t.celebrations.length,1);
  const foul=setup(0);foul.players[1].brk=99;foul.stroke({miss:true});assert.equal(foul.celebrations.length,0);
});

test('147 and 155 get their own celebration on the final black, without calling 148 a maximum',()=>{
  for(const before of [140,141,148]){
    const t=setup(0);t.players[1].brk=before;
    for(const b of t.sim.getBalls())if(b.number>0&&b.number!==7)b.active=false;
    t.model._gContext.ballOn=128;
    assert.equal(t.model.reportPlayerStroke(1),true);
    const q=t.sim.getCueBallPosition();
    t.s.shot.trace=[{t:0,...q},{t:1,...q}];t.s.shot.contacts=[{ballIndex:7,evolution:1,...q}];
    t.sim.getBallAtIndex(7).active=false;t.sim.result.pottedIndices=[7];t.model.reqRoundResult(t.sim);
    const after=before+7;
    assert.equal(t.players[1].brk,after);
    assert.equal(t.celebrations.length,after===148?0:1);
    if(after!==148)assert.equal(t.celebrations[0].breakScore,after);
    t.model._response(t.sim);assert.equal(t.celebrations.length,after===148?0:1);
  }
});

test('standard practice retries a pot or foul with the entire table and score counters restored',()=>{
  for(const miss of [false,true]){
    const t=setup(0);t.players.splice(1);t.s.practice='standard';t.model._gContext.playerIndex=0;t.model._gContext.inHand=0;
    Object.defineProperty(t.players[0],'maxbrk',{get(){return this._maxBrk;}});t.players[0]._maxBrk=99;t.players[0].brk=99;
    const context={...t.model._gContext},cue={...t.sim.getBallAtIndex(0).position};
    t.stroke({player:0,pot:!miss,miss});t.paint();t.sim.getBallAtIndex(0).position.x+=.2;
    assert.equal(t.api.getStatus().canRetryPractice,true);assert.equal(t.s.shadow.querySelector('.retry').disabled,false);
    assert.equal(t.api.retryPractice(),true);assert.deepEqual(t.model._gContext,context);assert.deepEqual(t.sim.getBallAtIndex(0).position,cue);
    assert.equal(t.sim.getBallAtIndex(1).active,true);assert.equal(t.players[0].pts,0);assert.equal(t.players[0].penalty,0);assert.equal(t.players[0].brk,99);assert.equal(t.players[0].maxbrk,99);assert.equal(t.players[0].shootingCount,0);
    assert.equal(t.api.retryPractice(),false);assert.equal(t.model.reportPlayerStroke(0),true);assert.equal(t.api.retryPractice(),false);
  }
});

test('free practice leaves potted targets off the table and can retry consecutive shots',()=>{
  const t=setup(0);t.players.splice(1);t.s.practice='custom';t.model._gContext.playerIndex=0;t.model._gContext.ballOn=65535;
  for(let attempt=0;attempt<2;attempt++){
    t.stroke({player:0,pot:true});assert.equal(t.sim.getBallAtIndex(1).active,false);assert.equal(t.s.shot,null);
    assert.equal(t.api.getStatus().lastResult.pottedCount,1);assert.equal(t.players[0].pts,0);assert.equal(t.model._gContext.ballOn,65535);
    assert.equal(t.api.retryPractice(),true);assert.equal(t.sim.getBallAtIndex(1).active,true);assert.equal(t.model._gContext.nRounds,0);
  }
});

test('the final black in solo practice remains retryable after frame completion',()=>{
  const t=setup(0);t.players.splice(1);t.s.practice='standard';Object.assign(t.model._gContext,{playerIndex:0,ballOn:128,inHand:0});
  for(const b of t.sim.getBalls())if(b.number>0&&b.number!==7)b.active=false;
  assert.equal(t.model.reportPlayerStroke(0),true);const q=t.sim.getBallAtIndex(0).position;
  t.s.shot.trace=[{t:0,...q},{t:1,...q}];t.s.shot.contacts=[{ballIndex:7,evolution:1,...q}];
  t.sim.getBallAtIndex(7).active=false;t.sim.result.pottedIndices=[7];t.model.reqRoundResult(t.sim);
  assert.equal(t.model._gContext.ballOn,0);assert.equal(t.model.reportPlayerStroke(0),false);assert.equal(t.api.retryPractice(),true);
  assert.equal(t.model._gContext.ballOn,128);assert.equal(t.sim.getBallAtIndex(7).active,true);assert.equal(t.players[0].pts,0);
});

test('practice placement uses the native cloth boundary, allowing the pocket lip but rejecting overlap and off-table positions',()=>{
  const b={i:0,n:0,active:true,x:0,z:0,r:.02625},red={...b,i:1,n:1,x:.0525};
  const bounds={contains:(x,z)=>Math.abs(x)<=1.7969&&Math.abs(z)<=.8971&&Math.abs(x)+Math.abs(z)<=2.6617};
  assert.equal(practice.placementError([b],red,bounds),'');
  assert.match(practice.placementError([b],{...red,x:.04},bounds),/Overlaps/i);
  assert.equal(practice.placementError([b],{...red,x:1.75,z:-.83},bounds),'');
  assert.match(practice.placementError([b],{...red,x:1.81},bounds),/stay on the cloth/i);
  assert.match(practice.placementError([b],{...red,x:1.78,z:-.89},bounds),/stay on the cloth/i);
});
test('one over at handover shows a non-modal HUD card, permits aiming, and auto-continues on direct stroke',()=>{
  const t=setup();t.stroke();
  assert.equal(t.api.getStatus().concession.excess,1);assert.equal(t.s.modal,false);assert.equal(t.g._paused,false);
  assert.equal(t.s.ui['concession-panel'].hidden,false);assert.equal(t.s.ui['hud-phase'].textContent,'SNOOKERS REQUIRED');
  t.g._fpc.gotoState1();assert.equal(t.g._fpc._state,1);
  t.s.ui['concession-continue'].onclick();
  assert.equal(t.s.ui['concession-panel'].hidden,true);assert.equal(t.s.ui.concede.hidden,false);assert.equal(t.players[1].pts,36);
  assert.equal(t.model.reportPlayerStroke(0),true);assert.equal(t.api.getStatus().concession.available,false);
  const direct=setup();direct.stroke();assert.equal(direct.s.ui['concession-panel'].hidden,false);
  assert.equal(direct.model.reportPlayerStroke(0),true);assert.equal(direct.s.ui['concession-panel'].hidden,true);
  assert.equal(direct.api.getStatus().concession.available,false);
});
test('not over and an uninterrupted scoring break never prompt concession',()=>{
  const t=setup(35);t.stroke();assert.equal(t.s.modal,false);assert.equal(t.s.ui['concession-panel'].hidden,true);assert.equal(t.api.getStatus().concession.available,false);
  const scoring=setup(55);scoring.stroke({pot:true});assert.equal(scoring.model._gContext.playerIndex,1);assert.equal(scoring.s.modal,false);assert.equal(scoring.api.getStatus().concession.available,false);
});
test('foul pending prioritizes foul choices while keeping HUD concession available and never blocking a takeover stroke',()=>{
  const t=setup(40);t.stroke({miss:true});
  assert.ok(t.s.pending);assert.equal(t.s.ui['foul-options'].hidden,false);assert.equal(t.s.ui['concession-panel'].hidden,true);
  assert.equal(t.api.getStatus().concession.available,true);assert.equal(t.s.ui.concede.hidden,false);
  assert.equal(t.model.reportPlayerStroke(0),true);assert.equal(t.s.pending,null);assert.equal(t.s.modal,false);
  const concedeOnFoul=setup(40);concedeOnFoul.stroke({miss:true});
  concedeOnFoul.s.ui.concede.onclick();
  assert.equal(concedeOnFoul.s.pending,null);assert.equal(concedeOnFoul.api.getStatus().conceded.winnerIndex,1);
});
test('asking the offender to play again never offers the non-acting human concession',()=>{
  const t=setup(40);t.stroke({miss:true});t.api.resolveFoul('again');assert.equal(t.model._gContext.playerIndex,1);assert.equal(t.s.modal,false);assert.equal(t.api.getStatus().concession.available,false);
});
test('concession ends this frame with unchanged scores; a reset permits normal play',()=>{
  const t=setup();t.stroke();t.s.ui['concession-concede'].onclick();assert.equal(t.model._gContext.ballOn,0);assert.equal(t.endings(),1);assert.equal(t.players[0].pts,0);assert.equal(t.players[1].pts,36);assert.equal(t.api.getStatus().conceded.winnerIndex,1);assert.equal(t.g._paused,false);
  assert.equal(t.model.reportPlayerStroke(0),false);assert.equal(t.api.concede(),false);t.model._onResetResponse(t.sim,false,0,0);assert.equal(t.api.getStatus().conceded,null);assert.equal(t.s.modal,false);assert.equal(t.model.reportPlayerStroke(0),true);
});
test('repeated model responses for placing the cue do not reopen a dismissed concession card',()=>{
  const t=setup();t.stroke();t.s.ui['concession-continue'].onclick();t.model._response(t.sim);assert.equal(t.s.ui['concession-panel'].hidden,true);assert.equal(t.api.getStatus().concession.available,true);
});
test('a lagging AI does not show the human a concession card for the AI',()=>{
  const t=setup(0);t.players[0].pts=36;t.stroke({player:0});assert.equal(t.model._gContext.playerIndex,1);assert.equal(t.s.modal,false);assert.equal(t.s.ui.concede.hidden,true);assert.equal(t.s.ui['concession-panel'].hidden,true);
});

test('seventeen over ends a broken visit, while sixteen over still offers non-modal concession',()=>{
  const t=setup(52);t.stroke();assert.equal(t.model._gContext.ballOn,0);assert.equal(t.s.frameEnd.reason,'excess-threshold');
  assert.deepEqual(t.api.getStatus().score,[0,52]);assert.equal(t.s.conceded,null);assert.equal(t.endings(),1);
  const live=setup(51);live.stroke();assert.equal(live.model._gContext.ballOn,2);assert.equal(live.s.modal,false);assert.equal(live.s.ui['concession-panel'].hidden,false);
});

test('a leading break continues past seventeen over until its next non-scoring stroke',()=>{
  const t=setup(60);t.stroke({pot:true});assert.equal(t.model._gContext.ballOn,252);assert.equal(t.s.frameEnd,undefined);
  t.g._fpc._gPlayerIndex=1;
  t.s.nominatedColour=7;t.s.nominationSource='manual';t.sim.clearResult();
  assert.equal(t.model.reportPlayerStroke(1),true);finishWithContacts(t,[7]);
  assert.equal(t.model._gContext.ballOn,0);assert.equal(t.s.frameEnd.winner,1);assert.equal(t.players[1].pts,61);
});

test('a trailing player potting a low colour can cross seventeen over during their own break',()=>{
  const t=setup(48);t.sim.getBallAtIndex(1).active=false;Object.assign(t.model._gContext,{playerIndex:0,ballOn:252});
  t.s.nominatedColour=2;t.s.nominationSource='manual';assert.equal(t.model.reportPlayerStroke(0),true);
  t.sim.getBallAtIndex(2).active=false;t.sim.result.pottedIndices=[2];finishWithContacts(t,[2]);
  assert.equal(t.players[0].pts,2);assert.equal(t.s.frameEnd.winner,1);assert.equal(t.model._gContext.ballOn,0);
});

test('foul rights settle cleanly on Play On/Play Again and never abort a direct takeover stroke mid-swing',()=>{
  const survives=setup(52);survives.stroke({miss:true});assert.equal(survives.s.frameEnd,undefined);
  survives.api.resolveFoul('continue');assert.equal(survives.model._gContext.ballOn,2);assert.equal(survives.api.getStatus().concession.excess,13);
  const again=setup(56);again.stroke({miss:true});again.api.resolveFoul('again');
  assert.equal(again.s.frameEnd,undefined);assert.equal(again.model._gContext.playerIndex,1);
  const ends=setup(56);ends.stroke({miss:true});assert.ok(ends.s.pending);assert.equal(ends.s.frameEnd,undefined);
  ends.api.resolveFoul('continue');assert.equal(ends.s.pending,null);assert.equal(ends.s.frameEnd.excess,17);assert.equal(ends.model._gContext.ballOn,0);
  const directBlue=setup(56);
  for(const b of directBlue.sim.getBalls())if(b.number>=1&&b.number<=4)b.active=false;
  directBlue.players[1].pts=40;directBlue.model._gContext.ballOn=32;
  assert.equal(directBlue.model.reportPlayerStroke(1),true);finishWithContacts(directBlue,[]);
  assert.ok(directBlue.s.pending);assert.equal(directBlue.s.frameEnd,undefined);
  let roundJudgements=0;directBlue.model.on('response',r=>{if(r)roundJudgements++;});
  assert.equal(directBlue.model.reportPlayerStroke(0),true);
  assert.equal(directBlue.s.pending,null);assert.equal(directBlue.s.frameEnd,undefined);
  finishWithContacts(directBlue,[5]);
  assert.equal(directBlue.s.frameEnd.excess,17);assert.equal(directBlue.model._gContext.ballOn,0);assert.equal(roundJudgements,1);
});

test('clearing pink keeps the leaders black attempt and a missed black ends the frame',()=>{
  const t=setup(2);for(const b of t.sim.getBalls())if(b.number>0&&b.number<6)b.active=false;
  t.model._gContext.ballOn=64;assert.equal(t.model.reportPlayerStroke(1),true);
  t.sim.getBallAtIndex(6).active=false;t.sim.result.pottedIndices=[6];finishWithContacts(t,[6]);
  assert.equal(t.model._gContext.ballOn,128);assert.equal(t.s.frameEnd,undefined);
  t.sim.clearResult();assert.equal(t.model.reportPlayerStroke(1),true);finishWithContacts(t,[7]);
  assert.equal(t.s.frameEnd.reason,'black-lead');assert.equal(t.model._gContext.ballOn,0);assert.equal(t.players[1].pts,8);
});

test('a trailing player reaching the last black loses without taking a black shot',()=>{
  const t=setup(0);t.players[0].pts=20;
  for(const b of t.sim.getBalls())if(b.number>0&&b.number<6)b.active=false;
  t.model._gContext.ballOn=64;assert.equal(t.model.reportPlayerStroke(1),true);
  t.sim.getBallAtIndex(6).active=false;t.sim.result.pottedIndices=[6];finishWithContacts(t,[6]);
  assert.equal(t.s.frameEnd.winner,0);assert.equal(t.model._gContext.ballOn,0);assert.equal(t.players[1].pts,6);
});

test('AI delivers its selected shot once and remembers the actual execution',async()=>{
  const t=setup(0,Math.random,true);let resolve,calls=0,remembered=null;
  Object.assign(t.sim.ground,{centerPosition:{x:0,z:0},size:{x:3.6,z:1.8}});t.g._gView.playArea={pockets:[]};
  Object.assign(t.model._locRef._dArea,{_arcDir:{x:-1,z:0},_diameterDir:{x:0,z:1}});
  for(const b of t.sim.getBalls())b.asleep=true;
  t.s.getLocalAI=()=>({getStatus:()=>({profile:{tempo:{targetMs:.000001}}}),decide:()=>{calls++;return new Promise(r=>resolve=r);},rememberDelivery:(snapshot,candidate,shot)=>{remembered={snapshot,candidate,shot};}});
  t.api.ai.setEnabled(true);t.s.opponent.step({},()=>null,[]);
  await new Promise(r=>setImmediate(r));assert.equal(calls,1);
  const candidate={id:'chosen',targetIndex:1,skill:{angleSigma:0,powerSigma:0,verticalSigma:0},outcome:{},shot:{direction:{x:1,z:0},power:.5,vertical:0,side:0,elevation:0},stroke:[1,2,3,4,5,6,7,8]};
  resolve({candidate});await new Promise(r=>setImmediate(r));assert.equal(t.s.opponent.getStatus().phase,'ready');
  assert.equal(t.compiled(),0);
  assert.ok(t.s.opponent.step({},()=>null,[]));assert.equal(t.compiled(),1);assert.equal(calls,1);
  assert.equal(remembered.candidate.id,'chosen');assert.equal(remembered.shot.power,.5);assert.ok(remembered.snapshot.balls.length);
});

test('hot-seat hands both turns to the same controller before response listeners run',()=>{
  const t=setup(0);t.s.hotseat=true;
  const shared=t.g._playerCtls;t.g._playerCtls.push(t.g._fpc);
  t.model.on('response',()=>{assert.equal(t.g._fpc.gPlayerIndex,t.model._gContext.playerIndex);assert.equal(shared.length,1);assert.equal(shared[0],t.g._fpc);});
  t.stroke({player:0});assert.equal(t.model._gContext.playerIndex,1);
  t.stroke({player:1});assert.equal(t.model._gContext.playerIndex,0);
  assert.deepEqual(t.players.map(p=>p.shootingCount),[1,1]);assert.equal(t.g._playerCtls,shared);
});

test('hot-seat keeps a scoring player at the table and asks either player to nominate colour',()=>{
  for(const player of [0,1]){
    const t=setup(0);t.s.hotseat=true;t.stroke({player,pot:true});
    assert.equal(t.model._gContext.playerIndex,player);assert.equal(t.g._fpc.gPlayerIndex,player);assert.equal(t.players[player].pts,1);
    assert.equal(t.model.reportPlayerStroke(player),false);assert.equal(t.s.modal,true);
    const black=t.buttons().find(b=>b.getAttribute('aria-label')==='Black');assert.ok(black);black.onclick();
    assert.equal(t.model.reportPlayerStroke(player),true);assert.equal(t.s.shot.before.nominatedColour,7);
  }
});

test('hot-seat lets either incoming player decide a foul and rebinds to the restored offender',()=>{
  for(const player of [0,1]){
    const t=setup(0);t.s.hotseat=true;t.stroke({player,miss:true});
    assert.ok(t.s.pending);assert.equal(t.g._fpc.gPlayerIndex,1-player);assert.equal(t.s.modal,false);
    assert.equal(t.foulButtons()[0].getAttribute('data-action'),'continue');assert.match(t.s.ui.status.textContent,/Play on Red/);
    assert.match(t.s.ui['hud-phase'].textContent,new RegExp('P'+(2-player)));
    assert.equal(t.api.resolveFoul('restore'),true);assert.equal(t.g._fpc.gPlayerIndex,player);assert.equal(t.players[player].penalty,-4);
    assert.equal(t.model.reportPlayerStroke(player),true);
  }
});

test('hot-seat player 2 can nominate a free ball and place the cue without losing control',()=>{
  const t=setup(0);t.s.hotseat=true;t.model._gContext.playerIndex=1;t.model._gContext.inHand=2;t.model._response(t.sim);
  assert.equal(t.g._fpc.gPlayerIndex,1);t.s.freeBallAvailable=true;t.api.chooseBall();
  const blue=t.buttons().find(b=>b.getAttribute('aria-label')==='Blue');assert.ok(blue);blue.onclick();
  t.model._gContext.inHand=1;t.model._response(t.sim);assert.equal(t.g._fpc.gPlayerIndex,1);
  assert.equal(t.model.reportPlayerStroke(1),true);assert.equal(t.s.shot.before.freeBallNominee,5);
});

test('hot-seat offers the one-over concession card to player 2 and clears it on restart',()=>{
  const t=setup(0);t.s.hotseat=true;t.players[0].pts=36;t.stroke({player:0});
  assert.equal(t.g._fpc.gPlayerIndex,1);assert.equal(t.s.modal,false);assert.equal(t.s.ui['concession-panel'].hidden,false);
  assert.equal(t.s.ui['concession-deficit'].textContent,'36');
  t.s.ui['concession-concede'].onclick();assert.equal(t.api.getStatus().conceded.winnerIndex,0);assert.deepEqual(t.api.getStatus().score,[36,0]);
  t.model._onResetResponse(t.sim,false,1,0);assert.equal(t.s.hotseat,true);assert.equal(t.g._fpc.gPlayerIndex,1);assert.equal(t.model.reportPlayerStroke(1),true);
});

function autoColourFixture(){
  const t=setup(0);t.s.hotseat=true;Object.assign(t.model._gContext,{playerIndex:0,ballOn:252});
  Object.assign(t.sim.getBallAtIndex(5).position,{x:0,z:0});
  t.g._fpc.getKissDir=()=>({x:1,y:0,z:0});t.model._response(t.sim);
  return t;
}
function finishWithContacts(t,indices){
  const q=t.sim.getBallAtIndex(0).position;t.s.shot.trace=[{t:0,...q},{t:1,...q},{t:2,...q}];
  t.s.shot.contacts=indices.map((index,i)=>({t:i,evolution:i,...q,...(index==='cushion'?{kind:'cushion'}:{ballIndex:index,legal:index===5})}));
  t.model.reqRoundResult(t.sim);
}

test('auto colour is locked before the stroke; a later lucky different colour is a foul',()=>{
  const t=autoColourFixture();assert.equal(t.model.reportPlayerStroke(0),true);assert.equal(t.s.modal,false);
  assert.equal(t.s.shot.before.nominatedColour,5);assert.equal(t.s.shot.before.nominationSource,'auto');
  finishWithContacts(t,[6]);assert.equal(t.s.lastResult.score,-6);assert.ok(t.s.lastResult.foulCode&core.FOUL.FIRST_HIT);
  assert.equal(t.s.lastBefore.nominatedColour,5);
});

test('a cushion before the automatically nominated colour is not itself a foul',()=>{
  const t=autoColourFixture();assert.equal(t.model.reportPlayerStroke(0),true);
  finishWithContacts(t,['cushion',5]);assert.equal(t.s.lastResult.foulCode,0);assert.equal(t.s.lastResult.score,0);
  assert.equal(t.model._gContext.ballOn,2);assert.equal(t.model._gContext.playerIndex,1);
});

test('an uncertain aim waits for nomination without starting a stroke; manual choice overrides aim',()=>{
  const t=autoColourFixture();t.g._fpc.getKissDir=()=>({x:-1,z:0});
  assert.equal(t.model.reportPlayerStroke(0),false);assert.equal(t.s.shot,null);assert.equal(t.players[0].shootingCount,0);
  t.buttons().find(b=>b.getAttribute('aria-label')==='Black').onclick();assert.equal(t.s.shot,null);assert.equal(t.model._gState,4);
  assert.equal(t.model.reportPlayerStroke(0),true);assert.equal(t.s.shot.before.nominatedColour,7);assert.equal(t.s.shot.before.nominationSource,'manual');
});

test('no-contact penalty uses the auto nomination fixed before play',()=>{
  const t=autoColourFixture();assert.equal(t.model.reportPlayerStroke(0),true);finishWithContacts(t,[]);
  assert.equal(t.s.lastResult.score,-5);assert.equal(t.s.lastResult.ballOnUsed,5);
});

test('jump foul followed by taking over commits red, yellow, or the current clearance colour',()=>{
  for(const [on,reds,target,expected] of [[252,true,7,2],[252,false,7,4],[8,false,3,8]]){
    const t=setup(0);t.s.hotseat=true;Object.assign(t.model._gContext,{playerIndex:0,ballOn:on});
    const bs=t.sim.getBalls();bs[1].active=reds;Object.assign(bs[1].position,{x:.5,z:.5});
    Object.assign(bs[5].position,{x:0,z:0});Object.assign(bs[target].position,{x:.8,z:0});
    t.s.nominatedColour=on===252?target:null;t.model._response(t.sim);assert.equal(t.model.reportPlayerStroke(0),true);
    const snapshot=t.s.shot.before.balls;
    t.s.shot.trace=[{t:0,x:-.8,y:.90625,z:0,balls:snapshot},{t:1,x:0,y:1.1,z:0,balls:snapshot},{t:2,x:.4,y:.90625,z:0,balls:snapshot},{t:3,x:.7,y:.90625,z:0,balls:snapshot}];
    t.s.shot.contacts=[{t:3,ballIndex:target,evolution:3,x:.7,y:.90625,z:0,legal:true}];
    t.model.reqRoundResult(t.sim);assert.ok(t.s.lastResult.foulCode&core.FOUL.JUMP);assert.equal(t.s.lastResult.nextBallOn,expected);
    // The decision itself must also restore the canonical target if another
    // response or UI operation has changed context while the dialog is open.
    t.model._gContext.ballOn=252;
    t.api.resolveFoul('continue');assert.equal(t.model._gContext.playerIndex,1);assert.equal(t.g._fpc.gPlayerIndex,1);
    assert.equal(t.model._gContext.ballOn,expected);assert.equal(t.model.getContext('ballOn'),expected);assert.equal(t.s.nominatedColour,null);
  }
});

function blackFixture({scores=[33,40],hotseat=true,random=()=>0}={}){
  const t=setup(0,random);t.s.hotseat=hotseat;
  t.players.forEach((p,i)=>{p.pts=scores[i];p.brk=70;p.maxbrk=77;});
  for(const b of t.sim.getBalls())if(b.number>0)b.active=b.number===7;
  const black=t.sim.getBallAtIndex(7);
  Object.assign(t.sim.getBallAtIndex(0).position,black.spot);
  black.position={...black.spot,x:black.spot.x+.3};
  t.model._locRef._liveRespotCueBall=sim=>sim.respotIndexXYZ(0,-1.1,sim.spotY,0);
  Object.assign(t.model._gContext,{ballOn:128,playerIndex:0});t.model._response(t.sim);
  return t;
}
function blackStroke(t,{player=0,pot=false,foul=false,cuePotted=false}={}){
  t.sim.clearResult();assert.equal(t.model._gContext.playerIndex,player);
  assert.equal(t.model.reportPlayerStroke(player),true);
  const q=t.sim.getCueBallPosition();t.s.shot.trace=[{t:0,...q},{t:1,...q}];
  t.s.shot.contacts=foul?[]:[{t:0,ballIndex:7,evolution:1,...q,legal:true}];
  if(pot){t.sim.getBallAtIndex(7).active=false;t.sim.result.pottedIndices=[7];}
  if(cuePotted){t.sim.getBallAtIndex(0).active=false;t.sim.result.pottedIndices.push(0);}
  t.model.reqRoundResult(t.sim);
}
test('potting final Black and cue ball at 40-35 awards the frame to the opponent',()=>{
  const t=blackFixture({scores:[40,35]});
  blackStroke(t,{pot:true,cuePotted:true});
  assert.deepEqual(t.api.getStatus().score,[40,42]);
  assert.equal(t.endings(),1);assert.equal(t.model._gContext.ballOn,0);
  assert.equal(t.s.blackDecider,null);assert.equal(t.s.modal,false);
});
test('tied final Black pot re-spots both balls and lets the draw winner pass first play',()=>{
  const t=blackFixture();blackStroke(t,{pot:true});
  assert.deepEqual(t.api.getStatus().score,[40,40]);assert.equal(t.endings(),0);assert.equal(t.s.modal,true);
  assert.equal(t.model.reportPlayerStroke(0),false);assert.equal(t.s.blackDecider.drawWinnerIndex,0);
  assert.equal(t.sim.getBallAtIndex(7).active,true);assert.deepEqual(t.sim.getBallAtIndex(7).position,t.sim.getBallAtIndex(7).spot);
  assert.equal(t.sim.getCueBallPosition().x,-1.1);assert.deepEqual(t.players.map(p=>p.brk),[0,0]);assert.deepEqual(t.players.map(p=>p.maxbrk),[77,77]);
  t.buttons()[1].onclick();assert.equal(t.model._gContext.playerIndex,1);assert.equal(t.g._fpc.gPlayerIndex,1);
  assert.equal(t.model._gContext.ballOn,128);assert.equal(t.model._gContext.inHand,2);assert.equal(t.g._activeSubControl.name,'inHand');
  t.model.reqRespotCueball({x:-1.2,y:t.sim.spotY,z:0},t.sim);assert.equal(t.sim.getCueBallPosition().x,-1.2);assert.equal(t.model._gContext.inHand,1);
});
test('a final Black foul can tie the scores; a later decider foul immediately loses the frame',()=>{
  const t=blackFixture({scores:[40,33]});blackStroke(t,{foul:true});
  assert.deepEqual(t.api.getStatus().score,[40,40]);assert.equal(t.s.pending,null);assert.equal(t.endings(),0);
  t.buttons()[0].onclick();blackStroke(t,{foul:true});
  assert.deepEqual(t.api.getStatus().score,[40,47]);assert.equal(t.model._gContext.ballOn,0);assert.equal(t.model._gContext.inHand,0);
  assert.equal(t.s.blackDecider,null);assert.equal(t.s.pending,null);assert.equal(t.s.modal,false);assert.equal(t.endings(),1);
});
test('a legal non-pot continues the respotted Black, then a pot wins without extending the old break',()=>{
  const t=blackFixture();blackStroke(t,{pot:true});t.buttons()[0].onclick();
  blackStroke(t);assert.equal(t.endings(),0);assert.equal(t.model._gContext.playerIndex,1);assert.equal(t.g._fpc.gPlayerIndex,1);
  t.paint();assert.equal(t.model._gContext.ballOn,128);assert.match(t.s.shadow.querySelector('.cue-line').textContent,/Re-spotted Black/);
  blackStroke(t,{player:1,pot:true});assert.equal(t.endings(),1);assert.deepEqual(t.api.getStatus().score,[40,47]);assert.equal(t.players[1].brk,7);
});
test('a non-tied final Black foul ends normally and a non-scoring stroke cannot trigger a draw',()=>{
  const t=blackFixture({scores:[41,33]});blackStroke(t,{foul:true});assert.equal(t.endings(),1);assert.equal(t.s.modal,false);assert.equal(t.s.blackDecider,null);
  const equal=blackFixture({scores:[40,40]});blackStroke(equal);assert.equal(equal.endings(),0);assert.equal(equal.s.modal,false);assert.equal(equal.s.blackDecider,null);
});
test('the AI can win the Black draw and take first play without enabling the human placement control',()=>{
  const t=blackFixture({hotseat:false,random:()=>.9});blackStroke(t,{pot:true});
  assert.equal(t.s.blackDecider.drawWinnerIndex,1);assert.equal(t.buttons().length,1);assert.equal(t.buttons()[0].textContent,'Start Decider');
  t.buttons()[0].onclick();assert.equal(t.model._gContext.playerIndex,1);assert.equal(t.model._gContext.inHand,2);
  assert.equal(t.g._activeSubControl.name,'gaming');assert.equal(t.s.modal,false);blackStroke(t,{player:1,pot:true});assert.equal(t.endings(),1);
});
test('solo standard practice ends without a Black draw and can still retry its final stroke',()=>{
  const t=blackFixture({scores:[0,0],hotseat:false});t.players.splice(1);t.s.practice='standard';
  blackStroke(t,{pot:true});assert.equal(t.endings(),1);assert.equal(t.s.blackDecider,null);assert.equal(t.api.getStatus().canRetryPractice,true);
  assert.equal(t.api.retryPractice(),true);assert.equal(t.model._gContext.ballOn,128);assert.equal(t.sim.getBallAtIndex(7).active,true);assert.equal(t.players[0].pts,0);
});
test('restart clears a pending Black draw and retains the selected game mode',()=>{
  const t=blackFixture();blackStroke(t,{pot:true});t.model._onResetResponse(t.sim,false,0,0);
  assert.equal(t.s.blackDecider,null);assert.equal(t.s.modal,false);assert.equal(t.s.hotseat,true);assert.equal(t.model._gContext.ballOn,2);assert.deepEqual(t.api.getStatus().score,[0,0]);
});

function touchingFixture(n=1,on=2){
  const t=setup(0);t.s.hotseat=true;const q=t.sim.getBallAtIndex(0),obj=t.sim.getBallAtIndex(n);
  Object.assign(obj.position,{x:q.position.x+2*q.radius,z:q.position.z});
  Object.assign(t.model._gContext,{ballOn:on,playerIndex:0});t.model._response(t.sim);t.paint();return t;
}
test('native copied step entry samples once and completed trace ownership survives until replacement or reset',()=>{
  const t=setup(0);t.s.hotseat=true;t.model._gContext.playerIndex=0;
  assert.equal(t.model.reportPlayerStroke(0),true);t.sim.stroke({x:1,y:0,z:0});
  const first=t.s.shot.trace,world=t.sim._world;
  world.internalStep();assert.equal(first.length,2);
  world.internalStep=world.__internalStep__;world.internalStep();assert.equal(first.length,3);
  t.s.shot.contacts=[{t:0,ballIndex:1,evolution:1,...t.sim.getBallAtIndex(0).position,legal:true}];
  t.model.reqRoundResult(t.sim);assert.equal(first.released,false);
  const saved=first.toArray();
  assert.equal(t.model.reportPlayerStroke(1),true);t.sim.stroke({x:1,y:0,z:0});
  const second=t.s.shot.trace;world.internalStep();assert.deepEqual(first.toArray(),saved);
  t.s.shot.contacts=[{t:0,ballIndex:1,evolution:1,...t.sim.getBallAtIndex(0).position,legal:true}];
  t.model.reqRoundResult(t.sim);assert.equal(first.released,true);assert.equal(second.released,false);
  t.model._onResetResponse(t.sim,false,0,0);assert.equal(second.released,true);assert.equal(t.api.getStatus().traceSamples,0);
});
function solved(t,i,j,closeSpeed,deltaJ,deltaI){
  t.sim._world.solver.solveContact({isSS:true,bi:t.sim.getBallAtIndex(i),bj:t.sim.getBallAtIndex(j),getCloseSpeed:()=>closeSpeed,deltaJ,deltaI});
}
test('touching red banner persists across table input and aiming until stroke delivery, without empty-stroke foul',()=>{
  const t=touchingFixture(),ui=t.s.ui,cue=t.s.shadow.querySelector('.turn-cue');
  assert.equal(cue.getAttribute('data-state'),'visible');
  assert.equal(ui['rule-banner'].hidden,false);assert.equal(ui['touch-rule'].hidden,false);
  assert.equal(ui['touch-orb'].getAttribute('data-ball'),'1');
  assert.match(ui['touch-detail'].textContent,/Red · Play away/);
  t.events.dispatchEvent(new Event('pointerdown'));t.g._fpc.gotoState1();t.s.app.onCurrentControllerStateChanged();
  assert.notEqual(cue.getAttribute('data-state'),'visible');
  assert.equal(ui['rule-banner'].hidden,false);
  assert.equal(t.model.reportPlayerStroke(0),true);assert.equal(ui['rule-banner'].hidden,true);
  t.sim.stroke({x:-1,y:0,z:0});
  const q=t.sim.getBallAtIndex(0);q.position.x-=.1;t.sim._world.internalStep();t.model.reqRoundResult(t.sim);
  assert.equal(t.s.lastResult.foulCode,0);assert.equal(t.s.lastResult.touching.deemedHit,true);
});
test('initial solver impulse into a touching red is a push stroke',()=>{
  const t=touchingFixture();assert.equal(t.model.reportPlayerStroke(0),true);t.sim.stroke({x:1,y:0,z:0});
  solved(t,0,1,-1,{x:.5});t.model.reqRoundResult(t.sim);
  assert.equal(t.s.lastResult.score,-4);assert.ok(t.s.lastResult.foulCode&core.FOUL.PUSH);assert.deepEqual(t.s.lastResult.touching.pushedIndices,[1]);
});
test('static and separating presolve contacts are not counted as physical first hits',()=>{
  const t=touchingFixture();t.model.reportPlayerStroke(0);t.sim.stroke({x:-1,y:0,z:0});
  t.sim._world.touchPresolveHandler({isSS:true,bi:t.sim.getBallAtIndex(0),bj:t.sim.getBallAtIndex(1)});
  solved(t,0,1,0);solved(t,0,1,1);assert.equal(t.s.shot.contacts.length,0);
});
test('playing away then returning to a touching red is not an initial push',()=>{
  const t=touchingFixture();t.model.reportPlayerStroke(0);t.sim.stroke({x:-1,y:0,z:0});
  solved(t,0,1,-1,{x:.5});t.model.reqRoundResult(t.sim);
  assert.equal(t.s.lastResult.foulCode,0);assert.deepEqual(t.s.lastResult.touching.pushedIndices,[]);
});
test('another ball moving the touching object is not mistaken for a push',()=>{
  const t=touchingFixture();t.model.reportPlayerStroke(0);t.sim.stroke({x:0,y:0,z:1});
  solved(t,7,1,-1,{x:.3});solved(t,0,1,-1,{x:.2});t.model.reqRoundResult(t.sim);
  assert.equal(t.s.lastResult.foulCode,0);assert.deepEqual(t.s.lastResult.touching.pushedIndices,[]);
});
test('an actual resting cushion rebound releases the initial touching watch',()=>{
  const t=touchingFixture();t.model.reportPlayerStroke(0);t.sim.stroke({x:0,y:0,z:1});
  t.sim._world.solver.solveContact({isSS:false,bi:t.sim.getBallAtIndex(0),bj:{normal:{x:1,y:0,z:0}},normal:{x:1,y:0,z:0},getCloseSpeed:()=>-1,deltaI:{x:.5}});
  solved(t,0,1,-1,{x:.5});t.model.reqRoundResult(t.sim);
  assert.equal(t.s.lastResult.foulCode,0);assert.deepEqual(t.s.lastResult.touching.pushedIndices,[]);assert.equal(t.s.lastContacts[0].kind,'cushion');
});
test('touching a colour highlights action-needed in the banner and forces an explicit choice before play',()=>{
  const t=touchingFixture(3,252);t.g._fpc.getKissDir=()=>({x:-1,z:0});
  assert.equal(t.s.ui['touch-rule'].getAttribute('data-action-needed'),'true');
  assert.equal(t.model.reportPlayerStroke(0),false);assert.match(t.s.shadow.querySelector('p').textContent,/Cue ball is touching a colour/);
  t.buttons().find(b=>b.getAttribute('aria-label')==='Green').onclick();
  assert.equal(t.s.ui['touch-rule'].getAttribute('data-action-needed'),'false');
  assert.equal(t.model.reportPlayerStroke(0),true);
  assert.equal(t.s.shot.before.touching.deemedHit,true);
});
test('touching a non-target still requires a real target contact after playing away',()=>{
  const t=touchingFixture(7);t.model.reportPlayerStroke(0);t.sim.stroke({x:-1,y:0,z:0});
  t.sim.getBallAtIndex(0).position.x-=.1;t.sim._world.internalStep();t.model.reqRoundResult(t.sim);
  assert.equal(t.s.lastResult.score,-4);assert.ok(t.s.lastResult.foulCode&core.FOUL.MISS);
});

test('two observed tip impulses during the same shot are recorded as a double hit',()=>{
  const t=setup(0);t.model._gContext.playerIndex=0;assert.equal(t.model.reportPlayerStroke(0),true);
  const contact={bi:t.sim.getBallAtIndex(0),bj:{},isSS:false,getCloseSpeed:()=>-1,deltaI:{x:.2}};
  t.sim._world.tipContact=contact;
  t.sim._world.solver.solveContact(contact);t.sim._world.solver.solveContact(contact);
  finishWithContacts(t,[1]);
  assert.equal(t.s.lastResult.cueStrikes,2);assert.ok(t.s.lastResult.foulCode&core.FOUL.DOUBLE_HIT);
});

test('only a warned third failure from the restored position awards the frame, independently of score',()=>{
  for(const [offenderPoints,incomingPoints] of [[20,0],[0,31]]){
    const t=setup(offenderPoints);t.players[0].pts=incomingPoints;
    t.stroke({miss:true});assert.equal(t.s.pending.miss,true);assert.equal(t.s.pending.fullBall,true);
    assert.equal(t.api.resolveFoul('restore'),true);assert.equal(t.s.missReplay.failures,1);
    t.stroke({miss:true});assert.equal(t.s.pending.miss,true);assert.equal(t.s.frameEnd,undefined);
    assert.equal(t.api.resolveFoul('restore'),true);assert.equal(t.s.modalKind,'miss-warning');
    assert.equal(t.model.reportPlayerStroke(1),false);
    t.buttons().find(b=>b.textContent==='Understood').onclick();
    t.stroke({miss:true});
    assert.equal(t.s.frameEnd.reason,'three-miss');assert.equal(t.s.frameEnd.winner,0);
    assert.equal(t.model._gContext.ballOn,0);assert.equal(t.endings(),1);
    assert.deepEqual(t.api.getStatus().score,[incomingPoints+12,offenderPoints]);
  }
});

test('play from the position left breaks a sequence; a legal first contact followed by a foul also breaks it',()=>{
  const t=setup(0);
  t.stroke({miss:true});t.api.resolveFoul('restore');
  t.stroke({miss:true});t.api.resolveFoul('again');assert.equal(t.s.missReplay,null);
  t.stroke({miss:true});t.api.resolveFoul('restore');
  assert.equal(t.s.missReplay.failures,1);assert.notEqual(t.s.modalKind,'miss-warning');
  t.stroke({miss:true});t.api.resolveFoul('restore');
  t.buttons().find(b=>b.textContent==='Understood').onclick();
  assert.equal(t.model.reportPlayerStroke(1),true);
  t.sim.result.pottedIndices.push(5);finishWithContacts(t,[1]);
  assert.equal(t.s.lastResult.foulCode,core.FOUL.POTTING);
  assert.equal(t.s.pending.miss,false);assert.equal(t.s.missReplay,null);assert.ok(!t.s.frameEnd);
});

test('a six-point foul on Brown offers only takeover and play again when the penalty erases the snookers requirement',()=>{
  const t=setup(32);t.players[0].pts=57;t.s.hotseat=true;
  Object.assign(t.model._gContext,{playerIndex:0,ballOn:1<<4,inHand:0});
  for(const b of t.sim.getBalls())if(b.number>=1&&b.number<=3)b.active=false;
  const y=t.sim.spotY;
  t.sim.respotIndexXYZ(0,-1,y,0);t.sim.respotIndexXYZ(4,0,y,0);t.sim.respotIndexXYZ(6,-.5,y,.045);
  t.model._response(t.sim);
  assert.equal(t.model.reportPlayerStroke(0),true);
  t.sim.respotIndexXYZ(6,.86,y,.24);
  finishWithContacts(t,[6]);
  assert.deepEqual(t.api.getStatus().score,[57,38]);
  assert.deepEqual(t.foulButtons().map(b=>b.getAttribute('data-action')),['continue','again']);
  assert.equal(t.api.resolveFoul('restore'),false);
  t.foulButtons()[1].onclick();
  assert.equal(t.model._gContext.playerIndex,0);assert.equal(t.model._gContext.ballOn,1<<4);
});

test('a disputed in-hand free ball is settled before it can change a score-dependent miss',()=>{
  for(const granted of [true,false]){
    const t=setup(0);t.players[0].pts=32;
    Object.assign(t.model._locRef._dArea,{_center:{x:-1.04,y:t.sim.spotY-t.sim.ballRadius,z:0},_arcDir:{x:-1,z:0},_diameterDir:{x:0,z:1}});
    assert.equal(t.model.reportPlayerStroke(1),true);
    // The foul leaves a wall of colours across all lines from the D to the remaining red.
    for(let i=2;i<=7;i++)t.sim.respotIndexXYZ(i,.5,t.sim.spotY,(i-4.5)*.055);
    t.sim.result.pottedIndices.push(0);finishWithContacts(t,[]);
    assert.equal(t.s.freeBallReview,true);
    assert.deepEqual(t.foulButtons().map(b=>b.getAttribute('data-action')),['continue','again']);
    t.s.ui.choose.onclick();
    t.buttons().find(b=>b.textContent===(granted?'Award Free Ball':'No Free Ball')).onclick();
    assert.equal(t.s.pending.miss,granted);assert.equal(t.s.pending.reviewMiss,false);
    assert.equal(t.foulButtons().some(b=>b.getAttribute('data-action')==='restore'),granted);
  }
});

test('home menu integrates DUO PLAY, three enhanced AI levels in hmDifBox, and PRACTICE layout choices with CANCEL',()=>{
  const t=setup(0),El=t.s.host.constructor,mk=tag=>new El(tag);
  class SideBn{
    constructor(parent,label,index){
      this.index=index;this.display=0;this.element=mk('div');this.element.className='side-button';
      this._inner=mk('div');this._inner.textContent=label.toUpperCase();this.element.append(this._inner);
    }
    update(){}
  }
  const menuEl=mk('div');menuEl.className='game-side-menu';
  menuEl.classList={add(){},remove(){}};
  menuEl.insertBefore=(node,ref)=>{const idx=menuEl.children.indexOf(ref);menuEl.children.splice(idx<0?menuEl.children.length:idx,0,node);node.parentElement=menuEl;};
  const bns=['single play','practice','about'].map((label,i)=>{const b=new SideBn(null,label,i);menuEl.append(b.element);return b;});
  let activated=0;
  const menu={element:menuEl,_bns:bns,isActive:true,clickedIndex:-1,activate(){activated++;},
    requireUpdate(){this.needsUpdate=true;},
    _createTween:()=>({onUpdateRequired(callback){this.notify=callback;},play(){this.notify();}})};
  const difEl=mk('div');difEl.classList={add(){},remove(){}};
  const difBody=mk('div');difBody.className='box-body';difBody.innerHTML='orig';
  const rows=['ai1','ai2','ai3'].map(sid=>{
    const sec=mk('section');sec['data-sid']=sid;
    const n=mk('div');n.className='ai-name';
    const d=mk('div');d.className='diff-dots';
    const p=mk('div');p.className='diff-desp';
    sec.append(n,d,p);difBody.append(sec);return sec;
  });
  difBody.querySelector=sel=>{const m=/data-sid="([^"]+)"/.exec(sel);return m?rows.find(r=>r['data-sid']===m[1]):null;};
  difEl.querySelector=sel=>sel==='.box-body'?difBody:difBody.querySelector(sel);
  let selectedAI=null,launched=0;
  const home={
    state:3,_homeMainMenu:menu,_model:{setSelectedAIIndex(i){selectedAI=i;}},
    action(){},
    _onDifficultyItemClick(sid){if(sid==='ai3'){this._model.setSelectedAIIndex(2);launched++;}},
    _confirmMenuClick(){}
  };
  t.s.app._uiLayer={isBlocked:false,getRegisteredUI:k=>k==='hmMainMenu'?menu:null,getRegisteredBox:k=>k==='hmDifBox'?{element:difEl}:null};
  t.s.app._controllers.home=home;t.s.app.changeController=name=>{if(name==='game')launched++;};
  // Re-attach on an app that already owns home controller
  const patch=t.api;
  patch.uninstall();
  const s2=patch.attach(t.s.app,{c:{}});
  t.s.app._currentController=home;
  home.action();
  assert.equal(menu.needsUpdate,true);
  assert.equal(menu._bns.length,4);
  assert.equal(menu._bns[1].index,3);
  assert.equal(menu._bns[1]._inner.textContent,'DUO PLAY');
  assert.deepEqual(rows.map(r=>r.children[2].textContent),['Relaxed pace · forgiving play','Adapts to your standard','Sharper potting & safety']);

  menu.clickedIndex=1;home._confirmMenuClick();
  assert.equal(s2.modal,true);assert.equal(s2.modalKind,'practice');
  assert.equal(s2.shadow.querySelector('h2').textContent,'PRACTICE');
  const practiceLabels=(s2.shadow.querySelector('.panel')?.querySelector('.choices')?.children||[]).map(b=>b.textContent);
  assert.match(practiceLabels[0],/^Standard Frame/);assert.match(practiceLabels[1],/^Free Table/);
  const cancelBtn=s2.shadow.querySelector('.dialog-cancel');
  assert.equal(cancelBtn.textContent,'CANCEL');
  cancelBtn.onclick();
  assert.equal(s2.modal,false);assert.ok(activated>=1);

  home._onDifficultyItemClick('ai1');
  assert.equal(s2.aiSettings.difficulty,'easy');assert.equal(s2.requestedEnhanced,true);assert.equal(selectedAI,2);assert.equal(launched,1);

  s2.requestedEnhanced=false;menu.clickedIndex=3;home._confirmMenuClick();
  assert.equal(s2.requestedHotseat,true);assert.equal(launched,2);

  patch.uninstall();
  assert.equal(menu._bns.length,3);
});

test('snapshot restore and AI search context preserve free-ball availability and points',()=>{
  const t=setup(0,Math.random,true);t.players.splice(1);t.s.practice='standard';
  Object.assign(t.model._gContext,{playerIndex:0,ballOn:4});
  for(const b of t.sim.getBalls())if(b.number===1)b.active=false;
  t.s.freeBallAvailable=true;t.s.freeBallDeclined=false;t.s.freeBallNominee=5;
  const snap=t.api.trial.snapshot();
  assert.equal(t.s.analysisTable(snap).remainingPoints,29);
  t.stroke({player:0,miss:true});t.paint();
  assert.equal(t.api.retryPractice(),true);
  assert.equal(t.s.freeBallAvailable,true);assert.equal(t.s.freeBallDeclined,false);assert.equal(t.s.freeBallNominee,5);
});

test('home mode ignores saved in-game panel coordinates and pause/modals clear active celebrations',()=>{
  const t=setup(0);let clears=0;
  t.s.celebration.clear=()=>{clears++;};
  t.g._paused=true;t.s.app.onCurrentControllerStateChanged();
  assert.ok(clears>=1);
  t.g._paused=false;t.api.chooseBall();
  t.s.host.style.left='120px';t.s.host.style.bottom='40px';
  const home={state:3,_model:{setSelectedAIIndex(){}}};
  t.s.app._controllers.home=home;t.s.app._currentController=home;
  t.s.app.onCurrentControllerStateChanged();
  assert.equal(t.s.ui.bar.getAttribute('data-mode'),'home');
  assert.equal(t.s.host.style.left,undefined);assert.equal(t.s.host.style.bottom,undefined);
});
