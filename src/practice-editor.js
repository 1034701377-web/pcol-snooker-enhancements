const PCOLPractice = (() => {
  'use strict';
  const NAMES = ['Cue Ball', 'Red', 'Yellow', 'Green', 'Brown', 'Blue', 'Pink', 'Black'];
  const EPSILON = 1e-6;

  function placementError(layout, candidate, bounds) {
    const { x, z, r } = candidate;
    if (![x, z, r].every(Number.isFinite) || r <= 0) return 'Invalid ball position';
    if (!bounds.contains(x, z)) return 'Ball must stay on the cloth';
    if (layout.some(b => b.active && b.i !== candidate.i && Math.hypot(x - b.x, z - b.z) < r + b.r - EPSILON)) return 'Overlaps another ball';
    return '';
  }

  function createEditor({ document, window, container, balls, onSelect, onClear, onStandard, onCancel }) {
    const POSITION_KEY = 'pcol-rules-patch:practice-palette-position';
    const root = document.createElement('aside');
    root.className = 'pe-palette-panel';
    root.setAttribute('aria-label', 'Free table editor');
    root.innerHTML = `
      <style>
        .pe-palette-panel{position:fixed;inset:auto max(var(--pc-edge-x),env(safe-area-inset-right)) auto auto;top:calc(var(--pc-edge-y) + var(--pc-row) + 12px);width:222px;max-width:calc(100vw - 16px);max-height:calc(100dvh - 88px);overflow:auto;overscroll-behavior:contain;z-index:3;pointer-events:auto;box-sizing:border-box;border-radius:4px;background:var(--pc-slab);box-shadow:0 16px 42px rgb(0 0 0 / 48%),inset 0 0 0 1px var(--pc-line-soft);color:var(--pc-text);font:500 14px/1.35 var(--pc-font);letter-spacing:.02em;scrollbar-width:thin;scrollbar-color:var(--pc-line) transparent}
        .pe-palette-panel[hidden],.pe-palette-panel [hidden]{display:none!important}.pe-palette-panel *{box-sizing:border-box}
        .pe-palette-panel button{font:inherit;border-radius:var(--pc-r);cursor:pointer;white-space:nowrap;transition:background-color .14s ease,color .14s ease,box-shadow .14s ease}.pe-palette-panel button:disabled{opacity:.36;cursor:default}.pe-palette-panel button:focus-visible{outline:2px solid var(--pc-amber);outline-offset:-2px}
        .pe-strip{display:grid;grid-template-columns:1fr 38px;align-items:stretch;border-bottom:1px solid var(--pc-line-soft)}.pe-palette-panel[data-folded="true"] .pe-strip{border-bottom:0}
        .pe-heading{display:flex;gap:8px;align-items:center;margin:0;padding:0 0 0 12px;min-height:40px;color:var(--pc-text-strong);font:700 17px/1 var(--pc-display);letter-spacing:.08em;text-transform:uppercase;cursor:grab;touch-action:none;user-select:none;white-space:nowrap}.pe-heading:before{content:'';width:4px;height:13px;opacity:.65;background:radial-gradient(circle,var(--pc-muted) 1px,transparent 1.4px) 0 0 / 4px 4.5px}.pe-heading:active{cursor:grabbing}
        .pe-palette-panel .pe-disclosure{display:grid;place-items:center;min-height:40px;padding:0;border:0;border-radius:0;background:transparent;color:var(--pc-muted)}.pe-disclosure:after{content:'';border:solid currentColor;border-width:0 1.5px 1.5px 0;width:6.5px;height:6.5px;transform:rotate(225deg);transition:transform .16s ease}.pe-disclosure[aria-expanded="false"]:after{transform:rotate(45deg)}
        .pe-palette-panel[data-folded="true"]{width:118px}.pe-body{padding:0 9px 9px}
        .pe-caption{display:flex;justify-content:space-between;gap:8px;align-items:baseline;min-height:28px;padding:8px 2px 6px;color:var(--pc-muted);font:600 13px/1.2 var(--pc-display);letter-spacing:.06em;text-transform:uppercase;white-space:nowrap}.pe-caption strong{color:var(--pc-amber);font-weight:700}
        .pe-ball-list{display:flex;flex-wrap:wrap;justify-content:center;gap:6px}
        .pe-palette-panel .pe-ball-button{display:grid;place-items:center;width:var(--pc-row);height:var(--pc-row);padding:0;border:0;border-radius:50%;background:var(--pc-raise-hover)}
        .pe-palette-panel .pe-ball-button[aria-pressed="true"]{background:var(--pc-amber-soft);color:var(--pc-amber);box-shadow:inset 0 0 0 1px var(--pc-amber-rim)}
        .pe-orb{display:block;width:24px;aspect-ratio:1;flex:none;border-radius:50%;background:var(--pc-orb),var(--ball);box-shadow:0 1px 4px rgb(0 0 0 / 45%),inset 0 0 0 1px rgb(255 255 255 / 22%)}
        .pe-controls{display:grid;grid-template-columns:1fr 1fr;gap:5px;margin-top:9px;padding-top:9px;border-top:1px solid var(--pc-line-soft)}
        .pe-palette-panel .pe-control{min-height:34px;padding:4px 6px;border:0;color:var(--pc-soft);background:var(--pc-velvet);font:700 13.5px/1.15 var(--pc-display);letter-spacing:.06em;text-transform:uppercase}
        .pe-palette-panel .pe-cancel{grid-column:1/-1;min-height:30px;background:transparent;color:var(--pc-muted)}
        @media(hover:hover){.pe-palette-panel :is(.pe-ball-button,.pe-control):enabled:hover{background:var(--pc-velvet-hover);color:var(--pc-text-strong)}
          .pe-palette-panel .pe-ball-button[aria-pressed="true"]:enabled:hover{background:rgb(240 168 48 / 22%);color:var(--pc-amber)}
          .pe-palette-panel .pe-cancel:enabled:hover{background:transparent;color:var(--pc-text);text-decoration:underline;text-underline-offset:.25em}}
        @media(pointer:coarse){.pe-palette-panel .pe-ball-button,.pe-palette-panel .pe-control,.pe-palette-panel .pe-cancel,.pe-heading,.pe-palette-panel .pe-disclosure{min-height:44px}.pe-strip{grid-template-columns:1fr 44px}.pe-palette-panel[data-folded="true"]{width:126px}}
        @media(max-width:520px),(max-height:490px){.pe-palette-panel{width:226px;max-height:calc(100dvh - 76px)}}
      </style>
      <div class="pe-strip"><h2 class="pe-heading" title="Drag · Double-click to reset">Balls</h2><button type="button" class="pe-disclosure" aria-label="Collapse ball tray" aria-controls="pcol-practice-tools" aria-expanded="true"></button></div>
      <div class="pe-body" id="pcol-practice-tools"><div class="pe-caption"><strong class="pe-selected">Select ball</strong><span class="pe-red-count"></span></div>
        <div class="pe-ball-list" role="group" aria-label="Select ball to place"></div>
        <div class="pe-controls"><button type="button" class="pe-control pe-standard">Standard</button><button type="button" class="pe-control pe-clear">Clear</button><button type="button" class="pe-control pe-cancel" hidden>Cancel Placement</button></div>
      </div>`;
    const $ = selector => root.querySelector(selector);
    const heading = $('.pe-heading'),toggle=$('.pe-disclosure'),body=$('.pe-body');
    function fold(value){
      root.dataset.folded=String(value);body.hidden=value;
      toggle.setAttribute('aria-expanded',String(!value));toggle.setAttribute('aria-label',(value?'Expand':'Collapse')+' ball tray');
    }
    fold(false);
    toggle.addEventListener('click',()=>{fold(!body.hidden);clamp();});
    const buttons = [];
    for (let n = 0; n <= 7; n++) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'pe-ball-button';
      button.setAttribute('aria-label', `Select ${NAMES[n]}`);
      button.title = NAMES[n];
      button.innerHTML = `<span class="pe-orb" style="--ball:var(--pc-ball-${n})" aria-hidden="true"></span>`;
      button.addEventListener('click', () => onSelect(n));
      $('.pe-ball-list').append(button);
      buttons.push(button);
    }
    $('.pe-clear').addEventListener('click', onClear);
    $('.pe-standard').addEventListener('click', onStandard);
    $('.pe-cancel').addEventListener('click', onCancel);
    for (const type of ['pointerdown', 'pointerup', 'pointermove', 'mousedown', 'mouseup', 'mousemove', 'click', 'dblclick', 'wheel', 'contextmenu']) {
      root.addEventListener(type, event => event.stopPropagation());
    }
    for (const type of ['keydown', 'keyup', 'keypress']) {
      root.addEventListener(type, event => {
        if (!['w', 'ArrowUp', 'Escape'].includes(event.key.length === 1 ? event.key.toLowerCase() : event.key)) event.stopPropagation();
      });
    }
    let position = null, drag = null;
    try {
      const saved = JSON.parse(window.localStorage.getItem(POSITION_KEY));
      if (Number.isFinite(saved?.x) && Number.isFinite(saved?.y)) position = saved;
    } catch (_) {}
    function savePosition() {
      try {
        if (position) window.localStorage.setItem(POSITION_KEY, JSON.stringify(position));
        else window.localStorage.removeItem(POSITION_KEY);
      } catch (_) {}
    }
    function apply(x, y, persist = false) {
      const rect = root.getBoundingClientRect();
      if (root.hidden || !rect.width || !rect.height) return;
      const effX = Math.max(8, Math.min(x, window.innerWidth - rect.width - 8));
      const effY = Math.max(8, Math.min(y, window.innerHeight - rect.height - 8));
      if (persist) position = { x: effX, y: effY };
      root.style.left = `${effX}px`;
      root.style.top = `${effY}px`;
      root.style.right = 'auto';
    }
    function clamp() {
      if (!position) return; // Render-only clamping preserves the saved anchor across fold/resize.
      apply(position.x, position.y, false);
    }
    function finishDrag() {
      if (!drag) return;
      const pointerId = drag.pointerId;
      drag = null;
      if (heading.hasPointerCapture(pointerId)) heading.releasePointerCapture(pointerId);
      savePosition();
    }
    heading.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      event.preventDefault();
      const rect = root.getBoundingClientRect();
      drag = { pointerId: event.pointerId, x: event.clientX - rect.left, y: event.clientY - rect.top };
      heading.setPointerCapture(event.pointerId);
    });
    heading.addEventListener('pointermove', event => {
      if (drag?.pointerId === event.pointerId) apply(event.clientX - drag.x, event.clientY - drag.y, true);
    });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) heading.addEventListener(type, finishDrag);
    heading.addEventListener('dblclick', () => {
      position = null;
      root.style.left = '';
      root.style.top = '';
      root.style.right = '';
      savePosition();
    });
    window.addEventListener('resize', clamp);
    function update(current, selectedIndex, editing = false) {
      const selected = current.find(b => b.i === selectedIndex);
      buttons.forEach((button, n) => button.setAttribute('aria-pressed', String(selected?.n === n)));
      const reds=current.filter(b=>b.n===1&&b.active).length;
      $('.pe-red-count').textContent=`Reds ${reds}/15`;
      $('.pe-selected').textContent=editing&&selected?'Place '+NAMES[selected.n]:'Select ball';
      buttons[1].title = `Red · ${reds} / 15`;
      $('.pe-clear').disabled = !current.some(b => b.n !== 0 && b.active);
      $('.pe-cancel').hidden = !editing;
    }
    function setVisible(visible) {
      if (!visible) finishDrag();
      root.hidden = !visible;
      if (visible) clamp();
    }
    container.append(root);
    update(balls, null);
    clamp();
    return {
      update,
      setVisible,
      destroy() {
        finishDrag();
        window.removeEventListener('resize', clamp);
        root.remove();
      }
    };
  }
  return { placementError, createEditor };
})();
module.exports = PCOLPractice;
