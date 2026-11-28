/* Home status mark, persistent top-center rule banner, and non-modal table controls. */
const PCOLTableHUD = (() => {
  const style = `
    :host {
      --hud-width:min(26.5rem,calc(100vw - 2 * var(--pc-edge-x)));
      position:fixed;left:max(var(--pc-edge-x),env(safe-area-inset-left));
      bottom:max(var(--pc-edge-y),env(safe-area-inset-bottom));z-index:2147483000;
      width:max-content;max-width:calc(100vw - 2 * var(--pc-edge-x));pointer-events:none
    }
    .bar,.modal>.veil,.pe-palette-panel {pointer-events:auto}
    .rule-banner {
      position:fixed;top:calc(max(var(--pc-edge-y),env(safe-area-inset-top)) + 54px);left:50%;
      transform:translateX(-50%);z-index:2;display:flex;align-items:center;justify-content:center;gap:14px;
      width:max-content;max-width:calc(100vw - 24px);padding:6px 16px;border-radius:var(--pc-r);
      background:var(--pc-slab);color:var(--pc-text);pointer-events:none;user-select:none;
      box-shadow:0 10px 28px rgb(0 0 0 / 46%),inset 0 2px var(--pc-info),inset 0 0 0 1px var(--pc-line-soft);
      animation:banner-in .18s cubic-bezier(.18,.72,.24,1) both
    }
    .rule-banner:has(.touch-rule[data-action-needed=true]:not([hidden])) {
      box-shadow:0 10px 28px rgb(0 0 0 / 46%),inset 0 2px var(--pc-amber),inset 0 0 0 1px var(--pc-line-soft)
    }
    .rule-banner:has(~.modal:not(:empty)) {display:none}
    @keyframes banner-in {from{opacity:0;transform:translate(-50%,-4px)}}
    .rule-chip {display:inline-flex;align-items:center;gap:8px;min-width:0;white-space:nowrap}
    .rule-chip:not([hidden]) ~ .rule-chip:not([hidden]) {padding-inline-start:14px;border-inline-start:1px solid var(--pc-line)}
    .rule-orb {
      --ball:var(--pc-ball-1);flex:none;width:14px;height:14px;border-radius:50%;
      background:var(--pc-orb),var(--ball);
      box-shadow:0 1px 4px rgb(0 0 0 / 55%),inset 0 0 0 1px rgb(255 255 255 / 24%)
    }
    .rule-orb[data-ball="1"]{--ball:var(--pc-ball-1)}.rule-orb[data-ball="2"]{--ball:var(--pc-ball-2)}
    .rule-orb[data-ball="3"]{--ball:var(--pc-ball-3)}.rule-orb[data-ball="4"]{--ball:var(--pc-ball-4)}
    .rule-orb[data-ball="5"]{--ball:var(--pc-ball-5)}.rule-orb[data-ball="6"]{--ball:var(--pc-ball-6)}
    .rule-orb[data-ball="7"]{--ball:var(--pc-ball-7)}
    .touch-tag,.free-tag {color:var(--pc-info);font:700 15px/1 var(--pc-display);letter-spacing:.09em;text-transform:uppercase}
    .touch-detail,.free-detail {color:var(--pc-text-strong);font:600 15px/1.15 var(--pc-font);letter-spacing:.03em}
    .touch-rule[data-action-needed=true] .touch-detail {color:var(--pc-amber)}

    .bar {
      position:relative;display:grid;width:max-content;max-width:100%;
      max-height:calc(100dvh - 2 * var(--pc-edge-y));overflow:auto;overscroll-behavior:contain;
      border-radius:4px;color:var(--pc-text);background:var(--pc-slab);
      box-shadow:0 12px 34px rgb(0 0 0 / 42%),inset 0 0 0 1px var(--pc-line-soft);
      scrollbar-width:thin;scrollbar-color:var(--pc-line) transparent;
      transition:opacity .18s ease,background-color .18s ease
    }
    .bar:has(~.modal:not(:empty)),.practice-controls:has(~.modal:not(:empty)){display:none}
    .hud-head,.hud-main,.hud-tools,.recording {display:flex;align-items:center}
    .hud-head {min-height:40px}
    .hud-head,.hud-tools,.hud-head button,.hud-tools button {touch-action:none;user-select:none}
    .hud-head button:disabled {pointer-events:none}
    .bar button {
      display:inline-flex;align-items:center;justify-content:center;gap:8px;
      min-height:40px;padding:0 15px;border:0;border-radius:var(--pc-r);
      background:transparent;color:var(--pc-text);
      font:700 16px/1.15 var(--pc-display);letter-spacing:.06em;text-transform:uppercase;white-space:nowrap
    }
    @media(hover:hover){.bar button:enabled:hover {background:var(--pc-velvet-hover);color:var(--pc-text-strong)}}
    .bar button:focus-visible {outline:2px solid var(--pc-amber);outline-offset:-2px}
    .bar button:disabled {opacity:.36}
    .drag {width:14px;flex:none;align-self:stretch;cursor:grab;touch-action:none}
    .drag::before {content:'';display:block;width:4px;height:14px;margin:auto;position:relative;top:50%;transform:translateY(-50%);
      opacity:.65;background:radial-gradient(circle,var(--pc-muted) 1px,transparent 1.4px) 0 0 / 4px 4.5px}
    .drag:active,.hud-copy:active {cursor:grabbing}
    .bar[data-mode=home] {background:transparent;box-shadow:none;border-radius:0}
    .bar[data-mode=home] :is(.drag,.hud-main,.hud-copy,.hud-head,.foul-options,.concession-panel) {display:none}
    .bar[data-mode=home] .hud-tools {border:0;padding:0}
    .bar .recording {gap:9px;padding:0 12px;min-height:36px;color:var(--pc-soft);font:600 14.5px/1 var(--pc-display);letter-spacing:.08em;text-transform:uppercase;border-radius:var(--pc-r)}
    .bar[data-mode=home] .recording {padding:0 10px 0 4px;background:transparent;box-shadow:none;color:var(--pc-soft)}
    @media(hover:hover){.bar[data-mode=home] .recording:hover {background:var(--pc-slab);color:var(--pc-text-strong)}}
    .record-state {
      position:relative;display:inline-flex;align-items:center;gap:6px;
      color:var(--pc-muted);font:700 13px/1 var(--pc-display);letter-spacing:.08em
    }
    .record-state::before {content:'';width:7px;height:7px;border-radius:50%;border:1.5px solid var(--pc-muted);background:transparent;transition:all .16s ease}
    .recording[aria-checked=true] .record-state {color:var(--pc-amber)}
    .recording[aria-checked=true] .record-state::before {border-color:var(--pc-amber);background:var(--pc-amber);box-shadow:0 0 8px rgb(240 168 48 / 65%)}
    .bar .hud-more {width:40px;padding:0;flex:none}
    .hud-more::after {content:'';width:17px;height:4px;
      background:radial-gradient(circle,currentColor 1.45px,transparent 1.85px) left center / 6px 4px repeat-x}
    .bar:not([data-mode=home]) .hud-tools {order:-1;flex-direction:column;align-items:stretch;padding:4px;border-bottom:1px solid var(--pc-line-soft)}
    .bar:not([data-mode=home]) .hud-tools>button {justify-content:flex-start;min-height:38px;padding:0 12px;border-radius:var(--pc-r)}
    .bar:not([data-mode=home]) .hud-tools .recording {justify-content:space-between;border-radius:var(--pc-r)}
    .bar .concede {color:var(--pc-foul-text)}
    .bar:not([data-foul=true]):not([data-concession=true]):not([data-mode=home]):not([data-open=true]):not([data-dragged=true]) .drag {display:none}
    .bar:not([data-foul=true]):not([data-concession=true]):not([data-mode=home]):not([data-open=true]):has(.hud-main[hidden]):not(:hover):not(:focus-within) {opacity:.46;background:rgb(14 12 7 / 54%);box-shadow:none}
    .bar[data-foul=true] {background:var(--pc-slab-solid);box-shadow:inset 0 2px var(--pc-foul),0 18px 46px rgb(0 0 0 / 54%),inset 0 0 0 1px var(--pc-line-soft)}
    .bar[data-concession=true] {background:var(--pc-slab-solid);box-shadow:inset 0 2px var(--pc-warn),0 18px 46px rgb(0 0 0 / 54%),inset 0 0 0 1px var(--pc-line-soft)}
    .bar:is([data-foul=true],[data-concession=true]):not([data-folded=true]) {width:var(--hud-width)}
    .hud-copy {min-width:0;flex:1;display:grid;gap:4px;align-content:center;padding:12px 6px 10px 4px;cursor:grab;touch-action:none;user-select:none}
    .hud-phase {width:max-content;padding:2px 8px;border-radius:2px;background:var(--pc-foul);color:#fff;font:700 14px/1.15 var(--pc-display);letter-spacing:.09em;text-transform:uppercase}
    .bar[data-concession=true] .hud-phase {background:var(--pc-warn);color:var(--pc-on-key)}
    .status {color:var(--pc-text-strong);font:700 19px/1.15 var(--pc-display);letter-spacing:.04em;text-transform:uppercase}
    .bar .choose {color:var(--pc-amber)}
    .bar .foul-toggle,.bar .concession-toggle {color:var(--pc-soft);font-size:15px}
    .bar[data-folded=true] .foul-toggle {color:var(--pc-foul-text)}
    .bar[data-folded=true] .concession-toggle {color:var(--pc-warn)}

    .foul-options,.concession-panel {padding:11px 16px 15px;border-top:1px solid var(--pc-line-soft)}
    .foul-cause {margin:0 0 10px;color:var(--pc-soft);font:500 14.5px/1.4 var(--pc-font);letter-spacing:.03em;text-align:center}
    .foul-cause span {display:inline-block}
    .foul-cause span+span::before {content:' · ';white-space:pre;color:var(--pc-muted)}
    .foul-options .choices {display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);gap:7px}
    .foul-options .choices button {display:grid;place-content:center;justify-items:center;gap:3px;
      min-height:56px;padding:7px 6px;border:0;border-radius:var(--pc-r);background:var(--pc-velvet);white-space:normal}
    .foul-options strong {font:700 16px/1.15 var(--pc-display);letter-spacing:.06em;text-transform:uppercase}
    .foul-options small {font:500 13px/1.25 var(--pc-font);letter-spacing:.02em;text-transform:none;color:var(--pc-muted)}
    .foul-notice {padding-top:10px;color:var(--pc-warn);font:500 13.5px/1.35 var(--pc-font);letter-spacing:.02em;text-align:center}

    .hud-facts {display:grid;grid-template-columns:repeat(3,minmax(0,1fr));margin:0 0 11px;padding:2px 0;border-radius:var(--pc-r);background:var(--pc-velvet)}
    .hud-facts>div {display:grid;align-content:center;justify-items:center;gap:2px;min-width:0;padding:8px 8px 9px;text-align:center}
    .hud-facts>div+div {border-inline-start:1px solid var(--pc-line-soft)}
    .hud-facts dt {margin:0;color:var(--pc-muted);font:700 12px/1.15 var(--pc-display);letter-spacing:.1em;text-transform:uppercase}
    .hud-facts dd {margin:0;color:var(--pc-text-strong);font:700 22px/1.1 var(--pc-display);font-variant-numeric:tabular-nums}
    .concession-panel .choices {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
    .concession-panel .choices button {min-height:44px;padding:8px 10px;background:var(--pc-velvet)}
    @media(hover:hover){
      .foul-options .choices button:enabled:hover,.concession-panel .choices button:enabled:hover {background:var(--pc-velvet-hover);color:var(--pc-text-strong)}
      .concession-panel .choices button.concede:enabled:hover {color:var(--pc-foul-text)}
    }
    @media(max-width:520px){
      .rule-banner {flex-direction:column;gap:4px;padding:6px 12px}
      .rule-chip:not([hidden]) ~ .rule-chip:not([hidden]) {padding-inline-start:0;border-inline-start:0}
    }
    @media(max-width:440px){.bar button{padding-inline:11px}.drag{width:10px}.bar .recording{gap:7px;padding-inline:10px}}
    @media(pointer:coarse){
      .bar button,.bar .recording,.bar:not([data-mode=home]) .hud-tools>button,.bar .hud-more {min-height:44px}
      .bar .hud-more {width:44px}
    }
    @media(prefers-reduced-motion:reduce){.rule-banner{animation:none}}
  `;

  function create(document, shadow) {
    const ui = {};
    function add(tag, key, parent, label = '') {
      const el = document.createElement(tag);
      el.className = key;
      if (tag === 'button') el.type = 'button';
      if (label) el.textContent = label;
      parent.append(el);
      ui[key] = el;
      return el;
    }
    const banner = add('div','rule-banner',shadow);
    banner.setAttribute('role','status');
    banner.setAttribute('aria-live','polite');
    banner.hidden = true;
    const touching = add('div','rule-chip touch-rule',banner);
    ui['touch-rule'] = touching;
    touching.hidden = true;
    const orb = add('span','rule-orb',touching);
    orb.setAttribute('aria-hidden','true');
    ui['touch-orb'] = orb;
    add('span','touch-tag',touching,'TOUCHING BALL');
    add('span','touch-detail',touching);
    const free = add('div','rule-chip free-rule',banner);
    ui['free-rule'] = free;
    free.hidden = true;
    add('span','free-tag',free,'FREE BALL');
    add('span','free-detail',free);

    const bar = add('section','bar',shadow);
    bar.setAttribute('aria-label','Table controls');
    const head = add('div','hud-head',bar);
    const grip = add('span','drag',head);
    const copy = add('div','hud-copy',head);
    grip.title = copy.title = 'Drag · Double-click to reset';
    grip.setAttribute('aria-hidden','true');
    add('span','hud-phase',copy);
    add('span','status',copy);
    const main = add('div','hud-main',head);
    add('button','ai',main,'Single Play');
    add('button','hotseat',main,'Duo Play');
    add('button','practice',main,'Practice');
    add('button','retry',main,'Retry Shot');
    add('button','choose',main,'Nominate');
    add('button','foul-toggle',main,'Foul Options').setAttribute('aria-controls','table-foul-choices');
    const concessionToggle = add('button','concession-toggle',main,'Snookers Req.');
    concessionToggle.setAttribute('aria-controls','table-concession-panel');
    concessionToggle.hidden = true;
    const more = add('button','hud-more',head);
    more.setAttribute('aria-label','More');
    more.setAttribute('aria-controls','table-tools');
    more.title = 'More';

    const foul = add('section','foul-options',bar);
    foul.id = 'table-foul-choices';foul.setAttribute('aria-label','Foul options');

    const concession = add('section','concession-panel',bar);
    concession.id = 'table-concession-panel';concession.setAttribute('aria-label','Concession');
    concession.hidden = true;
    const facts = add('dl','hud-facts',concession);
    ui['concession-stats'] = facts;
    for (const [key, title] of [['concession-deficit','BEHIND'],['concession-remaining','ON TABLE'],['concession-excess','OVER']]) {
      const cell = document.createElement('div');
      const dt = document.createElement('dt'); dt.textContent = title;
      const dd = document.createElement('dd');
      cell.append(dt, dd); facts.append(cell); ui[key] = dd;
    }
    const cChoices = document.createElement('div'); cChoices.className = 'choices';
    const cContinue = add('button','concession-continue',cChoices,'Continue');
    cContinue.setAttribute('data-action','continue');
    const cConcede = add('button','concession-concede',cChoices,'Concede');
    cConcede.className = 'concession-concede concede';
    cConcede.setAttribute('data-action','concede');
    concession.append(cChoices);

    const tools = add('div','hud-tools',bar);
    tools.id = 'table-tools';
    const recording = add('button','recording',tools);
    recording.setAttribute('role','switch');
    recording.setAttribute('aria-label','Record shots');
    add('span','record-label',recording,'Record Shots');add('span','record-state',recording);
    add('button','opponent-settings',tools,'Opponent');
    add('button','concede',tools,'Concede Frame');
    add('div','practice-controls',shadow);add('div','modal',shadow);
    return ui;
  }
  return {create,style};
})();
if (typeof module !== 'undefined' && module.exports) module.exports = PCOLTableHUD;
