/* Offline human-profile initialization. Ordinary browser logs only; no physics,
 * model requests or public userscript data. Historical aim evidence is evaluated
 * chronologically; dimensions and pace keep their live, directly observed values. */
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const Model=require('../src/opponent-model'),geometry=require('../src/search-geometry');
const skill=require('../src/shot-skill'),intent=require('../src/shot-intent');
const root=path.resolve(__dirname,'..');
const create=checkpoint=>Model.create({checkpoint,playerIndex:0,guideMode:'native',geometry,skill});
const count=(counts,key)=>counts[key]=(counts[key]||0)+1;
const versionNumber=v=>{const m=/^(\d+)\.(\d+)\.(\d+)$/.exec(v||'');return m?+m[1]*1e6+ +m[2]*1000+ +m[3]:null;};

function powerFromSpeed(speed){
  // Native getStrokeSpdWithPower: (.5 + 11*p) * (3.2 + 6*p).
  if(!Number.isFinite(speed)||speed<1.6-1e-5||speed>105.8+1e-5)return null;
  return Math.max(0,Math.min(1,(-38.2+Math.sqrt(38.2**2+264*(speed-1.6)))/132));
}

function reconstruct(start,end){
  const a=start.data,b=end.data,verdict=b.result,before=a.before,after=b.after;
  if(a.actor!==0||a.controller!=='human'||b.actor!==a.actor||end.turnId!==start.turnId)
    return {reason:'identity-or-pair-mismatch'};
  if(!Array.isArray(before?.balls)||!Array.isArray(after?.balls)||!before.rules||!after.rules||!verdict||
      (verdict.respots!=null&&!Array.isArray(verdict.respots))||
      !Array.isArray(a.stroke)||a.stroke.length!==8||!a.stroke.every(Number.isFinite))return {reason:'incomplete-state'};
  if(verdict.foulCode&16)return {reason:'off-table-pot-ambiguous'};
  if(verdict.foulCode&32||verdict.jump?.indeterminate)return {reason:'jump-ruling-uncertain'};
  if(verdict.freeBallNominee!=null||before.rules.freeBallNominee!=null)return {reason:'free-ball'};
  if(![2,4,8,16,32,64,128,252].includes(before.rules.ballOn))return {reason:'nonstandard-target'};
  const power=powerFromSpeed(a.stroke[6]);if(power===null)return {reason:'invalid-native-speed'};
  if(!before.balls.every(b=>Number.isInteger(b?.i))||!after.balls.every(b=>Number.isInteger(b?.i)))
    return {reason:'incomplete-balls'};
  const active=before.balls.filter(b=>b.active!==false),endBalls=new Map(after.balls.map(b=>[b.i,b]));
  if(!active.some(b=>b.n===0)||active.some(b=>!endBalls.has(b.i)||![b.n,b.x,b.y,b.z,b.r].every(Number.isFinite)))
    return {reason:'incomplete-balls'};
  const removed=active.filter(b=>endBalls.get(b.i).active===false).map(b=>b.i);
  // With off-table shots excluded, colour respots are physical pots. Misses with
  // no removed balls remain negative observations; successful pots are not a gate.
  const potted=[...new Set([...removed,...(verdict.respots||[])])];
  if(potted.some(i=>!active.some(b=>b.i===i)))return {reason:'invalid-removed-ball'};
  if(!verdict.foulCode){
    const points=active.filter(b=>b.n>0&&potted.includes(b.i)).reduce((sum,b)=>sum+b.n,0);
    if(points!==verdict.score)return {reason:'score-state-mismatch'};
  }
  return {observation:{actor:0,controller:'human',guideMode:'native',before,after,
    stroke:a.stroke,power,potted,foulCode:verdict.foulCode,points:verdict.score}};
}

