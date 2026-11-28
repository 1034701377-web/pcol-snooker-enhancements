'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const Result=require('../src/frame-result');

test('a century is one visit, not also a fifty; later visits and a new frame count separately',()=>{
  const stats=Result.create();
  for(const [before,after] of [[43,50],[50,57],[99,106],[106,113]])stats.score(0,before,after);
  stats.score(0,113,0);stats.score(0,49,56);stats.score(1,46,53);
  const breaks=()=>stats.snapshot().map(({fifties,centuries})=>({fifties,centuries}));
  assert.deepEqual(breaks(),[{fifties:1,centuries:1},{fifties:1,centuries:0}]);
  stats.reset();assert.deepEqual(breaks(),[{fifties:0,centuries:0},{fifties:0,centuries:0}]);
});

test('defence and unknown intent are excluded; a potted attack with a foul is unsuccessful',()=>{
  const stats=Result.create(),attack={route:{targetIndex:3},range:'long'};
  stats.stroke(0,{thinkMs:12000,intent:attack,potted:[3],foulCode:0});
  stats.stroke(0,{thinkMs:18000,intent:attack,potted:[3,0],foulCode:8});
  stats.stroke(0,{thinkMs:6000,intent:{reason:'no-clear-direct-attack'},potted:[],foulCode:0});
  const a=stats.snapshot()[0];
  assert.equal(a.shots,3);assert.equal(a.thinkMs/a.timedShots,12000);
  assert.equal(a.attacks,2);assert.equal(a.pots,1);assert.equal(a.longAttacks,2);assert.equal(a.longPots,1);
  assert.equal(stats.snapshot()[1].timedShots,0);
});

test('both players share active-time accounting; pauses, stalls and new turns do not inflate time',()=>{
  const stats=Result.create();
  stats.time(0,1,0,true);stats.time(100,1,0,true);
  assert.equal(stats.time(200,1,0,false),200);
  assert.equal(stats.time(5000,1,0,false),200);
  stats.time(6000,1,0,true);assert.equal(stats.time(6100,1,0,false),300);
  stats.time(6200,2,1,true);assert.equal(stats.time(6300,2,1,true),100);
  assert.equal(stats.time(7300,2,1,false),100);
  stats.reset();assert.equal(stats.time(7400,2,1,false),0);
});

test('scorecard render outputs concise all-English award captions and labels',()=>{
  class El{
    constructor(tag='div'){this.tag=tag;this.children=[];this.classList={set:new Set(),add(c){this.set.add(c);},remove(c){this.set.delete(c);},toggle(c,v){v?this.set.add(c):this.set.delete(c);},contains(c){return this.set.has(c);}};this.textContent='';this.hidden=false;}
    append(...es){for(const e of es){e.parentElement=this;this.children.push(e);}}
    before(e){e.parentElement=this.parentElement;this.parentElement.children.unshift(e);}
    insertBefore(e,ref){e.parentElement=this;const i=this.children.indexOf(ref);this.children.splice(i<0?this.children.length:i,0,e);}
    closest(){return this.root||this.parentElement?.closest?.();}
    cloneNode(){const c=new El(this.tag);c.root=this.root;c.append(new El('div'),new El('label'),new El('div'));return c;}
    querySelector(s){return this.querySelectorAll(s)[0]||null;}
    querySelectorAll(s){const cls=s.startsWith('.')?s.slice(1):null;return this.children.flatMap(c=>[...(cls?c.classList.contains(cls)||c.className===cls:c.tag===s)?[c]:[],...c.querySelectorAll(s)]);}
  }
  const doc={createElement:tag=>new El(tag)},sheet=new El('div'),container=new El('section');sheet.ownerDocument=doc;container.root=container;
  const head=new El('h1');sheet.append(head,container);
  const row=()=>{const r=new El('section');r.root=container;const a=new El('div'),l=new El('label'),b=new El('div');r.append(a,l,b);container.append(r);return [a,b];};
  const names=row(),pts=row(),brks=row(),fouls=row(),acc=row(),timeRow=new El('section'),tv=new El('div');timeRow.root=container;timeRow.append(new El('label'),tv);container.append(timeRow);
  const box={_head:head,_names:names,_pts:pts,_brks:brks,_fouls:fouls,_accuracies:acc,_timeValue:tv,head(t){head.textContent=t;}};
  const players=[{pts:70,penalty:0,maxbrk:45},{pts:12,penalty:-4,maxbrk:12}];
  const breaks=Result.create().snapshot();
  Result.render(box,players,breaks,{winner:0,reason:'concession',hotseat:false,human:0});
  assert.equal(sheet.querySelector('.pcol-award').textContent,'Opponent conceded');
  Result.render(box,players,breaks,{winner:0,reason:'three-miss',hotseat:true,human:0});
  assert.equal(sheet.querySelector('.pcol-award').textContent,'Frame awarded · three consecutive misses');
});
