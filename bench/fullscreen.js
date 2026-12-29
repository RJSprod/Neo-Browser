'use strict';
// Times opening a picture in full screen: node bench/fullscreen.js <neo|exe path>
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { launch, tempDir, sleep } = require('../test/helpers');

const PAGE = `<!doctype html><title>Bench</title><style>
 body{margin:0;background:#000;color:#ddd;font:15px sans-serif}
 .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px}
 .card{border:1px solid #333;border-radius:8px;padding:8px;box-shadow:0 0 12px #222}
 #v{position:fixed;inset:0;background:#000;display:none} #v.on{display:block} #v img{width:100%;height:100%;object-fit:contain}
</style><button id=go>go</button><div class=grid></div><div id=v><img></div><script>
 document.querySelector('.grid').innerHTML = Array.from({length:4000},(_, i)=>'<div class=card><b>Card '+i+'</b><p>Some text that wraps when the width changes, again and again.</p></div>').join('');
 const c=document.createElement('canvas');c.width=3000;c.height=2000;const g=c.getContext('2d');
 for(let i=0;i<3000;i++){g.fillStyle='hsl('+i%360+' 80% 50%)';g.fillRect(Math.random()*3000,Math.random()*2000,90,90)}
 const img=document.querySelector('img');img.src=c.toDataURL('image/jpeg',.9);
 let log=null,t0=0;const now=()=>Math.round((performance.now()-t0)*10)/10;
 addEventListener('resize',()=>log?.push(['resize',now(),innerWidth+'x'+innerHeight]));
 document.addEventListener('fullscreenchange',()=>log?.push(['change',now(),!!document.fullscreenElement]));
 const settle=async()=>{let quiet=0,last=performance.now(),n=log.length,longest=0;const start=last;
   while(performance.now()-start<6000){await new Promise(requestAnimationFrame);const t=performance.now();const gap=t-last;last=t;
     if(gap>longest)longest=gap; if(log.length!==n||gap>40){n=log.length;quiet=t} if(t-Math.max(quiet,start)>700)break}
   return {done:Math.round(Math.max(quiet,start)-t0),longest:Math.round(longest)}};
 async function once(){const v=document.getElementById('v');const out={};
   log=[];t0=performance.now();v.classList.add('on');const p=v.requestFullscreen();p.then(()=>log.push(['promise',now()]),e=>log.push(['refused',String(e)]));
   Object.assign(out,{enter:await settle(),enterLog:log});
   log=[];t0=performance.now();document.exitFullscreen().catch(()=>{});v.classList.remove('on');
   Object.assign(out,{leave:await settle(),leaveLog:log});return out}
 window.once=once;
 window.run=async()=>{await img.decode();const all=[];for(let i=0;i<5;i++){all.push(await once());await new Promise(r=>setTimeout(r,300))}
   await fetch('/done',{method:'POST',body:JSON.stringify({w:screen.width,h:screen.height,all})})};
 if(location.search==='?auto')setTimeout(run,2500);
</script>`;

// Each evaluate() counts as a fresh click, which full screen needs.
async function drive(page) {
  await page.evaluate(() => document.querySelector('img').decode());
  await page.evaluate(() => { window.all = []; });
  for (let i = 0; i < 5; i++) {
    await page.evaluate(async () => { window.all.push(await window.once()); });
    await sleep(300);
  }
  await page.evaluate(() => fetch('/done', { method: 'POST', body: JSON.stringify({ w: screen.width, h: screen.height, all: window.all }) }));
}

(async () => {
  const variant = process.argv[2];
  let finish;
  const done = new Promise((r) => { finish = r; });
  const server = http.createServer((req, res) => {
    if (req.url !== '/done') return res.setHeader('content-type', 'text/html').end(PAGE);
    let body = '';
    req.on('data', (d) => { body += d; }).on('end', () => { res.end(); finish(JSON.parse(body)); });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://localhost:${server.address().port}/`;
  let stop;
  let trace;
  if (variant === 'neo') {
    const neo = await launch({ address: url });
    await neo.reach('connected');
    const page = await neo.findPage(url);
    await neo.app.evaluate(({ BrowserWindow, webContents }, u) => {
      const win = BrowserWindow.getAllWindows()[0];
      const contents = webContents.getAllWebContents().find((c) => c.getURL() === u);
      const view = win.contentView.children.find((v) => v.webContents === contents);
      global.trace = [];
      const log = (what) => global.trace.push(`${Date.now() % 100000} ${what}`);
      const setBounds = view.setBounds.bind(view);
      view.setBounds = (b) => { log(`view=${b.width}x${b.height}`); setBounds(b); };
      for (const e of ['resize', 'enter-full-screen', 'leave-full-screen']) win.prependListener(e, () => log(`${e} full=${win.isFullScreen()} ${win.getContentSize()}`));
      for (const e of ['enter-html-full-screen', 'leave-html-full-screen']) contents.prependListener(e, () => log(e));
    }, url);
    await sleep(1500);
    await drive(page);
    trace = await neo.app.evaluate(() => global.trace.slice(0, 18).join(' | '));
    stop = () => neo.quit();
  } else {
    const dir = tempDir('bench');
    const firefox = /firefox/i.test(variant);
    if (firefox) fs.writeFileSync(path.join(dir, 'user.js'), ['full-screen-api.allow-trusted-requests-only", false', 'browser.shell.checkDefaultBrowser", false', 'datareporting.policy.dataSubmissionEnabled", false', 'browser.aboutwelcome.enabled", false', 'termsofuse.bypassNotification", true'].map((p) => `user_pref("${p});`).join('\n'));
    const child = spawn(variant, firefox ? ['-profile', dir, '-no-remote', `${url}?auto`]
      : [`--user-data-dir=${dir}`, '--no-first-run', '--no-default-browser-check', '--disable-features=msEdgeFre', '--remote-debugging-port=9333', 'about:blank'], { stdio: 'ignore' });
    if (!firefox) {
      const { chromium } = require('playwright-core');
      let b;
      for (let i = 0; i < 40 && !b; i++) { await sleep(500); b = await chromium.connectOverCDP('http://127.0.0.1:9333').catch(() => null); }
      const page = b.contexts()[0].pages()[0];
      await page.goto(url);
      await sleep(1500);
      await drive(page);
    }
    stop = () => child.kill();
  }
  const result = await Promise.race([done, sleep(50000).then(() => null)]);
  const name = path.basename(variant);
  if (!result) console.log(name, 'NO RESULT');
  else {
    const mid = (k, f) => result.all.map((r) => r[k][f]).sort((a, b) => a - b)[2];
    console.log(`${name.padEnd(16)} screen ${result.w}x${result.h}  enter ${mid('enter', 'done')} ms (longest frame ${mid('enter', 'longest')})  leave ${mid('leave', 'done')} ms`);
    console.log('   enter:', JSON.stringify(result.all[2].enterLog), '\n   leave:', JSON.stringify(result.all[2].leaveLog), trace ? `\n   app: ${trace}` : '');
  }
  await stop();
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
