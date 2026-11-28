/* A lazy worker client. Only copied values cross the boundary into physics. */
const PCOLTrial = (() => {
  const moduleCache=new WeakMap();
  function collectModules(factories, compiler=false) {
    let cached=moduleCache.get(factories);
    if(!cached){cached={};moduleCache.set(factories,cached);}
    const key=compiler?'compiler':'physics';
    if(cached[key])return cached[key];
    const sources = {};
    function visit(id) {
      if (sources[id]) return;
      if(typeof factories[id]!=='function')throw new Error('Missing native module '+id);
      const source = factories[id].toString();
      sources[id] = source;
      const parameter = source.match(/^function\s*\([^,]+,[^,]+,\s*([^\s,)]+)/)?.[1];
      if (parameter) for (const match of source.matchAll(new RegExp('\\b' + parameter + '\\((\\d+)\\)', 'g'))) visit(Number(match[1]));
    }
    for (const id of compiler?[13,18,49,50,54]:[13,49,50,54]) visit(id);
    return cached[key]=sources;
  }
  function exportGeometry(mesh) {
    const data = {};
    // Preserve polygon uid order as well as shared edges from the native mesh.
    const groups = [...mesh.groups].sort((a,b) => a.polys[0].uid-b.polys[0].uid);
    for (const group of groups) {
      const vertices = new Map(), p = [], q = [];
      for (const poly of group.polys) {
        const indices = poly.edges.map(edge => {
          if (!vertices.has(edge.va)) {
            vertices.set(edge.va, p.length / 3);
            p.push(edge.va.x, edge.va.y, edge.va.z);
          }
          return vertices.get(edge.va);
        });
        const row = {i:indices,n:[poly.normal.x,poly.normal.y,poly.normal.z],
          f:['ground','sidesoft','sidehard','pocket','tunnel','end'].filter(flag => poly[flag])};
        if (poly.uv) row.uv = Array.from(poly.uv);
        if (poly.bCenter) row.s = [poly.bCenter.x,poly.bCenter.y,poly.bCenter.z,poly.bR];
        q.push(row);
      }
      data[group.name] = {p,q};
      const table = group.polys.find(poly => poly.hasCustomNormalHandler)?.nTable;
      if (table) data[group.name].nt = {array2D:table.array2D.map(row=>row.slice()),maxRow:table.maxRow,maxLine:table.maxLine};
    }
    return {id:mesh.id,data};
  }
  function create({game, factories, getRules, isReady, fixedSnapshot=null, runtimeCache={}}) {
    let worker = null, workerRuntime = null, initialized = null, pending = null, sequence = 0, generation = 0, busy = false;
    let lastResult = null,pacing=null;
    let cachedSnapshot = fixedSnapshot, cachedKey = fixedSnapshot ? JSON.stringify(fixedSnapshot) : null;
    const fixedKey = cachedKey;
    function dispose(reason = 'Trial cancelled') {
      generation++;
      worker?.terminate(); worker = null; initialized = null; workerRuntime = null;
      if (pending) { clearTimeout(pending.timer);clearTimeout(pending.progressTimer); pending.reject(new Error(reason)); pending = null; }
    }
    function request(type, payload, timeout = 10000) {
      return new Promise((resolve,reject) => {
        const id = ++sequence;
        pending = {id,resolve,reject,timer:setTimeout(() => dispose('Trial worker timed out'),timeout)};
        pending.progressTimer=setTimeout(()=>dispose('Trial worker stopped making progress'),60000);
        worker.postMessage({id,type,...payload});
      });
    }
    function exportPhysics() {
      const sim=game._simulator,world=sim._world;
      if(runtimeCache.mesh!==world.meshBody || runtimeCache.sceneId!==sim.sceneId) {
        runtimeCache.mesh=world.meshBody;runtimeCache.sceneId=sim.sceneId;
        runtimeCache.geometry=exportGeometry(world.meshBody);runtimeCache.physics=null;
      }
      let payload=runtimeCache.physics;
      if(!payload || payload.stepSize!==world.stepSize || payload.maxIter!==world.solver.maxIter) {
        payload=runtimeCache.physics={modules:collectModules(factories),geometry:runtimeCache.geometry,
          stepSize:world.stepSize,maxIter:world.solver.maxIter};
      }
      return payload;
    }
    function exportRuntime() {
      const physics=exportPhysics(),state=game._fpc?._stickCtl?._state1,props=state?._cachedProps;
      if(!props)throw new Error('Native shot compiler is unavailable');
      const key=JSON.stringify(['stickName','ballRadius','tipRadius','midRadius','stickLen'].map(name=>props[name]));
      if(runtimeCache.runtimePhysics!==physics || runtimeCache.compilerKey!==key || runtimeCache.cushion!==state._cushionBody) {
        const factory=factories[10],source=factory?.__pcolNativeSource || factory?.toString();
        const compiler=PCOLTrialShot.exportCompiler(game,source);
        runtimeCache.runtime={...physics,modules:collectModules(factories,true),compiler};
        runtimeCache.runtimePhysics=physics;runtimeCache.compilerKey=key;runtimeCache.cushion=state._cushionBody;
      }
      return runtimeCache.runtime;
    }
    function initialize() {
      const payload=exportPhysics();
      if (worker && workerRuntime === payload) return initialized;
      dispose();
      workerRuntime=payload;
      const url = URL.createObjectURL(new Blob([PCOLTrialWorkerSource],{type:'text/javascript'}));
      try { worker = new Worker(url); } finally { URL.revokeObjectURL(url); }
      worker.onmessage = ({data}) => {
        if (!pending || data.id !== pending.id) return;
        if(data.type==='progress'){clearTimeout(pending.progressTimer);pending.progressTimer=setTimeout(()=>dispose('Trial worker stopped making progress'),60000);return;}
        const task = pending; pending = null; clearTimeout(task.timer);clearTimeout(task.progressTimer);
        data.error ? task.reject(new Error(data.error)) : task.resolve(data.result);
      };
      worker.onerror = event => dispose(event.message || 'Trial worker failed');
      initialized = request('init',payload);
      if(pacing)worker.postMessage({type:'control',method:'setPacing',args:[pacing]});
      return initialized;
    }
    function fingerprint() {
      if(fixedSnapshot)return fixedKey;
      const sim=game._simulator,balls=sim.getBalls();
      if(!isReady()||balls.some(b=>b.active&&!b.asleep))throw new Error('Wait for a settled, playable table');
      return JSON.stringify([sim.sceneId,sim._world.evolution,getRules(),balls.map(b=>
        [b.index,b.number,b.radius,b.mass,b.active,b.position.x,b.position.y,b.position.z,b.spot.x,b.spot.y,b.spot.z])]);
    }
    function readSnapshot(refresh=false) {
      if(fixedSnapshot)return fixedSnapshot;
      const key=fingerprint();
      if(cachedSnapshot&&key===cachedKey&&!refresh)return cachedSnapshot;
      const sim = game._simulator;
      const state = {sceneId:sim.sceneId,serial:sim._world.serialize({balls:[]}),rules:getRules(),
        balls:sim.getBalls().map(b => ({i:b.index,n:b.number,r:b.radius,mass:b.mass,active:b.active,
          x:b.position.x,y:b.position.y,z:b.position.z,
          spot:{x:b.spot.x,y:b.spot.y,z:b.spot.z},transient:{rfPower:b.rfPower,
            rfDir:{x:b.rfDir.x,y:b.rfDir.y,z:b.rfDir.z},penetration:b.penetration,
            peneOffset:{x:b.peneOffset.x,y:b.peneOffset.y,z:b.peneOffset.z},collisionMask:b.collisionMask}}))};
      const captured=structuredClone(state);
      if(!cachedSnapshot||key!==cachedKey){cachedKey=key;cachedSnapshot=refresh?structuredClone(captured):captured;}
      return refresh?captured:cachedSnapshot;
    }
    // Explicit/public checks still capture the full world; trials reuse the settled root.
    const snapshot=()=>fixedSnapshot?structuredClone(fixedSnapshot):readSnapshot(true);
    function currentStroke() {
      const ctl = game._fpc;
      if (!ctl.isReadyToStroke()) throw new Error('Aim and let the cue settle before simulating this shot');
      const stroke = new Float32Array(ctl._strokeVars);
      stroke[6] = ctl._stickCtl.getStrokeSpdWithPower(ctl.strokePower);
      return {stroke:Array.from(stroke)};
    }
    const roots = new WeakSet();
    async function runTrial(before, root, compiled, options, rootKey) {
      busy = true;
      try {
        const ready = initialize(), run = generation;
        await ready;
        if (run !== generation || !worker) throw new Error('Trial cancelled');
        const result = await request('simulate',{snapshot:before,stroke:compiled.stroke,options},
          Math.min(600000, Math.max(1, options.wallTimeoutMs || 600000)) + 10000);
        let stale = true;
        try { stale = rootKey !== fingerprint(); } catch (_) {}
        lastResult = {...result,stale,compiled,snapshot:root};
        roots.add(lastResult);
        return lastResult;
      } finally { busy = false; }
    }
    async function simulate(shot, options = {}) {
      if (busy) throw new Error('A trial is already running');
      const before = readSnapshot(),rootKey=cachedKey;
      const compiled = shot == null ? currentStroke() : Array.isArray(shot) || ArrayBuffer.isView(shot)
        ? {stroke:Array.from(new Float32Array(shot))} : PCOLTrialShot.compile(game,shot,fixedSnapshot?before.balls:undefined);
      return runTrial(before,before,compiled,options,rootKey);
    }
    async function simulateFrom(parentResult, shot, options = {}) {
      if (busy) throw new Error('A trial is already running');
      if (!parentResult || !roots.has(parentResult) || parentResult.stale || !parentResult.nextSnapshot || !parentResult.nextBalls)
        throw new Error('A settled legal trial continuation is required');
      if (parentResult.snapshot !== readSnapshot()) throw new Error('Trial root is stale');
      const rootKey=cachedKey;
      if (shot == null) throw new Error('A detached continuation shot is required');
      const compiled = Array.isArray(shot) || ArrayBuffer.isView(shot)
        ? {stroke:Array.from(new Float32Array(shot))} : PCOLTrialShot.compile(game,shot,parentResult.nextBalls);
      return runTrial(parentResult.nextSnapshot,parentResult.snapshot,compiled,options,rootKey);
    }
    async function simulateScenario(scenario, shot, options = {}) {
      if (busy) throw new Error('A trial is already running');
      if (!scenario || typeof scenario !== 'object' || shot == null) throw new Error('A detached scenario and shot are required');
      const root = readSnapshot(), rootKey=cachedKey, before = structuredClone(root);
      if (scenario.serial != null) {
        before.serial = structuredClone(scenario.serial);
        for (const ball of before.balls) delete ball.transient;
      }
      if (scenario.rules != null) before.rules = structuredClone(scenario.rules);
      const balls = scenario.balls != null ? structuredClone(scenario.balls)
        : game._simulator.getBalls().map(b => ({i:b.index,n:b.number,active:b.active,
          x:b.position.x,y:b.position.y,z:b.position.z,r:b.radius}));
      const trialOptions = {...options};
      if(scenario.balls != null)trialOptions.scenarioBalls=balls;
      if (scenario.cuePosition != null) {
        const position = structuredClone(scenario.cuePosition);
        if (!['x','y','z'].every(key => Number.isFinite(position[key]))) throw new Error('Invalid trial cue position');
        const cue = balls.find(b => b.n === 0);
        if (!cue) throw new Error('Scenario cue ball is unavailable');
        Object.assign(cue,position,{active:true});
        trialOptions.cuePosition = position;
      } else delete trialOptions.cuePosition;
      const compiled = Array.isArray(shot) || ArrayBuffer.isView(shot)
        ? {stroke:Array.from(new Float32Array(shot))} : PCOLTrialShot.compile(game,shot,balls);
      return runTrial(before,root,compiled,trialOptions,rootKey);
    }
    return {snapshot,fingerprint,exportRuntime,simulate,simulateFrom,simulateScenario,simulateAim:options => simulate(null,options),
      createSession:root=>create({game,factories,getRules,isReady,fixedSnapshot:structuredClone(root),runtimeCache}),
      compile:shot => { const before=readSnapshot(); return PCOLTrialShot.compile(game,shot,fixedSnapshot?before.balls:undefined); },
      cancel:() => dispose(),dispose,
      setPacing:settings=>{pacing={...settings};worker?.postMessage({type:'control',method:'setPacing',args:[pacing]});},
      getStatus:() => ({busy,initialized:!!worker,lastResult:lastResult && {
        status:lastResult.status,stale:lastResult.stale,steps:lastResult.steps,elapsedMs:lastResult.elapsedMs}})};
  }
  return {create};
})();
module.exports = PCOLTrial;
