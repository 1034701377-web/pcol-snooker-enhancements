'use strict';
// Gallery state registry. Loaded as a classic script by index.html (ids only) and frame.html
// (ids + renderer). The PCOL* UI modules are read as globals lazily, at run() time, so they
// resolve to whichever copy (src/ or baseline) frame.html loaded.
(function () {
  const list = [];
  const byId = Object.create(null);
  const def = (id, bg, run) => { const state = { id, bg, run }; list.push(state); byId[id] = state; };
  const noop = () => {};
  // A stationary table supplies the native objects consumed by integration.mount/render.
  // Keeping the scene data here lets the shipped UI own markup, labels, actions and CSS.
  function mount(state) {
    const nativeUI = { isBlocked:false, _activeBoxStack:[] };
    if (state.id === 'practice-foul-message') nativeUI._bMsgBox = nativeFoulMessage();
    const table = Array.from({length:22}, (_,index) => {
      const number = index === 0 ? 0 : index <= 15 ? 1 : index - 14;
      const position = {x:index === 0 ? -.9 : -.55 + index * .055, y:0, z:index === 0 ? 0 : .24};
      return {index, number, radius:PCOLCore.RADIUS, position, spot:{...position},
        active:index <= 9 || number !== 1, syncStates:noop};
    });
    const replaceBall = (ball, point) => {
      ball.active = Boolean(point);
      if (point) Object.assign(ball.position, point);
    };
    const sim = { evolution:1, spotY:0, ballRadius:PCOLCore.RADIUS, getBalls:()=>table, getBallAtIndex:i=>table[i],
      reset:()=>{sim.evolution++;},clearResult:noop,resetBallPosition:replaceBall,
      _world:{serialize:()=>table.map(b=>b.active?{...b.position}:null),
        restore:points=>points.forEach((p,i)=>replaceBall(table[i],p)), nAwakened:0} };
    const players = [0,1].map(()=>({pts:0,penalty:0,brk:0,maxbrk:0,clearScores(){this.pts=this.brk=this.penalty=this.maxbrk=0;}}));
    const ctx = {playerIndex:0,ballOn:2,inHand:0,nRounds:1};
    const canvas = document.createElement('canvas');
    canvas.tabIndex=-1;canvas.style.cssText='position:fixed;inset:0;width:100%;height:100%;outline:0';
    document.body.prepend(canvas);
    const inHand={_closeTip:noop},gaming={name:'gaming'};
    const home={state:3,_model:{setSelectedAIIndex:noop}};
    const model={_gState:4,_gContext:ctx,_players:players,_refResult:{score:0,foulCode:0}};
    const g={_model:model,_simulator:sim,_uiLayer:nativeUI,_fpc:{gPlayerIndex:0,gotoState0:noop,markForceUpdate:noop},
      _gView:{canvas,requireRender:noop,syncBalls:noop,showRespotIcons:noop,_respotIcon0:{}},
      _subControl:{inHand,gaming},_activeSubControl:gaming,_playerCtls:[],_movieClip:{erase:noop},
      _activateSubControl(name){this._activeSubControl=this._subControl[name];}};
    const app={_uiLayer:nativeUI,_controllers:{home,game:g},_currentController:state.bg==='home'?home:g};
    const env={app,g,recording:true,practice:state.bg==='practice'?'standard':null,aiSettings:{difficulty:'matched'},
      getLocalAI:()=>({getStatus:()=>({profile:{}})}),resultStats:PCOLFrameResult.create(),celebration:{clear:noop}};
    env.opponent={getStatus:()=>({enabled:!env.practice&&!env.hotseat}),reset:noop};
    env.setRecording = value => { env.recording=value; PCOLGalleryIntegration.render(env); };
    model._response=()=>{
      if(env.hotseat)g._fpc.gPlayerIndex=ctx.playerIndex;
      PCOLGalleryIntegration.render(env);
    };
    app.changeController = name => {const next=name==='home'?'home':env.requestedPractice?'practice-'+env.requestedPractice:env.requestedHotseat?'match-hand':'match-turn';
      location.assign('/frame.html?state='+next);};
    model.reqReset=()=>location.assign('/frame.html?state=practice-'+env.practice);
    g._onQuitConfirm=()=>app.changeController('home');
    if(state.id==='practice-foul-message')env.practiceBefore=PCOLGalleryIntegration.takeSnapshot(env);
    PCOLGalleryIntegration.mount(env);
    return env;
  }

  // Each example changes only the game state. Show the transient cue in its visible phase.
  function display(env, cue=false) {
    env.turnCue.reset();
    env.g._simulator.evolution++;
    const timer=window.setTimeout;
    if(cue)window.setTimeout=()=>0;
    try { PCOLGalleryIntegration.render(env); } finally { window.setTimeout=timer; }
    if(!cue)env.turnCue.quiet();
  }
  function touch(env, index) {
    const sim=env.g._simulator,cue=sim.getBallAtIndex(0),obj=sim.getBallAtIndex(index);
    Object.assign(obj.position,cue.position,{x:cue.position.x+2*cue.radius});
  }
  function hotseat(env,player) {
    env.hotseat=true;
    env.g._fpc.gPlayerIndex=env.g._model._gContext.playerIndex=player;
  }

  // ---- table states ------------------------------------------------------------------------------
  function gameContainer() {
    let container = document.querySelector('.game-container');
    if (!container) {
      container = document.createElement('div');
      container.className = 'game-container';
      document.body.append(container);
    }
    return container;
  }

  // Native PCOL supplies these three buttons. syncHome adds DUO PLAY using the
  // same button constructor; this fixture shows the resting end of its tween.
  class SideButton {
    constructor(menu, label, index) {
      this.index = index;
      this.element = document.createElement('div');
      this.element.className = 'side-button';
      this.element.style.cssText = 'display:inline-block;background-color:rgba(0,0,0,.9)';
      const inner = document.createElement('div');
      inner.className = 'inner label-div-420';
      inner.style.color = 'rgb(213,213,213)';
      inner.textContent = label.toUpperCase();
      this.element.append(inner);
    }
  }
  function nativeHomeMenu() {
    const menu = {
      element: document.createElement('div'),
      _createTween: () => ({ onUpdateRequired: noop })
    };
    menu.element.className = 'game-side-menu';
    menu._bns = ['single play', 'practice', 'about'].map((label, i) => new SideButton(menu, label, i));
    menu.element.append(...menu._bns.map(b => b.element));
    return menu;
  }

  // Only native slots are fixtures. Production syncHome supplies the CSS,
  // tier labels, descriptions, dots and selected state on every render.
  function nativeDifficulty() {
    const box = document.createElement('div');
    box.className = 'game-box stack-box difficulty-box';
    box.style.cssText = 'display:block;z-index:21';
    box.innerHTML = '<h1 class="box-head bright-copy">SELECT LEVEL</h1><div class="box-body"></div>' +
      '<div class="box-foot"><button class="default-button">CANCEL</button></div>';
    for (const sid of ['ai1', 'ai2', 'ai3']) {
      const row = document.createElement('section');
      row.className = 'difficulty-item clickable-section';
      row.dataset.sid = sid;
      row.innerHTML = '<div class="ai-name"></div><div class="diff-label"><div class="diff-dots"></div><h3 class="diff-desp"></h3></div>';
      box.querySelector('.box-body').append(row);
    }
    return { element: box };
  }

  function nativeFoulMessage() {
    const element = document.createElement('div');
    element.className = 'game-box message-box';
    element.style.cssText = 'display:none;z-index:10';
    element.innerHTML = '<h3 class="box-head error-copy">FOUL</h3><div class="box-body"><p class="box-body-copy">-5: Wrong ball first</p></div><div class="close-icon-s sprite close-button"></div>';
    element.querySelector('.close-button').onclick = () => { element.style.display = 'none'; };
    gameContainer().append(element);
    return { element };
  }

  def('home', 'home', s => {
    const menu = nativeHomeMenu();
    s.app._controllers.home._homeMainMenu = menu;
    gameContainer().append(menu.element);
    PCOLGalleryIntegration.syncHome(s, s.app._uiLayer);
    for (const b of menu._bns) {
      const next = {0:'home-select-level', 1:'dialog-practice', 3:'match-hand'}[b.index];
      if (next) b.element.onclick = () => visitState(next);
    }
  });

  def('home-select-level', 'home', s => {
    const box = nativeDifficulty(), layer = s.app._uiLayer;
    layer._registeredBox = { hmDifBox: box };
    layer._activeBoxStack = [box];
    const shade = document.createElement('div');
    shade.style.cssText = 'position:absolute;inset:0;background:rgba(0,0,0,.4);z-index:20';
    gameContainer().append(shade, box.element);
    PCOLGalleryIntegration.syncHome(s, layer);
    PCOLGalleryIntegration.render(s);
    box.element.querySelector('.box-foot button').onclick = () => visitState('home');
    for (const row of box.element.querySelectorAll('[data-sid]')) row.onclick = () => visitState('match-turn');
  });

  def('practice-foul-message', 'practice', s => {
    const layer = s.app._uiLayer;
    PCOLGalleryIntegration.syncHome(s, layer);
    s.turnCue.quiet();
    layer._bMsgBox.element.style.display = 'block';
  });

  def('match-turn','match',env=>display(env,true));
  def('match-turn-rules','match',env=>{
    env.freeBallAvailable=true;touch(env,16);display(env,true);
  });
  def('match-touching-colour','match',env=>{
    env.g._model._gContext.ballOn=252;
    touch(env,17);
    display(env,false);
  });
  def('match-turn-warning','match',env=>{
    env.missReplay={warned:true};display(env,true);
  });
  def('match-hand','match',env=>{
    hotseat(env,1);env.g._model._gContext.inHand=2;display(env,true);
  });
  def('match-colours','match',env=>{
    hotseat(env,0);env.g._model._gContext.ballOn=252;display(env,true);
  });
  def('match-tools','match',env=>{
    const m=env.g._model;
    m._players[1].pts=150;
    env.concessionTurn={round:m._gContext.nRounds,playerIndex:0};
    env.toolsOpen=true;
    display(env);
  });
  def('match-choose','match',env=>{env.freeBallAvailable=true;display(env);});

  function foul(env,extra={},code=1) {
    env.pending={offender:1-env.g._model._gContext.playerIndex,before:PCOLGalleryIntegration.takeSnapshot(env),
      result:{nextBallOn:2,penalty:4,foulCode:code},miss:true,...extra};
    display(env);
  }
  def('foul-open','match',env=>{hotseat(env,1);foul(env);});
  def('foul-open-rules','match',env=>{
    hotseat(env,1);touch(env,1);env.freeBallAvailable=true;foul(env,{fullBall:true,missFailures:2},9);
  });
  def('foul-review','match',env=>foul(env,{miss:false,reviewMiss:true,reviewReason:'effort'},9));
  def('foul-snookers-required','foul-brown',env=>{
    const model=env.g._model,sim=env.g._simulator,ctx=model._gContext;
    hotseat(env,0);
    ctx.ballOn=1<<4;
    model._players[0].pts=57;
    model._players[1].pts=32;
    // A thin edge of Brown is visible past Pink. The striker clips Pink first.
    const positions={0:[-1,0],4:[1.35,-.65],5:[0,0],6:[.175,-.28],7:[-.54,.61]};
    for(const b of sim.getBalls()){
      b.active=Object.hasOwn(positions,b.number);
      if(b.active)[b.position.x,b.position.z]=positions[b.number];
    }
    const before=PCOLGalleryIntegration.takeSnapshot(env);
    const firstHits=[before.balls.find(b=>b.n===6).i];
    const result=PCOLCore.adjudicate({ballOn:ctx.ballOn,balls:before.balls,firstHits});
    const remaining=PCOLCore.remainingPoints(before.balls,ctx.ballOn);
    const ruling=PCOLCore.assessMiss({before,result:{...result,firstHits},
      needsSnookers:before.scores[0]-before.scores[1]>remaining});
    model._players[0].penalty+=result.score;
    Object.assign(sim.getBallAtIndex(0).position,{x:-.94,z:.10});
    Object.assign(sim.getBallAtIndex(firstHits[0]).position,{x:.86,z:.24});
    hotseat(env,1);
    env.pending={offender:0,before,result,...ruling};
    display(env);
  });
  def('foul-folded','match',env=>{hotseat(env,1);foul(env,{folded:true});});
  def('concession-folded','match',env=>{
    const model=env.g._model;
    for(const ball of env.g._simulator.getBalls())if(ball.number===1)ball.active=false;
    model._players[0].pts=0;model._players[1].pts=36;model._gContext.ballOn=4;
    env.concessionTurn={round:model._gContext.nRounds,playerIndex:0};
    PCOLGalleryIntegration.showConcession(env);
    if(env.concessionPrompt)env.concessionPrompt.folded=true;
    display(env);
  });

  def('practice-standard','practice',env=>{
    env.practiceBefore=PCOLGalleryIntegration.takeSnapshot(env);display(env,true);
  });
  function palette(env) {
    env.practice='custom';
    env.g._model._gContext.ballOn=65535;
    PCOLGalleryIntegration.ensurePracticePanel(env);
    display(env);
  }
  def('practice-custom','practice',palette);
  def('practice-custom-editing','practice',env=>{
    palette(env);
    env.shadow.querySelectorAll('.pe-ball-button')[1].click();
  });
  def('practice-custom-folded','practice',env=>{
    palette(env);env.shadow.querySelector('.pe-disclosure').click();
  });

  // ---- dialogs ---------------------------------------------------------------------------------------
  // Display the same dialogs as a game. Fixtures supply the table and referee's decisions.
  function dialogSample(id, bg, present) {
    def('dialog-' + id, bg, s => present(s, window.PCOLGalleryIntegration));
  }
  function visitState(id) {
    const url = new URL(location.href);
    url.searchParams.set('state', id);
    location.assign(url);
  }
  // A choice that needs a running match opens its representative next frame.
  function routeChoices(s, kind, destinations) {
    s.shadow.addEventListener('click', event => {
      const button = event.target.closest('.choices button');
      if (!button || button.closest('.panel')?.dataset.kind !== kind) return;
      const index = Array.from(button.parentNode.children).indexOf(button);
      if (!destinations[index]) return;
      event.stopPropagation();
      event.preventDefault();
      visitState(destinations[index]);
    }, true);
  }

  dialogSample('miss-warning', 'match', (s, ui) => {
    s.missReplay = {offender: 0, failures: 2};
    ui.showMissWarning(s);
  });
  dialogSample('concession', 'match', (s, ui) => {
    const model = s.g._model;
    for (const ball of s.g._simulator.getBalls()) if (ball.number === 1) ball.active = false;
    model._players[0].pts = 0;
    model._players[1].pts = 36;
    model._gContext.ballOn = 4;
    s.concessionTurn = {round: model._gContext.nRounds, playerIndex: 0};
    ui.showConcession(s);
    const concedeBtn = s.shadow.querySelector('.concession-concede');
    if (concedeBtn) concedeBtn.onclick = () => visitState('scorecard-concession');
  });
  dialogSample('free-verdict', 'match', (s, ui) => {
    s.freeBallReview = true;
    ui.chooseBall(s);
  });
  dialogSample('free-ball', 'match', (s, ui) => {
    s.freeBallAvailable = true;
    ui.chooseBall(s);
  });
  function chooseColour(s, ui, touching) {
    s.g._model._gContext.ballOn = 252;
    ui.chooseBall(s, touching ? 'touching' : false);
  }
  dialogSample('nomination', 'match', (s, ui) => chooseColour(s, ui, false));
  dialogSample('touching', 'match', (s, ui) => chooseColour(s, ui, true));
  dialogSample('practice', 'home', (s, ui) => {
    ui.choosePractice(s);
  });
  dialogSample('opponent-error', 'match', (s, ui) => {
    ui.localAIError(s, new Error('decision worker timed out after 65000 ms'));
    routeChoices(s, 'opponent-error', ['match-turn']);
  });
  dialogSample('difficulty', 'match', (s, ui) => {
    ui.showOpponent(s);
  });
  function blackDraw(s, ui, winner) {
    s.g._model._players.forEach(p => {p.pts = 56;});
    ui.showBlackDecider(s, winner, () => visitState('match-turn'));
  }
  dialogSample('tie-break', 'match', (s, ui) => blackDraw(s, ui, 1));
  dialogSample('tie-break-choose', 'match', (s, ui) => blackDraw(s, ui, 0));

  function ruling(s, ui, kind) {
    const jumping = kind === 'jump-verdict';
    s.g._simulator.result = {pottedIndices: [0], outOfBoundsIndices: []};
    s.shot = {
      before: {context: {ballOn: 2, playerIndex: 0}, balls: [{i: 0, n: 0}]},
      rulingEvidence: {firstHits: [], jump: {indeterminate: jumping}},
      adjudication: {result: {foulCode: 9, penalty: 4, ballOnUsed: 1}}
    };
    s.opponent = {getStatus: () => ({enabled: true})};
    // Freeze the progress sample. The other two samples use a completed review.
    const reviewRuling = () => kind === 'review' ? new Promise(() => {}) :
      Promise.resolve({status: 'corrected', reason: 'Both physics replays matched; ruling updated.'});
    s.getLocalAI = () => ({reviewRuling});
    ui.finishStroke(s);
    if (kind === 'review' || kind === 'review-result') {
      s.shadow.querySelector('.panel .choices').lastElementChild.click();
    }
    routeChoices(s, 'jump-verdict', ['match-turn', 'foul-open']);
    routeChoices(s, 'foul-verdict', ['foul-open']);
    routeChoices(s, 'review-result', ['match-turn']);
  }
  for (const id of ['jump-verdict', 'foul-verdict', 'review', 'review-result']) {
    dialogSample(id, 'match', (s, ui) => ruling(s, ui, id));
  }
  dialogSample('practice-result', 'practice', (s, ui) => {
    Object.assign(s.g._model._players[0], {pts: 64, maxbrk: 48});
    s.practice = 'standard';
    s.practiceBefore = ui.takeSnapshot(s);
    ui.showPracticeResult(s);
  });

  // ---- celebration -----------------------------------------------------------------------------------
  function celebration(env, breakScore) {
    env.turnCue.quiet();
    const overlay = PCOLCelebration.create({
      document, window: { setTimeout: () => 0, clearTimeout: noop }, host: document.documentElement
    });
    overlay.show({ playerLabel: 'Player 1', breakScore });
    const node = document.documentElement.querySelector('[data-pcol-celebration]');
    const freeze = document.createElement('style');
    // Park the ribbon in its fully visible phase.
    freeze.textContent = '.stage,.stage:after{animation-play-state:paused!important;animation-delay:-900ms!important}';
    node.shadowRoot.append(freeze);
  }
  def('celebration-century', 'match', env => celebration(env, 101));
  def('celebration-maximum', 'match', env => celebration(env, 147));
  def('celebration-ultimate', 'match', env => celebration(env, 155));

  // ---- scorecard: native result box markup, then PCOLFrameResult.render() -----------------------------
  const RESULT_MARKUP =
    '<div class="game-box stack-box" style="display:block;z-index:21"><h1 class="box-head bright-copy"></h1><div class="box-body">' +
    '<section class="multi-section-group duo-result-box"><section class="flex-section ss-xxl ali-justify s-split">' +
    '<div class="name0 bright-copy">PLAYER 1</div><div class="name1 bright-copy">PLAYER 2</div></section>' +
    '<section class="flex-section ss-xl ali-justify-fixed"><div class="pts0 label-div-250 bright-copy"></div><label class="dark-copy">SCORE</label><div class="pts1 label-div-250 bright-copy"></div></section>' +
    '<section class="flex-section ss-m ali-justify-fixed"><div class="brk0 label-div-150 bright-copy"></div><label class="dark-copy">BREAK</label><div class="brk1 label-div-150 bright-copy"></div></section>' +
    '<section class="flex-section ss-m ali-justify-fixed"><div class="fouls0 label-div-150 bright-copy"></div><label class="fouls-label dark-copy">FOULS</label><div class="fouls1 label-div-150 bright-copy"></div></section>' +
    '<section class="flex-section ss-m ali-justify-fixed s-split"><div class="accuracy0 label-div-150 bright-copy"></div><label class="dark-copy">ACCURACY</label><div class="accuracy1 label-div-150 bright-copy"></div></section>' +
    '<section class="flex-section ss-l-xspace ali-justify-fixed"><label class="dark-copy">TIME</label><div class="time label-div-150 bright-copy">00:14:41</div></section>' +
    '</section></div><div class="box-foot"><button class="default-button">RETRY</button><button class="default-button">BACK</button></div></div>';

  function scorecard(env, outcome) {
    env.app._uiLayer._activeBoxStack=[{}];
    PCOLGalleryIntegration.render(env);
    const container = document.createElement('div');
    container.className = 'game-container';
    container.innerHTML = RESULT_MARKUP;
    document.body.append(container);
    const q = selector => container.querySelector(selector);
    const box = {
      _head: q('.box-head'),
      _names: [q('.name0'), q('.name1')],
      _pts: [q('.pts0'), q('.pts1')],
      _brks: [q('.brk0'), q('.brk1')],
      _fouls: [q('.fouls0'), q('.fouls1')],
      _accuracies: [q('.accuracy0'), q('.accuracy1')],
      _timeValue: q('.time'),
      head(text) { this._head.textContent = text; }
    };
    const players = [{ pts: 72, penalty: 0, maxbrk: 48 }, { pts: 35, penalty: -8, maxbrk: 27 }];
    if (outcome.winner === 1) players.reverse();
    const breaks = [
      { fifties: 0, centuries: 0, shots: 14, thinkMs: 98000, timedShots: 14, attacks: 12, pots: 9, longAttacks: 4, longPots: 2 },
      { fifties: 0, centuries: 0, shots: 11, thinkMs: 60500, timedShots: 11, attacks: 9, pots: 5, longAttacks: 3, longPots: 1 }
    ];
    PCOLFrameResult.render(box, players, breaks, outcome);
  }
  def('scorecard-win', 'match', env => scorecard(env, { winner: 0, reason: null, hotseat: false, human: 0 }));
  def('scorecard-concession', 'match', env => scorecard(env, { winner: 1, reason: 'concession', hotseat: false, human: 0 }));
  def('scorecard-three-miss', 'match', env => scorecard(env, { winner: 0, reason: 'three-miss', hotseat: true, human: 0 }));

  // ---- entry ------------------------------------------------------------------------------------------
  function run(id) {
    const state = byId[id];
    if (!state) throw new Error('Unknown state: ' + id);
    const env = mount(state);
    state.run(env);
    return env;
  }

  window.PCOLGalleryStates = { list, byId, run };
})();
