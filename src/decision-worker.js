/* One persistent owner for local search, native compilation and detached physics.
 * Live controllers and rule commits never enter this worker. */
function PCOLDecisionWorker() {
  const scheduler=PCOLComputeScheduler.create(),engine=PCOLTrialWorker({listen:false,scheduler});
  let compiler,client,session,payload,activeId=null,turnManager=null,pendingSearch=null,messageTiming=false;
  const send=(type,data)=>{
    const message={type,id:activeId,...data};
    if(messageTiming)message.sentAt=performance.timeOrigin+performance.now();
    self.postMessage(message);
  };
  scheduler.onProgress(progress=>{if(activeId!==null)send('progress',messageTiming?{progress}:{});});
  class TrialSession {
    constructor(snapshot,cooperativeYield){this.root=snapshot;this.key=JSON.stringify(snapshot);this.results=new WeakSet();this.cancelled=false;this.busy=false;this.cooperativeYield=cooperativeYield;}
    snapshot(){return structuredClone(this.root);}
    fingerprint(){return this.key;}
    getStatus(){return {busy:this.busy};}
    cancel(){this.cancelled=true;engine.cancel();}
    dispose(){this.cancel();this.root=null;this.key=null;this.results=new WeakSet();}
    compile(shot,balls=this.root.balls){return compiler.compile(shot,balls);}
    async run(before,shot,options={},balls=before.balls){
      if(this.cancelled)throw Object.assign(new Error('AI decision cancelled'),{code:'cancelled'});
      if(this.busy)throw Object.assign(new Error('A trial is already running'),{code:'busy'});
      this.busy=true;
      try {
        const compiled=Array.isArray(shot)||ArrayBuffer.isView(shot)
          ?{stroke:Array.from(new Float32Array(shot))}:this.compile(shot,balls);
        const result={...await engine.simulateAsync({snapshot:before,stroke:compiled.stroke,options:{cooperativeYield:this.cooperativeYield,...options}},{isCancelled:()=>this.cancelled}),compiled,snapshot:this.root,stale:false};
        this.results.add(result);return result;
      } finally {this.busy=false;}
    }
    async simulate(shot,options){return this.run(this.root,shot,options);}
    async simulateFrom(parent,shot,options){
      if(!this.results.has(parent)||!parent.nextSnapshot||!parent.nextBalls||parent.stale)
        throw new Error('A settled legal trial continuation is required');
      return this.run(parent.nextSnapshot,shot,options,parent.nextBalls);
    }
    async simulateScenario(scenario,shot,options={}){
      const before=structuredClone(this.root),opts={...options};
      if(scenario.serial!=null){before.serial=structuredClone(scenario.serial);for(const ball of before.balls)delete ball.transient;}
      if(scenario.rules!=null)before.rules=structuredClone(scenario.rules);
      const balls=structuredClone(scenario.balls||before.balls);
      if(scenario.balls!=null)opts.scenarioBalls=balls;
      if(scenario.cuePosition!=null){opts.cuePosition={...scenario.cuePosition};Object.assign(balls.find(b=>b.n===0),opts.cuePosition,{active:true});}
      else delete opts.cuePosition;
      return this.run(before,shot,opts,balls);
    }
  }
  const getState=before=>{
    const balls=before.balls.map(b=>({i:b.i,n:b.n,r:b.r,active:b.active,x:b.x,y:b.y,z:b.z}));
    return {...payload.state,balls,rules:before.rules,scores:before.rules.scores,
      touching:PCOLCore.touchingStatus({balls,...before.rules}),
      remainingPoints:PCOLCore.remainingPoints(balls,before.rules.ballOn,{freeBall:!!before.rules.freeBallAvailable&&!before.rules.freeBallDeclined})};
  };
  const searchEngine=PCOLSearch.create({getTrial:()=>session,getState,geometry:PCOLSearchGeometry,
    policy:PCOLTacticalPolicy,brain:PCOLTacticalBrain,skill:PCOLShotSkill,development:PCOLDevelopment,scheduler,
    continuation:PCOLContinuation.create({geometry:PCOLSearchGeometry,policy:PCOLTacticalPolicy,core:PCOLCore,development:PCOLDevelopment,skill:PCOLShotSkill})});
  const search={...searchEngine,run(...args){
    const operation=searchEngine.run(...args);pendingSearch=operation;
    return operation.finally(()=>{if(pendingSearch===operation)pendingSearch=null;});
  }};
  const forwardEvent=(kind,data)=>send('event',{kind,data});
  const playerModel=(checkpoint,playerIndex,guideMode)=>PCOLOpponentModel.create({
    checkpoint,playerIndex,guideMode,geometry:PCOLSearchGeometry,skill:PCOLShotSkill,policy:PCOLTacticalPolicy
  });
  async function runTurn(diagnostics){
    let result,error;
    turnManager=PCOLTurnManager.create({getState:()=>getState(session.root),getPending:()=>payload.pending,getTrial:()=>session,
      options:PCOLTurnOptions.create({geometry:PCOLSearchGeometry,core:PCOLCore}),geometry:PCOLSearchGeometry,
      policy:PCOLTacticalPolicy,skill:PCOLShotSkill,scheduler,choose:request=>client.chooseTurn(request),
      onEvent:diagnostics?forwardEvent:undefined,onChange:state=>send('turn-state',{state}),
      commit:(choice,kind,reason,source)=>{result={choice,kind,reason,source};},onError:e=>{error=e;}});
    await turnManager.run();
    if(error)throw error;
    if(!result)throw Object.assign(new Error('AI turn cancelled'),{code:'cancelled'});
    return result;
  }
  self.onmessage=async({data:message})=>{
    const {type,id}=message;
    if(type==='control'){
      if(message.method==='setPacing'){scheduler.setPacing(message.args?.[0]||{});return;}
      if(message.method==='cancel'){turnManager?.cancel();client?.cancel();session?.cancel();engine.cancel();return;}
      // These commands arrive in order after real execution or a frame reset.
      if(['clearPlan','resetExperience','recordOutcome','rememberDelivery'].includes(message.method))
        client?.[message.method](...message.args);
      return;
    }
    if(activeId!==null){self.postMessage({type:'error',id,error:{code:'busy',message:'An AI decision is already running'}});return;}
    activeId=id;messageTiming=!!message.messageTiming;
    const diagnostics=!!message.diagnostics;
    try{
      if(type==='init'){engine.init(message.runtime);compiler=engine.createCompiler();
        client=PCOLLocalAI.create({getSearch:()=>search,getTrial:()=>session,getContext:()=>payload.context,scheduler,
          onEvent:diagnostics?forwardEvent:undefined,onChange:state=>send('state',{state})});
        send('result',{result:{ready:true}});return;}
      if(type==='analyze-stroke'){
        const {input,learn}=message,result=PCOLStrokeAnalysis.analyze(input,diagnostics);
        if(!learn){send('result',{result});return;}
        const shot=input.observation,model=playerModel(learn.checkpoint,shot.actor,shot.guideMode);
        const frameProfile=learn.frameProfile||model.profile();
        for(const previous of learn.previous)model.observe(previous,input.table);
        model.observe({...shot,id:learn.id,after:input.after,foulCode:input.result.foulCode,points:input.result.score,
          intent:result.intent,intentSchema:1},input.table);
        send('result',{result,opponent:{checkpoint:model.checkpoint(),profile:model.profile(),throughId:learn.id,frameProfile}});return;
      }
      if(!compiler)throw new Error('Decision worker is not initialized');
      if(type==='review'){
        send('result',{result:await PCOLRulingReview.review(message.evidence,input=>engine.simulateAsync(input))});return;
      }
      payload=message.payload;session=new TrialSession(payload.snapshot,payload.options?.cooperativeYield);
      if((type==='decide'||type==='turn')&&Number.isInteger(payload.state.opponentPlayerIndex)){
        const started=diagnostics?performance.now():0,input=payload.humanOpponent||{},observations=diagnostics?[]:null;
        const model=playerModel(input.checkpoint,payload.state.opponentPlayerIndex,payload.state.opponentGuideMode);
        const frameProfile=input.frameProfile||model.profile();
        for(const observation of input.observations||[]){const evidence=model.observe(observation,payload.state);if(evidence)observations?.push(evidence);}
        payload.state.opponentModel=model.profile();
        if(payload.state.difficulty)payload.state.skill=PCOLOpponentModel.execution(frameProfile,payload.state.difficulty,input.balance);
        send('opponent',{profile:payload.state.opponentModel,frameProfile,checkpoint:model.checkpoint(),throughId:input.observations?.at(-1)?.id||0,
          ...(diagnostics?{execution:payload.state.skill,observations,elapsedMs:performance.now()-started}:{})});
      }
      let result;
      if(type==='decide')result=await client.decide(payload.options||{});
      else if(type==='turn')result=await runTurn(diagnostics);
      else if(type==='search')result=await search.run({...payload.options,snapshot:session.root,state:payload.state});
      else if(type==='trial')result=await session.simulate(payload.shot,payload.options);
      else throw new Error('Unknown decision operation');
      if(type==='decide'&&diagnostics) {
        const {shortlist,...compact}=result;
        send('result',{result:compact,shortlistFromSearch:true});
      } else send('result',{result});
    }catch(error){
      session?.cancel();
      // A terminal reply also means the worker can accept the next request.
      if(pendingSearch)await pendingSearch.catch(()=>{});
      send('error',{error:{code:error.code||'worker-failure',message:error.message||String(error),limitKind:error.limitKind||null,stopReason:error.stopReason||null}});
    }
    finally{
      session?.dispose();session=null;payload=null;activeId=null;turnManager=null;
    }
  };
}
module.exports=PCOLDecisionWorker;
