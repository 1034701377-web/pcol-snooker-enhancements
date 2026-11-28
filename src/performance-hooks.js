/* Instrument the native frame boundaries and fixed, coarse functions. No
 * per-ball hooks, physics changes, extra animation loop or stack collection. */
const PCOLPerformanceHooks=(()=>{
  function create({app,game,profiler,renderTelemetry,isEnabled=()=>true,getContext=()=>({}),onReport=()=>{}}){
    const permanent=[],sceneHooks=[],coverage=new Map();
    let scene=null,camera=null,view=null,frameOpen=false,recording=false,frameId=null,pendingReset=false,endReason=null;
    let disposed=false,inputAt=0,inputType='',lastEnvironmentAt=-Infinity,environment={},nextMatch=null,suspended=false;
    let rafTimestamp=null,currentContext=null,frameStarted=0,lastMainWorkMs=0;
    const now=()=>performance.now();
    function timed(name,original){
      const id=profiler.register(name);
      return function(){
        if(!recording||!isEnabled())return original.apply(this,arguments);
        const token=profiler.enter(id);
        try{return original.apply(this,arguments);}finally{profiler.leave(token);}
      };
    }
    function hook(object,key,name,scope=permanent){
      const available=typeof object?.[key]==='function';coverage.set(name,available);
      if(!available)return;
      const own=Object.prototype.hasOwnProperty.call(object,key),original=object[key];
      const measured=timed(name,original);
      const wrapped=name==='scene.render'&&renderTelemetry?function(){
        if(!frameOpen)return measured.apply(this,arguments);
        renderTelemetry.beginRender();
        try{return measured.apply(this,arguments);}finally{renderTelemetry.endRender();}
      }:measured;
      object[key]=wrapped;
      scope.push(()=>{if(object[key]===wrapped){if(own)object[key]=original;else delete object[key];}});
    }
    function restore(list){for(const undo of list.splice(0).reverse())undo();}
    function syncScene(force=false){
      const next=game._gView,nextScene=next?._scene,nextCamera=next?.camera;
      if(!force&&view===next&&scene===nextScene&&camera===nextCamera)return;
      restore(sceneHooks);view=next;scene=nextScene;camera=nextCamera;
      hook(view,'update','view.update',sceneHooks);
      hook(view?.gunsight,'update','aim.update',sceneHooks);
      hook(view?._tableView,'updateChildren','table.updateChildren',sceneHooks);
      hook(view?.powerUI,'updateUI','power.updateUI',sceneHooks);
      hook(scene,'render','scene.render',sceneHooks);
      hook(scene,'_animate','scene.animate',sceneHooks);
      hook(scene,'_evaluateActiveMeshes','scene.evaluateActiveMeshes',sceneHooks);
      hook(scene,'_renderForCamera','scene.renderForCamera',sceneHooks);
      hook(scene?._renderingManager,'render','scene.drawGroups',sceneHooks);
      hook(camera,'update','camera.update',sceneHooks);
      hook(camera,'_checkInputs','camera.checkInputs',sceneHooks);
    }
    function context(){
      const at=now();
      if(at-lastEnvironmentAt>=1000){
        lastEnvironmentAt=at;
        const memory=globalThis.performance?.memory,engine=app._engine;
        environment={heapUsed:memory?.usedJSHeapSize??null,heapTotal:memory?.totalJSHeapSize??null,
          sceneMeshes:scene?.meshes?.length??null,sceneMaterials:scene?.materials?.length??null,
          sceneTextures:scene?.textures?.length??null,activeMeshes:scene?._activeMeshes?.length??null,
          drawCalls:engine?._drawCalls?.current??null,renderLoops:engine?._activeRenderLoops?.length??null,
          beginObservers:engine?.onBeginFrameObservable?.observers?.length??null,
          endObservers:engine?.onEndFrameObservable?.observers?.length??null};
      }
      currentContext={...getContext(),...environment,...renderTelemetry?.context(),frameId,inputType,inputAgeMs:inputAt?Math.max(0,at-inputAt):null};
      return currentContext;
    }
    function report(value){if(value&&frameId)onReport(value,frameId);}
    function startMatch(id){
      report(profiler.reset());renderTelemetry?.reset();frameId=id;recording=true;pendingReset=false;endReason=null;lastEnvironmentAt=-Infinity;syncScene(true);
    }
    // The existing engine invokes these methods around its entire render loop.
    const engine=app._engine;
    // On initial attach Babylon has not bound its rAF callback yet. Capture
    // the loop before runRenderLoop binds it; also cover an already bound loop.
    for(const key of ['_renderLoop','_bindedRenderFunction'])if(typeof engine?.[key]==='function'){
      const original=engine[key];
      const callback=function(timestamp){rafTimestamp=timestamp;return original.apply(this,arguments);};
      engine[key]=callback;
      permanent.push(()=>{if(engine[key]===callback)engine[key]=original;});
    }
    coverage.set('engine.frame',typeof engine?.beginFrame==='function'&&typeof engine?.endFrame==='function');
    if(coverage.get('engine.frame')){
      const originalBegin=engine.beginFrame,originalEnd=engine.endFrame;
      const timedBegin=profiler.wrap('engine.beginFrame',originalBegin),timedEnd=profiler.wrap('engine.endFrame',originalEnd);
      const begin=function(...args){
        frameStarted=now();
        if(nextMatch){const id=nextMatch;nextMatch=null;startMatch(id);}
        if(recording&&isEnabled()){
          suspended=false;
          if(pendingReset){report(profiler.reset());pendingReset=false;syncScene(true);}
          syncScene();renderTelemetry?.beginFrame(rafTimestamp);frameOpen=true;profiler.beginFrame();
          return timedBegin.apply(this,args);
        }
        if(recording&&!suspended){const paused=profiler.drain('exit');if(paused){paused.reason='visibility-or-recording-pause';report(paused);}pendingReset=true;suspended=true;}
        return originalBegin.apply(this,args);
      };
      const end=function(...args){
        try{return frameOpen?timedEnd.apply(this,args):originalEnd.apply(this,args);}
        finally{lastMainWorkMs=now()-frameStarted;if(frameOpen){renderTelemetry?.endFrame();
          if(currentContext&&renderTelemetry)Object.assign(currentContext,renderTelemetry.context());
          profiler.endFrame();frameOpen=false;if(endReason){report(profiler.drain(endReason));endReason=null;recording=false;}
          if(nextMatch){const id=nextMatch;nextMatch=null;startMatch(id);}}}
      };
      engine.beginFrame=begin;engine.endFrame=end;
      permanent.push(()=>{if(engine.beginFrame===begin)engine.beginFrame=originalBegin;if(engine.endFrame===end)engine.endFrame=originalEnd;});
    }
    hook(app._gTimer,'tick','gameTimer.tick');
    hook(app._uiLayer,'update','nativeUI.update');
    hook(game,'updateActing','game.updateActing');
    for(const [name,control] of Object.entries(game._subControl||{}))hook(control,'update','control.'+name);
    hook(game._simulator,'step','physics.step');
    hook(game._simulator,'save','physics.save');
    hook(game._simulator?._world,'predict','aim.predict');
    hook(game._model,'reqRoundResult','rules.roundResult');
    hook(game._model,'_response','rules.syncResponse');
    syncScene();
    return {context,report,syncScene,wrap:timed,
      lastFrameWorkMs:()=>lastMainWorkMs,
      coverage:()=>Object.fromEntries(coverage),
      input(type){inputAt=now();inputType=type;},
      suspend(){
        if(!recording||suspended)return;
        const value=profiler.drain('exit');
        if(value){value.reason='visibility-pause';report(value);}
        pendingReset=true;suspended=true;
        renderTelemetry?.reset();lastMainWorkMs=0;
      },
      enter(name){return !disposed&&recording&&isEnabled()?profiler.enter(profiler.register(name)):0;},
      leave(token){profiler.leave(token);},
      measure(name,fn,diagnostic=false){
        if(disposed||!recording||!isEnabled())return fn();
        const token=profiler.enter(profiler.register(name),diagnostic?{diagnostic:true}:undefined);
        try{return fn();}finally{profiler.leave(token);}
      },
      beginMatch(id){if(frameOpen)nextMatch=id;else startMatch(id);},
      endMatch(reason){if(!recording)return;if(frameOpen)endReason=reason;else{report(profiler.drain(reason));recording=false;}},
      dispose(){if(disposed)return;report(profiler.dispose());renderTelemetry?.dispose();disposed=true;recording=false;restore(sceneHooks);restore(permanent);}
    };
  }
  return {create};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=PCOLPerformanceHooks;
