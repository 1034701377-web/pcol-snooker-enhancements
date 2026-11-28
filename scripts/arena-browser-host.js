'use strict';
// Same-origin development host for the unmodified game and local arena patch.
// Only these two fixed resource roots are reachable; this is not a URL proxy.
const fs=require('node:fs/promises');
const path=require('node:path');
const patchFile=path.resolve(__dirname,'../outputs/pcol-rules-patch.user.js');
const gameRoot='http://www.heyzxz.me';
const assetRoot='http://cdn.heyzxz.me/pcol_1_0_0/';
const rewrite=text=>text.replace(/(?:https?:)?\/\/cdn\.heyzxz\.me\/pcol_1_0_0\//g,'/pcol/_assets/')
  // Webpack's publicPath is the CDN root, then its chunk path adds pcol_1_0_0.
  .replace(/(?:https?:)?\/\/cdn\.heyzxz\.me\//g,'/pcol/_cdn/')
  .replace(/(?:https?:)?\/\/www\.heyzxz\.me\/pcol\//g,'/pcol/');

async function handler(req,res) {
  const url=new URL(req.url,'http://127.0.0.1');
  const route=url.pathname;
  if(route!=='/arena-patch.js'&&route!=='/pcol'&&!route.startsWith('/pcol/'))return false;
  if(!['GET','HEAD'].includes(req.method)) {
    res.writeHead(405,{'Allow':'GET, HEAD'});res.end();return true;
  }
  if(route==='/pcol') {res.writeHead(302,{'Location':'/pcol/'+url.search});res.end();return true;}
  try {
    if(route==='/arena-patch.js') {
      const body=await fs.readFile(patchFile);
      res.writeHead(200,{'Content-Type':'application/javascript; charset=utf-8','Cache-Control':'no-store'});
      res.end(req.method==='HEAD'?undefined:body);return true;
    }
    const cdnPrefix='/pcol/_cdn/pcol_1_0_0/';
    const assets=route.startsWith('/pcol/_assets/')||route.startsWith(cdnPrefix);
    if(route.startsWith('/pcol/_cdn/')&&!route.startsWith(cdnPrefix))throw new Error('Invalid resource path');
    const assetPrefix=route.startsWith(cdnPrefix)?cdnPrefix:'/pcol/_assets/';
    const upstream=assets?new URL(route.slice(assetPrefix.length)+url.search,assetRoot):new URL(route+url.search,gameRoot);
    // A path beginning // or encoded navigation must never change the origin.
    if(assets?(upstream.origin!=='http://cdn.heyzxz.me'||!upstream.pathname.startsWith('/pcol_1_0_0/')):
      (upstream.origin!==gameRoot||!upstream.pathname.startsWith('/pcol/')))throw new Error('Invalid resource path');
    const response=await fetch(upstream,{redirect:'manual',signal:AbortSignal.timeout(45000)});
    if(response.status>=300&&response.status<400)throw new Error('Unexpected upstream redirect');
    const type=response.headers.get('content-type')||'application/octet-stream';
    let body=Buffer.from(await response.arrayBuffer());
    if(/html|javascript|css|json/i.test(type)) {
      let text=rewrite(body.toString('utf8'));
      if(/html/i.test(type)) {
        if(!/<head(?:\s[^>]*)?>/i.test(text))throw new Error('Upstream HTML has no head');
        // Synchronous loading installs the webpack hook before original scripts.
        text=text.replace(/<head(?:\s[^>]*)?>/i,match=>match+'<script>window.webpackJsonp=[];</script><script src="/arena-patch.js"></script>');
      }
      body=Buffer.from(text);
    }
    res.writeHead(response.status,{'Content-Type':type,'Cache-Control':'no-store'});
    res.end(req.method==='HEAD'?undefined:body);return true;
  } catch(error) {
    res.writeHead(502,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store'});
    res.end(req.method==='HEAD'?undefined:'PCOL resource unavailable: '+error.message);return true;
  }
}
module.exports=handler;
