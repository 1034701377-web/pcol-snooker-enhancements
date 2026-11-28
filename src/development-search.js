/* Geometric development intentions only; the native trial must prove the cannon and continuation. */
const PCOLDevelopment = (() => {
  const active=b=>b.active!==false&&Number.isFinite(b.x)&&Number.isFinite(b.z);
  const r=b=>Number.isFinite(b.r)&&b.r>0?b.r:.026;
  const dist=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z);
  const unit=v=>{const d=Math.hypot(v.x,v.z);return d>1e-8?{x:v.x/d,z:v.z/d}:null;};
  function generate(state,geometry) {
    const balls=(state.balls||[]).filter(active),cue=balls.find(b=>b.n===0);
    if(!cue||!geometry?.attackRoutes||!geometry?.targets||!geometry?.clear)return [];
    const reds=balls.filter(b=>b.n===1),remaining=new Set(reds),clusters=[];
    while(remaining.size){
      const first=remaining.values().next().value,group=[first];remaining.delete(first);
      for(let i=0;i<group.length;i++)for(const b of remaining)if(dist(group[i],b)<=1.55*(r(group[i])+r(b))){group.push(b);remaining.delete(b);}
      if(group.length>=2)clusters.push(group);
    }
    if(!clusters.length)return [];
    const routes=geometry.attackRoutes(state,cue,geometry.targets(state));
    const insuranceRoutes=geometry.attackRoutes(state,cue,reds),result=[];
    for(const route of routes){
      const target=balls.find(b=>b.i===route.targetIndex),pocket=state.pockets?.[route.pocketIndex];
      if(!target||!pocket)continue;
      const normal=unit({x:pocket.x-target.x,z:pocket.z-target.z}),incoming=unit(route.direction);
      if(!normal||!incoming)continue;
      const projection=incoming.x*normal.x+incoming.z*normal.z;
      const tangent={x:incoming.x-projection*normal.x,z:incoming.z-projection*normal.z};
      const contact={x:target.x-normal.x*(r(cue)+r(target)),z:target.z-normal.z*(r(cue)+r(target))};
      const {direction,...meta}=route;
      const explicit=state.rules?.nominatedColour;
      const nomination=state.rules?.ballOn===252?{nominatedColour:explicit>=2&&explicit<=7?explicit:target.n>=2&&target.n<=7?target.n:2}:{};
      const label=target.n>=2?'借彩球轻拆':'进攻轻拆';
      for(const cluster of clusters){
        if(cluster.some(b=>b.i===target.i))continue;
        const ids=cluster.map(b=>b.i),centre={x:cluster.reduce((s,b)=>s+b.x,0)/cluster.length,z:cluster.reduce((s,b)=>s+b.z,0)/cluster.length};
        const insuranceIds=[...new Set(insuranceRoutes.filter(a=>!ids.includes(a.targetIndex)&&a.targetIndex!==target.i).map(a=>a.targetIndex))];
        let delicateAdded=0;
        for(const vertical of [0,.3,-.3]){
          // Modest axial component is an alignment heuristic, not a spin/trajectory solver.
          const outgoing=unit({x:tangent.x+normal.x*vertical*.35,z:tangent.z+normal.z*vertical*.35});
          if(!outgoing)continue;
          const entries=cluster.map(b=>{const dx=b.x-contact.x,dz=b.z-contact.z,t=dx*outgoing.x+dz*outgoing.z;
            return {b,t,offset:Math.abs(dx*outgoing.z-dz*outgoing.x)};
          }).filter(e=>e.t>r(cue)+r(e.b)&&e.t<1.5&&e.offset<r(cue)+r(e.b)*.8&&e.offset>r(e.b)*.3).sort((a,b)=>a.t-b.t);
          const entry=entries[0];if(!entry)continue;
          // Approach an exposed edge: reject a line aimed deeply through the cluster centre.
          const centreOffset=Math.abs((centre.x-contact.x)*outgoing.z-(centre.z-contact.z)*outgoing.x);
          if(centreOffset<r(entry.b)*.65)continue;
          const endpoint={x:contact.x+outgoing.x*Math.max(0,entry.t-(r(cue)+r(entry.b))),z:contact.z+outgoing.z*Math.max(0,entry.t-(r(cue)+r(entry.b)))};
          if(!geometry.clear(state,contact,endpoint,r(cue),[cue.i,target.i,entry.b.i]))continue;
          const base=Math.max(.24,Math.min(.62,.23+.045*route.travel+.10*(1-route.cut)+.08*entry.t));
          for(const delta of [0,.07]){
            result.push({...meta,...nomination,label,development:{clusterIds:ids.slice(),entryIndex:entry.b.i,insuranceIds:insuranceIds.slice()},
              shot:{direction:{...route.direction},power:Math.min(.85,base+delta),side:0,vertical,elevation:vertical<0?.025*Math.PI:0}});
            delicateAdded++;
          }
        }
        if((cluster.length>=3||!delicateAdded)&&(route.cut||0)>=.38){
          for(const vertical of [0,-.45,.45,-.3,.3]){
            const outgoing=unit({x:tangent.x+normal.x*vertical*.45,z:tangent.z+normal.z*vertical*.45});
            if(!outgoing)continue;
            const entries=cluster.map(b=>{const dx=b.x-contact.x,dz=b.z-contact.z,t=dx*outgoing.x+dz*outgoing.z;
              return {b,t,offset:Math.abs(dx*outgoing.z-dz*outgoing.x)};
            }).filter(e=>e.t>r(cue)+r(e.b)&&e.t<1.65&&e.offset<r(cue)+r(e.b)*.95).sort((a,b)=>a.t-b.t);
            const entry=entries[0];if(!entry)continue;
            const endpoint={x:contact.x+outgoing.x*Math.max(0,entry.t-(r(cue)+r(entry.b))),z:contact.z+outgoing.z*Math.max(0,entry.t-(r(cue)+r(entry.b)))};
            if(!geometry.clear(state,contact,endpoint,r(cue),[cue.i,target.i,entry.b.i]))continue;
            const powerBase=Math.max(.66,Math.min(.82,.58+.06*route.travel+.08*entry.t));
            for(const delta of [0,.07]){
              result.push({...meta,...nomination,powerSplit:true,label,development:{clusterIds:ids.slice(),entryIndex:entry.b.i,insuranceIds:insuranceIds.slice(),powerSplit:true},
                shot:{direction:{...route.direction},power:Math.min(.85,powerBase+delta),side:0,vertical,elevation:vertical<0?.025*Math.PI:0}});
            }
          }
        }
      }
    }
    return (geometry.diverse?geometry.diverse(result):result).slice(0,16);
  }
  return {generate};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=PCOLDevelopment;
