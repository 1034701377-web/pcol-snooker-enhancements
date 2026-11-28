'use strict';
// Loopback-only controller transport. All physics stays in the original PCOL worker.
const http=require('node:http'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const gameHost=require('./arena-browser-host');
const {CONFIG}=require('../src/codex-match-core');
const ROOT=path.resolve(__dirname,'..'),BASE=path.join(ROOT,'.local','matches','codex-luna-v1');
const competition={model:CONFIG.model,matches:CONFIG.matches.map(match=>({...match,tier:CONFIG.serviceTier})),localStyle:CONFIG.localStyle,winsRequired:CONFIG.winsRequired,skill:CONFIG.skill};
const clone=x=>structuredClone(x);
function fingerprint(){const rows=[];for(const dir of ['src','scripts','standalone'])if(fs.existsSync(path.join(ROOT,dir)))for(const f of fs.readdirSync(path.join(ROOT,dir)).sort())if(/\.(js|css|html)$/.test(f))rows.push([dir+'/'+f,crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT,dir,f))).digest('hex')]);const built='outputs/pcol-rules-patch.user.js';if(fs.existsSync(path.join(ROOT,built)))rows.push([built,crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT,built))).digest('hex')]);const hash=files=>crypto.createHash('sha256').update(JSON.stringify(files)).digest('hex');return {sha256:hash(rows),executionSha256:hash(rows.filter(([name])=>!name.startsWith('standalone/'))),files:rows};}
function createServer({port=4317,player=null,baseDir=BASE,fingerprintSource=fingerprint}={}){
 let version=fingerprintSource();const startupExecutionVersion=version.executionSha256;let state={phase:'loading',tokenLimit:null,metrics:{tokens:0},version:version.sha256},checkpoint=null,runDir=null,running=false,activeAbort=null,toolSequence=0;
 const streams=new Set(),pending=new Map(),queue=[];let poll=null,deciding=false,closing=null;
 const transportId=crypto.randomUUID();let accounting={tokens:0,attempts:[]},tokenLimit=null,competitionVersion=null;
 fs.mkdirSync(baseDir,{recursive:true});
 const latest=path.join(baseDir,'latest.json');
 if(fs.existsSync(latest)){const ref=JSON.parse(fs.readFileSync(latest,'utf8'));const p=path.join(baseDir,path.basename(ref.id),'checkpoint.json');if(fs.existsSync(p)){checkpoint=JSON.parse(fs.readFileSync(p,'utf8'));runDir=path.dirname(p);state={...checkpoint.view,phase:'paused',error:null,resumable:true,tokenLimit:null};}const progress=path.join(baseDir,path.basename(ref.id),'server-state.json');if(fs.existsSync(progress)){runDir=path.dirname(progress);const saved=JSON.parse(fs.readFileSync(progress,'utf8'));accounting=saved.accounting||accounting;tokenLimit=saved.tokenLimit??null;competitionVersion=saved.competitionVersion||null;if(!checkpoint&&accounting.attempts.length)state={...state,phase:'paused',error:'Previous model attempt has no completed table checkpoint; inspect the saved log before restarting.'};}}
 const write=(file,data)=>{const temp=file+'.tmp';fs.writeFileSync(temp,JSON.stringify(data));fs.renameSync(temp,file);};
 function begin(){if(runDir)return;const id='codex_'+new Date().toISOString().replace(/[:.]/g,'-');runDir=path.join(baseDir,id);fs.mkdirSync(runDir);write(latest,{id});write(path.join(runDir,'manifest.json'),{schema:'pcol-codex-v1',created:new Date().toISOString(),version,...competition,tokenLimit});}
 function log(kind,data={}){begin();fs.appendFileSync(path.join(runDir,'events.jsonl'),JSON.stringify({...data,time:new Date().toISOString(),kind,codeVersion:version.sha256,executionVersion:version.executionSha256})+'\n');}
 function progress(){begin();write(path.join(runDir,'server-state.json'),{version:version.sha256,executionVersion:version.executionSha256,competitionVersion,tokenLimit,accounting,updatedAt:new Date().toISOString()});}
 function pristine(cp){const s=cp?.session,m=s?.metrics||{};return !!s&&accounting.attempts.every(a=>a.status==='failed')&&!s.frameShots&&!s.frames?.length&&!s.results?.length&&!s.pending&&!s.pendingExecution&&!s.lastOutcome&&!m.modelCalls&&!m.modelShots&&!m.localShots;}
 function versionMismatch(message){return Object.assign(new Error(message),{code:'SOURCE_VERSION_MISMATCH',status:409});}
 function requireCompatible(cp=checkpoint){if(!cp)return;const full=cp.version||cp.view?.version,execution=cp.executionVersion||cp.view?.executionVersion;if(full===version.sha256||execution===version.executionSha256||pristine(cp))return;throw versionMismatch('Execution version changed or is missing from active checkpoint; loading or overwriting it is refused to keep the baseline fixed');}
 function updateCheckpointPresentation(){if(!checkpoint)return;const next=clone(checkpoint);next.version=version.sha256;next.executionVersion=version.executionSha256;if(next.view)next.view.version=version.sha256;write(path.join(runDir,'checkpoint.json'),next);checkpoint=next;}
 function refreshPresentation(){
  const next=fingerprintSource();
  if(next.executionSha256!==startupExecutionVersion)throw versionMismatch('Execution source changed after server startup; frozen match execution cannot continue with different code');
  requireCompatible();
  if(next.sha256===version.sha256)return;
  const previousVersion=version;version=next;
  log('presentation.version',{previousVersion,version,sessionPreserved:true});
  // Presentation refresh changes only version fields in the existing checkpoint.
  // Do not reconstruct its session, accounting, savedAt, or view contents.
  updateCheckpointPresentation();state={...state,version:version.sha256};progress();broadcast();
 }
 function currentState(){
  const m=state.metrics||{},session=checkpoint?.session,storedCurrent=(session?.results?.length||0)>(session?.matchIndex??0);
  const frames=(state.history||[]).reduce((n,match)=>n+(match.frames?.length||0),0)+(storedCurrent?0:(session?.frames?.length||0));
  const effort=CONFIG.matches[session?.matchIndex??0]?.effort,settings=state.settings?.resolved?state.settings:state.settings?.settings?.[effort];
  return {...state,running,tokenLimit,metrics:{...m,tokens:accounting.tokens,totalTokens:accounting.tokens,modelAttempts:accounting.attempts.length,failedModelAttempts:accounting.attempts.filter(a=>a.status==='failed').length,unknownUsageAttempts:accounting.attempts.filter(a=>a.status!=='active'&&!a.usage).length,completedFrames:frames,modelAverageMs:m.modelShots?m.modelDecisionMs/m.modelShots:null,localAverageMs:m.localShots?m.localDecisionMs/m.localShots:null},budget:{...(state.budget||{}),tokenLimit,usedTokens:accounting.tokens},logging:{active:!!runDir,directory:runDir},...(settings?{modelConfirmation:{confirmed:true,resolved:settings.resolved,reported:settings.providerObserved,note:'Codex app-server 已确认模型、推理档位和 priority；服务端实际执行档位未单独返回。'}}:{})};
 }
 const broadcast=()=>{const text='data: '+JSON.stringify(currentState())+'\n\n';for(const res of streams)res.write(text);};
 function setState(next){state={...state,...next};broadcast();}
 function save(cp){requireCompatible();requireCompatible(cp);begin();if(checkpoint?.version&&checkpoint.version!==version.sha256)log(checkpoint.executionVersion===version.executionSha256?'checkpoint.presentation-version-update':'checkpoint.unplayed-version-update',{previousVersion:checkpoint.version,version:version.sha256,failedModelAttempts:accounting.attempts.length,retainedTokens:accounting.tokens,...(pristine(checkpoint)?{strokes:0}:{sessionPreserved:true})});checkpoint={...clone(cp),version:version.sha256,executionVersion:version.executionSha256,server:{tokenLimit,accounting},savedAt:new Date().toISOString()};checkpoint.view={...checkpoint.view,tokenLimit,metrics:{...checkpoint.view?.metrics,tokens:accounting.tokens,totalTokens:accounting.tokens}};write(path.join(runDir,'checkpoint.json'),checkpoint);progress();}
 function recordUsage(attempt,usage){if(!usage)return;attempt.usage=clone(usage);const u=usage.total||usage.last||usage;const count=Number(u.totalTokens??u.total_tokens??((u.inputTokens??u.input_tokens??0)+(u.outputTokens??u.output_tokens??0)));if(Number.isFinite(count)&&count>=0){const next=Math.max(attempt.tokens||0,count);accounting.tokens+=next-(attempt.tokens||0);attempt.tokens=next;}progress();broadcast();}
 const json=(res,body,status=200)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(body));};
 async function body(req){let size=0,chunks=[];for await(const c of req){size+=c.length;if(size>64*1024*1024)throw new Error('Request too large');chunks.push(c);}return JSON.parse(Buffer.concat(chunks).toString()||'{}');}
 function getPlayer(){if(!player){const {CodexPlayer}=require('./codex-player');player=new CodexPlayer();}return player;}
 function callBrowser(name,args,meta){return new Promise((resolve,reject)=>{const id=transportId+'-'+String(++toolSequence),timer=setTimeout(()=>{pending.delete(id);const queued=queue.findIndex(task=>task.id===id);if(queued>=0)queue.splice(queued,1);reject(new Error('Browser trial tool timed out'));},120000);pending.set(id,{resolve,reject,timer});queue.push({id,name,args,meta});if(poll){json(poll,queue.shift());poll=null;}});}
 const server=http.createServer(async(req,res)=>{
  try{
   const listeningPort=server.address()?.port||port,host=req.headers.host;if(!['127.0.0.1:'+listeningPort,'localhost:'+listeningPort].includes(host))return json(res,{error:'Invalid Host'},403);
   const url=new URL(req.url,'http://'+host),route=url.pathname;
   if(route.startsWith('/api/')&&((req.headers.origin&&req.headers.origin!==url.origin)||req.headers['sec-fetch-site']==='cross-site'))return json(res,{error:'Same-origin requests required'},403);
   if(route==='/api/state'&&req.method==='GET')return json(res,currentState());
   if(route==='/api/events'&&req.method==='GET'){res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store','Connection':'keep-alive'});streams.add(res);res.write('data: '+JSON.stringify(currentState())+'\n\n');res.on('close',()=>streams.delete(res));return;}
   if(route==='/api/bootstrap'&&req.method==='GET'){refreshPresentation();requireCompatible();return json(res,{checkpoint,version:version.sha256,executionVersion:version.executionSha256,running,accounting:{tokens:accounting.tokens,attempts:accounting.attempts.length},tokenLimit});}
   if(route==='/api/tool/poll'&&req.method==='GET'){if(queue.length)return json(res,queue.shift());if(poll)json(poll,{});poll=res;const timer=setTimeout(()=>{if(poll===res){poll=null;json(res,{});}},20000);res.on('close',()=>{clearTimeout(timer);if(poll===res)poll=null;});return;}
   if(req.method==='POST'){
    const data=await body(req);
    if(route==='/api/control'){
     if(data.action==='pause'){running=false;activeAbort?.abort();log('control.pause');setState({phase:'pausing'});}
     else if(data.action==='start'||data.action==='resume'){
      refreshPresentation();
      if(checkpoint&&checkpoint.version!==version.sha256){
       requireCompatible();
       if(checkpoint.executionVersion===version.executionSha256)updateCheckpointPresentation();
       else{checkpoint.view.version=version.sha256;save(checkpoint);}
      }
      if(state.phase==='complete')throw new Error('The requested match is already complete');
      if(data.tokenLimit!==undefined){if(data.tokenLimit!==null&&(!Number.isSafeInteger(data.tokenLimit)||data.tokenLimit<1))throw new Error('Invalid token limit');tokenLimit=data.tokenLimit;}
      if(tokenLimit!==null&&accounting.tokens>=tokenLimit)throw new Error('Token limit reached; increase or clear it explicitly before resuming');
      if(competitionVersion!==version.sha256){competitionVersion=version.sha256;log('competition.version',{version,...competition});}
      running=true;log('control.'+data.action);setState({phase:'starting',error:null});
     }else if(data.action==='save'){if(checkpoint)save(checkpoint);}else throw new Error('Unknown control');
     progress();return json(res,{ok:true,running,state:currentState()});
    }
    if(route==='/api/event'){requireCompatible();if(data.checkpoint)requireCompatible(data.checkpoint);log(data.kind,data.data);if(data.state?.phase==='complete')running=false;if(data.state)setState(data.state);if(data.checkpoint)save(data.checkpoint);return json(res,{ok:true,running,accounting:{tokens:accounting.tokens,attempts:accounting.attempts.length}});}
    if(route==='/api/tool/result'){const task=pending.get(data.id);if(!task)return json(res,{error:'Tool expired'},409);pending.delete(data.id);clearTimeout(task.timer);data.error?task.reject(new Error(data.error)):task.resolve(data.result);return json(res,{ok:true});}
    if(route==='/api/preflight'){const result=await getPlayer().preflight();log('model.preflight',{result});setState({settings:result});return json(res,result);}
    if(route==='/api/decide'){
     if(!running)throw new Error('Match paused');if(deciding)throw new Error('A model decision is already active');const expectedEffort=CONFIG.matches[checkpoint?.session?.matchIndex??0]?.effort;if(data.effort!==expectedEffort)throw new Error('Model effort does not match the configured competition');if(tokenLimit!==null&&accounting.tokens>=tokenLimit){running=false;setState({phase:'paused',error:'Token limit reached'});throw new Error('Token limit reached');}deciding=true;activeAbort=new AbortController();
     const start=Date.now(),attempt={attemptId:crypto.randomUUID(),decisionId:data.decisionId,effort:data.effort,match:checkpoint?.session?.matchIndex??0,frame:(checkpoint?.session?.frames?.length||0)+1,status:'active',tokens:0,usage:null,startedAt:new Date().toISOString()};accounting.attempts.push(attempt);progress();log('model.start',{attemptId:attempt.attemptId,decisionId:data.decisionId,effort:data.effort,observation:data.observation,image:data.image||null,tools:data.tools});
     try{const decision=await getPlayer().choose({effort:data.effort,observation:data.observation,image:data.image,tools:data.tools,
       onToolCall:async(name,args,meta)=>{const t=Date.now();log('model.tool.request',{decisionId:data.decisionId,name,args});const result=await callBrowser(name,args,meta);log('model.tool.result',{decisionId:data.decisionId,name,result,elapsedMs:Date.now()-t});return result;},
       budget:{maxToolCalls:36,maxTokens:tokenLimit===null?null:tokenLimit-accounting.tokens,timeoutMs:240000},signal:activeAbort.signal,
       onEvent:event=>{log('codex.'+event.type,{decisionId:data.decisionId,event});if(event.type==='usage')recordUsage(attempt,event.usage);if(event.type==='settings')setState({settings:event.settings});if(event.type==='tool-start'||event.type==='tool-complete')setState({turnBudget:{toolCalls:36-(event.remainingToolCalls??(36-(state.turnBudget?.toolCalls||0))),maxToolCalls:36,elapsedMs:Date.now()-start}});}});
       recordUsage(attempt,decision.usage);Object.assign(attempt,{status:'completed',elapsedMs:Date.now()-start,completedAt:new Date().toISOString(),threadId:decision.threadId,turnId:decision.turnId});progress();log('model.choice',{attemptId:attempt.attemptId,decisionId:data.decisionId,...decision,elapsedMs:Date.now()-start});if(tokenLimit!==null&&accounting.tokens>=tokenLimit){running=false;setState({phase:'paused',error:'Token limit reached; selected shot has not been executed'});}return json(res,{...decision,accounting:{tokens:accounting.tokens,attempts:accounting.attempts.length}});
     }catch(error){const metadata=error.playerMetadata||{};recordUsage(attempt,metadata.usage);Object.assign(attempt,{status:'failed',elapsedMs:Date.now()-start,completedAt:new Date().toISOString(),errorCode:error.code||'model-failure',threadId:metadata.threadId,turnId:metadata.turnId});progress();log('model.failure',{attemptId:attempt.attemptId,decisionId:data.decisionId,error:error.message,code:error.code||'model-failure',...metadata,elapsedMs:Date.now()-start,fallback:false});running=false;setState({phase:'paused',error:error.message});return json(res,{error:error.message,code:error.code||'model-failure',playerMetadata:metadata,accounting:{tokens:accounting.tokens,attempts:accounting.attempts.length}},500);}
     finally{deciding=false;activeAbort=null;for(const p of pending.values()){clearTimeout(p.timer);p.reject(new Error('Decision finished'));}pending.clear();queue.length=0;}
    }
   }
   const fixed={'/':'standalone/index.html','/spectator.js':'standalone/spectator.js','/spectator.css':'standalone/spectator.css','/codex-controller.js':'src/codex-controller.js','/codex-player-tools.js':'src/codex-player-tools.js','/codex-match-core.js':'src/codex-match-core.js'};
   if(fixed[route]){const ext=path.extname(fixed[route]);res.writeHead(200,{'Content-Type':({'.html':'text/html','.js':'application/javascript','.css':'text/css'})[ext]+'; charset=utf-8','Cache-Control':'no-store'});return res.end(fs.readFileSync(path.join(ROOT,fixed[route])));}
   // Existing resource host supplies the original game. Only add independent arena scripts.
   if(route==='/pcol/'&&url.searchParams.has('codexArena')){
    const originalEnd=res.end.bind(res);res.end=(chunk,...args)=>{if(chunk&&String(chunk).includes('</head>'))chunk=Buffer.from(String(chunk).replace('</head>','<script defer src="/codex-match-core.js"></script><script defer src="/codex-player-tools.js"></script><script defer src="/codex-controller.js"></script></head>'));return originalEnd(chunk,...args);};
   }
   if(await gameHost(req,res))return;json(res,{error:'Not found'},404);
  }catch(error){if(!res.headersSent)json(res,{error:error.message,code:error.code},error.status||500);else res.end();}
 });
 function shutdown(){if(closing)return closing;running=false;activeAbort?.abort();for(const task of pending.values()){clearTimeout(task.timer);task.reject(new Error('Service closed'));}pending.clear();queue.length=0;for(const res of streams)res.end();if(poll){poll.end();poll=null;}closing=Promise.resolve(player?.close()).catch(()=>{});return closing;}
 server.on('close',shutdown);
 return {server,getState:currentState,getCheckpoint:()=>checkpoint,log,close:async()=>{await shutdown();if(server.listening)await new Promise(resolve=>server.close(resolve));}};
}
if(require.main===module){const port=Number(process.env.PCOL_CODEX_PORT)||4317;const {server}=createServer({port});server.listen(port,'127.0.0.1',()=>console.log('PCOL Codex spectator: http://127.0.0.1:'+port));}
module.exports={createServer,fingerprint};
