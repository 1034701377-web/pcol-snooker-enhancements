/* Restore one logged checkpoint exactly. Never merge overlapping checkpoints,
 * replay unknown shots, or bake personal data into the published userscript. */
const fs=require('node:fs/promises'),path=require('node:path');
const {createProfileStore}=require('./player-profile-store');
const {validValue}=require('../src/player-profile-store');
async function restore(file,store=createProfileStore()){
  const rows=(await fs.readFile(file,'utf8')).split('\n').filter(Boolean).map(JSON.parse);
  const row=rows.findLast(r=>['opponent.update','opponent.checkpoint'].includes(r.kind)&&validValue({...r.data,balance:r.data.balance??0}));
  if(!row)throw new Error('No compatible human profile checkpoint in this log.');
  const value={checkpoint:row.data.checkpoint,profile:row.data.profile,balance:row.data.balance??0};
  const uncovered=rows.filter(r=>r.kind==='stroke.start'&&r.at>row.at&&r.data.controller==='human').length;
  const record={schema:1,updatedAt:Date.parse(row.at),value,recovery:{file:path.basename(file),eventId:row.id,at:row.at,
    scope:'exact logged checkpoint; no replay or historical reimport',laterHumanStrokes:uncovered,
    balance:row.data.balance===undefined?'not logged; neutral 0':'logged'}};
  const result=await store.sync(record);
  return {restored:result.record===record,checkpointEvent:row.id,attempts:value.profile.attempts,
    longAttempts:value.profile.longAttempts,seen:value.checkpoint.seen,recovery:record.recovery};
}
if(require.main===module){
  if(!process.argv[2]){console.error('Usage: node scripts/restore-player-profile.js <match.jsonl>');process.exitCode=1;}
  else restore(path.resolve(process.argv[2])).then(r=>console.log(JSON.stringify(r,null,2))).catch(e=>{console.error(e.message);process.exitCode=1;});
}
module.exports={restore};
