/* GPU results arrive on later frames. One query stays owned here until its
 * result is available; reading telemetry never waits for GPU completion. */
const PCOLRenderTelemetry=(()=>{
  function create({engine,now=()=>performance.now(),window:win=globalThis.window,navigator:nav=globalThis.navigator}={}) {
    const gl=engine._gl,extension=engine.webGLVersion===2?engine.getCaps().timerQuery:null;
    const supported=!!extension;
    let query=null,active=false,pending=false,disposed=false,status=supported?'ready':'unsupported';
    let frameAt=0,rafTimestamp=null,rafDelayMs=null,rendered=false,frameWorkMs=0;
    let queryFrameAt=null,pendingFrames=0,gpuMs=null,gpuFrameAt=null,gpuResultAt=null,invalidQueries=0;
    function release(lost=false) {
      if(query&&!lost){if(active)gl.endQuery(extension.TIME_ELAPSED_EXT);gl.deleteQuery(query);}
      query=null;active=pending=false;queryFrameAt=null;pendingFrames=0;
    }
    function clearResult(){gpuMs=gpuFrameAt=gpuResultAt=null;}
    function beginFrame(timestamp) {
      frameAt=now();rafTimestamp=Number.isFinite(timestamp)?timestamp:null;
      rafDelayMs=rafTimestamp===null?null:Math.max(0,frameAt-rafTimestamp);
      rendered=false;frameWorkMs=0;
      if(disposed||!supported)return;
      if(engine._contextWasLost){release(true);clearResult();status='context-lost';return;}
      if(status==='context-lost')status='ready';
      if(!pending)return;
      pendingFrames++;
      if(gl.getParameter(extension.GPU_DISJOINT_EXT)){
        invalidQueries++;release();clearResult();status='disjoint';return;
      }
      if(gl.getQueryParameter(query,gl.QUERY_RESULT_AVAILABLE)){
        gpuMs=gl.getQueryParameter(query,gl.QUERY_RESULT)/1e6;
        gpuFrameAt=queryFrameAt;gpuResultAt=frameAt;pending=false;pendingFrames=0;status='ready';
      }else if(pendingFrames>=120){
        invalidQueries++;release();status='query-expired';
      }
    }
    function beginRender() {
      rendered=true;
      if(disposed||!supported||active||pending||engine._contextWasLost)return;
      // Respect an existing Babylon instrument or another elapsed-time query.
      if(engine._currentNonTimestampToken||gl.getQuery(extension.TIME_ELAPSED_EXT,gl.CURRENT_QUERY)){
        status='query-in-use';return;
      }
      if(gl.getParameter(extension.GPU_DISJOINT_EXT)){clearResult();status='disjoint';return;}
      if(!query)query=gl.createQuery();
      gl.beginQuery(extension.TIME_ELAPSED_EXT,query);active=true;queryFrameAt=frameAt;status='measuring';
    }
    function endRender() {
      if(!active)return;
      if(engine._contextWasLost){release(true);clearResult();status='context-lost';return;}
      gl.endQuery(extension.TIME_ELAPSED_EXT);active=false;pending=true;
    }
    function endFrame(){frameWorkMs=now()-frameAt;}
    function context() {
      return {rendered,frameWorkMs,rafTimestamp,rafDelayMs,gpuSupported:supported,gpuStatus:status,
        gpuMs,gpuFrameAt,gpuResultAt,gpuResultAgeMs:gpuResultAt===null?null:Math.max(0,frameAt-gpuResultAt),
        gpuPendingFrames:pendingFrames,gpuInvalidQueries:invalidQueries};
    }
    function environment(scene) {
      const info=engine.getGlInfo(),canvas=engine.getRenderingCanvas();
      const targets=new Set((scene?.textures||[]).filter(texture=>texture.isRenderTarget));
      for(const target of scene?.customRenderTargets||[])targets.add(target);
      const processes=new Set(scene?.postProcesses||[]);
      for(const camera of scene?.cameras||[]){
        for(const target of camera.customRenderTargets||[])targets.add(target);
        for(const process of camera._postProcesses||[])if(process)processes.add(process);
      }
      return {renderer:info.renderer,vendor:info.vendor,glVersion:info.version,webGLVersion:engine.webGLVersion,
        renderWidth:engine.getRenderWidth(),renderHeight:engine.getRenderHeight(),
        canvasWidth:canvas.clientWidth,canvasHeight:canvas.clientHeight,devicePixelRatio:win?.devicePixelRatio??1,
        hardwareScalingLevel:engine.getHardwareScalingLevel(),contextAttributes:gl.getContextAttributes(),
        hardwareConcurrency:nav?.hardwareConcurrency??null,deviceMemory:nav?.deviceMemory??null,
        gpuTimer:{supported,status,scope:'scene-render-gpu-commands',resultDelivery:'later-frame',maxPendingQueries:1},
        rafTimingScope:'callback-start-minus-raf-timestamp',
        renderTargets:[...targets].map(target=>{const size=target.getSize();return {name:target.name,width:size.width,height:size.height,samples:target.samples??1};}),
        postProcesses:[...processes].filter(Boolean).map(process=>({name:process.name,width:process.width,height:process.height,samples:process.samples??1}))};
    }
    function reset(){release(!!engine._contextWasLost);clearResult();invalidQueries=0;rendered=false;frameWorkMs=0;rafTimestamp=rafDelayMs=null;status=supported?'ready':'unsupported';}
    function dispose(){if(disposed)return;release(!!engine._contextWasLost);clearResult();disposed=true;status='disposed';}
    return {beginFrame,beginRender,endRender,endFrame,context,environment,reset,dispose};
  }
  return {create};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=PCOLRenderTelemetry;
