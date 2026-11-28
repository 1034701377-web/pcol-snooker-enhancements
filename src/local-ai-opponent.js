const PCOLLocalOpponent = (() => {
  function create({game,decide,getSnapshot,canThink,canDeliver = canThink,cancelDecision = () => {},onError = () => {},onChange = () => {},
    prepareCandidate = candidate => candidate,nominate = () => {}}) {
    let enabled = false, epoch = 0, pending = null, choice = null, expected = null, delivery = null;
    let phase = 'idle', error = null, reason = '';
    const fingerprint = () => JSON.stringify(getSnapshot());
    const getStatus = () => ({enabled,busy:!!pending,phase,error,reason});
    const changed = () => { try { onChange(getStatus()); } catch (_) {} };
    // Keep unexpected exception details out of the opponent status.
    function messageOf(error,fallback) {
      const message=error?.message;
      const known={stale:'Position changed; AI decision is stale',cancelled:'AI decision cancelled',
        'no-candidates':'No legal AI candidates available','needs-ruling':'Resolve the pending ruling before using AI',timeout:'AI decision deadline exceeded'};
      if(known[error?.code])return known[error.code];
      return typeof message==='string' && /^(AI opponent (position changed|stroke verification failed)|Unsupported AI shot|An AI decision is already running)$/.test(message) ? message : fallback;
    }
    function fail(message) {
      choice = null; expected = null; delivery = null; phase = 'error'; error = message; changed();
      try { onError(new Error(message)); } catch (_) {}
    }
    function reset() {
      epoch++; pending = null; choice = null; expected = null; delivery = null;
      phase = 'idle'; error = null; reason = '';
      cancelDecision(); changed();
    }
    function route(candidate) {
      const shot = candidate?.shot, vertical = shot?.vertical || 0;
      const elevation = vertical < 0 ? .025 * Math.PI : 0;
      if (!shot || !Number.isFinite(shot.direction?.x) || !Number.isFinite(shot.direction?.z) ||
          !Number.isFinite(shot.power) || !Number.isFinite(vertical) ||
          !Number.isFinite(shot.side||0) || Math.abs(shot.side||0)>1 || Math.abs((shot.elevation || 0) - elevation) > 1e-9 ||
          !Array.isArray(candidate.stroke) || candidate.stroke.length !== 8 || !candidate.stroke.every(Number.isFinite)) {
        throw new Error('Unsupported AI shot');
      }
      return {dx:shot.direction.x,dz:shot.direction.z,powerFactor:shot.power - .3,
        fbSpin:vertical,ballBIndex:candidate.targetIndex};
    }
    function step(ai,original,args) {
      if (!enabled) return original.apply(ai,args);
      if (phase === 'error' || phase === 'delivered') return null;
      if (choice) {
        if (!canDeliver()) return null;
        try {
          if (fingerprint() !== choice.fingerprint) throw new Error('AI opponent position changed');
          // Exactly one execution sample, drawn only after the stale check.
          // Never simulate/retry this draw to select a more favourable error.
          const prepared = prepareCandidate(choice.candidate);
          const routeResult = route(prepared);
          delivery={shot:prepared.shot,stroke:prepared.stroke.slice()};
          expected = prepared.stroke.slice();
          nominate(prepared);
          choice = null; phase = 'delivered'; ai._currentTaskIndex = -1; changed();
          return routeResult;
        } catch (error) { fail(messageOf(error,'AI opponent shot preparation failed')); return null; }
      }
      if (pending || !canThink()) return null;
      const job = {epoch,fingerprint:fingerprint()};
      pending = job; phase = 'thinking'; changed();
      Promise.resolve().then(() => {
        if (job.epoch !== epoch) return null;
        return decide();
      }).then(result => {
        if (job.epoch !== epoch) return;
        if (fingerprint() !== job.fingerprint) throw new Error('AI opponent position changed');
        route(result?.candidate);
        choice = {candidate:result.candidate,fingerprint:job.fingerprint};
        reason = typeof result.reason === 'string' ? result.reason : '';
        phase = 'ready';
      }).catch(error => {
        if (job.epoch === epoch) fail(messageOf(error,'AI opponent decision failed'));
      }).finally(() => {
        if (pending === job) { pending = null; changed(); }
      });
      return null;
    }
    function verifyStroke(controller) {
      if (!enabled) return true;
      let actual;
      try { actual = controller.getStrokeVars(); } catch (_) {}
      if (!expected || !actual || actual.length !== 8 ||
          expected.some((value,index) => !Number.isFinite(actual[index]) || Math.abs(value - actual[index]) > 1e-6)) {
        fail('AI opponent stroke verification failed'); return false;
      }
      expected = null; return true;
    }
    return {setEnabled(value) { enabled = !!value; reset(); },reset,step,verifyStroke,getStatus,
      getDelivery:()=>enabled&&phase==='delivered'?delivery:null};
  }
  return {create};
})();
module.exports = PCOLLocalOpponent;
