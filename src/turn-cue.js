/* Feather-edged lower-center broadcast whisper. Never intercepts table input. */
const PCOLTurnCue=(()=>{
  const style=`
    .turn-cue{position:fixed;left:50%;bottom:clamp(84px,16vh,156px);transform:translateX(-50%);
      width:max-content;max-width:calc(100vw - 28px);pointer-events:none;user-select:none;
      color:var(--pc-text);font-family:var(--pc-font);text-align:start}
    .cue-card{--cue-accent:var(--pc-amber);position:relative;display:flex;align-items:center;gap:15px;
      padding:11px 42px 12px 34px;
      background:linear-gradient(90deg,transparent,rgb(14 12 7 / 78%) 16%,rgb(14 12 7 / 90%) 50%,rgb(14 12 7 / 78%) 84%,transparent);
      opacity:0;visibility:hidden;transform:translateY(5px);
      transition:opacity .2s ease,transform .22s ease,visibility 0s .22s}
    .cue-card::before,.cue-card::after{content:'';position:absolute;left:10%;right:10%;height:1px;
      background:linear-gradient(90deg,transparent,color-mix(in srgb,var(--cue-accent) 42%,transparent) 50%,transparent)}
    .cue-card::before{top:0}.cue-card::after{bottom:0}
    .turn-cue[data-tone=warning] .cue-card{--cue-accent:var(--pc-warn)}
    .turn-cue[data-state=visible] .cue-card{opacity:1;visibility:visible;transform:none;
      transition:opacity .18s ease,transform .24s cubic-bezier(.18,.72,.24,1),visibility 0s}
    .turn-cue[data-state=quiet] .cue-card{transition:none}
    .cue-copy{min-width:0;display:grid;gap:2px}
    .cue-player{font:700 13px/1.15 var(--pc-display);letter-spacing:.14em;text-transform:uppercase;color:var(--cue-accent)}
    .cue-line{font:700 clamp(21px,2.4vw,26px)/1.12 var(--pc-display);letter-spacing:.04em;text-transform:uppercase;color:var(--pc-text-strong);
      text-shadow:0 1px 10px rgb(0 0 0 / 55%)}
    .cue-orb{--ball:var(--pc-ball-1);position:relative;flex:none;width:28px;height:28px;border-radius:50%;
      background:var(--pc-orb),var(--ball);
      box-shadow:0 2px 10px rgb(0 0 0 / 48%),inset 0 0 0 1px rgb(255 255 255 / 22%)}
    .cue-orb[data-ball="0"]{--ball:var(--pc-ball-0)}.cue-orb[data-ball="2"]{--ball:var(--pc-ball-2)}
    .cue-orb[data-ball="3"]{--ball:var(--pc-ball-3)}.cue-orb[data-ball="4"]{--ball:var(--pc-ball-4)}
    .cue-orb[data-ball="5"]{--ball:var(--pc-ball-5)}.cue-orb[data-ball="6"]{--ball:var(--pc-ball-6)}
    .cue-orb[data-ball="7"]{--ball:var(--pc-ball-7)}
    .cue-orb[data-ball="colours"]{background:none;box-shadow:none}
    .cue-orb[data-ball="colours"]::before{content:'';position:absolute;left:7px;top:1px;width:13px;height:13px;
      border-radius:50%;background:var(--pc-orb),var(--pc-ball-2);
      box-shadow:-7px 13px 0 var(--pc-ball-3),7px 13px 0 var(--pc-ball-5)}
    @media(max-width:520px){.cue-card{gap:11px;padding:9px 26px 10px 22px}.cue-orb{width:24px;height:24px}}
    @media(prefers-reduced-motion:reduce){.cue-card,.turn-cue[data-state=visible] .cue-card{transition:none;transform:none}}
  `;
  function create(document,window,shadow){
    function element(tag,cls,parent){
      const node=document.createElement(tag);node.className=cls;parent.append(node);return node;
    }
    const cue=element('div','turn-cue',shadow),card=element('div','cue-card',cue);
    cue.setAttribute('role','status');cue.setAttribute('aria-atomic','true');
    const orb=element('span','cue-orb',card);orb.setAttribute('aria-hidden','true');
    const copy=element('div','cue-copy',card),player=element('span','cue-player',copy),line=element('strong','cue-line',copy);
    const input=['pointerdown','pointermove','keydown','wheel'];
    let lastKey=null,timer=null;
    function dismiss(){
      if(timer===null)return;
      clearTimeout(timer);timer=null;
      for(const name of input)window.removeEventListener(name,dismiss,true);
      cue.setAttribute('data-state','leaving');cue.setAttribute('aria-hidden','true');
    }
    function quiet(){
      dismiss();
      if(cue.getAttribute('data-state')!=='quiet'){
        cue.setAttribute('data-state','quiet');cue.setAttribute('aria-hidden','true');
      }
    }
    quiet();
    function show(key,{label,title,ball,tone}){
      if(key===lastKey)return;
      dismiss();lastKey=key;
      player.textContent=label;line.textContent=title||'';line.hidden=!title;
      orb.setAttribute('data-ball',String(ball));
      cue.setAttribute('data-tone',tone||'none');
      cue.setAttribute('aria-hidden','false');cue.setAttribute('data-state','visible');
      timer=setTimeout(dismiss,tone==='warning'?2600:1800);
      for(const name of input)window.addEventListener(name,dismiss,{capture:true,passive:true});
    }
    return {show,quiet,reset(){quiet();lastKey=null;},destroy(){quiet();cue.remove();}};
  }
  return {style,create};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=PCOLTurnCue;
