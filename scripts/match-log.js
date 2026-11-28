const fs = require('node:fs/promises');
const {createReadStream} = require('node:fs');
const {createInterface} = require('node:readline');
const path = require('node:path');
const SAFE = /^[A-Za-z0-9_-]{1,100}$/;
const containsSecret = (value,secret) => !!secret && (typeof value === 'string' ? value.includes(secret) : value && typeof value === 'object' ? Object.entries(value).some(([key,item])=>key.includes(secret)||containsSecret(item,secret)) : false);
function createMatchLog({ directory = path.join(__dirname,'..','.local','matches'), maxBytes = 1024 * 1024 * 1024 } = {}) {
  let queue = Promise.resolve();
  const indexes=new Map(),MAX_IDS=50000;
  async function scan(file,visit) {
    const stream=createReadStream(file,{encoding:'utf8'}),lines=createInterface({input:stream,crlfDelay:Infinity});
    try{for await(const line of lines){let entry;try{entry=JSON.parse(line);}catch(_){continue;}if(visit(entry.id))return true;}return false;}
    catch(error){if(error.code!=='ENOENT')throw error;return false;}
    finally{lines.close();stream.destroy();}
  }
  async function known(frameId,id) {
    let index=indexes.get(frameId);
    if(!index){
      index={ids:new Set(),complete:true};
      await scan(path.join(directory,frameId+'.jsonl'),value=>{if(index.ids.size<MAX_IDS)index.ids.add(value);else index.complete=false;return false;});
      indexes.set(frameId,index);if(indexes.size>4)indexes.delete(indexes.keys().next().value);
    }else{indexes.delete(frameId);indexes.set(frameId,index);}
    return index.ids.has(id)||(!index.complete&&await scan(path.join(directory,frameId+'.jsonl'),value=>value===id));
  }
  const append = (event, secret = '') => {
    if (!event || event.schema !== 1 || !SAFE.test(event.frameId || '') || typeof event.kind !== 'string' || event.kind.length > 80 || typeof event.id !== 'string' || event.id.length > 160 || typeof event.at !== 'string') return Promise.reject(new Error('invalid_event'));
    const line = JSON.stringify({...event,source:event.source || 'bridge',ingestedAt:new Date().toISOString()});
    if (containsSecret(event,secret)) return Promise.reject(new Error('invalid_event'));
    const work = queue.then(async () => {
      await fs.mkdir(directory,{recursive:true});
      if(await known(event.frameId,event.id))return;
      const files = await fs.readdir(directory);
      const entries = await Promise.all(files.filter(name=>/^[A-Za-z0-9_-]{1,100}\.jsonl$/.test(name)).map(async name=>({name,...await fs.stat(path.join(directory,name))})));
      const total = entries.reduce((sum,e)=>sum+e.size,0);
      if (total + Buffer.byteLength(line) + 1 > maxBytes) throw new Error('log_limit');
      await fs.appendFile(path.join(directory,event.frameId+'.jsonl'),line+'\n','utf8');
      const index=indexes.get(event.frameId);if(index.ids.size<MAX_IDS)index.ids.add(event.id);else index.complete=false;
    });
    queue = work.catch(()=>{});
    return work;
  };
  return {append};
}
module.exports = {createMatchLog,containsSecret};
