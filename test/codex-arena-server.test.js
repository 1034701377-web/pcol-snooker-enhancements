'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {createServer}=require('../scripts/codex-arena-server');

async function fixture(t,player,prepare,options={}){
 const baseDir=await fs.mkdtemp(path.join(os.tmpdir(),'pcol-server-test-'));
 if(prepare)await prepare(baseDir);
 const app=createServer({port:0,player,baseDir,...options});await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
 const url='http://127.0.0.1:'+app.server.address().port;
 t.after(async()=>{await app.close();await fs.rm(baseDir,{recursive:true,force:true});});
 return {app,baseDir,url,get:async route=>{const r=await fetch(url+route);return r.json();},post:async(route,data)=>{const r=await fetch(url+route,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(data)});return {status:r.status,data:await r.json()};}};
}

test('server records actual event objects and token totals once, including failed attempts',async t=>{
 let mode='success';const settings={resolved:{model:'gpt-6-luna',effort:'medium',serviceTier:'priority'},providerObserved:{model:null,serviceTier:null}};
 const player={close:async()=>{},choose:async options=>{
  assert.equal(options.budget.maxTokens,null,'No token ceiling when the match limit is unlimited');
  options.onEvent({type:'settings',settings});options.onEvent({type:'usage',usage:{total:{totalTokens:120}}});
  if(mode==='fail')throw Object.assign(new Error('Model interrupted'),{code:'ABORTED',playerMetadata:{settings,usage:{total:{totalTokens:150}},timing:{elapsedMs:10}}});
  return {candidateId:'c',reason:'先打开线路。',selectionKind:'model',settings,usage:{total:{totalTokens:150}},timing:{elapsedMs:10}};
 }};
 const f=await fixture(t,player);assert.equal((await f.post('/api/control',{action:'start'})).status,200);
 assert.equal((await f.post('/api/decide',{decisionId:'d1',effort:'medium',observation:{},tools:[]})).status,200);
 assert.equal((await f.get('/api/state')).metrics.totalTokens,150);
 mode='fail';const failed=await f.post('/api/decide',{decisionId:'d2',effort:'medium',observation:{},tools:[]});
 assert.equal(failed.status,500);assert.equal(failed.data.playerMetadata.usage.total.totalTokens,150);
 const state=await f.get('/api/state');assert.equal(state.metrics.totalTokens,300);assert.equal(state.metrics.failedModelAttempts,1);assert.equal(state.running,false);assert.equal(state.tokenLimit,null);
 await f.post('/api/event',{kind:'checkpoint',state:{metrics:{tokens:0},tokenLimit:null},checkpoint:{version:(await f.get('/api/bootstrap')).version,view:{metrics:{tokens:0}},session:{metrics:{tokens:0}}}});
 assert.equal((await f.get('/api/state')).metrics.totalTokens,300);
 const latest=JSON.parse(await fs.readFile(path.join(f.baseDir,'latest.json'),'utf8'));
 const events=(await fs.readFile(path.join(f.baseDir,latest.id,'events.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
 assert.ok(events.some(e=>e.kind==='codex.usage'));assert.equal(events.some(e=>e.kind==='codex.[object Object]'),false);
 assert.equal(events.find(e=>e.kind==='model.failure').usage.total.totalTokens,150);
 assert.ok(events.every(e=>typeof e.codeVersion==='string'));
 const formal=events.find(e=>e.kind==='competition.version');assert.ok(formal.version.files.length>0);assert.equal(formal.version.sha256,formal.codeVersion);
});

test('active incompatible checkpoint cannot bootstrap or be overwritten by controller.ready',async t=>{
 const old={version:'previous-engine-version',view:{phase:'paused',metrics:{modelShots:1}},session:{matchIndex:0,frameShots:1,metrics:{modelCalls:1,modelShots:1},snapshot:{balls:[{n:0,x:1,y:2}]}}};
 const original=JSON.stringify(old);
 const f=await fixture(t,{close:async()=>{}},async base=>{await fs.mkdir(path.join(base,'saved'));await fs.writeFile(path.join(base,'latest.json'),JSON.stringify({id:'saved'}));await fs.writeFile(path.join(base,'saved','checkpoint.json'),original);});
 const bootstrap=await fetch(f.url+'/api/bootstrap');assert.equal(bootstrap.status,409);assert.equal((await bootstrap.json()).code,'SOURCE_VERSION_MISMATCH');
 const overwrite=await f.post('/api/event',{kind:'controller.ready',state:{phase:'ready'},checkpoint:{view:{phase:'ready'},session:{frameShots:0,metrics:{}}}});
 assert.equal(overwrite.status,409);assert.equal(overwrite.data.code,'SOURCE_VERSION_MISMATCH');
 assert.equal(await fs.readFile(path.join(f.baseDir,'saved','checkpoint.json'),'utf8'),original);
 assert.equal(f.app.getCheckpoint().version,'previous-engine-version');assert.equal(f.app.getState().running,false);
});

test('server rejects cross-origin requests, preserves no total limit, and serves match core',async t=>{
 const f=await fixture(t,{close:async()=>{}});
 const denied=await fetch(f.url+'/api/tool/poll',{headers:{Origin:'https://unrelated.invalid'}});assert.equal(denied.status,403);
 const start=await f.post('/api/control',{action:'start'});assert.equal(start.data.state.budget.tokenLimit,null);
 const wrongEffort=await f.post('/api/decide',{decisionId:'d',effort:'low',observation:{},tools:[]});assert.equal(wrongEffort.status,500);
 const core=await fetch(f.url+'/codex-match-core.js');assert.equal(core.status,200);assert.match(await core.text(),/PCOLCodexMatch/);
});

test('presentation-only refresh preserves active checkpoint and execution changes are rejected without writes',async t=>{
 const old={version:'display-before-startup',executionVersion:'engine-fixed',savedAt:'unchanged-time',view:{version:'display-before-startup',phase:'paused',custom:'keep-ui',metrics:{modelShots:1}},session:{matchIndex:0,frameShots:1,metrics:{modelCalls:1,modelShots:1},snapshot:{balls:[{n:0,x:1,y:2}]}}};
 let source={sha256:'display-1',executionSha256:'engine-fixed',files:[['src/core.js','engine'],['standalone/spectator.js','ui-1']]};
 const f=await fixture(t,{close:async()=>{}},async base=>{await fs.mkdir(path.join(base,'saved'));await fs.writeFile(path.join(base,'latest.json'),JSON.stringify({id:'saved'}));await fs.writeFile(path.join(base,'saved','checkpoint.json'),JSON.stringify(old));},{fingerprintSource:()=>structuredClone(source)});
 // An already-active checkpoint is compatible through its executionVersion,
 // even though its full presentation hash predates this process.
 assert.equal((await fetch(f.url+'/api/bootstrap')).status,200);
 const previousVersion=structuredClone(source);
 source={...source,sha256:'display-2',files:[['src/core.js','engine'],['standalone/spectator.js','ui-2']]};
 const refreshed=await f.get('/api/bootstrap');assert.equal(refreshed.version,'display-2');assert.equal(refreshed.executionVersion,'engine-fixed');
 const stored=JSON.parse(await fs.readFile(path.join(f.baseDir,'saved','checkpoint.json'),'utf8'));
 assert.deepEqual(stored,{...old,version:'display-2',view:{...old.view,version:'display-2'}});
 const events=(await fs.readFile(path.join(f.baseDir,'saved','events.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
 const update=events.find(e=>e.kind==='presentation.version');assert.deepEqual(update.previousVersion,previousVersion);assert.deepEqual(update.version,source);assert.equal(update.sessionPreserved,true);
 assert.equal((await f.post('/api/control',{action:'resume'})).status,200);
 await f.post('/api/control',{action:'pause'});
 const preserved=await fs.readFile(path.join(f.baseDir,'saved','checkpoint.json'),'utf8');
 source={sha256:'execution-changed',executionSha256:'engine-different',files:[['src/core.js','changed'],['standalone/spectator.js','ui-2']]};
 const rejected=await fetch(f.url+'/api/bootstrap');assert.equal(rejected.status,409);assert.equal((await rejected.json()).code,'SOURCE_VERSION_MISMATCH');
 assert.equal((await f.post('/api/control',{action:'resume'})).status,409);
 assert.equal(await fs.readFile(path.join(f.baseDir,'saved','checkpoint.json'),'utf8'),preserved);
});

test('failed setup before any stroke can revise code without discarding its measured usage',async t=>{
 const cp={version:'setup-version',view:{phase:'paused',metrics:{}},session:{matchIndex:0,frameShots:0,frames:[],results:[],metrics:{},snapshot:{rules:{scores:[0,0]}}}};
 const f=await fixture(t,{close:async()=>{}},async base=>{
  await fs.mkdir(path.join(base,'saved'));
  await fs.writeFile(path.join(base,'latest.json'),JSON.stringify({id:'saved'}));
  await fs.writeFile(path.join(base,'saved','checkpoint.json'),JSON.stringify(cp));
  await fs.writeFile(path.join(base,'saved','server-state.json'),JSON.stringify({accounting:{tokens:119673,attempts:[{status:'failed',tokens:119673}]}}));
 });
 assert.equal((await fetch(f.url+'/api/bootstrap')).status,200);
 assert.equal((await f.post('/api/control',{action:'resume'})).status,200);
 assert.equal((await f.get('/api/state')).metrics.totalTokens,119673);
 const events=(await fs.readFile(path.join(f.baseDir,'saved','events.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
 assert.equal(events.find(e=>e.kind==='checkpoint.unplayed-version-update').retainedTokens,119673);
 assert.ok(events.find(e=>e.kind==='competition.version'));
});
