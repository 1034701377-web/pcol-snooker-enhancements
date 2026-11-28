const fs=require('node:fs/promises'),path=require('node:path');
const {valid,newer}=require('../src/player-profile-store');
const defaultFile=path.join(__dirname,'..','.local','player-profile.json');
function createProfileStore({file=defaultFile}={}){
  let queue=Promise.resolve();
  return {sync(record){
    if(record!==null&&!valid(record))return Promise.reject(new Error('invalid_profile'));
    const work=queue.then(async()=>{
      let saved=null;
      try{saved=JSON.parse(await fs.readFile(file,'utf8'));if(!valid(saved))throw new Error('invalid_saved_profile');}
      catch(error){if(error.code!=='ENOENT')throw error;}
      const chosen=newer(saved,record);
      if(chosen&&chosen!==saved){
        await fs.mkdir(path.dirname(file),{recursive:true});
        await fs.writeFile(file+'.tmp',JSON.stringify(chosen)+'\n','utf8');
        await fs.rename(file+'.tmp',file);
      }
      return {record:chosen};
    });
    queue=work.catch(()=>{});return work;
  }};
}
module.exports={createProfileStore,defaultFile};
