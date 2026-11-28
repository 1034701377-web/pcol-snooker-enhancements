/* Non-interactive Crucible ceremonial ribbon. Escalates across 100 / 147 / 155. */
const PCOLCelebration = (() => {
  'use strict';
  const tiers={
    century:{duration:3200,label:'CENTURY BREAK'},
    maximum:{duration:4600,label:'MAXIMUM BREAK'},
    ultimate:{duration:6000,label:'ULTIMATE BREAK'}
  };
  const style=tokens=>`
    :host{all:initial;${tokens}position:fixed;z-index:2147482990;top:calc(var(--pc-edge-y,10px) + var(--pc-row,44px) + clamp(14px,4.5vh,42px));left:50%;transform:translateX(-50%);width:max-content;max-width:calc(100vw - 20px);pointer-events:none;color-scheme:dark}
    *,*:before,*:after{box-sizing:border-box}
    .stage{--accent:#e5b24c;--glow:rgb(229 178 76 / 26%);position:relative;display:block;width:max-content;max-width:100%;overflow:hidden;
      background:linear-gradient(90deg,transparent,rgb(14 16 12 / 88%) 12%,rgb(16 15 10 / 94%) 50%,rgb(14 16 12 / 88%) 88%,transparent);
      color:var(--pc-text,#dcd9cf);animation:ribbon var(--duration) cubic-bezier(.2,.78,.26,1) both}
    .stage:before,.stage:after{content:'';position:absolute;left:8%;right:8%;height:1px;
      background:linear-gradient(90deg,transparent,color-mix(in srgb,var(--accent) 62%,transparent) 50%,transparent)}
    .stage:before{top:0}.stage:after{bottom:0}
    .card{position:relative;display:grid;grid-template-columns:auto minmax(0,1fr);align-items:center;gap:20px;padding:12px 44px 13px 40px;line-height:1.1}
    .card:before{content:'';position:absolute;inset:-60% -40%;pointer-events:none;opacity:0;
      background:linear-gradient(112deg,transparent 43%,rgb(255 245 210 / 16%) 50%,transparent 57%)}
    .number{display:block;font:700 54px/.96 var(--pc-display,"Saira ExtraCondensed ExCond",sans-serif);font-variant-numeric:tabular-nums;letter-spacing:.01em;color:var(--accent);text-shadow:0 2px 18px var(--glow)}
    .words{min-width:0;position:relative;padding-inline-start:18px;border-inline-start:1px solid color-mix(in srgb,var(--accent) 28%,transparent)}
    .eyebrow{display:block;font:700 22px/1.05 var(--pc-display,"Saira ExtraCondensed ExCond",sans-serif);letter-spacing:.12em;text-transform:uppercase;color:var(--pc-text-strong,#f3f0e6);white-space:nowrap}
    .player{display:block;overflow:hidden;max-width:14em;margin-top:4px;color:var(--accent);font:700 14px/1.15 var(--pc-display,"Saira ExtraCondensed ExCond",sans-serif);letter-spacing:.12em;text-transform:uppercase;text-overflow:ellipsis;white-space:nowrap}
    .maximum{--accent:#f4dc9c;--glow:rgb(244 220 156 / 34%)}
    .ultimate{--accent:#ffe596;--glow:rgb(255 224 130 / 45%);
      background:radial-gradient(ellipse at 50% 50%,rgb(62 48 18 / 38%),transparent 68%),linear-gradient(90deg,transparent,rgb(16 14 9 / 92%) 10%,rgb(22 18 10 / 96%) 50%,rgb(16 14 9 / 92%) 90%,transparent)}
    .maximum .number,.ultimate .number{font-size:66px;background:linear-gradient(170deg,#fffdf4 10%,var(--accent) 52%,#b88938 96%);-webkit-background-clip:text;background-clip:text;-webkit-text-fill-color:transparent;filter:drop-shadow(0 2px 14px var(--glow))}
    .ultimate .number{font-size:72px}
    .maximum .eyebrow,.ultimate .eyebrow{font-size:25px}
    .maximum .card:before,.ultimate .card:before{opacity:1;animation:glint 1600ms 220ms ease-out both}
    .ultimate:after{height:1.5px;background:linear-gradient(90deg,transparent,#c89b3c 22%,#fff2c6 50%,#c89b3c 78%,transparent)}
    @keyframes ribbon{0%{opacity:0;transform:translateY(-6px)}9%,86%{opacity:1;transform:none}100%{opacity:0;transform:translateY(-4px)}}
    @keyframes glint{from{transform:translateX(-46%)}to{transform:translateX(46%)}}
    @media(max-width:500px),(max-height:490px){.card{gap:12px;padding:8px 24px 9px}.words{padding-inline-start:12px}.number{font-size:41px}.maximum .number{font-size:50px}.ultimate .number{font-size:54px}.eyebrow{font-size:18px}.maximum .eyebrow,.ultimate .eyebrow{font-size:20px}}
    @media(prefers-reduced-motion:reduce){.stage,.card:before{animation:none}}
  `;
  function create({document,window,host=document.body}){
    let overlay=null,timer=null,destroyed=false;
    function clear(){
      if(timer!==null)window.clearTimeout(timer);
      timer=null;if(overlay)overlay.remove();overlay=null;
    }
    function show({playerLabel,breakScore}){
      if(destroyed)return;
      clear();
      const name=breakScore===155?'ultimate':breakScore===147?'maximum':'century',tier=tiers[name];
      overlay=document.createElement('div');overlay.dataset.pcolCelebration=name;
      const shadow=overlay.attachShadow({mode:'open'}),sheet=document.createElement('style');
      sheet.textContent=style(typeof PCOLUITokens==='string'?PCOLUITokens:'');
      const stage=document.createElement('div');stage.className='stage '+name;stage.style.cssText='--duration:'+tier.duration+'ms';
      const card=document.createElement('section');card.className='card';card.setAttribute('role','status');card.setAttribute('aria-live','polite');card.setAttribute('aria-atomic','true');
      card.innerHTML=`<strong class="number"></strong><div class="words"><span class="eyebrow">${tier.label}</span><span class="player"></span></div>`;
      card.querySelector('.number').textContent=String(breakScore);card.querySelector('.player').textContent=playerLabel;
      stage.append(card);shadow.append(sheet,stage);host.append(overlay);timer=window.setTimeout(clear,tier.duration);
    }
    return {show,clear,destroy(){clear();destroyed=true;}};
  }
  return {create};
})();
module.exports = PCOLCelebration;
