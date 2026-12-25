import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { outageOnlyHost } from '../monitor/outage-only.mjs';

const read = p => readFileSync(new URL('../' + p, import.meta.url),'utf8').replaceAll('\r\n','\n');
const dir = mkdtempSync(join(tmpdir(),'lionlog-outage-'));
let code;
try {
  writeFileSync(join(dir,'Code.gs'), read('tests/fixtures/hosted-monitor-Code.gs'));
  writeFileSync(join(dir,'host.patch'), read('monitor/hosted-Code.gs.patch'));
  execFileSync('git',['apply','--no-index','host.patch'],{cwd:dir});
  code = outageOnlyHost(readFileSync(join(dir,'Code.gs'),'utf8'), read('monitor/MenuAvailability.gs'));
} finally { rmSync(dir,{recursive:true,force:true}); }
const day = '2026-12-16';
const root = 'https://crunchybrunch.github.io/lionlog/';
const menu = { snapshotId:'safe', hallId:'11', mealPeriodId:'lunch', snapshotUrl:'./snapshots/2026-12-16/11/lunch.json',
  serviceDate:day, publishedObservationCount:1, freshUntil:'2026-12-17T04:30:00Z' };
function fixture() {
  let now = 0, mode, time, attempts = 0;
  const props = new Map([['LIONLOG_MONITOR_DISPATCH_MODE','external'],['TOKEN_EXPIRES_UTC','2027-01-01']]);
  const mail = [], reads = [];
  const host = {
    Date: class extends Date { static now(){return now;} },
    PropertiesService:{getScriptProperties:()=>({
      getProperty:k=>props.get(k),setProperty:(k,v)=>props.set(k,v),deleteProperty:k=>props.delete(k),
    })},
    LockService:{getScriptLock:()=>({waitLock(){},releaseLock(){}})},
    Utilities:{formatDate:(_d,_z,fmt)=>fmt==='HH:mm'?time:_d.toISOString().slice(0,10)},
    pollLionLogMonitorDispatch:()=>({alerts:{'evidence-unavailable':mode!=='ok','workflow-failure':true},detail:{}}),
    MailApp:{sendEmail:(...args)=>{attempts++;if(mode==='ambiguous')throw Error('lost response');mail.push(args);}},
    UrlFetchApp:{fetch:(url, options)=>{
      reads.push([url,options]);
      if (mode==='network') throw Error('unknown');
      const catalog = {publication:{serviceDate:mode==='stale'?'2026-12-15':day},
        snapshots:[mode==='escape'?{...menu,snapshotUrl:'https://example.invalid/'}:menu]};
      if(mode==='empty'){
        Object.assign(catalog.publication,{recognizedEmptySnapshotCount:1,expectedSnapshotCount:1,publishedSnapshotCount:1});
        catalog.snapshots=[{...menu,sourceObservationCount:0,publishedObservationCount:0}];
      }
      const body = url===root?'data-lionlog-shell':JSON.stringify(url.endsWith('catalog.json')?catalog:
        {schemaVersion:'lionlog.psu-menu.v2',query:{serviceDate:day,hallId:'11',mealPeriodId:'lunch'},
          snapshotId:'safe',freshUntil:menu.freshUntil,stations:[{items:[mode==='broken'?{}:{name:'Pear',observationId:'a'}]}]});
      const status = mode==='quota'?429:mode==='site'?503:
        url.endsWith('/lunch.json')&&['missing','ambiguous'].includes(mode)?404:200;
      return {getResponseCode:()=>status,getContentText:()=>body};
    }},
  };
  vm.runInNewContext(code,host);
  return {mail,reads,props,attempts:()=>attempts,poll(m,minute,hh='10:00'){
    time=hh;mode=m;now=Date.parse(day+'T15:00:00Z')+minute*60000;
    host.dryRunPoll();
  }};
}

test('workflow failure, missing proof, recovery and isolated menu misses stay silent',()=>{
  const f=fixture();
  ['missing','ok','flaky','site','site','ok','network','quota','network','ok'].forEach((m,i)=>f.poll(m,i*5));
  assert.equal(f.mail.length,0);
  assert.equal(JSON.parse(f.props.get('production-incidents-'+day))['workflow-failure'],true);
  assert.equal(JSON.parse(f.props.get('production-menu-health')).status,'available');
  assert.ok(f.reads.every(([url,o])=>url.startsWith(root)&&!o.headers&&o.followRedirects===false));
});

for (const mode of ['missing','site','stale','broken']) test(mode+' outage sends once and silently rearms after two healthy polls',()=>{
  const f=fixture();
  f.poll(mode,0);f.poll(mode,5);
  assert.equal(f.mail.length,0);
  f.poll(mode,10);f.poll(mode,15);f.poll('ok',20);f.poll(mode,25);f.poll(mode,30);f.poll(mode,35);
  assert.equal(f.mail.length,1);
  assert.equal(f.mail[0][0],'monitor-recipient@example.invalid');
  assert.match(f.mail[0][1],/menus down/);
  f.poll('ok',40);f.poll('ok',45);
  assert.equal(f.mail.length,1);
  f.poll(mode,50);f.poll(mode,55);f.poll(mode,60);
  assert.equal(f.mail.length,2);
});

test('night, long polling gaps and unsafe links',()=>{
  const f=fixture();
  f.poll('site',0,'06:29');f.poll('site',5,'23:00');
  assert.equal(f.reads.length,0);
  f.poll('escape',10);f.poll('missing',15);f.poll('site',40);
  assert.ok(f.reads.every(([url])=>url.startsWith(root)));
  assert.equal(f.mail.length,0);
});
test('ambiguous delivery keeps the pending latch and never resends',()=>{
  const f=fixture();f.poll('missing',0);f.poll('missing',5);
  assert.throws(()=>f.poll('ambiguous',10),/lost response/);
  assert.throws(()=>f.poll('missing',15),/Prior email/);
  assert.equal(f.attempts(),1);
  assert.ok(f.props.get('production-mail-pending'));
});

test('explicitly empty listings do not claim an outage or prove recovery',()=>{
  const f=fixture();
  for(const minute of [0,5,10]) f.poll('empty',minute);
  assert.equal(f.mail.length,0);
  assert.equal(JSON.parse(f.props.get('production-menu-health')).status,'inconclusive');
});
