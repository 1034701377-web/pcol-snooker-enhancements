/* Persistence only: no learning, physics or log replay on the game thread.
 * A versioned checkpoint lives in extension storage and an optional disk mirror. */
const PCOLPlayerProfileStore=(()=>{
  const KEY='pcol-player-profile-durable-v1',LEGACY='pcol-player-profile-v2';
  const counter=n=>Number.isSafeInteger(n)&&n>=0;
  function validValue(value){
    const c=value?.checkpoint,p=value?.profile;
    return c?.schema===2&&c.playerIndex===0&&c.guideMode==='native'&&
      ['revision','lastId','seen','ignored'].every(k=>counter(c[k]))&&
      ['global','standard','long'].every(k=>c[k]&&['slow','recent'].every(a=>Array.isArray(c[k][a])&&c[k][a].length===5&&c[k][a].every(Number.isFinite))&&
        Number.isFinite(c[k].weight)&&c[k].weight>=0&&['attempts','pots','fouls'].every(a=>counter(c[k][a]))&&
        c[k].pots<=c[k].attempts&&c[k].fouls<=c[k].attempts)&&
      Array.isArray(c.tempo)&&c.tempo.length<=64&&c.tempo.every(Number.isFinite)&&!!c.dimensions&&
      typeof c.dimensions==='object'&&!Array.isArray(c.dimensions)&&Object.values(c.dimensions).every(d=>
        d&&counter(d.attempts)&&Number.isFinite(d.weight)&&d.weight>=0&&Number.isFinite(d.sum)&&Number.isFinite(d.recent))&&
      p?.kind==='player-profile'&&p.playerIndex===c.playerIndex&&p.guideMode===c.guideMode&&p.revision===c.revision&&
      ['angle','longAngle'].every(k=>Number.isFinite(p[k])&&p[k]>0)&&
      Number.isFinite(p.confidence)&&p.confidence>=0&&p.confidence<=1&&Number.isFinite(value.balance);
  }
  const valid=r=>r?.schema===1&&Number.isFinite(r.updatedAt)&&validValue(r.value);
  function newer(a,b){
    if(!valid(a))return valid(b)?b:null;
    if(!valid(b))return a;
    // Learning revision never resets on new frames. A fresh/old browser cannot
    // erase a richer checkpoint merely by saving it at a later wall-clock time.
    const delta=a.value.checkpoint.revision-b.value.checkpoint.revision;
    return delta?delta>0?a:b:a.updatedAt>=b.updatedAt?a:b;
  }
  function createJournal({name='pcol-profile-journal',indexedDBImpl=globalThis.indexedDB}={}){
    let opening=null;
    function database(){
      if(!opening)opening=new Promise((resolve,reject)=>{
        const request=indexedDBImpl.open(name,1);
        request.onupgradeneeded=()=>request.result.createObjectStore('updates',{autoIncrement:true});
        request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);
      }).catch(error=>{opening=null;throw error;});
      return opening;
    }
    async function transact(mode,run){
      const db=await database();
      return new Promise((resolve,reject)=>{
        const tx=db.transaction('updates',mode),result=run(tx.objectStore('updates'));
        tx.oncomplete=()=>resolve(result);tx.onabort=tx.onerror=()=>reject(tx.error);
      });
    }
    return {append:row=>transact('readwrite',store=>{store.add(row);}),
      lines:()=>transact('readonly',store=>{const lines=[],request=store.openCursor();
        request.onsuccess=()=>{const cursor=request.result;if(cursor){lines.push(JSON.stringify(cursor.value)+'\n');cursor.continue();}};
        return lines;}),close:async()=>{if(opening)(await opening).close();opening=null;}};
  }
  function create({readLocal,writeLocal,readLegacy=()=>null,exchange,syncEnabled=false,now=Date.now,journal,version='',
    schedule=(fn,ms)=>setTimeout(fn,ms),unschedule=clearTimeout,onChange=()=>{}}){
    let record=null,timer=null,inFlight=null,disposed=false,loaded=false;
    let status={local:false,disk:false,pending:false,syncEnabled,reloadRequired:false,error:null,journalError:null};
    const session=now().toString(36)+'_'+Math.random().toString(36).slice(2,10);
    let journalWrites=Promise.resolve();
    const notify=()=>onChange({...status});
    try{record=newer(readLocal(),null);}
    catch(_){status.error='local_read_failed';}
    if(!record){
      try{const value=readLegacy();if(validValue(value))record={schema:1,updatedAt:0,value};}
      catch(_){status.error='local_read_failed';}
    }
    function persist(){
      if(!record)return;
      try{writeLocal(record);status.local=true;status.error=null;}
      catch(_){status.local=false;status.error='local_write_failed';}
    }
    persist();
    function later(ms=1000){if(syncEnabled&&!disposed&&record&&!timer)timer=schedule(()=>{timer=null;void sync();},ms);}
    function sync(){
      if(disposed||!syncEnabled)return Promise.resolve(record?.value||null);
      if(inFlight)return inFlight;
      if(timer){unschedule(timer);timer=null;}
      const sent=record;
      inFlight=(async()=>{
        try{
          const result=await exchange(sent),incoming=result.record;
          if(incoming!==null&&!valid(incoming))throw new Error('invalid_profile');
          const chosen=newer(record,incoming);
          if(loaded&&chosen===incoming&&incoming?.value.checkpoint.revision>(record?.value.checkpoint.revision??0))status.reloadRequired=true;
          record=chosen;persist();status.disk=true;
          status.pending=!!record&&(!incoming||newer(record,incoming)===record&&
            (record.updatedAt!==incoming.updatedAt||record.value.checkpoint.revision!==incoming.value.checkpoint.revision));
        }catch(_){status.disk=false;status.pending=!!record;}
        finally{inFlight=null;notify();if(status.pending)later(status.disk?1000:30000);}
        return record?.value||null;
      })();
      return inFlight;
    }
    const ready=sync().then(value=>{loaded=true;return value;});
    function row(kind,data,r){return {schema:1,kind,id:session+'_'+r.updatedAt+'_'+kind,version,session,at:new Date(r.updatedAt).toISOString(),data};}
    async function exportLog(){
      await ready;await journalWrites;
      let lines=[];
      try{if(journal)lines=await journal.lines();}
      catch(error){status.journalError='journal_read_failed';notify();if(!record)throw error;}
      // The final row also works with the existing profile restore tool.
      let current=record;try{current=newer(record,readLocal());}catch(_){status.error='local_read_failed';notify();}
      if(current){const last=row('opponent.checkpoint',current.value,current);
        if(status.journalError)last.journalError=status.journalError;
        lines.push(JSON.stringify(last)+'\n');}
      return new Blob(lines,{type:'application/x-ndjson;charset=utf-8'});
    }
    return {ready,exportLog,get:()=>record?.value||null,getStatus:()=>({...status}),
      setSyncEnabled(value){
        syncEnabled=!!value;status.syncEnabled=syncEnabled;
        if(timer){unschedule(timer);timer=null;}notify();
        return sync();
      },
      save(value){
        if(!validValue(value)){status.error='invalid_profile';notify();return false;}
        // Re-read the small extension value to avoid overwriting a newer tab.
        try{record=newer(record,readLocal());}catch(_){}
        if(record&&record.value.checkpoint.revision>value.checkpoint.revision){status.reloadRequired=true;notify();return false;}
        const changed=record?record.value.checkpoint.revision!==value.checkpoint.revision||record.value.balance!==value.balance:
          value.checkpoint.revision>0||value.balance!==0;
        if(record&&status.local&&!status.error&&!changed)return true;
        record={schema:1,updatedAt:Math.max(now(),(record?.updatedAt||0)+1),value:structuredClone(value),
          ...(record?.recovery?{recovery:record.recovery}:{})};
        persist();
        if(journal&&changed){
          const {checkpoint:c,profile:p,balance}=record.value;
          const entry=row('opponent.update',{revision:c.revision,lastId:c.lastId,seen:c.seen,ignored:c.ignored,attempts:p.attempts,
            longAttempts:p.longAttempts,angle:p.angle,longAngle:p.longAngle,confidence:p.confidence,dimensions:p.dimensions,tempo:p.tempo,balance},record);
          journalWrites=journalWrites.then(()=>journal.append(entry)).catch(()=>{status.journalError='journal_write_failed';notify();});
        }
        status.pending=true;notify();later();return true;
      },flush:async()=>{await ready;if(inFlight)await inFlight;return sync();},
      dispose(){disposed=true;if(timer)unschedule(timer);timer=null;return journalWrites.then(()=>journal?.close?.());}};
  }
  function createBrowser({storage,onChange,syncEnabled=false,version=''}={}){
    const extension=typeof GM_getValue==='function'&&typeof GM_setValue==='function';
    return create({onChange,syncEnabled,version,journal:createJournal(),
      readLocal:()=>extension?GM_getValue(KEY,null):JSON.parse(storage?.getItem(KEY)||'null'),
      writeLocal:value=>{if(extension)GM_setValue(KEY,value);else if(storage)storage.setItem(KEY,JSON.stringify(value));else throw new Error('storage_unavailable');},
      readLegacy:()=>JSON.parse(storage?.getItem(LEGACY)||'null'),
      exchange:record=>{
        const url='http://127.0.0.1:18763/profile',body=JSON.stringify({record}),headers={'Content-Type':'application/json','X-PCOL-Client':'pcol-snooker'};
        if(typeof GM_xmlhttpRequest!=='function')return fetch(url,{method:'POST',headers,body,signal:AbortSignal.timeout(2500)}).then(r=>{if(!r.ok)throw new Error('profile_unavailable');return r.json();});
        return new Promise((resolve,reject)=>GM_xmlhttpRequest({url,method:'POST',headers,data:body,anonymous:true,timeout:2500,
          onload:r=>{try{if(r.status!==200)throw new Error('profile_unavailable');resolve(JSON.parse(r.responseText));}catch(error){reject(error);}},
          onerror:()=>reject(new Error('profile_unavailable')),ontimeout:()=>reject(new Error('profile_timeout'))}));
      }});
  }
  return {KEY,validValue,valid,newer,create,createBrowser};
})();
module.exports=PCOLPlayerProfileStore;
