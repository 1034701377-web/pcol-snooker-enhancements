/* Compile a native stroke without touching the live controller or physics world. */
const PCOLTrialShot = (() => {
  const finite = (value, name) => {
    if (typeof value !== 'number' || !Number.isFinite(value)) throw new TypeError(`${name} must be finite`);
    return value;
  };
  const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
  // Public main-thread compilation owns one detached cushion graph. The
  // decision worker reconstructs the native cushion once from exported bounds.
  function clone(value, seen = new Map()) {
    if (value === null || typeof value !== 'object') return value;
    if (seen.has(value)) return seen.get(value);
    if (ArrayBuffer.isView(value)) {
      const buffer = clone(value.buffer, seen);
      const copy = value instanceof DataView
        ? new DataView(buffer, value.byteOffset, value.byteLength)
        : new value.constructor(buffer, value.byteOffset, value.length);
      seen.set(value, copy);
      return copy;
    }
    if (value instanceof ArrayBuffer) {
      const copy = value.slice(0);
      seen.set(value, copy);
      return copy;
    }
    const copy = Array.isArray(value) ? [] : Object.create(Object.getPrototypeOf(value));
    seen.set(value, copy);
    for (const key of Reflect.ownKeys(value)) {
      if (Array.isArray(value) && key === 'length') continue;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!('value' in descriptor)) throw new Error('Unsupported accessor in native geometry');
      descriptor.value = clone(descriptor.value, seen);
      Object.defineProperty(copy, key, descriptor);
    }
    return copy;
  }
  function resetCushion(cushion) {
    if(Array.isArray(cushion.actives))cushion.actives.length=0;
    cushion.crtCushion=null;
    for(let segment=cushion.head;segment;segment=segment.next) {
      segment.toi=0;
      const point=segment.tp;
      if(point) {
        point.x=point.y=point.z=0;
        // Native near-plane detection calls copyFrom on a physics Vec3.
        if(typeof point.copyFrom!=='function' && typeof point.copy==='function')point.copyFrom=point.copy;
      }
    }
  }
  const contexts=new WeakMap();
  function compile(game, shot, overrideBalls) {
    const live=game?._fpc?._stickCtl,props=live?._state1?._cachedProps;
    const sourceBalls=game?._simulator?.getBalls?.();
    if(!props || !sourceBalls?.length || typeof live.getStrokeSpdWithPower!=='function')throw new Error('Native PCOL shot controller is unavailable');
    const source=live._state1._cushionBody;
    if(!source)throw new Error('Native cushion geometry is unavailable');
    let context=contexts.get(live);
    if(!context || context.source!==source) {
      context={source,cushion:clone(source)};contexts.set(live,context);
    }
    const balls=overrideBalls==null
      ? sourceBalls.map(b=>({number:b.number,radius:b.radius,active:b.active,position:clone(b.position)}))
      : overrideBalls.map(b=>{
        const original=sourceBalls.find(source=>source.index===b.i);
        if(!original || original.number!==b.n || !(b.r>0))throw new Error('Invalid detached ball configuration');
        const position=clone(original.position);
        for(const key of ['x','y','z'])position[key]=finite(b[key],`ball.${key}`);
        return {number:b.n,radius:b.r,active:b.active,position};
      });
    return compilePrepared({Stick:live.constructor,props,cushion:context.cushion},shot,balls);
  }

  function compilePrepared({Stick,props,cushion}, { direction, power, side = 0, vertical = 0, elevation = 0 } = {}, balls) {
    const x = finite(direction?.x, 'direction.x'), z = finite(direction?.z, 'direction.z');
    const length = Math.hypot(x, z);
    if (!Number.isFinite(length) || length === 0) throw new RangeError('direction must have nonzero finite length');
    const requested = { direction: { x, z }, power: finite(power, 'power'),
      side: finite(side, 'side'), vertical: finite(vertical, 'vertical'), elevation: finite(elevation, 'elevation') };
    for (const key of ['ballRadius', 'tipRadius', 'midRadius', 'stickLen']) finite(props[key], `stick.${key}`);
    if (!props.stickName || props.tipRadius <= 0 || props.stickLen <= 0) throw new Error('Native stick is not bound');
    const cue = balls.find(b => b.number === 0 && b.active);
    if (!cue) throw new Error('Active cue ball is unavailable');
    // These are all native Cushion filter/detect caches. A fresh Stick keeps
    // every aim, dirty flag and potential-touch cache private to this shot.
    resetCushion(cushion);
    const stick = new Stick(), state = stick._state1;
    if (!state || typeof state.bind !== 'function') throw new Error('Unsupported native stick constructor');
    state.onKissPropsChanged = () => {};
    state.bind({ stickName: props.stickName, specs: { tipRadius: props.tipRadius,
      buttRadius: 2 * props.midRadius - props.tipRadius, len: props.stickLen } }, balls, cushion);
    const dx = x / length, dz = z / length;
    state.resetAimPoint(cue.position);
    state.setCtlPoint(cue.position.x - dx, cue.position.z - dz);
    // The native initial slope sentinel (999) can skip exact matching slopes.
    // Initialize only this detached state, also handling opposite azimuths.
    const cx = state._worCtlPoint.x - cue.position.x, cz = state._worCtlPoint.z - cue.position.z;
    state._angleH = Math.atan2(-cz, cx) + Math.PI;
    state._cachedSlopeH = Number.isFinite(cz / cx) ? Infinity : 0;
    const radial = Math.max(1, Math.hypot(side, vertical));
    state.setLocTip(side / radial * state.maxTipOffset, vertical / radial * state.maxTipOffset, false);
    const normalizedPower = clamp(power, 0, 1);
    state.setAngleV(clamp(elevation, 0, Math.PI / 4));
    const point = state.getKissPoint(), dir = state.getKissDir();
    const stroke = Array.from(new Float32Array([point.x, point.y, point.z, dir.x, dir.y, dir.z,
      stick.getStrokeSpdWithPower(normalizedPower), props.tipRadius]));
    if (!stroke.every(Number.isFinite)) throw new Error('Native stroke geometry is non-finite');
    return { stroke, requested, actual: {
      direction: { x: stroke[3], y: stroke[4], z: stroke[5] },
      contactPoint: { x: stroke[0], y: stroke[1], z: stroke[2] },
      elevation: Math.asin(clamp(-stroke[4] / Math.hypot(...stroke.slice(3, 6)), -1, 1)),
      power: normalizedPower, side: state._locTipPoint.z / state.maxTipOffset,
      vertical: state._locTipPoint.y / state.maxTipOffset, speed: stroke[6], tipRadius: stroke[7],
      maxTipOffset: state.maxTipOffset
    } };
  }
  function exportCompiler(game, source) {
    const live=game?._fpc?._stickCtl,state=live?._state1,cushion=state?._cushionBody;
    if(!state || !live._state0 || !cushion || typeof source!=='string')throw new Error('Native compiler source is unavailable');
    // PCOL 1.0.0 inlines these classes in module 10. Preserve their complete
    // original closure, without executing its renderer, DOM or game startup.
    const section=(start,end)=>{
      const from=source.indexOf(start),to=from<0?-1:source.indexOf(end,from+start.length);
      if(from<0 || to<0)throw new Error('Unsupported native compiler closure: '+start);
      return source.slice(from,to);
    };
    if(live.constructor.name!=='Ei' || state.constructor.name!=='Ci' || live._state0.constructor.name!=='hi' || cushion.constructor.name!=='E')throw new Error('Unsupported native compiler classes');
    const native=section('const E=function(t,e){',';var w=E;')+';'+
      section('const G=1e-6,q=','class W extends')+
      section('class hi{','const wi=-.9');
    if(!native.includes(live.constructor.toString()) || !native.includes(state.constructor.toString()))throw new Error('Native compiler source does not match the live controller');
    const Vector=state._worTargetPoint.constructor,methods={},statics={};
    for(const key of ['equals','copyFrom','copyFromFloats','subtractToRef','normalize','length','lengthSquared']) {
      if(typeof Vector.prototype[key]!=='function')throw new Error('Missing native Vector3.'+key);
      methods[key]=Vector.prototype[key].toString();
    }
    for(const key of ['Dot','DistanceSquared']) {
      if(typeof Vector[key]!=='function')throw new Error('Missing native Vector3.'+key);
      statics[key]=Vector[key].toString();
    }
    const props={};
    for(const key of ['stickName','ballRadius','tipRadius','midRadius','stickLen'])props[key]=state._cachedProps[key];
    const bounds=[];
    for(let segment=cushion.head;segment;segment=segment.next)bounds.push(segment.a.x,segment.a.z);
    if(bounds.length<6 || !bounds.every(Number.isFinite) || !Number.isFinite(cushion.boundsY))throw new Error('Invalid native cushion bounds');
    return {native,vector:{constructor:Vector.toString(),methods,statics},props,cushion:{id:cushion.id,y:cushion.boundsY,bounds}};
  }

  function createCompiler(payload,req) {
    if(!payload?.vector || typeof payload.native!=='string' || typeof req!=='function')throw new Error('Invalid native compiler payload');
    const restore=source=>new Function('return ('+source+')')();
    const Vector=restore(payload.vector.constructor);
    for(const [key,source] of Object.entries(payload.vector.methods))Vector.prototype[key]=restore(source);
    for(const [key,source] of Object.entries(payload.vector.statics))Vector[key]=restore(source);
    const native=new Function('req','Vector','const A={a:req(13)},I={a:req(18)},s={Vector3:Vector};'+payload.native+';return {Stick:Ei,Cushion:E};')(req,Vector);
    const data=payload.cushion,cushion=new native.Cushion(data.id,{y:data.y,bounds:data.bounds});
    const context={Stick:native.Stick,props:{...payload.props},cushion};
    return {compile(shot,sourceBalls) {
      if(!Array.isArray(sourceBalls) || !sourceBalls.length)throw new Error('Detached compiler balls are required');
      const balls=sourceBalls.map(b=>{
        if(!Number.isInteger(b.i) || !Number.isInteger(b.n) || !(b.r>0))throw new Error('Invalid detached ball configuration');
        const position=new Vector(finite(b.x,'ball.x'),finite(b.y,'ball.y'),finite(b.z,'ball.z'));
        return {number:b.n,radius:b.r,active:b.active,position};
      });
      return compilePrepared(context,shot,balls);
    }};
  }
  return { compile,exportCompiler,createCompiler };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = PCOLTrialShot;
