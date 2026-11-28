'use strict';
// Detached native-physics replay. No controller, model client, match log or live shot.
// node scripts/local-ai-replay.js --baseline .local/baselines/<id> --cases .local/replays/local-ai-cases.json
// Open the printed URL. Baseline runs first; POST {"variant":"current"} to /replay/run when edits are ready.
const fs=require('node:fs');
const path=require('node:path');
const http=require('node:http');
const {createHash}=require('node:crypto');
const gameHost=require('./arena-browser-host');
const ROOT=path.resolve(__dirname,'..');
const MODULES=['rules-core','search-geometry','tactical-policy','tactical-brain','shot-skill','development-search','continuation-planner','candidate-search'];
function bundle(root) {
  const files=MODULES.map(name=>({name,source:fs.readFileSync(path.join(root,'src',name+'.js'),'utf8')}));
  return {hash:createHash('sha256').update(files.map(f=>f.source).join('\n')).digest('hex'),
    source:files.map(f=>f.source.replace(/^.*module\.exports\s*=.*$/gm,'')).join('\n')+
      '\nreturn {core:PCOLCore,geometry:PCOLSearchGeometry,policy:PCOLTacticalPolicy,brain:PCOLTacticalBrain,skill:PCOLShotSkill,development:PCOLDevelopment,continuation:PCOLContinuation,search:PCOLSearch};'};
}
async function browserMain() {
  const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const get=async route=>{const r=await fetch(route);if(!r.ok)throw new Error(await r.text());return r.json();};
  const post=async(route,value)=>{const r=await fetch(route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(value)});if(!r.ok)throw new Error(await r.text());return r.json();};
  const fixedDraws=[];let randomState=0x6d2b79f5;
  for(let n=0;n<4;n++){
    if(n%2)fixedDraws.push(fixedDraws[n-1].map(v=>1-v));
    else fixedDraws.push(Array.from({length:3},()=>{randomState=(Math.imul(randomState,1664525)+1013904223)>>>0;return(randomState+.5)/4294967296;}));
  }
  let host,reference;
  const commonEvaluations=new Map();
  function makeTrial(position) {
    const raw=host.getTrial().createSession(position.snapshot);
    // Same root binding as codex-controller.bind; continuations use native nextSnapshot.
    return {...raw,simulate:(shot,options={})=>raw.simulateScenario({
      balls:position.scenarioBalls||position.snapshot.balls,rules:position.snapshot.rules},shot,options)};
  }
  function stateFor(position) {return {...host.getState(position.snapshot),...position.state,skill:'strong',style:position.state?.style||'balanced'};}
  function chance(state,result) {
    if(!result.nextBalls||!result.nextSnapshot)return null;
    const rules={...state.rules,...result.nextSnapshot.rules,...result.nextContext};
    if(!rules.ballOn)return {terminal:true,nextActor:rules.playerIndex,ownChance:0,opponentChance:0};
    const next={...state,balls:result.nextBalls,rules,scores:rules.scores,touching:null,
      remainingPoints:reference.core.remainingPoints(result.nextBalls,rules.ballOn,{freeBall:!!rules.freeBallAvailable&&!rules.freeBallDeclined})};
    const layout=reference.policy.layout(next,reference.geometry),own=rules.playerIndex===state.rules.playerIndex;
    return {nextActor:rules.playerIndex,ownChance:own?layout.best:0,opponentChance:own?0:layout.best,
      nextRouteCount:layout.lanes,snookered:layout.snookered===true};
  }
  function outcome(state,r) {return {status:r.status,points:r.adjudication?.score??null,foulCode:r.adjudication?.foulCode??null,
    continueBreak:r.adjudication?.continueBreak??null,potted:r.potted||[],chanceProxy:chance(state,r)};}
  async function verify(position,candidate) {
    const cacheKey=JSON.stringify([position.id,candidate.shot,candidate.nominatedColour??null]);
    if(commonEvaluations.has(cacheKey))return {...commonEvaluations.get(cacheKey),reused:true};
    const trial=makeTrial(position),state=stateFor(position),rows=[];
    const descriptor=reference.skill.describe(state,candidate,'strong');
    try {
      const nominal=await trial.simulate(candidate.shot,{nominatedColour:candidate.nominatedColour,maxWallMs:5000});
      for(let sampleIndex=0;sampleIndex<fixedDraws.length;sampleIndex++) {
        let i=0;const shot=reference.skill.perturb(candidate.shot,descriptor,()=>fixedDraws[sampleIndex][i++%3]);
        const result=await trial.simulate(shot,{nominatedColour:candidate.nominatedColour,maxWallMs:5000});
        rows.push({sampleIndex,...outcome(state,result)});
      }
      const result={nominal:outcome(state,nominal),samples:rows,descriptor,reused:false};
      commonEvaluations.set(cacheKey,result);return result;
    } finally {trial.dispose();}
  }
  async function replay(task) {
    const modules=new Function(task.bundle.source)();
    reference||=new Function(task.reference.source)();
    for(const row of task.previous?.rows||[])if(row.selected&&row.validation?.samples?.length===4)
      commonEvaluations.set(JSON.stringify([row.id,row.selected.shot,row.selected.nominatedColour??null]),row.validation);
    const rows=[];
    const result=()=>({variant:task.variant,sourceHash:task.bundle.hash,referenceHash:task.reference.hash,options:task.options,fixedDraws,rows});
    window.PCOLReplay={task:task.variant,rows};
    for(const position of task.cases) {
      await post('/replay/progress',{variant:task.variant,case:position.id,phase:'search',done:rows.length,total:task.cases.length});
      const trial=makeTrial(position),state=stateFor(position);
      const search=modules.search.create({getTrial:()=>trial,getState:host.getState,
        geometry:modules.geometry,policy:modules.policy,brain:modules.brain,skill:modules.skill,development:modules.development,
        continuation:modules.continuation.create({geometry:modules.geometry,policy:modules.policy,core:modules.core,development:modules.development,skill:modules.skill})});
      let found,audit;
      try {found=await search.run({...task.options,trial,snapshot:position.snapshot,state,plan:position.activePlan||position.plan||undefined,onAudit:value=>audit=value});}
      catch(error){rows.push({id:position.id,error:error.stack||error.message});await post('/replay/result',{result:result(),partial:true});continue;}
      finally {trial.dispose();}
      const selected=found.selected||found.candidates?.[0];
      const row={id:position.id,label:position.label,source:position.source,sampleType:position.sampleType,status:found.status,elapsedMs:found.elapsedMs,
        counts:found.counts,stages:found.stages,searchIntent:found.searchIntent,
        selected:selected?{shot:selected.shot,kind:selected.kind,effect:selected.effect,targetIndex:selected.targetIndex,
          pocketIndex:selected.pocketIndex,nominatedColour:selected.nominatedColour,score:selected.score,nominalScore:selected.nominalScore,
          risk:selected.risk,plan:selected.plan,intent:selected.intent,features:selected.features,evidence:selected.evidence}:null};
      if(audit) {
        const evidence=e=>e&&({points:e.points,legal:e.legal,foulCode:e.foulCode,nextActor:e.nextActor,components:e.components,
          sampleIndex:e.sampleIndex,continuation:e.continuation&&{status:e.continuation.status,coverage:e.continuation.coverage,
            trials:e.continuation.trials,depth:e.continuation.depth,verifiedPath:e.continuation.verifiedPath}});
        row.audit={rankingIds:audit.ranking.map(c=>c.id),verifiedIds:audit.accepted.filter(c=>c.evidence?.samples?.length).map(c=>c.id),
          accepted:audit.accepted.map(c=>({id:c.id,targetIndex:c.targetIndex,pocketIndex:c.pocketIndex,kind:c.kind,effect:c.effect,
            softContact:!!c.softContact,development:c.development||null,nominalPoints:c.outcome?.score,foulCode:c.outcome?.foulCode,
            score:c.score,risk:c.risk,evidence:{nominal:evidence(c.evidence?.nominal),samples:c.evidence?.samples?.map(evidence),
              execution:c.evidence?.execution,continuation:c.evidence?.continuation}}))};
      }
      if(selected){
        await post('/replay/progress',{variant:task.variant,case:position.id,phase:'fixed-samples',done:rows.length,total:task.cases.length});
        try {row.validation=await verify(position,selected);}catch(error){row.validation={error:error.stack||error.message};}
      }
      rows.push(row);
      await post('/replay/result',{result:result(),partial:true});
      await post('/replay/progress',{variant:task.variant,case:position.id,phase:'case-complete',done:rows.length,total:task.cases.length});
    }
    return result();
  }
  try {
    for(let n=0;n<300&&!window.PCOLPatch;n++)await pause(100);
    if(!window.PCOLPatch)throw new Error('PCOL patch did not initialize');
    let started=false;
    for(let n=0;n<300&&!host;n++) {
      if(!started)started=!!window.PCOLPatch.startHotseat();
      try {host=window.PCOLPatch.codexHost;if(!host)throw new Error('host not ready');host.captureInitial();}
      catch(_){host=null;await pause(100);}
    }
    if(!host)throw new Error('Native hotseat physics host did not initialize');
    host.freeze();
    await post('/replay/progress',{phase:'ready',build:host.build});
    for(;;) {
      const task=await get('/replay/task');
      if(!task){await pause(1000);continue;}
      try {await post('/replay/result',{result:await replay(task)});}
      catch(error){await post('/replay/result',{error:error.stack||error.message,variant:task.variant});}
    }
  } catch(error) {await post('/replay/progress',{phase:'error',error:error.stack||error.message});}
}
function createReplayServer({baseline,cases,port=4318,output,variant='baseline',resume=false}) {
  const baselineRoot=path.resolve(ROOT,baseline),casesFile=path.resolve(ROOT,cases);
  const outputFile=path.resolve(ROOT,output||'.local/replays/local-ai-results.json');
  const reference=bundle(baselineRoot),queue=variant?[variant]:[],results=resume&&fs.existsSync(outputFile)?JSON.parse(fs.readFileSync(outputFile,'utf8')):
    {baseline:baselineRoot,cases:casesFile,variants:{}};
  let status={phase:'waiting-for-browser'},active=null;
  const json=(res,value,code=200)=>{res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(value));};
  const readBody=async req=>{let body='';for await(const chunk of req)body+=chunk;return JSON.parse(body||'{}');};
  const server=http.createServer(async(req,res)=>{
    try {
      if(!['127.0.0.1:'+port,'localhost:'+port].includes(req.headers.host))return json(res,{error:'Invalid host'},403);
      const url=new URL(req.url,'http://'+req.headers.host),route=url.pathname;
      if(req.headers.origin&&req.headers.origin!==url.origin)return json(res,{error:'Same origin required'},403);
      if(route==='/replay/status')return json(res,{...status,active,queued:queue,completed:Object.keys(results.variants),output:outputFile});
      if(route==='/replay/task'&&req.method==='GET') {
        if(active||!queue.length||!fs.existsSync(casesFile))return json(res,null);
        const parsed=JSON.parse(fs.readFileSync(casesFile,'utf8')),positions=Array.isArray(parsed)?parsed:parsed.cases;
        if(!Array.isArray(positions)||positions.length<1||positions.length>10)throw new Error('Replay requires 1-10 saved cases');
        active=queue.shift();status={phase:'running',variant:active};
        return json(res,{variant:active,bundle:active==='baseline'?reference:bundle(ROOT),reference,cases:positions,
          previous:active==='current'?results.variants.baseline:null,
          options:{budgetMs:30000,maxCandidates:96,maxResults:4,skill:'strong',riskSamples:2,continuationTrials:6}});
      }
      if(route==='/replay/runner.js'&&req.method==='GET'){res.writeHead(200,{'Content-Type':'application/javascript'});return res.end('('+browserMain.toString()+')();');}
      if(route==='/arena-patch.js'&&req.method==='GET'){res.writeHead(200,{'Content-Type':'application/javascript'});return res.end(fs.readFileSync(path.join(baselineRoot,'outputs/pcol-rules-patch.user.js')));}
      if(route.startsWith('/replay/')&&req.method==='POST') {
        const data=await readBody(req);
        if(route==='/replay/run') {
          if(!['baseline','current'].includes(data.variant))throw new Error('variant must be baseline or current');
          if(active||queue.length)throw new Error('Replay already queued or active');
          queue.push(data.variant);return json(res,{ok:true});
        }
        if(route==='/replay/progress'){status=data;return json(res,{ok:true});}
        if(route==='/replay/result') {
          if(data.error)status={phase:'error',variant:data.variant,error:data.error};
          else {results.variants[data.result.variant]=data.result;status={phase:data.partial?'running':'complete',variant:data.result.variant};
            fs.mkdirSync(path.dirname(outputFile),{recursive:true});fs.writeFileSync(outputFile,JSON.stringify(results,null,2)+'\n');}
          if(!data.partial)active=null;return json(res,{ok:true});
        }
      }
      if(req.method!=='GET'&&req.method!=='HEAD')return json(res,{error:'Unsupported route'},404);
      if(route==='/pcol/') {
        const end=res.end.bind(res);res.end=(chunk,...args)=>end(chunk?Buffer.from(String(chunk).replace('</head>','<script defer src="/replay/runner.js"></script></head>')):chunk,...args);
      }
      if(await gameHost(req,res))return;
      return json(res,{error:'Not found'},404);
    } catch(error){if(!res.headersSent)json(res,{error:error.message},500);else res.end();}
  });
  return server;
}
if(require.main===module) {
  const option=name=>{const i=process.argv.indexOf('--'+name);return i<0?null:process.argv[i+1];};
  const baseline=option('baseline'),cases=option('cases');
  if(!baseline||!cases)throw new Error('Required: --baseline <frozen directory> --cases <saved cases JSON>');
  const port=Number(option('port')||4318),server=createReplayServer({baseline,cases,port,output:option('output'),
    variant:process.argv.includes('--idle')?null:option('variant')||'baseline',resume:process.argv.includes('--resume')});
  server.listen(port,'127.0.0.1',()=>console.log('Detached native replay: http://127.0.0.1:'+port+'/pcol/?codexArena=1'));
}
module.exports={bundle,createReplayServer};
