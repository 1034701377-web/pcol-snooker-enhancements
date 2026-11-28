/* Per-stroke Float64 trajectory. Native ball identity/radius are immutable;
 * every physics/contact sample retains position and active state unchanged.
 * Object rows are materialized only for explicit external trace exports. */
const PCOLShotTrace = (() => {
  function createPool({maxBytes=8*1024*1024,maxChunks=128}={}) {
    maxBytes=Number.isFinite(maxBytes)?Math.max(0,Math.floor(maxBytes)):8*1024*1024;
    maxChunks=Number.isFinite(maxChunks)?Math.max(0,Math.floor(maxChunks)):128;
    const buckets=new Map(),leased=new WeakSet();
    let pooledBytes=0,pooledChunks=0,activeBytes=0,activeChunks=0,allocations=0,reuses=0;
    function acquire(size) {
      const bucket=buckets.get(size);
      let data=bucket?.pop();
      if(data){pooledBytes-=data.byteLength;pooledChunks--;reuses++;if(!bucket.length)buckets.delete(size);}
      else{data=new Float64Array(size);allocations++;}
      leased.add(data);activeBytes+=data.byteLength;activeChunks++;
      return data;
    }
    function release(data) {
      if(!leased.delete(data))return false;
      activeBytes-=data.byteLength;activeChunks--;
      if(pooledChunks<maxChunks&&pooledBytes+data.byteLength<=maxBytes){
        let bucket=buckets.get(data.length);if(!bucket)buckets.set(data.length,bucket=[]);
        bucket.push(data);pooledBytes+=data.byteLength;pooledChunks++;
      }
      return true;
    }
    return {acquire,release,clear(){buckets.clear();pooledBytes=0;pooledChunks=0;},
      stats:()=>({maxBytes,maxChunks,pooledBytes,pooledChunks,activeBytes,activeChunks,allocations,reuses})};
  }
  const pool=createPool();
  function create(nativeBalls, {cap = 15000, seconds = false, chunkSize = 128, pool:owner=pool} = {}) {
    const metadata = nativeBalls.map(b => ({i:b.index,n:b.number,r:b.radius}));
    const slots = new Map();
    for(let i=0;i<metadata.length;i++)if(!slots.has(metadata[i].i))slots.set(metadata[i].i,i);
    const stride = 1 + 4*metadata.length, chunks = [];
    const last = {t:0,x:0,y:0,z:0};
    let length = 0,released=false;
    function assertOwned(){if(released)throw new Error('Shot trace has been released');}
    function sample(balls, time) {
      assertOwned();
      if(length >= cap)return null;
      const chunkIndex = Math.floor(length/chunkSize), offset = (length%chunkSize)*stride;
      let data = chunks[chunkIndex];
      if(!data)data=chunks[chunkIndex]=owner.acquire(Math.min(chunkSize,cap-chunkIndex*chunkSize)*stride);
      data[offset]=time;
      for(let i=0;i<metadata.length;i++) {
        const b=balls[i],p=b.position,k=offset+1+i*4;
        data[k]=p.x;data[k+1]=p.y;data[k+2]=p.z;data[k+3]=b.active===false?0:1;
      }
      last.t=length++;last.x=data[offset+1];last.y=data[offset+2];last.z=data[offset+3];
      return last;
    }
    function readCue(index, out = {}) {
      assertOwned();
      const data=chunks[Math.floor(index/chunkSize)],offset=(index%chunkSize)*stride;
      out.t=index;out.x=data[offset+1];out.y=data[offset+2];out.z=data[offset+3];
      if(seconds)out.seconds=data[offset];
      return out;
    }
    function readBall(index, fallback, out = {}) {
      assertOwned();
      const slot=slots.get(fallback.i);
      if(slot===undefined){Object.assign(out,fallback);out.active=false;return out;}
      const data=chunks[Math.floor(index/chunkSize)],offset=(index%chunkSize)*stride+1+slot*4;
      const m=metadata[slot];
      out.i=m.i;out.n=m.n;out.r=m.r;
      out.x=data[offset];out.y=data[offset+1];out.z=data[offset+2];out.active=data[offset+3]!==0;
      return out;
    }
    // Segment ranges whose endpoints are not both on the cloth. Scan the cue
    // height directly once; jump adjudication then visits every sample in
    // these ranges without decoding each ball throughout the grounded path.
    function airborneSpans(floor) {
      assertOwned();
      const spans=[];
      let previousY=0,start=-1,index=0;
      for(const data of chunks) {
        const count=Math.min(chunkSize,length-index);
        for(let k=0;k<count;k++,index++) {
          const y=data[k*stride+2];
          if(index>0) {
            if(!(previousY<=floor&&y<=floor)){if(start<0)start=index-1;}
            else if(start>=0){spans.push(start,index-1);start=-1;}
          }
          previousY=y;
        }
      }
      if(start>=0)spans.push(start,length-1);
      return spans;
    }
    function toArray() {
      assertOwned();
      const rows=new Array(length);
      for(let i=0;i<length;i++) {
        const row=readCue(i);
        row.balls=metadata.map(b=>readBall(i,b));rows[i]=row;
      }
      return rows;
    }
    function toCueArray() {
      assertOwned();
      const rows=new Array(length),point={};
      for(let i=0;i<length;i++) {
        readCue(i,point);rows[i]={t:point.t,x:point.x,z:point.z};
      }
      return rows;
    }
    function release() {
      if(released)return false;
      released=true;for(const data of chunks)if(data)owner.release(data);
      chunks.length=0;length=0;return true;
    }
    return {get length(){return length;},get released(){return released;},sample,readCue,readBall,airborneSpans,toArray,toCueArray,toJSON:toArray,release};
  }
  return {create,createPool,poolStats:pool.stats};
})();
module.exports = PCOLShotTrace;
