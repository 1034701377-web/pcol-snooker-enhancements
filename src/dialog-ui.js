/* Surfaces that require a formal decision. Non-modal controls live on the table HUD.
 * Questions about the current table dock to the left so the cloth stays visible. */
const PCOLDialogUI=(()=>{
  const TABLE_KINDS=new Set(['miss-warning','concession','free-verdict','free-ball','nomination','touching','jump-verdict','foul-verdict','review','review-result']);
  const style=`
.veil{position:fixed;inset:0;z-index:5;display:grid;place-items:center;overscroll-behavior:contain;pointer-events:auto;background:rgb(4 4 2 / 52%);padding:12px;padding:max(12px,env(safe-area-inset-top)) max(12px,env(safe-area-inset-right)) max(12px,env(safe-area-inset-bottom)) max(12px,env(safe-area-inset-left))}
.veil[data-place="side"]{place-items:center start;padding-left:max(var(--pc-edge-x),env(safe-area-inset-left));background:linear-gradient(90deg,rgb(6 5 3 / 58%),rgb(6 5 3 / 18%) 44%,transparent 68%)}
.panel{--dialog-pad:24px;position:relative;box-sizing:border-box;width:min(100%,28.75rem);max-height:100%;max-block-size:calc(100dvh - max(12px,env(safe-area-inset-top)) - max(12px,env(safe-area-inset-bottom)));overflow:auto;overscroll-behavior:contain;padding:0;color:var(--pc-soft);background:var(--pc-slab-solid);border:0;border-radius:4px;box-shadow:0 24px 60px rgb(0 0 0 / 56%),inset 0 0 0 1px var(--pc-line-soft);text-align:start;font:500 16px/1.5 var(--pc-font);letter-spacing:.02em;scrollbar-width:thin;scrollbar-color:var(--pc-line) transparent;animation:panel-in .2s cubic-bezier(.18,.72,.24,1) both}
.veil[data-place="center"] .panel{border-radius:2px}
.veil[data-place="side"] .panel{width:min(100%,26.5rem)}
.panel[data-kind="difficulty"]{width:min(100%,31rem)}
.panel[data-kind="practice"]{width:min(100%,28.75rem)}
.panel[data-tone="warning"]{box-shadow:inset 0 2px var(--pc-warn),0 24px 60px rgb(0 0 0 / 56%),inset 0 0 0 1px var(--pc-line-soft)}
.panel[data-kind="foul-verdict"]{box-shadow:inset 0 2px var(--pc-foul),0 24px 60px rgb(0 0 0 / 56%),inset 0 0 0 1px var(--pc-line-soft)}
@keyframes panel-in{from{opacity:0;transform:translateY(5px)}}

.dialog-head{display:grid;justify-items:center;text-align:center;gap:4px;padding:20px var(--dialog-pad) 15px;border-bottom:1px solid var(--pc-line)}
.panel[data-dismissible] .dialog-head{padding-inline:52px}
.dialog-kicker{margin:0;color:var(--pc-muted);font:700 13px/1.15 var(--pc-display);letter-spacing:.14em;text-transform:uppercase}
.panel[data-tone="warning"] .dialog-kicker{color:var(--pc-warn)}
.panel[data-kind="foul-verdict"] .dialog-kicker{color:var(--pc-foul-text)}
.panel:is([data-kind="free-ball"],[data-kind="touching"],[data-kind="free-verdict"],[data-kind="nomination"]) .dialog-kicker{color:var(--pc-info)}
.panel h2{margin:0;max-width:100%;color:var(--pc-text-strong);font:700 28px/1.1 var(--pc-display);letter-spacing:.04em;text-transform:uppercase;text-wrap:balance;overflow-wrap:anywhere}
.panel h2:focus{outline:none}
.panel[data-kind="practice"] h2{font:700 clamp(34px,4.8vw,44px)/1.02 var(--pc-display);letter-spacing:.04em;text-transform:uppercase}
.panel:is([data-kind="free-ball"],[data-kind="touching"],[data-kind="free-verdict"]) h2{color:var(--pc-info);font:700 clamp(32px,4.8vw,40px)/1 var(--pc-display);letter-spacing:.04em;text-transform:uppercase}
.panel .dialog-lead{margin:0;padding:14px var(--dialog-pad) 0;color:var(--pc-soft);line-height:1.45;letter-spacing:.02em;overflow-wrap:anywhere;text-align:center;text-wrap:balance}
.panel .dialog-body{padding:0 var(--dialog-pad)}
.panel .dialog-body:empty,.panel .choices:empty,.panel [hidden]{display:none!important}

.panel .choices{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;align-items:stretch;margin:18px 0 0;padding:0 var(--dialog-pad) 22px}
.panel .choices:is([data-layout="pair"],[data-layout="single"]){padding-top:16px;border-top:1px solid var(--pc-line-soft)}
.panel .choices[data-layout="single"]{display:flex;justify-content:center}
.panel .choices[data-layout="practice-actions"]{grid-template-columns:none;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);padding-top:16px;border-top:1px solid var(--pc-line-soft)}
.panel .choices[data-layout="practice-actions"] button{padding-inline:8px}
.panel button,.panel summary{font:inherit;touch-action:manipulation}
.panel .choices button,.panel .difficulty-option{display:flex;align-items:center;justify-content:center;gap:10px;min-width:0;min-height:44px;padding:8px 16px;border:0;border-radius:var(--pc-r);color:var(--pc-text);background:var(--pc-velvet);font:700 17px/1.2 var(--pc-display);letter-spacing:.06em;text-transform:uppercase;text-align:center;cursor:pointer;text-wrap:balance;overflow-wrap:anywhere;transition:background-color .14s ease,color .14s ease,box-shadow .14s ease}
.panel .choices[data-layout="single"] button{min-width:min(100%,11rem)}
.veil[data-place="center"] .panel .choices[data-layout="single"] .primary{min-width:10rem;padding:8px 28px;border-radius:var(--pc-r);background:var(--pc-amber-soft);color:var(--pc-amber);box-shadow:inset 0 0 0 1px var(--pc-amber-rim);font:700 18px/1.1 var(--pc-display);letter-spacing:.08em}
.panel button:disabled{opacity:.45;cursor:wait}
.panel :is(button,a,summary):focus-visible{outline:2px solid var(--pc-amber);outline-offset:2px}
@media(hover:hover){
  .panel .choices button:enabled:hover,.panel .difficulty-option:enabled:hover{background:var(--pc-velvet-hover);color:var(--pc-text-strong)}
  .veil[data-place="center"] .panel .choices[data-layout="single"] .primary:enabled:hover{background:rgb(240 168 48 / 24%);color:var(--pc-text-strong);box-shadow:inset 0 0 0 1px var(--pc-amber)}
  .panel .choices [data-role="alternative"]:enabled:hover{background:transparent;color:var(--pc-text-strong);text-decoration:underline;text-underline-offset:.25em}
  .panel .dismiss-dialog:hover{background:var(--pc-velvet-hover);color:var(--pc-text-strong)}
}
.panel .dismiss-dialog{position:absolute;right:8px;top:8px;display:grid;place-items:center;width:40px;height:40px;padding:0;border:0;border-radius:var(--pc-r);background:transparent;color:var(--pc-muted);font:300 28px/1 var(--pc-font);cursor:pointer}

.panel .dialog-facts{display:grid;grid-template-columns:repeat(var(--fact-cols,3),minmax(0,1fr));margin:16px 0 0;padding:2px 0;border-radius:var(--pc-r);background:var(--pc-velvet)}
.dialog-facts>div{display:grid;align-content:center;justify-items:center;text-align:center;gap:4px;min-width:0;padding:10px 14px 11px}
.dialog-facts>div+div{border-inline-start:1px solid var(--pc-line-soft)}
.dialog-facts dt{margin:0;color:var(--pc-muted);font:700 12.5px/1.15 var(--pc-display);letter-spacing:.1em;text-transform:uppercase}
.dialog-facts dd{margin:0;color:var(--pc-text-strong);font:700 21px/1.15 var(--pc-display);font-variant-numeric:tabular-nums;overflow-wrap:anywhere}

.panel .choices[data-layout="balls"]{display:flex;flex-wrap:wrap;justify-content:center;align-items:center;gap:8px}
.panel .choices[data-layout="balls"] [data-ball]{display:grid;place-items:center;flex:none;width:var(--pc-row);height:var(--pc-row);padding:0;border-radius:50%;background:var(--pc-raise-hover)}
.panel [data-ball]::before{content:"";flex:none;width:24px;height:24px;border-radius:50%;background:var(--pc-orb),var(--ball);box-shadow:0 2px 6px rgb(0 0 0 / 45%),inset 0 0 0 1px rgb(255 255 255 / 22%)}
.panel [data-ball="1"]{--ball:var(--pc-ball-1)}.panel [data-ball="2"]{--ball:var(--pc-ball-2)}.panel [data-ball="3"]{--ball:var(--pc-ball-3)}.panel [data-ball="4"]{--ball:var(--pc-ball-4)}.panel [data-ball="5"]{--ball:var(--pc-ball-5)}.panel [data-ball="6"]{--ball:var(--pc-ball-6)}.panel [data-ball="7"]{--ball:var(--pc-ball-7)}
@media(hover:hover){.panel .choices[data-layout="balls"] [data-ball]:enabled:hover{background:color-mix(in srgb,var(--ball) 18%,rgb(255 248 232 / 6%));box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ball) 48%,transparent);color:#fff}}
.panel .choices[data-layout="balls"] [data-ball][aria-pressed="true"]{background:color-mix(in srgb,var(--ball) 22%,rgb(240 168 48 / 10%));box-shadow:inset 0 0 0 1.5px var(--pc-amber);color:var(--pc-amber)}
.panel .choices[data-layout="balls"] [data-role="alternative"]{flex:1 0 100%;justify-content:center;background:transparent;color:var(--pc-soft);font:600 15px/1.2 var(--pc-font);letter-spacing:.03em;text-transform:none}
.panel .choices[data-layout="tiles"]{gap:8px}
.panel .choices[data-layout="tiles"] button{display:grid;align-content:center;justify-items:center;gap:5px;min-height:94px;padding:15px 18px;text-align:center;background:var(--pc-velvet)}
.panel .choices[data-layout="tiles"] strong{color:var(--pc-text-strong);font:700 22px/1.15 var(--pc-display);letter-spacing:.04em;text-transform:uppercase}
.panel .choices[data-layout="rows"]{grid-template-columns:1fr;gap:0;margin:0;padding:0}
.panel .choices[data-layout="rows"] button{display:flex;justify-content:space-between;align-items:center;gap:16px;min-height:84px;padding:16px 28px;border-radius:0;background:transparent;text-align:start;text-transform:none}
.panel .choices[data-layout="rows"] button:nth-child(odd){background:rgb(255 248 232 / 3%)}
.panel .choices[data-layout="rows"] button+button{border-top:1px solid var(--pc-line-soft)}
.panel .choices[data-layout="rows"] strong{color:var(--pc-text-strong);font:700 26px/1.1 var(--pc-display);letter-spacing:.04em;text-transform:uppercase}
@media(hover:hover){.panel .choices[data-layout="rows"] button:enabled:hover{background:rgb(255 244 218 / 9%);box-shadow:inset 3px 0 var(--pc-amber)}}
.panel button small{display:block;color:var(--pc-soft);font:500 14.5px/1.35 var(--pc-font);letter-spacing:.02em;text-transform:none;text-wrap:balance}
.panel .difficulty-options{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin:18px 0 0}
.panel .difficulty-option{flex-direction:column;align-items:center;gap:4px;min-height:82px;padding:13px 10px;text-align:center;background:var(--pc-velvet);box-shadow:inset 0 2.5px var(--level)}
.panel .difficulty-option:nth-child(1){--level:var(--pc-level-1)}.panel .difficulty-option:nth-child(2){--level:var(--pc-level-2)}.panel .difficulty-option:nth-child(3){--level:var(--pc-level-3)}
.panel .difficulty-option strong{color:var(--pc-text-strong);font:700 21px/1.1 var(--pc-display);letter-spacing:.05em;text-transform:uppercase}
.panel .difficulty-option[aria-pressed="true"]{background:var(--pc-amber-soft);box-shadow:inset 0 2.5px var(--pc-amber),inset 0 0 0 1px var(--pc-amber-rim);color:var(--pc-amber)}
.panel .difficulty-option[aria-pressed="true"] strong{color:var(--pc-amber)}
.panel .dialog-foot{display:flex;justify-content:center;padding:15px var(--dialog-pad) 16px;border-top:1px solid var(--pc-line)}
.panel .dialog-cancel{min-width:6.8rem;min-height:38px;padding:6px 26px;border:0;border-radius:2px;background:var(--pc-key);color:var(--pc-on-key);font:700 22px/1 var(--pc-display);letter-spacing:.04em;text-transform:uppercase;cursor:pointer}
@media(hover:hover){.panel .dialog-cancel:hover{background:#0b0a05;color:var(--pc-key);box-shadow:inset 0 0 0 1px var(--pc-line)}}

.panel .dialog-fold{margin:16px 0 0;border-top:1px solid var(--pc-line-soft)}
.panel .dialog-fold+.dialog-fold{margin-top:0}
.panel .dialog-fold summary{padding:10px 0;color:var(--pc-muted);font:700 14px/1.4 var(--pc-display);letter-spacing:.08em;text-transform:uppercase;cursor:pointer}
.panel .dialog-fold summary:focus-visible{outline-offset:-2px}
.panel .dialog-fold p{margin:0 0 10px;color:var(--pc-soft);font:400 14px/1.45 var(--pc-font);overflow-wrap:anywhere}
.panel[data-busy]::after{content:"";display:block;height:3px;margin:22px var(--dialog-pad) 24px;background:linear-gradient(90deg,transparent,var(--pc-info),transparent) 0 0/40% 100% no-repeat var(--pc-line-soft);animation:busy 1.2s linear infinite}
@keyframes busy{from{background-position:-67% 0}to{background-position:167% 0}}

@media(max-height:440px){.veil{padding-block:6px}.panel{--dialog-pad:20px;max-block-size:calc(100dvh - 12px)}.dialog-head{padding-block:14px 12px}.panel .dialog-lead{padding-top:10px}.panel .choices{margin-top:14px;padding-bottom:14px}.panel .choices:is([data-layout="pair"],[data-layout="single"]){padding-top:12px}.panel .dialog-facts,.panel .difficulty-options{margin-top:12px}.panel .choices[data-layout="tiles"] button{min-height:72px}}
@media(max-width:520px){.veil[data-place="side"]{place-items:end center;padding-left:max(12px,env(safe-area-inset-left));background:linear-gradient(0deg,rgb(0 0 0 / 50%),transparent 70%)}.veil[data-place="side"] .panel{width:100%}}
@media(max-width:400px){.panel .choices[data-layout="rows"] button{padding:14px 18px;gap:12px}.panel .choices[data-layout="rows"] strong{font-size:22px}}
@media(max-width:360px){.panel{--dialog-pad:16px}.panel .choices[data-layout="tiles"]{grid-template-columns:1fr}.panel .choices[data-layout="tiles"] button{min-height:64px}.panel .difficulty-option{padding-inline:8px}}
@media(pointer:coarse){.panel button,.panel summary,.panel .dialog-cancel,.panel .dismiss-dialog{min-height:44px}.panel .dismiss-dialog{width:44px;height:44px}}
@media(prefers-reduced-motion:reduce){.panel{animation:none}.panel[data-busy]::after{animation:none;background-position:50% 0}}
`;
  function make(doc,tag,cls,text){const node=doc.createElement(tag);if(cls)node.className=cls;if(text!=null)node.textContent=String(text);return node;}
  function facts(doc,items){
    const dl=make(doc,'dl','dialog-facts');dl.style.cssText='--fact-cols:'+items.length;
    for(const [label,value] of items){const cell=make(doc,'div');cell.append(make(doc,'dt',null,label),make(doc,'dd',null,value));dl.append(cell);}
    return dl;
  }
  function details(doc,label){
    const el=make(doc,'details','dialog-fold');el.append(make(doc,'summary',null,label));return el;
  }
  function open(doc,{kind='ruling',kicker,title,message='',choices=[],layout,tone,stats,close,cancelLabel,busy=false}){
    const veil=make(doc,'div','veil'),panel=make(doc,'section','panel'),head=make(doc,'header','dialog-head');
    veil.setAttribute('data-place',TABLE_KINDS.has(kind)?'side':'center');
    panel.setAttribute('role',kind==='miss-warning'?'alertdialog':'dialog');panel.setAttribute('aria-modal','true');panel.setAttribute('aria-label',title);
    panel.setAttribute('data-kind',kind);if(tone)panel.setAttribute('data-tone',tone);if(busy)panel.setAttribute('data-busy','true');
    if(kicker)head.append(make(doc,'div','dialog-kicker',kicker));
    const heading=make(doc,'h2',null,title);heading.tabIndex=-1;head.append(heading);panel.append(head);
    if(message)panel.append(make(doc,'p','dialog-lead',message));
    const body=make(doc,'div','dialog-body');if(stats?.length)body.append(facts(doc,stats));panel.append(body);
    const actions=make(doc,'div','choices');actions.setAttribute('data-layout',layout||(choices.length>1?'pair':'single'));
    for(const [label,action,primary,config={}] of choices){
      const b=make(doc,'button',primary&&choices.length===1?'primary':null,config.detail||config.ball!=null?null:label);b.type='button';
      if(config.detail)b.append(make(doc,'strong',null,label),make(doc,'small',null,config.detail));
      if(config.ball!=null){b.setAttribute('data-ball',String(config.ball));b.setAttribute('aria-label',label);b.title=label;}
      if(config.selected!=null)b.setAttribute('aria-pressed',String(config.selected));
      if(config.role)b.setAttribute('data-role',config.role);
      b.onclick=action;actions.append(b);
    }
    panel.append(actions);
    if(close&&cancelLabel){
      const foot=make(doc,'footer','dialog-foot'),c=make(doc,'button','dialog-cancel',cancelLabel);
      c.type='button';c.onclick=close;foot.append(c);panel.append(foot);
    }else if(close){
      panel.setAttribute('data-dismissible','');const x=make(doc,'button','dismiss-dialog','×');x.type='button';x.setAttribute('aria-label','Close');x.onclick=close;panel.append(x);
    }
    // Prevent game shortcuts from firing while a formal decision owns keyboard focus.
    panel.addEventListener('keydown',e=>{
      e.stopPropagation();
      if(e.key==='Escape'&&close){e.preventDefault();close();return;}
      if(e.key!=='Tab')return;
      const items=[...panel.querySelectorAll('button:not(:disabled),a[href],summary')].filter(el=>el.getClientRects().length);
      const active=panel.getRootNode().activeElement,first=items[0],last=items.at(-1);
      if(!first){e.preventDefault();heading.focus();return;}
      if((e.shiftKey&&(active===first||!items.includes(active)))||(!e.shiftKey&&(active===last||!items.includes(active)))){
        e.preventDefault();(e.shiftKey?last:first).focus();
      }
    });
    panel.addEventListener('keyup',e=>e.stopPropagation());
    veil.append(panel);return {veil,panel,heading,body,actions};
  }
  return {style,open,make,facts,details};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=PCOLDialogUI;
