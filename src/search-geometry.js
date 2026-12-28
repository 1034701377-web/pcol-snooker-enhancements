/* Bounded geometric seeds and terminal-position heuristics; legality belongs to the trial. */
const PCOLSearchGeometry = (() => {
  const escapes=typeof SnookerEscapes!=='undefined'?SnookerEscapes:require('./escape-lines');
  const distance = (a,b) => Math.hypot(a.x-b.x,a.z-b.z);
  const unit = (a,b) => { const d=distance(a,b); return d>1e-9?{x:(b.x-a.x)/d,z:(b.z-a.z)/d}:null; };
  const radius = b => Number.isFinite(b.r)&&b.r>0?b.r:.026;
  const active = b => b.active!==false && Number.isFinite(b.x) && Number.isFinite(b.z);
  function targets(state, mask=state.rules?.ballOn, nominee=state.rules?.freeBallNominee) {
    const nomination=mask===252?state.rules?.nominatedColour:null;
    const effectiveMask=Number.isInteger(nomination)&&nomination>=2&&nomination<=7?1<<nomination:mask;
    return (state.balls||[]).filter(b=>active(b)&&b.n>0&&(nominee!=null?b.i===nominee:((effectiveMask||0)&(1<<b.n))));
  }
  function clear(state,a,b,movingRadius,excluded=[]) {
    const dx=b.x-a.x,dz=b.z-a.z,l2=dx*dx+dz*dz;
    if(l2<1e-12)return false;
    for(const ball of state.balls||[]){
      if(!active(ball)||excluded.includes(ball.i))continue;
      const t=Math.max(0,Math.min(1,((ball.x-a.x)*dx+(ball.z-a.z)*dz)/l2));
      const x=ball.x-a.x-t*dx,z=ball.z-a.z-t*dz,limit=movingRadius+radius(ball)-1e-5;
      // Component bounds reject distant balls without changing the contact comparison.
      if(Math.abs(x)>=limit||Math.abs(z)>=limit)continue;
      if(Math.hypot(x,z)<limit)return false;
    }
    return true;
  }
  function pocketAccepts(target,pocket) {
    const d=unit(target,pocket),n=pocket.normal;
    if(!d)return false;
    if(!n||!Number.isFinite(n.x)||!Number.isFinite(n.z))return true;
    // Native normals face into the table; maxHalfOpen is a dot threshold.
    const dot=d.x*n.x+d.z*n.z;
    return !Number.isFinite(pocket.maxHalfOpen)||dot<=pocket.maxHalfOpen;
  }
  function plantRoutes(state,cue,on=targets(state)) {
    if(!cue||!Array.isArray(on)||on.length<2)return [];
    const routes=[],pockets=state.pockets||[];
    for(const potBall of on)for(let p=0;p<pockets.length;p++){
      const pocket=pockets[p],d2=unit(potBall,pocket);
      if(!d2||!pocketAccepts(potBall,pocket)||!clear(state,potBall,pocket,radius(potBall),[cue.i,potBall.i]))continue;
      const g2={x:potBall.x-d2.x*(radius(potBall)*2),z:potBall.z-d2.z*(radius(potBall)*2)};
      for(const hitBall of on){
        if(hitBall.i===potBall.i)continue;
        const pairDist=distance(hitBall,potBall);if(pairDist>.42)continue;
        const d12=unit(hitBall,g2);if(!d12)continue;
        const plantCut=d12.x*d2.x+d12.z*d2.z;if(plantCut<.45)continue;
        if(!clear(state,hitBall,g2,radius(hitBall),[cue.i,hitBall.i,potBall.i]))continue;
        const g1={x:hitBall.x-d12.x*(radius(cue)+radius(hitBall)),z:hitBall.z-d12.z*(radius(cue)+radius(hitBall))};
        const direction=unit(cue,g1);if(!direction)continue;
        const cueCut=direction.x*d12.x+direction.z*d12.z;if(cueCut<.25)continue;
        if(!clear(state,cue,g1,radius(cue),[cue.i,hitBall.i,potBall.i]))continue;
        const gap=distance(hitBall,g2),travel=distance(cue,g1)+gap+distance(potBall,pocket);
        const deadPlant=plantCut>=.96&&pairDist<=.14;
        const cut=Math.min(.95,cueCut*(plantCut**1.15)*(deadPlant?1.08:1/(1+gap*1.1)));
        routes.push({kind:'attack',targetIndex:hitBall.i,potTargetIndex:potBall.i,pocketIndex:p,
          priority:(deadPlant?1.15:.92)/(.1+travel),label:deadPlant?'死传球进攻':'组合传球进攻',
          direction,travel,cut,plant:true,deadPlant,plantCut,cueCut});
      }
    }
    return routes.sort((a,b)=>b.priority-a.priority);
  }
  function doubleRoutes(state,cue,on=targets(state)) {
    const b=state.bounds,pockets=state.pockets||[];
    if(!cue||!b||pockets.length<2||!Array.isArray(on)||!on.length)return [];
    const routes=[];
    for(const target of on){
      const r=radius(target),walls=[
        ['z',b.minZ+r,pk=>pk.z>0],
        ['z',b.maxZ-r,pk=>pk.z<0],
        ['x',b.minX+r,pk=>pk.x>-.2],
        ['x',b.maxX-r,pk=>pk.x<.2]
      ];
      for(let p=0;p<pockets.length;p++){
        const pocket=pockets[p];
        for(const [axis,value,validPocket] of walls){
          if(!validPocket(pocket))continue;
          const other=axis==='x'?'z':'x';
          const denom=Math.abs(target[axis]-value)+Math.abs(pocket[axis]-value);
          if(denom<=1e-5)continue;
          const tRatio=Math.abs(target[axis]-value)/denom;
          const bounceNominal={x:target.x,z:target.z};
          bounceNominal[axis]=value;
          bounceNominal[other]=target[other]+(pocket[other]-target[other])*tRatio;
          if(pockets.some(q=>distance(bounceNominal,q)<.14))continue;
          const d1=distance(target,bounceNominal),d2=distance(bounceNominal,pocket);
          if(d1<=.08||d2<=.08)continue;
          const incidenceCos=Math.abs(bounceNominal[axis]-target[axis])/d1;
          if(incidenceCos<.35||!pocketAccepts(bounceNominal,pocket))continue;
          if(!clear(state,target,bounceNominal,r,[cue.i,target.i])||!clear(state,bounceNominal,pocket,r,[cue.i,target.i]))continue;
          const makeVariant=comp=>{
            const bounce={...bounceNominal};
            bounce[other]=bounceNominal[other]+(pocket[other]-bounceNominal[other])*comp;
            const d1Vec=unit(target,bounce);if(!d1Vec)return null;
            const ghost={x:target.x-d1Vec.x*(radius(cue)+r),z:target.z-d1Vec.z*(radius(cue)+r)};
            const direction=unit(cue,ghost);if(!direction)return null;
            const cueCut=direction.x*d1Vec.x+direction.z*d1Vec.z;
            return {bounce,ghost,direction,cueCut,travel:distance(cue,ghost)+d1+d2};
          };
          const primary=makeVariant(.05);
          if(!primary||primary.cueCut<.32||!clear(state,cue,primary.ghost,radius(cue),[cue.i,target.i]))continue;
          const aimVariants=[0,.05,.1].map(makeVariant).filter(v=>v&&v.cueCut>=.28&&clear(state,cue,v.ghost,radius(cue),[cue.i,target.i]));
          const cut=Math.min(.78,primary.cueCut*incidenceCos*.68);
          routes.push({kind:'attack',targetIndex:target.i,pocketIndex:p,priority:.72/(.1+primary.travel),
            label:'翻袋进攻',direction:primary.direction,aimVariants,travel:primary.travel,cut,doubleShot:true,cushionAxis:axis});
        }
      }
    }
    return routes.sort((a,b)=>b.priority-a.priority);
  }
  function attackRoutes(state,cue,on,{directOnly=false}={}) {
    const routes=[];
    for(const target of on)for(let p=0;p<(state.pockets||[]).length;p++){
      const pocket=state.pockets[p],d=unit(target,pocket);
      if(!d||!pocketAccepts(target,pocket))continue;
      const ghost={x:target.x-d.x*(radius(cue)+radius(target)),z:target.z-d.z*(radius(cue)+radius(target))};
      const direction=unit(cue,ghost);
      const cut=direction?direction.x*d.x+direction.z*d.z:0;
      if(!direction||cut<.15)continue;
      if(!clear(state,target,pocket,radius(target),[cue.i,target.i])||!clear(state,cue,ghost,radius(cue),[cue.i,target.i]))continue;
      const travel=distance(cue,ghost)+distance(target,pocket);
      routes.push({kind:'attack',targetIndex:target.i,pocketIndex:p,priority:1/(.1+travel),label:'直线进攻',direction,travel,cut});
    }
    if(!directOnly&&Array.isArray(on)&&on.length>=2)routes.push(...plantRoutes(state,cue,on));
    return routes.sort((a,b)=>b.priority-a.priority);
  }
  function banks(state,cue,target) {
    const b=state.bounds;if(!b)return [];
    const r=radius(cue),routes=[];
    const walls=[['x',b.minX+r],['x',b.maxX-r],['z',b.minZ+r],['z',b.maxZ-r]];
    for(const [axis,value] of walls){
      const other=axis==='x'?'z':'x',mirror={x:target.x,z:target.z};mirror[axis]=2*value-target[axis];
      const denom=mirror[axis]-cue[axis],t=(value-cue[axis])/denom;
      if(!Number.isFinite(t)||t<=0||t>=1)continue;
      const contact={x:cue.x+t*(mirror.x-cue.x),z:cue.z+t*(mirror.z-cue.z)};
      const lo=other==='x'?b.minX+r:b.minZ+r,hi=other==='x'?b.maxX-r:b.maxZ-r;
      if(contact[other]<lo||contact[other]>hi)continue;
      if(!clear(state,cue,contact,r,[cue.i])||!clear(state,contact,target,r,[cue.i,target.i]))continue;
      routes.push({kind:'escape',targetIndex:target.i,priority:.5/(.1+distance(cue,contact)+distance(contact,target)),label:'一库解球',direction:unit(cue,contact)});
    }
    return routes;
  }
  function roundRobin(items,key) {
    const groups=new Map();for(const item of items){const k=key(item);if(!groups.has(k))groups.set(k,[]);groups.get(k).push(item);}
    const out=[];for(let i=0;out.length<items.length;i++)for(const group of groups.values())if(group[i])out.push(group[i]);
    return out;
  }
  const routeKey=c=>[c.kind,c.targetIndex,c.potTargetIndex??c.targetIndex,c.pocketIndex??null,c.development?'development':c.doubleShot?'double':c.plant?'plant':'direct'].join(':');
  function diverse(items) { return roundRobin(roundRobin(items,routeKey),c=>c.targetIndex); }
  function softContacts(state) {
    const cue=(state.balls||[]).find(b=>active(b)&&b.n===0);if(!cue)return [];
    return targets(state).filter(t=>clear(state,cue,t,radius(cue),[cue.i,t.i])).sort((a,b)=>distance(cue,a)-distance(cue,b)).slice(0,2).map(t=>({
      kind:'safety',targetIndex:t.i,...nomination(state,t.i),softContact:true,label:'物理校准轻贴',
      shot:{direction:unit(cue,t),power:.14,vertical:0,side:0,elevation:0}}));
  }
  // Signed k is the transverse distance of the target from the ray in ball
  // diameters. Stop the clearance test at first contact, not past the red.
  function thinContact(state,cue,target,k){
    const d=distance(cue,target),r=radius(cue)+radius(target);
    if(!(d>r)||!(Math.abs(k)<1))return null;
    const delta=Math.asin(k*r/d),angle=Math.atan2(target.z-cue.z,target.x-cue.x)+delta;
    const direction={x:Math.cos(angle),z:Math.sin(angle)};
    const travel=d*Math.cos(delta)-r*Math.sqrt(1-k*k);
    const contact={x:cue.x+travel*direction.x,z:cue.z+travel*direction.z};
    if(!clear(state,cue,contact,radius(cue),[cue.i,target.i]))return null;
    return {direction,contact};
  }
  function baulkProbes(state,cue,on,direct){
    const b=state.bounds,rules=state.rules||{};
    if(!b||rules.ballOn!==2||rules.inHand||rules.freeBallNominee!=null)return [];
    const length=b.maxX-b.minX,width=b.maxZ-b.minZ;
    if(!(width>0&&length>1.5*width))return [];
    const reds=on.filter(t=>t.n===1&&t.x>b.minX+.55*length&&t.x-cue.x>.18*length);
    if(!reds.length)return [];
    const probes=[],centre=reds.reduce((sum,t)=>sum+t.z,0)/reds.length;
    // Prefer the exposed edge on each side. An approximate tangent only
    // orders proposals. Native trials decide the rebounds and the leave.
    const edges=new Map();
    function edge(sign,thin){
      const key=sign*thin;
      if(edges.has(key))return edges.get(key);
      let best=null;
      for(const target of reds){
        const ray=thinContact(state,cue,target,key);if(!ray)continue;
        const {direction,contact}=ray,normal=unit(contact,target),cut=Math.sqrt(1-key*key);
        const end={x:contact.x+.15*(direction.x-cut*normal.x),z:contact.z+.15*(direction.z-cut*normal.z)};
        const free=clear(state,contact,end,radius(cue),[cue.i,target.i]);
        const priority=sign*(target.z-centre)/width+(free?.5:0);
        if(!best||priority>best.priority)best={kind:'safety',targetIndex:target.i,priority,direction,baulkProbe:'thin',thin:key,label:'薄红回开球区'};
      }
      edges.set(key,best);return best;
    }
    function add(route,power,vertical=0){
      if(!route)return;
      const {direction,...meta}=route;
      probes.push({...meta,shot:{direction,power,side:0,vertical,elevation:vertical<0?.025*Math.PI:0}});
    }
    // Centre-ball pace was bracketed on the native table. Extra side can
    // turn an outside clip into a complete miss, especially across the pack.
    for(const sign of [-1,1])add(edge(sign,.82),.54);
    const attacks=diverse(direct.filter(r=>!r.plant&&reds.some(t=>t.i===r.targetIndex))).slice(0,2);
    for(const r of attacks){
      // Keep the exact pot line and also try pace for the cue to get away.
      // A full contact needs draw, a fine cut can run off the far cushions.
      const full=r.cut>.72;
      add({...r,baulkProbe:'pot',label:'进攻带防守'},full?.57:.47+.12*r.cut,full?-.5:0);
    }
    for(const [thin,power] of [[.82,.61],[.945,.46],[.89,.54],[.945,.54]])
      for(const sign of [-1,1])add(edge(sign,thin),power);
    return probes;
  }
  function returnPace(state,accepted){
    const b=state.bounds;if(!b)return [];
    const length=b.maxX-b.minX,baulk=state.dArea?.center?.x??(b.minX+.21*length);
    const goal=baulk-.04*length,probes=[],lines=new Map();
    // The same edge may meet a side cushion first or catch another ball.
    // Only bracket the pace on one observed line with two legal contacts.
    for(const c of accepted){
      if(c.baulkProbe!=='thin'||c.shot.side||c.shot.vertical||c.outcome?.score!==0||c.outcome.foulCode||
          c.outcome.firstHits?.[0]!==c.targetIndex||!Number.isFinite(c.outcome.cue?.x))continue;
      const key=[c.targetIndex,c.thin,c.shot.direction.x,c.shot.direction.z].join(':');
      const other=lines.get(key);if(!other){lines.set(key,c);continue;}
      const [lo,hi]=other.shot.power<c.shot.power?[other,c]:[c,other];
      const x=lo.outcome.cue.x,y=hi.outcome.cue.x;
      if(x<=goal||x-y<.08*length||y>b.minX+.62*length)continue;
      const estimate=lo.shot.power+(hi.shot.power-lo.shot.power)*(x-goal)/(x-y);
      const power=Math.min(.72,hi.shot.power+.10,estimate);
      if(Math.min(Math.abs(power-lo.shot.power),Math.abs(power-hi.shot.power))<.012)continue;
      probes.push({kind:'safety',baulkProbe:'pace',thin:c.thin,targetIndex:c.targetIndex,
        label:'回程力度校准',parentCandidateId:hi.id,shot:{...hi.shot,power}});
      if(probes.length===2)break;
    }
    return probes;
  }
  function generate(state) {
    const cue=(state.balls||[]).find(b=>active(b)&&b.n===0);if(!cue)return [];
    const on=targets(state),direct=attackRoutes(state,cue,on),doubles=doubleRoutes(state,cue,on).slice(0,4);
    const doubleExpanded=doubles.flatMap(r=>(r.aimVariants?.length?r.aimVariants:[{direction:r.direction,travel:r.travel}]).map(v=>({...r,direction:v.direction,travel:v.travel,aimVariants:undefined})));
    const groups={attack:direct.concat(doubleExpanded),safety:[],escape:[]};
    for(const target of on){
      const d=unit(cue,target);if(!d)continue;
      if(clear(state,cue,target,radius(cue),[cue.i,target.i])){
        groups.escape.push({kind:'escape',targetIndex:target.i,priority:1/(.1+distance(cue,target)),label:'直接解球',direction:d});
      }
        for(const thin of [0,-.45,.45,-.8,.8,-.94,.94]){
          const aim={x:target.x-d.z*thin*(radius(cue)+radius(target)),z:target.z+d.x*thin*(radius(cue)+radius(target))};
          if(clear(state,cue,aim,radius(cue),[cue.i,target.i]))groups.safety.push({kind:'safety',targetIndex:target.i,priority:1/(.1+distance(cue,target)),label:thin?'薄球防守':'直接防守',direction:unit(cue,aim)});
        }
      groups.escape.push(...banks(state,cue,target));
    }
    // Rotate target balls before thickness variants; obstruction decides escape allocation.
    groups.attack=diverse(groups.attack);groups.safety=roundRobin(groups.safety,c=>c.targetIndex);
    const blocked=!groups.escape.some(c=>c.label==='直接解球');
    groups.escape=roundRobin(groups.escape,c=>c.targetIndex);
    if(!blocked)groups.escape=groups.escape.filter(c=>c.label!=='直接解球').slice(0,2);
    // Explore independent routes before parameter variants.
    const result=[],kinds=['attack','safety','escape'];
    const longest=Math.max(...kinds.map(k=>groups[k].length));
    for(let variant=0;variant<5&&result.length<96;variant++){
      for(let i=0;i<longest&&result.length<96;i++)for(const kind of kinds){
        const route=groups[kind][i];if(!route||result.length>=96)continue;
        const base=kind==='attack'?Math.max(.20,Math.min(.55,.20+.045*route.travel+.10*(1-route.cut))):kind==='safety'?.28:.48;
        const {direction,...meta}=route;
        const draw=kind==='attack'&&variant===1;
        const vertical=draw?-.35:[0,-.35,.3,-.5,.5][variant];
        result.push({...meta,...nomination(state,route.targetIndex),shot:{direction,power:Math.max(.08,Math.min(.85,draw?base*.9:base+[0,-.1,.1,.2,.04][variant])),side:0,vertical,elevation:vertical<0?.025*Math.PI:0}});
      }
    }
    // Keep the original opening proposals and ordinary pot lanes first.
    // At most twelve probes share the existing 36-trial coverage window.
    const probes=baulkProbes(state,cue,on,direct);
    for(let i=0;i<probes.length;i++)result.splice(2+3*i,0,probes[i]);
    return result.slice(0,96);
  }
  function nomination(state,index) {
    if(state.rules?.ballOn!==252)return {};
    const explicit=state.rules?.nominatedColour;
    const target=(state.balls||[]).find(b=>b.i===index);
    // A free ball may stand for an explicitly nominated colour; never overwrite it.
    return {nominatedColour:explicit>=2&&explicit<=7?explicit:target?.n>=2&&target.n<=7?target.n:2};
  }
  function refine(state,candidate) {
    if(!candidate.shot)return [];
    const boundary=candidate.executionBoundary,repairPower=boundary?.repairPower;
    if(candidate.kind!=='attack')return Number.isFinite(repairPower)?[{...candidate,parentCandidateId:candidate.id,label:'到球力度修正',
      executionRepair:{...boundary,referenceReachedPower:boundary.reachedPower},shot:{...candidate.shot,power:repairPower}}]:[];
    // Compare adequate speed with stun, a modest draw and a deeper draw before
    // reducing speed for position. Native outcomes decide which spin is useful.
    const minimumDelta=Number.isFinite(repairPower)?Math.max(0,repairPower-candidate.shot.power):0,seen=new Set();
    return [[Math.max(.06,minimumDelta),0],[Math.max(.10,minimumDelta),-.2],[Math.max(.12,minimumDelta),-.5],
      [-.06,0],[.06,0],[-.03,-.5],[.04,-.5],[-.03,.5],[.04,.5]].flatMap(([delta,vertical],index)=>{
      const power=Math.max(.08,Math.min(.85,candidate.shot.power+delta)),signature=[power,vertical].join(':');
      if(seen.has(signature))return [];seen.add(signature);
      return [{...candidate,...nomination(state,candidate.targetIndex),parentCandidateId:candidate.id,label:'进攻走位微调',
        executionRepair:index<3&&boundary?{...boundary,referenceReachedPower:boundary.reachedPower}:undefined,
        shot:{...candidate.shot,power,side:0,vertical,elevation:vertical<0?.025*Math.PI:0}}];
    });
  }
  function multiBanks(state,cue,on) {
    const b=state.bounds;if(!b)return [];
    const r=radius(cue),walls=[['x',b.minX+r],['x',b.maxX-r],['z',b.minZ+r],['z',b.maxZ-r]],routes=[];
    function trace(target,sequence) {
      const mirror={x:target.x,z:target.z};
      for(const index of sequence.slice().reverse()){const [axis,value]=walls[index];mirror[axis]=2*value-mirror[axis];}
      const direction=unit(cue,mirror);if(!direction)return;
      let point=cue,ray={...direction},travel=0;
      for(const index of sequence){
        const [axis,value]=walls[index],other=axis==='x'?'z':'x';
        const t=(value-point[axis])/ray[axis];if(!Number.isFinite(t)||t<=1e-6)return;
        const contact={x:point.x+t*ray.x,z:point.z+t*ray.z};
        const lo=other==='x'?b.minX+r:b.minZ+r,hi=other==='x'?b.maxX-r:b.maxZ-r;
        if(contact[other]<=lo+1e-5||contact[other]>=hi-1e-5||!clear(state,point,contact,r,[cue.i]))return;
        travel+=t;point=contact;ray[axis]*=-1;
      }
      if(!clear(state,point,target,r,[cue.i,target.i]))return;
      travel+=distance(point,target);
      routes.push({kind:'escape',targetIndex:target.i,label:sequence.length===2?'两库解球':'三库解球',direction,travel,priority:1/(.1+travel)});
    }
    for(const depth of [2,3]){
      function enumerate(sequence){
        if(sequence.length===depth){for(const target of on)trace(target,sequence);return;}
        for(let w=0;w<4;w++)if(w!==sequence[sequence.length-1])enumerate([...sequence,w]);
      }
      enumerate([]);
    }
    return roundRobin(routes.sort((a,b)=>b.priority-a.priority),r=>r.label).slice(0,32);
  }
  function escapeSeeds(state) {
    const paths=escapes.propose(state,targets(state));
    const trapped=paths.length>0&&paths.every(p=>!p.direct&&p.length<.08);
    // If completely enclosed, try several genuine lines to the ball on.
    // More speed cannot open a corridor before the first contact.
    const lines=paths.slice(0,trapped?6:18);
    const seeds=lines.map(({angle,target,rails,route,effort})=>({
      kind:'escape',targetIndex:target.i,...nomination(state,target.i),label:route==='away'?'贴球打离':'解球路线',
      route,rails,shot:{direction:{x:Math.cos(angle),z:Math.sin(angle)},
        power:Math.min(.82,.185+.039*effort+.011*rails),side:0,vertical:0,elevation:0}
    }));
    if(!trapped)for(const c of seeds.slice(0,5))for(const side of [-.32,.32])
      seeds.push({...c,shot:{...c.shot,side}});
    return seeds;
  }
  function approach(state,seed,r) {
    const cue=state.balls.find(b=>active(b)&&b.n===0);
    const target=targets(state).find(b=>b.i===seed.targetIndex);
    if(!cue||!target)return null;
    const end=r.balls?.find(b=>b.n===0)??r.nextBalls?.find(b=>b.n===0);
    const path=escapes.approach(cue,target,r.contacts||[],end);
    return {...path,miss:Math.max(0,path.gap-radius(cue)-radius(target))};
  }
  function generateRecovery(state,options={}) {
    const cue=(state.balls||[]).find(b=>active(b)&&b.n===0);if(!cue)return [];
    const routes=options.multiCushion?multiBanks(state,cue,targets(state)):[];
    for(const target of options.multiCushion?[]:targets(state)){
      const d=unit(cue,target);if(!d)continue;
      for(const thin of [0,-.92,.92]){
        const aim={x:target.x-d.z*thin*(radius(cue)+radius(target)),z:target.z+d.x*thin*(radius(cue)+radius(target))};
        if(clear(state,cue,aim,radius(cue),[cue.i,target.i]))routes.push({kind:'escape',targetIndex:target.i,label:thin?'薄球解球微调':'直接解球微调',direction:unit(cue,aim)});
      }
      routes.push(...banks(state,cue,target));
    }
    const result=[],seen=new Set();
    const variants=options.multiCushion?[.67,.85,.39].flatMap(power=>routes.map(route=>({route,power}))):routes.flatMap(route=>[.19,.39,.67].map(power=>({route,power})));
    for(const offset of [0,-.003,.003])for(const {route,power} of variants){
      if(result.length>=96)return result;
      const a=Math.atan2(route.direction.z,route.direction.x)+offset;
      const key=[a.toFixed(5),power,route.targetIndex].join(':');if(seen.has(key))continue;seen.add(key);
      const {direction,...meta}=route;
      result.push({...meta,...nomination(state,route.targetIndex),shot:{direction:{x:Math.cos(a),z:Math.sin(a)},power,side:0,vertical:0,elevation:0}});
    }
    return result;
  }
  function opportunity(state,mask) {
    const cue=(state.balls||[]).find(b=>active(b)&&b.n===0);
    if(!cue||!mask)return {chance:0,lanes:0};
    const routes=attackRoutes(state,cue,targets(state,mask,null));
    return {chance:routes.length?Math.max(...routes.map(r=>r.priority)):0,lanes:routes.length};
  }
  function evaluate(state,candidate,trialResult) {
    const adjudication=trialResult.adjudication;
    const scoreDelta=Number.isFinite(adjudication.score)?adjudication.score:0;
    const next={...state,balls:trialResult.nextBalls||[],rules:{ballOn:adjudication.nextBallOn}};
    const cue=next.balls.find(b=>active(b)&&b.n===0),on=targets(next,adjudication.nextBallOn,null);
    const scale=state.bounds?Math.hypot(state.bounds.maxX-state.bounds.minX,state.bounds.maxZ-state.bounds.minZ):1;
    const separation=cue&&on.length?Math.min(...on.map(b=>distance(cue,b)))/Math.max(scale,1e-9):0;
    const incoming=opportunity(next,adjudication.nextBallOn);
    const root=state.rootPlayerIndex??state.rules?.playerIndex??0,actor=state.rules?.playerIndex??0;
    const nextActor=trialResult.nextContext?.playerIndex??trialResult.nextSnapshot?.rules?.playerIndex??(adjudication.continueBreak?actor:1-actor);
    const stays=nextActor===root;
    const features={scoreDelta,cueSafety:separation,targetSeparation:separation,
      opponentChance:stays?0:incoming.chance,nextChance:stays?incoming.chance:0,
      laneAvailability:incoming.lanes};
    const netPoints=scoreDelta*(actor===root?1:-1),futureValue=Math.min(7,incoming.chance*3)*(stays?1:-1);
    Object.assign(features,{netPoints,futureValue,nextPlayerIndex:nextActor});
    return {score:netPoints+futureValue,netPoints,futureValue,terminalValue:0,features};
  }
  function positionSectors(state,target,limit=4,ignoredIds=[]) {
    const cue=(state.balls||[]).find(b=>active(b)&&b.n===0);if(!cue||!target)return [];
    const out=[],b=state.bounds;
    for(let p=0;p<(state.pockets||[]).length;p++){
      const pocket=state.pockets[p],toward=unit(target,pocket);if(!toward||!pocketAccepts(target,pocket)||!clear(state,target,pocket,radius(target),[cue.i,target.i,...ignoredIds]))continue;
      for(const offset of [0,-.35,.35])for(const length of [.24,.42]){
        const angle=Math.atan2(-toward.z,-toward.x)+offset,axis={x:Math.cos(angle),z:Math.sin(angle)};
        const centre={x:target.x+axis.x*length,z:target.z+axis.z*length};
        if(b&&(centre.x<b.minX+radius(cue)||centre.x>b.maxX-radius(cue)||centre.z<b.minZ+radius(cue)||centre.z>b.maxZ-radius(cue)))continue;
        const ghost={x:target.x+axis.x*(radius(cue)+radius(target)),z:target.z+axis.z*(radius(cue)+radius(target))};
        if(!clear(state,centre,ghost,radius(cue),[cue.i,target.i,...ignoredIds]))continue;
        out.push({id:`sector-${target.i}-${p}-${length}-${offset}`,targetId:target.i,pocketIndex:p,origin:{x:target.x,z:target.z},axis,centre,distance:length,minDistance:Math.max(.09,length-.12),maxDistance:length+.12,angleTolerance:.15,arrivalTolerance:.75,priority:1/(.2+distance(target,pocket)+length+Math.abs(offset)*.15)});
      }
    }
    return out.sort((a,b)=>b.priority-a.priority).slice(0,limit);
  }
  function sectorCheck(cue,sector,trace) {
    if(!cue||!sector)return {met:false,distance:null,angle:null,arrivalAligned:false};
    const dx=cue.x-sector.origin.x,dz=cue.z-sector.origin.z,length=Math.hypot(dx,dz);
    const angle=length>1e-9?Math.acos(Math.max(-1,Math.min(1,(dx*sector.axis.x+dz*sector.axis.z)/length))):Math.PI;
    let arrivalAngle=null;
    if(Array.isArray(trace))for(let j=trace.length-2;j>=0;j--){const a=trace[j];if(!Number.isFinite(a.x)||!Number.isFinite(a.z))continue;const d=Math.hypot(cue.x-a.x,cue.z-a.z);if(d<.015)continue;
      arrivalAngle=Math.acos(Math.max(-1,Math.min(1,Math.abs(((cue.x-a.x)*sector.axis.x+(cue.z-a.z)*sector.axis.z)/d))));break;}
    const inSector=length>=sector.minDistance&&length<=sector.maxDistance&&angle<=sector.angleTolerance;
    const arrivalAligned=arrivalAngle!==null&&arrivalAngle<=sector.arrivalTolerance;
    return {met:inSector,inSector,distance:length,angle,arrivalAngle,arrivalAligned};
  }
  function transitionGraph(state,limit=12) {
    const balls=(state.balls||[]).filter(active),cue=balls.find(b=>b.n===0),allReds=balls.filter(b=>b.n===1),colours=balls.filter(b=>b.n>=2),edges=[];
    const open=cue?attackRoutes(state,cue,allReds):[],openIds=new Set(open.map(r=>r.targetIndex));
    const pocketableReds=allReds.filter(b=>(state.pockets||[]).some(p=>pocketAccepts(b,p)&&clear(state,b,p,radius(b),[cue?.i,b.i]))||openIds.has(b.i))
      .sort((a,b)=>Number(openIds.has(b.i))-Number(openIds.has(a.i))||
        Math.min(...(state.pockets||[{x:0,z:0}]).map(p=>distance(a,p)))-Math.min(...(state.pockets||[{x:0,z:0}]).map(p=>distance(b,p))));
    const toReds=(pocketableReds.length?pocketableReds:allReds).slice(0,6);
    const fromReds=state.rules?.ballOn===2&&openIds.size?allReds.filter(b=>openIds.has(b.i)).slice(0,5):toReds;
    const poolReds=[...new Map([...fromReds,...toReds].map(b=>[b.i,b])).values()];
    const sectorTargets=[...poolReds,...colours],ignoredIds=sectorTargets.map(b=>b.i);
    const sectorsById=new Map(sectorTargets.map(b=>[b.i,positionSectors(state,b,24,ignoredIds)]));
    // All sectors aimed at one pocket share this geometry; keep caches private to this call.
    const pocketGeometry=new Map();
    for(const from of [...fromReds,...colours])for(const to of from.n===1?colours:toReds){
      const sectors=sectorsById.get(to.i);if(!sectors?.length)continue;
      let byPocket=pocketGeometry.get(to);if(!byPocket){byPocket=new Map();pocketGeometry.set(to,byPocket);}
      const pocketClear=new Map(),excluded=[cue.i,to.i,from.i];
      for(const sector of sectors){
        const p=sector.pocketIndex;let path=byPocket.get(p);
        if(!path){const pocket=state.pockets[p],toward=unit(to,pocket);
          path={pocket,ghost:{x:to.x-toward.x*(radius(cue)+radius(to)),z:to.z-toward.z*(radius(cue)+radius(to))}};byPocket.set(p,path);}
        const {pocket,ghost}=path;
        let laneClear=pocketClear.get(p);
        if(laneClear===undefined){laneClear=clear(state,to,pocket,radius(to),excluded);pocketClear.set(p,laneClear);}
        if(!laneClear||!clear(state,sector.centre,ghost,radius(cue),excluded))continue;
        const travel=distance(from,sector.centre);edges.push({fromId:from.i,toId:to.i,sectorId:sector.id,sector,priority:sector.priority/(.2+travel)});}}
    const ranked=edges.sort((a,b)=>b.priority-a.priority),out=[];
    for(const from of [...fromReds,...colours])out.push(...ranked.filter(e=>e.fromId===from.i).slice(0,2));
    for(const edge of out.filter(e=>fromReds.some(b=>b.i===e.fromId))){const successor=out.find(e=>e.fromId===edge.toId&&e.toId!==edge.fromId);edge.successor=successor?{fromId:successor.fromId,toId:successor.toId,sectorId:successor.sectorId}:null;}
    return out.sort((a,b)=>b.priority-a.priority).slice(0,limit);
  }
  function shadowZones(state,on=targets(state)) {
    const cue=(state.balls||[]).find(b=>active(b)&&b.n===0),out=[],bounds=state.bounds;if(!cue)return out;
    for(const blocker of (state.balls||[]).filter(b=>active(b)&&b.n>0&&!on.some(t=>t.i===b.i)))for(const target of on){
      const axis=unit(target,blocker);if(!axis)continue;
      let visibleTarget=null;
      for(const length of [.10,.22,.36]){const centre={x:blocker.x+axis.x*length,z:blocker.z+axis.z*length};
        if(bounds&&(centre.x<bounds.minX+radius(cue)||centre.x>bounds.maxX-radius(cue)||centre.z<bounds.minZ+radius(cue)||centre.z>bounds.maxZ-radius(cue)))continue;
        const shadowCue={...cue,...centre};
        let hidden=true;
        if(visibleTarget&&edgeVisibility(state,shadowCue,visibleTarget,true)!==0)hidden=false;
        else for(const t of on){if(t===visibleTarget)continue;if(edgeVisibility(state,shadowCue,t,true)!==0){visibleTarget=t;hidden=false;break;}}
        if(hidden){out.push({id:`shadow-${blocker.i}-${target.i}-${length}`,hideBehindBallId:blocker.i,centre,radius:.045});if(out.length===12)return out;}}}
    return out;
  }
  function edgeVisibility(state,cue,target,stopAtFirst) {
    const length=distance(cue,target);if(!(length>1e-9))return 0;
    const cueRadius=radius(cue),r=cueRadius+radius(target),excluded=[cue.i,target.i];
    if(length<=r)return clear(state,cue,target,cueRadius,excluded)?2:0;
    const tangent=Math.asin(Math.min(1,r/length)),angle=Math.atan2((target.z-cue.z)/length,(target.x-cue.x)/length),travel=Math.sqrt(length*length-r*r);
    let visible=0;
    for(let sign=-1;sign<=1;sign+=2){const a=angle+sign*tangent,contact={x:cue.x+Math.cos(a)*travel,z:cue.z+Math.sin(a)*travel};if(clear(state,cue,contact,cueRadius,excluded)){visible++;if(stopAtFirst)return visible;}}
    return visible;
  }
  function visibleEdges(state,cue,target) { return edgeVisibility(state,cue,target,false); }

  return {generate,generateRecovery,escapeSeeds,approach,refine,roundRobin,routeKey,diverse,softContacts,targets,plantRoutes,doubleRoutes,attackRoutes,opportunity,clear,evaluate,positionSectors,transitionGraph,sectorCheck,shadowZones,visibleEdges,thinContact,returnPace};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=PCOLSearchGeometry;

