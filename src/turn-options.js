/* Compact legal turn options. Geometry scores are proxies; native trials rank shots. */
const PCOLTurnOptions = (() => {
  const active=b=>b.active!==false&&Number.isFinite(b.x)&&Number.isFinite(b.z);
  const radius=b=>b.r>0?b.r:.026;
  const dist=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z);
  const copy=s=>({...s,balls:(s.balls||[]).map(b=>({...b})),rules:{...s.rules},scores:[...(s.scores||s.rules?.scores||[0,0])]});
  function create({geometry,core}) {
    function placements(state,dArea=state.dArea) {
      if(!dArea)return [];
      const {center,arcDir,diameterDir,radius:R}=dArea;
      const cue=(state.balls||[]).find(b=>b.n===0),r=radius(cue||{}),bounds=state.bounds;
      const positions=[[.72,.12],[-.72,.12],[0,.30],[0,0],[.42,.42],[-.42,.42],[0,.75],[.82,0],[-.82,0]];
      return positions.map(([side,back],i)=>({id:`d-${i}`,x:center.x+R*(side*diameterDir.x+back*arcDir.x),y:center.y??cue?.y??0,z:center.z+R*(side*diameterDir.z+back*arcDir.z)})).filter(p=>{
        const dx=p.x-center.x,dz=p.z-center.z;
        return dx*dx+dz*dz<=R*R+1e-9&&dx*arcDir.x+dz*arcDir.z>=-1e-9&&
          (!bounds||(p.x>=bounds.minX+r&&p.x<=bounds.maxX-r&&p.z>=bounds.minZ+r&&p.z<=bounds.maxZ-r))&&
          !(state.balls||[]).some(b=>b.n>0&&active(b)&&dist(p,b)<r+radius(b)+1e-5);
      });
    }
    function isOpening(state) {
      const rules=state.rules||{},reds=(state.balls||[]).filter(b=>b.n===1&&active(b));
      if(!(rules.inHand>0)||rules.ballOn!==2||!(Number.isFinite(rules.nRounds)&&rules.nRounds<=1)||reds.length!==15)return false;
      const seen=new Set([reds[0].i]);let changed=true;
      while(changed){changed=false;for(const b of reds)if(!seen.has(b.i)&&reds.some(a=>seen.has(a.i)&&dist(a,b)<=1.14*(radius(a)+radius(b)))){seen.add(b.i);changed=true;}}
      return seen.size===15;
    }
    function openingShots(state) {
      if(!isOpening(state))return [];
      const cue=(state.balls||[]).find(b=>b.n===0&&active(b));if(!cue)return [];
      const reds=geometry.targets(state),mean=reds.reduce((p,b)=>({x:p.x+b.x/reds.length,z:p.z+b.z/reds.length}),{x:0,z:0});
      const axis={x:mean.x-cue.x,z:mean.z-cue.z},length=Math.hypot(axis.x,axis.z);if(!length)return [];
      const transverse=b=>(b.x-mean.x)*(-axis.z/length)+(b.z-mean.z)*(axis.x/length);
      const sorted=[...reds].sort((a,b)=>transverse(a)-transverse(b)),result=[];
      for(const power of [.48,.53,.58,.63,.68])for(const thin of [.72,.80,.88])for(const [target,sign] of [[sorted[0],-1],[sorted.at(-1),1]]){
        const d=dist(cue,target),ux=(target.x-cue.x)/d,uz=(target.z-cue.z)/d,offset=(radius(cue)+radius(target))*thin*sign;
        const aim={x:target.x-uz*offset,z:target.z+ux*offset},travel=dist(cue,aim);
        if(!geometry.clear(state,cue,aim,radius(cue),[cue.i,target.i]))continue;
        result.push({kind:'safety',opening:true,targetIndex:target.i,label:'标准薄红球开球',priority:1,shot:{direction:{x:(aim.x-cue.x)/travel,z:(aim.z-cue.z)/travel},power,side:0,vertical:.25,elevation:0}});
      }
      return result;
    }
    function summarize(state) {
      const cue=(state.balls||[]).find(b=>b.n===0&&active(b)),on=geometry.targets(state);
      const bounds=state.bounds,scale=bounds?Math.hypot(bounds.maxX-bounds.minX,bounds.maxZ-bounds.minZ):2;
      const routes=cue?geometry.attackRoutes(state,cue,on):[];
      const qualities=routes.map(r=>Math.max(0,r.cut||0)**1.5/(1+2*(r.travel||0)/scale));
      const nominee=(state.balls||[]).find(b=>b.i===state.rules?.freeBallNominee&&active(b));
      const directMask=nominee?1<<nominee.n:state.rules?.ballOn===252&&state.rules?.nominatedColour?1<<state.rules.nominatedColour:state.rules?.ballOn;
      const direct=cue?core.hasDirectHit(state.balls,directMask,cue):{hasDirectHit:null};
      return {bestPotQuality:Math.max(0,...qualities),possibleTargets:on.length,potRoutes:routes.length,blocked:direct.hasDirectHit===false,directHit:direct.hasDirectHit,
        targetDistance:cue&&on.length?Math.min(...on.map(b=>dist(cue,b)))/scale:0,inHand:state.rules?.inHand>0};
    }
    function nominations(state) {
      const rules=state.rules||{},decline={id:'free-decline',nominee:null,rulesOverride:{freeBallNominee:null}};
      if(!rules.freeBallAvailable)return [decline];
      const on=new Set(geometry.targets({...state,rules:{...rules,freeBallNominee:null}}).map(b=>b.i));
      const candidates=(state.balls||[]).filter(b=>b.n>0&&active(b)&&!on.has(b.i)).map(b=>{
        const rulesOverride={freeBallNominee:b.i};
        const features=summarize({...state,rules:{...rules,...rulesOverride}});
        return {id:`free-${b.i}`,nominee:b.i,rulesOverride,features,preorder:features.bestPotQuality};
      }).sort((a,b)=>b.preorder-a.preorder);
      return [decline,...candidates.slice(0,6)];
    }
    function foulChoices(state,pending) {
      if(!pending)return [];
      const incoming=1-pending.offender,before=pending.before.context||pending.before.rules||{};
      return ['continue','again',...(pending.miss?['restore']:[])].map(action=>{
        const next=copy(state),rules=next.rules;
        if(action==='restore')next.balls=pending.before.balls.map(b=>({...b}));
        rules.playerIndex=action==='continue'?incoming:pending.offender;
        // At the position left, either player starts a fresh turn. Only a
        // replacement after a miss restores the pre-stroke ball on.
        rules.ballOn=action==='restore'?before.ballOn:pending.result.nextBallOn;
        // A replacement fixes the cue-ball at the point actually struck, even on a break-off.
        rules.inHand=action==='restore'?0:(pending.result.requiresInHand?2:state.rules?.inHand||0);
        rules.freeBallAvailable=action==='continue'&&Boolean(state.rules?.freeBallAvailable);
        rules.freeBallNominee=null;rules.nominatedColour=null;rules.nominationSource=null;
        rules.freeBallReview=action==='continue'&&Boolean(state.rules?.freeBallReview);
        rules.freeBallDeclined=false;rules.scores=[...next.scores];
        next.remainingPoints=core.remainingPoints(next.balls,rules.ballOn,{freeBall:rules.freeBallAvailable});
        const features=summarize(next);
        return {id:action,action,state:next,features,score:null};
      });
    }
    return {placements,isOpening,openingShots,nominations,foulChoices,summarize};
  }
  return {create};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=PCOLTurnOptions;