function load(logDir=path.join(root,'.local/matches')){
  const excluded={},frames=[],eventIds=new Set();let total=0;
  // Never descend into model-match folders (AI-only and several GB).
  for(const file of fs.readdirSync(logDir).filter(f=>f.endsWith('.jsonl'))){
    const rows=fs.readFileSync(path.join(logDir,file),'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
    const frame=rows.find(r=>r.kind==='frame.start'),v=versionNumber(frame?.data.version);
    const human=rows.filter(r=>r.kind==='stroke.start'&&r.data.controller==='human');if(!human.length)continue;
    const aiEnds=rows.filter(r=>r.kind==='stroke.end'&&r.data.actor===1);
    const original=rows.some(r=>r.kind==='stroke.start'&&r.data.actor===1&&r.data.controller==='original');
    const abnormal=original&&aiEnds.length>=20&&aiEnds.filter(r=>r.data.result.foulCode).length/aiEnds.length>.8;
    let settings=frame?.data.initial?.settings||{},pending=null;
    const observations=[],onlineUpdates=[];
    for(const row of rows){
      if(row.kind==='settings')settings={...settings,...row.data};
      if(row.kind==='opponent.update'&&row.data.checkpoint?.schema===2)onlineUpdates.push(row);
      if(row.kind==='stroke.start'){
        if(row.data.controller!=='human'){pending=null;continue;}
        total++;let reason;
        if(eventIds.has(row.id))reason='duplicate-stroke';else eventIds.add(row.id);
        if(v===null||frame.data.mode!=='single')reason='unknown-version-or-mode';
        else if(abnormal)reason='abnormal-original-ai-frame';
        else if(v>=15005&&v<17000&&settings.skill==='club')reason='different-guide-mode';
        else if(v>=15005&&v<17000&&!settings.skill)reason='unknown-guide-mode';
        if(reason){count(excluded,reason);pending=null;}else pending=row;
      }
      if(row.kind==='stroke.end'&&pending){
        const start=pending;pending=null;
        if(row.strokeId&&row.strokeId!==start.id){count(excluded,'stroke-id-mismatch');continue;}
        const {observation,reason}=reconstruct(start,row);
        if(reason)count(excluded,reason);
        else observations.push({...observation,at:start.at,eventId:start.id,frameId:start.frameId});
      }
    }
    if(pending)count(excluded,'unfinished-stroke');
    frames.push({id:frame?.frameId||human[0].frameId,file,at:frame?.at||human[0].at,
      version:frame?.data.version,human:human.length,observations,onlineUpdates});
  }
  frames.sort((a,b)=>a.at.localeCompare(b.at));
  let id=0;for(const frame of frames)for(const observation of frame.observations)observation.id=++id;
  return {total,excluded,frames};
}

function prediction(profile,evidence){
  const angle=evidence.range==='long'?profile.longAngle:profile.angle;
  return Model.potLikelihood(angle,evidence);
}
function loss(rows){
  if(!rows.length)return {samples:0};
  const sum=key=>rows.reduce((s,r)=>s+r[key],0)/rows.length;
  return {samples:rows.length,pots:rows.filter(r=>r.y).length,brier:sum('brier'),logLoss:sum('logLoss')};
}
function evaluate(training,heldOut,table){
  const cold=create(),history=create();for(const o of training)history.observe(o,table);
  const scores={cold:[],history:[]};
  for(const o of heldOut){
    const evidence=intent.classify(o,table,geometry,skill);
    if(evidence.route){
      const y=Number(!o.foulCode&&o.potted.includes(evidence.route.targetIndex));
      for(const [name,m] of [['cold',cold],['history',history]]){
        const p=prediction(m.profile(),evidence);
        scores[name].push({frameId:o.frameId,range:evidence.range,y,brier:(p-y)**2,logLoss:-Math.log(y?p:1-p)});
      }
    }
    cold.observe(o,table);history.observe(o,table);
  }
  return Object.fromEntries(Object.entries(scores).map(([name,rows])=>[name,{all:loss(rows),
    long:loss(rows.filter(r=>r.range==='long')),standard:loss(rows.filter(r=>r.range==='standard')),
    frames:[...new Set(heldOut.map(o=>o.frameId))].map(id=>({id,...loss(rows.filter(r=>r.frameId===id))}))}]));
}

function analyze(logDir){
  const started=performance.now(),data=load(logDir);
  const saved=JSON.parse(fs.readFileSync(path.join(root,'.local/replays/local-ai-cases.json'),'utf8')).cases[0].state;
  const table={bounds:saved.bounds,pockets:saved.pockets};
  // The first schema-2 online profile is the boundary: never import its samples
  // a second time. Later/current games are left to their existing live checkpoint.
  const firstOnline=data.frames.find(f=>f.onlineUpdates.some(r=>r.data.checkpoint.seen>0));
  if(!firstOnline)throw new Error('No schema-2 online boundary; do not guess which human shots are already counted.');
  const eligible=data.frames.filter(f=>f.at<=firstOnline.at&&f.observations.length);
  const heldFrames=eligible.slice(-3),heldSet=new Set(heldFrames.map(f=>f.id));
  const training=eligible.filter(f=>!heldSet.has(f.id)).flatMap(f=>f.observations);
  const heldOut=heldFrames.flatMap(f=>f.observations);
  const evaluation=evaluate(training,heldOut,table),seed=create(),classifications={};
  const historical=eligible.filter(f=>f.at<firstOnline.at).flatMap(f=>f.observations);
  for(const o of historical){
    const evidence=seed.observe(o,table);
    count(classifications,evidence?.used?evidence.range:evidence?.reason||'invalid-observation');
  }
  const agreement=[];
  // Compare the reconstruction to the original logged, outcome-blind decisions.
  const expected=firstOnline.onlineUpdates.flatMap(r=>r.data.observations||[]);
  for(let i=0;i<firstOnline.observations.length;i++){
    const o=firstOnline.observations[i],e=intent.classify(o,table,geometry,skill),known=expected[i];
    if(known)agreement.push({same:!!e.route===known.used&&(!e.route||e.route.targetIndex===known.targetIndex&&e.route.pocketIndex===known.pocketIndex)});
  }
  return {schema:1,createdAt:new Date().toISOString(),boundary:{frameId:firstOnline.id,at:firstOnline.at},
    totals:{human:data.total,excluded:data.excluded,historical:historical.length,historicalFrames:eligible.length-1,
      classifications,reconstructionAgreement:{checked:agreement.length,matched:agreement.filter(r=>r.same).length}},
    evaluation,seed:seed.checkpoint(),profile:seed.profile(),
    sources:eligible.filter(f=>f.at<firstOnline.at).map(f=>({file:f.file,version:f.version,observations:f.observations.length})),
    fingerprint:crypto.createHash('sha256').update(historical.map(o=>o.eventId).join('\n')).digest('hex'),
    elapsedMs:performance.now()-started};
}

// Combining disjoint chronological checkpoints is algebraically identical to
// observing the old samples and then the current ones. Preserve all live IDs,
// tempo, dimensions and outcome balance, so new games and queued shots survive.
function mergeAim(saved,analysis){
  if(saved.checkpoint?.schema!==2||saved.checkpoint.guideMode!=='native'||saved.checkpoint.playerIndex!==0)
    throw new Error('Current profile is not a native-guide human profile.');
  if(saved.checkpoint.historyImport)throw new Error('A historical seed was already applied; do not count it twice.');
  const checkpoint=structuredClone(saved.checkpoint);
  for(const key of ['global','standard','long']){
    const current=checkpoint[key],old=analysis.seed[key],n=current.attempts;
    current.slow=current.slow.map((v,i)=>v+.98**n*old.slow[i]);
    current.recent=current.recent.map((v,i)=>v+.8**n*old.recent[i]);
    current.weight+=.98**n*old.weight;
    for(const field of ['attempts','pots','fouls'])current[field]+=old[field];
  }
  checkpoint.seen+=analysis.seed.seen;checkpoint.ignored+=analysis.seed.ignored;checkpoint.revision+=analysis.seed.revision;
  checkpoint.historyImport={fingerprint:analysis.fingerprint,boundary:analysis.boundary,at:analysis.createdAt,
    aimSamples:analysis.seed.global.attempts,scope:'aim-only; live dimensions, tempo and balance retained'};
  return {...saved,checkpoint,profile:create(checkpoint).profile()};
}

if(require.main===module){
  const result=analyze(),output=process.argv[2];
  if(output)fs.writeFileSync(path.resolve(output),JSON.stringify(result,null,2)+'\n');
  console.log(JSON.stringify({...result,seed:undefined,sources:undefined},null,2));
}
module.exports={powerFromSpeed,reconstruct,load,analyze,mergeAim,evaluate};
