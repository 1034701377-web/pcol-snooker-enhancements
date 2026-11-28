/* Design tokens and base controls for every surface the script draws.
 * Aesthetic: Crucible TV broadcast discipline x late-night snooker room velvet light. */
const PCOLUITokens = `
  --pc-slab:rgb(14 12 7 / 88%); --pc-slab-solid:rgb(16 14 9 / 94%);
  --pc-raise:rgb(255 248 232 / 5%); --pc-raise-hover:rgb(255 248 232 / 10%);
  --pc-velvet:rgb(255 248 232 / 4.5%); --pc-velvet-hover:rgb(255 248 232 / 9.5%);
  --pc-line:rgb(255 242 214 / 13%); --pc-line-soft:rgb(255 242 214 / 6.5%);
  --pc-hairline:linear-gradient(90deg,transparent,rgb(255 236 198 / 18%) 18%,rgb(255 236 198 / 18%) 82%,transparent);
  --pc-text-strong:#f3f0e6; --pc-text:#dcd9cf; --pc-soft:#b5b0a4; --pc-muted:#868176;
  --pc-key:#dcd8ce; --pc-on-key:#0f0d06;
  --pc-amber:#f0a830; --pc-amber-soft:rgb(240 168 48 / 15%); --pc-amber-rim:rgb(240 168 48 / 48%);
  --pc-foul:#b81d18; --pc-foul-text:#ff6f59; --pc-warn:#f59b38;
  --pc-info:#4ec0ff; --pc-ok:#2bb663;
  --pc-level-1:#96b02a; --pc-level-2:#d1a338; --pc-level-3:#bf4a36;
  --pc-ball-0:#f3f0e2; --pc-ball-1:#c92434; --pc-ball-2:#f0c23c; --pc-ball-3:#1c9460;
  --pc-ball-4:#915a36; --pc-ball-5:#327fd4; --pc-ball-6:#f092ae; --pc-ball-7:#1c2024;
  --pc-orb:radial-gradient(circle at 31% 25%,rgb(255 255 255 / 78%),rgb(255 255 255 / 16%) 24%,transparent 44%),
    radial-gradient(circle at 42% 38%,transparent 50%,rgb(0 0 0 / 46%));
  --pc-font:"Saira ExtraCondensed","Arial Narrow","Microsoft YaHei UI","PingFang SC",sans-serif;
  --pc-display:"Saira ExtraCondensed ExCond","Saira ExtraCondensed","Arial Narrow",var(--pc-font);
  --pc-edge-x:20px; --pc-edge-y:10px; --pc-row:44px; --ui-hit:40px; --pc-r:3px;
`;
const PCOLUIStyle = `
  :host {${PCOLUITokens}
    font:500 16px/1.45 var(--pc-font); color:var(--pc-text); color-scheme:dark;
    font-variant-numeric:tabular-nums; text-align:start; letter-spacing:.02em;
  }
  *,*::before,*::after{box-sizing:border-box}
  [hidden]{display:none!important}
  button,a{touch-action:manipulation}
  button{appearance:none;font:700 16px/1.2 var(--pc-display);letter-spacing:.05em;color:var(--pc-text);cursor:pointer;
    min-block-size:var(--ui-hit);padding:6px 16px;border:0;border-radius:var(--pc-r);
    background:var(--pc-velvet);text-align:center;text-wrap:balance;
    transition:background-color .14s ease,color .14s ease,box-shadow .14s ease,opacity .14s ease}
  @media(hover:hover){button:enabled:hover{background:var(--pc-velvet-hover);color:var(--pc-text-strong)}}
  button:focus-visible,a:focus-visible,summary:focus-visible{outline:2px solid var(--pc-amber);outline-offset:2px}
  button:disabled{opacity:.38;cursor:default}
  h2,h3,p,dl,dd{margin:0}
  h2,h3,dt,dd{line-break:strict;text-wrap:balance}
  p{line-break:strict;text-wrap:pretty}
  a{color:var(--pc-text);text-underline-offset:.2em}
  @media(pointer:coarse){:host{--ui-hit:44px}}
`;
if(typeof module!=='undefined'&&module.exports)module.exports=PCOLUIStyle;
