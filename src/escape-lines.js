// Propose escapes even when no ideal centre-to-centre mirror line is clear.
// The native trial or Stillroom simulation always makes the final ruling.
const SnookerEscapes = (() => {
  const tau = 2 * Math.PI
  const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)
  const live = b => b.active !== false && Number.isFinite(b.x) && Number.isFinite(b.z)
  const radius = b => Number.isFinite(b.r) && b.r > 0 ? b.r : .02625
  const wrap = angle => Math.atan2(Math.sin(angle), Math.cos(angle))

  // A cheap ray sweep preserves narrow tangential paths between blockers.
  // Propagate the cue centre and stop at the first ball, not at its centre.
  function propose({balls, bounds, pockets = []}, targets, options = {}) {
    const cue = balls.find(b => live(b) && b.n === 0)
    const on = targets.filter(live)
    if (!cue || !on.length) return []
    const objects = balls.filter(b => b.n && live(b))
    const allowed = new Set(on.map(b => b.i)), r = radius(cue)
    const marked = objects.map(b => ({b, on: allowed.has(b.i), size: r + radius(b)}))
    const touching = marked.filter(({b, size}) => distance(b, cue) <= size + .0001)
    const frozen = touching.find(v => v.on)
    const angles = [], samples = 1440
    for (const {b, size} of marked) {
      const d = distance(b, cue)
      const centre = Math.atan2(b.z - cue.z, b.x - cue.x)
      if (allowed.has(b.i)) angles.push(centre)
      if (d <= size) continue
      const tangent = Math.asin(size / d)
      for (const side of [-1, 1]) {
        angles.push(centre + side * (tangent + .0004), centre + side * (tangent - .0004))
      }
    }
    for (let i = 0; i < samples; i++) angles.push(tau * i / samples)
    const loX = bounds ? bounds.minX + r : -Infinity, hiX = bounds ? bounds.maxX - r : Infinity
    const loZ = bounds ? bounds.minZ + r : -Infinity, hiZ = bounds ? bounds.maxZ - r : Infinity
    const maxRails = bounds ? 4 : 0
    const plans = []
    for (const angle of angles) {
      let dx = Math.cos(angle), dz = Math.sin(angle), x = cue.x, z = cue.z
      let travelled = 0, effort = 0, loss = 1, route = '', danger = 0
      const pushes = touching.some(({b}) => (b.x - x) * dx + (b.z - z) * dz > -1e-6)
      let best = Infinity, aim = null
      for (let rails = 0; rails <= maxRails; rails++) {
        const tx = Math.abs(dx) < 1e-9 ? Infinity : ((dx > 0 ? hiX : loX) - x) / dx
        const tz = Math.abs(dz) < 1e-9 ? Infinity : ((dz > 0 ? hiZ : loZ) - z) / dz
        let span = Math.max(0, Math.min(tx, tz, 8))
        let hit = null
        for (const v of marked) {
          const bx = v.b.x - x, bz = v.b.z - z
          const along = bx * dx + bz * dz
          if (along <= 0 || along > span + v.size) continue
          const offset = bx * dz - bz * dx
          const disc = v.size * v.size - offset * offset
          if (disc < 0) continue
          const t = Math.max(0, along - Math.sqrt(disc))
          if (t <= span) { span = t; hit = v }
        }
        for (const b of on) {
          const bx = b.x - x, bz = b.z - z
          const along = bx * dx + bz * dz
          const t = Math.min(span, Math.max(0, along))
          const direct = hit?.b === b
          const residual = direct ? Math.abs(bx * dz - bz * dx) :
            Math.hypot(bx - t * dx, bz - t * dz)
          const progress = Math.max(0, distance(cue, b) - residual)
          const cost = residual + .009 * (travelled + t) + .009 * rails + danger
            + (direct ? -1 : 0) + (pushes ? 4 : 0) - .03 * progress
          if (cost < best) {
            best = cost
            aim = {target: b, angle, rails, route, direct, length: travelled + t,
              effort: effort + t * loss, cost, residual}
          }
        }
        if (frozen && !pushes && !rails && span > .08) {
          const cost = -2 - .2 * Math.min(1, span)
          aim = {target: frozen.b, angle, rails: 0, route: 'away', direct: true,
            length: .56, effort: .56, cost, residual: 0}
          break
        }
        if (hit || rails === maxRails || travelled + span > 8 || !Number.isFinite(span)) break
        x += dx * span; z += dz * span
        travelled += span; effort += span * loss
        if (pockets.some(p => Math.hypot(x - p.x, z - p.z) < (p.r || .055) + r * 1.25)) break
        const axisX = tx < tz, normal = Math.abs(axisX ? dx : dz)
        // The outgoing angle varies with incidence, cloth and cushion.
        // Callers supply a model for their own physics.
        const ratio = options.rebound ? options.rebound(normal) : .86 + .38 * normal
        route += axisX ? (dx < 0 ? 'L' : 'R') : (dz < 0 ? 'N' : 'S')
        if (axisX) dx *= -ratio
        else dz *= -ratio
        const norm = Math.hypot(dx, dz)
        dx /= norm; dz /= norm
        loss *= 1.1 + .74 * normal * normal
        danger += .003 * Math.max(0, loss - 2)
      }
      if (aim) plans.push(aim)
    }
    plans.sort((a, b) => a.cost - b.cost)
    const chosen = [], seen = new Set(), limit = options.limit || 18
    // Cover independent routes before spending on variations of the same one.
    for (let pass = 0; pass < 2; pass++) {
      for (const plan of plans) {
        const key = plan.target.i + ':' + plan.route
        if (!pass && seen.has(key)) continue
        const spacing = plan.direct ? .012 : .099
        if (chosen.some(q => Math.abs(wrap(plan.angle - q.angle)) < spacing)) continue
        chosen.push(plan); seen.add(key)
        if (chosen.length >= limit) return chosen
      }
    }
    return chosen
  }

  // Measure only the white's approach BEFORE its first object contact.
  // A lucky rebound off the wrong colour is not progress towards an escape.
  function approach(cue, target, contacts, end) {
    let start = cue, travelled = 0, rails = 0
    let best = {gap: distance(cue, target), rails, travelled, correction: 0}
    for (const point of [...contacts, end]) {
      if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.z)) continue
      const len = distance(start, point)
      if (len > 1e-7) {
        const dx = (point.x - start.x) / len, dz = (point.z - start.z) / len
        const x = target.x - start.x, z = target.z - start.z
        const along = x * dx + z * dz
        const t = Math.max(0, Math.min(along, len))
        const gap = Math.hypot(x - t * dx, z - t * dz)
        if (gap < best.gap) {
          const error = dx * z - dz * x
          const correction = along > 0 && along <= len + .2
            ? (rails % 2 ? -1 : 1) * Math.atan2(error, Math.max(.08, travelled + along)) : 0
          best = {gap, rails, travelled: travelled + t, correction}
        }
        travelled += len
      }
      if (point.kind !== 'cushion') break
      start = point; rails++
    }
    return best
  }
  return {propose, approach}
})()
if(typeof module!=='undefined'&&module.exports)module.exports=SnookerEscapes;
