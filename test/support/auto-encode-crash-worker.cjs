'use strict';
require('reflect-metadata');const fs=require('node:fs'),p=require('node:path'),{DataSource}=require('typeorm'),
 {receiver}=require('./auto-encode-outbox-probe.cjs'),{persistAutoEncodeFinish,drainAutoEncode}=require('../../dist/model/service/encode/AutoEncodeHandoff');
(async()=>{const [dir,mode]=process.argv.slice(2);if(!p.isAbsolute(dir)||!p.basename(dir).startsWith('epg-r58-')||!['producer','firstpin','receiver'].includes(mode))throw Error('fixture only');
 const {v,owner}=JSON.parse(fs.readFileSync(p.join(dir,'fixture-only'),'utf8'));const db=await new DataSource({type:'better-sqlite3',database:p.join(dir,'app.db'),entities:[p.resolve(__dirname,'../../dist/db/entities/*.js')]}).initialize();
 if(mode==='producer'){await persistAutoEncodeFinish(db,v,owner);process.send(mode);}
 else{const {m}=receiver(p.join(dir,'ledger'));await m.restore();await drainAutoEncode(db,owner,{arm:()=>m.arm(),identity:()=>m.identity(),receipt:async(...x)=>{if(mode==='firstpin'){process.send(mode);return new Promise(()=>{});}return m.receipt(...x);},admit:async(...x)=>{await m.admit(...x);process.send(mode);return new Promise(()=>{});}},()=>true);}
 setInterval(()=>{},1000);
})().catch(err=>{console.error(err);process.exit(1);});
