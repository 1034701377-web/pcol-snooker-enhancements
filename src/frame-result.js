/* Constant-size frame counters, active turn timing and native result rows. */
const PCOLFrameResult=(()=>{
  function create(){
    let breaks,clock;
    const reset=()=>{breaks=[0,1].map(()=>({fifties:0,centuries:0,shots:0,thinkMs:0,timedShots:0,
      attacks:0,pots:0,longAttacks:0,longPots:0}));clock=null;};
    reset();
    function analyzeStroke(actor,{intent,potted,foulCode}){
      if(!intent?.route)return null;
      const stats=breaks[actor],success=!foulCode&&potted.includes(intent.route.targetIndex);
      stats.attacks++;stats.pots+=Number(success);
      if(intent.range==='long'){stats.longAttacks++;stats.longPots+=Number(success);}
      return success;
    }
    return {reset,
      time(now,round,actor,running){
        if(!clock||clock.round!==round||clock.actor!==actor)clock={round,actor,elapsed:0,since:null};
        if(clock.since!==null&&now-clock.since<250)clock.elapsed+=now-clock.since;
        clock.since=running?now:null;
        return clock.elapsed;
      },
      score(actor,before,after){
        if(before<50&&after>=50)breaks[actor].fifties++;
        if(before<100&&after>=100){breaks[actor].fifties--;breaks[actor].centuries++;}
      },
      stroke(actor,{thinkMs,intent,potted,foulCode}){
        const stats=breaks[actor];stats.shots++;
        if(Number.isFinite(thinkMs)&&thinkMs>0){stats.thinkMs+=thinkMs;stats.timedShots++;}
        return analyzeStroke(actor,{intent,potted,foulCode});
      },
      analyzeStroke,
      snapshot:()=>breaks.map(b=>({...b}))};
  }
  // The original result box owns focus, retry/back and the responsive game UI layer.
  // Only the score sheet and its award caption are styled here.
  const sheetStyle=tokens=>`
    .pcol-scorecard{${tokens}}
    .game-box.pcol-scorecard{width:min(38rem,calc(100% - 24px));min-width:0;max-height:calc(100% - 16px);background:var(--pc-slab-solid);color:var(--pc-text);box-shadow:0 24px 64px rgb(0 0 0 / 58%),inset 0 0 0 1px var(--pc-line-soft)}
    .pcol-scorecard>.box-head{padding:.75rem 1rem .6rem;text-align:center;font-size:clamp(28px,5.2vw,44px);line-height:1.05;letter-spacing:.03em;white-space:nowrap;border-bottom:1px solid var(--pc-line)}
    .pcol-scorecard>.box-head.success-copy{color:var(--pc-amber)}
    .pcol-scorecard>.box-head.error-copy{color:var(--pc-soft)}
    .pcol-scorecard>.box-body{max-height:min(63dvh,32rem);min-height:0;overflow-y:auto;overscroll-behavior:contain;scrollbar-width:thin;scrollbar-color:var(--pc-line) transparent}
    .pcol-scorecard .duo-result-box{width:100%;box-sizing:border-box}
    .pcol-scorecard .duo-result-box>.flex-section{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.28fr) minmax(0,1fr);align-items:center;padding:0 1.25rem;gap:.25rem;text-align:center;font-variant-numeric:tabular-nums;border:0;background:transparent}
    .pcol-scorecard .duo-result-box>.flex-section>*{width:auto;min-width:0;line-height:1.12}
    .pcol-scorecard .duo-result-box>.flex-section>label{color:var(--pc-muted);font-size:.92rem;letter-spacing:.08em;text-transform:uppercase}
    .pcol-scorecard .duo-result-box>.flex-section>div{font-size:1.28rem;color:var(--pc-text)}
    .pcol-scorecard .duo-result-box>.pcol-names{height:2.55rem;background:rgb(255 248 232 / 3.5%)}
    .pcol-scorecard .duo-result-box>.pcol-names>div{font-size:1.38rem;color:var(--pc-soft);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .pcol-scorecard .duo-result-box>.pcol-names>.pcol-winner{color:var(--pc-amber)}
    .pcol-scorecard .pcol-names>:last-child{grid-column:3}
    .pcol-scorecard .duo-result-box>.pcol-points{height:3.5rem;background:rgb(255 248 232 / 2%);border-bottom:1px solid var(--pc-line)}
    .pcol-scorecard .duo-result-box>.pcol-points>div{justify-self:center;min-width:4rem;padding:0 .35rem;font-size:2.45rem;line-height:1;color:var(--pc-text-strong)}
    .pcol-scorecard .duo-result-box>.pcol-points>.pcol-winner{color:var(--pc-amber);text-shadow:0 2px 16px rgb(240 168 48 / 28%)}
    .pcol-scorecard .duo-result-box>.pcol-metric{height:2rem}
    .pcol-scorecard .duo-result-box>.pcol-metric:nth-child(odd){background:rgb(255 248 232 / 3.2%)}
    .pcol-scorecard .duo-result-box>.pcol-frame-time{display:flex;justify-content:center;align-items:baseline;gap:.75rem;height:auto;padding:.55rem .8rem;border-top:1px solid var(--pc-line-soft)}
    .pcol-scorecard .duo-result-box>.pcol-frame-time>div{font-size:1.15rem;color:var(--pc-soft)}
    .pcol-scorecard .pcol-award{margin:0;padding:.5rem 1rem;color:var(--pc-soft);background:rgb(240 168 48 / 7%);border:0;border-bottom:1px solid var(--pc-line-soft);text-align:center;font:600 clamp(13.5px,1.6vw,15px)/1.35 var(--pc-display);letter-spacing:.08em;text-transform:uppercase;text-wrap:balance}
    .pcol-scorecard .pcol-award[hidden]{display:none}
    .pcol-scorecard>.box-foot{display:flex;justify-content:center;gap:1.1rem;padding:.85rem 1.2rem;border-top:1px solid var(--pc-line)}
    .pcol-scorecard>.box-foot>button{min-width:6.8rem;min-height:2.25rem;white-space:nowrap;font-size:1.25rem;padding:.3rem 1.4rem;border-radius:2px;transition:background-color .14s ease,color .14s ease}
    .pcol-scorecard>.box-foot>button:focus-visible{outline:2px solid var(--pc-amber);outline-offset:2px}
    @media(max-width:500px){.pcol-scorecard .duo-result-box>.flex-section{padding-inline:.5rem}.pcol-scorecard .duo-result-box>.flex-section>label{font-size:.88rem}}
    @media(pointer:coarse){.pcol-scorecard>.box-foot>button{min-height:44px}}
    @media(max-height:440px){.game-box.pcol-scorecard{top:min(50%,50dvh)}.pcol-scorecard>.box-body{max-height:calc(100dvh - 150px)}.pcol-scorecard>.box-head{padding-block:.35rem}}
  `;
  function render(box,players,breaks,outcome){
    const container=box._pts[0].closest('.duo-result-box'),sheet=box._head.parentElement,doc=sheet.ownerDocument;
    if(!sheet.classList.contains('pcol-scorecard')){
      sheet.classList.add('pcol-scorecard');
      const style=doc.createElement('style');style.textContent=sheetStyle(typeof PCOLUITokens==='string'?PCOLUITokens:'');sheet.append(style);
      const note=doc.createElement('p');note.className='pcol-award';note.hidden=true;container.before(note);
    }
    if(outcome){
      const {winner,reason,hotseat,human}=outcome;
      const title=winner==null?'DRAW':hotseat?`PLAYER ${winner+1} WINS`:winner===human?'YOU WIN!':'YOU LOSE';
      box.head(title);
      box._head.className='box-head '+(winner==null?'bright-copy':hotseat||winner===human?'success-copy':'error-copy');
      [...box._pts,...box._names].forEach((cell,index)=>{
        cell.classList.remove('success-copy');cell.classList.toggle('pcol-winner',index%2===winner);
      });
      const note=sheet.querySelector('.pcol-award');
      const caption={'three-miss':'Frame awarded · three consecutive misses','black-lead':'Frame awarded · 8+ points ahead on final Black','excess-threshold':'Frame awarded · snookers beyond reach','concession':'Opponent conceded'}[reason];
      note.textContent=reason==='concession'?(hotseat?`Player ${2-winner} conceded`:winner===human?'Opponent conceded':'Frame conceded'):caption||'';
      note.hidden=!note.textContent;
    }
    const row=(cells,label,values,title,kind='pcol-metric')=>{
      const section=cells[0].parentElement;
      section.classList.add(kind);section.querySelector('label').textContent=label;section.title=title;
      cells.forEach((cell,i)=>{cell.textContent=String(values[i]);});
    };
    box._names[0].parentElement.classList.add('pcol-names');
    row(box._pts,'FRAME SCORE',players.map((p,i)=>p.pts-players[1-i].penalty),'Frame Score','pcol-points');
    row(box._brks,'HIGHEST BREAK',players.map(p=>p.maxbrk),'Highest Break');
    row(box._fouls,'50s / 100s',breaks.map(b=>`${b.fifties} / ${b.centuries}`),'50+ / 100+ Breaks');
    row(box._accuracies,'FOUL POINTS',players.map(p=>-p.penalty),'Foul Points Conceded');
    const extra=(key,label,values,title)=>{
      let section=container.querySelector('.'+key);
      if(!section){
        section=box._brks[0].parentElement.cloneNode(true);section.classList.add(key);
        for(const cell of section.querySelectorAll('div'))cell.className='label-div-150 bright-copy';
        container.insertBefore(section,box._timeValue.parentElement);
      }
      row([...section.querySelectorAll('div')],label,values,title);return [...section.querySelectorAll('div')];
    };
    extra('pcol-shot-time','AVG SHOT TIME',breaks.map(b=>b.timedShots?(b.thinkMs/b.timedShots/1000).toFixed(1)+'s':'—'),'Average Shot Time');
    const rate=(pots,attempts)=>attempts?(100*pots/attempts).toFixed(0)+'%':'—';
    for(const [key,label,attempts,pots,title] of [
      ['pcol-pot-rate','POT SUCCESS','attacks','pots','Pot Success'],['pcol-long-pot','LONG POTS','longAttacks','longPots','Long Pot Success']
    ]){
      extra(key,label,breaks.map(b=>rate(b[pots],b[attempts])),title)
        .forEach((cell,i)=>{cell.title=`${title} · ${breaks[i][pots]} / ${breaks[i][attempts]}`;});
    }
    const timeRow=box._timeValue.parentElement;timeRow.classList.add('pcol-frame-time');timeRow.querySelector('label').textContent='FRAME TIME';timeRow.title='Frame Time';
  }
  return {create,render};
})();
module.exports=PCOLFrameResult;
