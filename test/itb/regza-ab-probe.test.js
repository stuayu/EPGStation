'use strict';
require('reflect-metadata');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { tmpdir } = require('node:os');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { XMLParser, XMLValidator } = require('fast-xml-parser');
const { test } = require('node:test');
const lib = '../../dist/model/dlna/server/';
const {buildDidlItem, buildDidlContainer, parseDidlFilter, wrapDidl} = require(lib+'DlnaDidl');
const Soap = require(lib+'DlnaSoapController').default;
const Stream = require(lib+'DlnaMediaStreamer').default;
const Limiter = require(lib+'DlnaStreamLimiter').default;
const { createDlnaHttpHandler } = require(lib+'DlnaHttpHandler');
const CD = 'urn:schemas-upnp-org:service:ContentDirectory:1';
const CM = 'urn:schemas-upnp-org:service:ConnectionManager:1';
const allowed = new Set(['Browse','GetProtocolInfo','GetSystemUpdateID','GetSearchCapabilities','GetSortCapabilities']);
const parser = new XMLParser({ignoreAttributes:false,removeNSPrefix:true});
function reduceTrace(request, response){
    const action = String(request.soapActionHeader ?? '').split('#').at(-1)?.replace(/"$/,'') ?? '';
    if (!allowed.has(action)) return null;
    const intField = n => {
        const m = response.body.match(new RegExp('<'+n+'>([0-9]{1,10})</'+n+'>'));
        return m ? Number(m[1]) : null;
    };
    return {action,status:response.status,returned:intField('NumberReturned'),total:intField('TotalMatches'),fault:intField('errorCode')};
}
test('REGZA切り分け用: 同じ合成TSで固定尺Aとライブ型B、制御結果だけ', async t => {
    const fixtureDir = fs.mkdtempSync(path.join(tmpdir(), 'epgs-regza-ab-'));
    const file = path.join(fixtureDir,'unprotected.ts');
    t.after(() => fs.rmSync(fixtureDir, {recursive:true,force:true}));
    execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=duration=6:size=720x480:rate=30000/1001','-f','lavfi','-i','sine=frequency=800:sample_rate=48000:duration=6','-c:v','mpeg2video','-b:v','2600k','-c:a','aac','-profile:a','aac_low','-ac','2','-shortest','-f','mpegts',file]);
    const bytes = fs.readFileSync(file);
    const localMeta = JSON.parse(execFileSync('ffprobe',['-v','error','-show_entries','format=duration:stream=codec_name','-of','json',file],{encoding:'utf8'}));
    assert.deepEqual(localMeta.streams.map(x=>x.codec_name),['mpeg2video','aac']);
    const durationMs=Math.floor(Number(localMeta.format.duration)*1000);
    assert.ok(durationMs>=5950 && durationMs<=6100);
    const item = {videoFileId:1,filePath:file,name:'合成映像',startAt:Date.UTC(2026,11,20),channelName:null,thumbnailId:null,size:bytes.length,durationMs,width:720,height:480};
    const directory = {
        async browse({objectId,browseFlag,filter,baseUrl}) {
            const fields=parseDidlFilter(filter);
            const container=(oid,parentId,title,childCount)=>buildDidlContainer({id:oid,parentId,title,childCount},fields);
            const labels = ['A 固定尺', 'B ライブ型'];
            const variants=labels.map((title,i)=>{
                const isLive=i===1;
                const names={id:String(i+11),parentId:'test',title,startAt:item.startAt,channelName:null,albumArtUri:null,resourceUrl:baseUrl+'/'+(isLive?'live/2.ts':'media/1.ts'),mimeType:'video/mpeg',size:item.size,durationMs,width:null,height:null};
                const attrs=isLive ? {includes:field=>!['res@size','res@duration'].includes(field)&&fields.includes(field)}:fields;
                return buildDidlItem(names, attrs);
            });
            const result = objectId==='0'
                ? browseFlag==='BrowseMetadata' ? [container('0','-1','EPGStation A/B Probe',1)] : [container('test','0','合成テスト',2)]
                : objectId==='test' ? browseFlag==='BrowseMetadata' ? [container('test','0','合成テスト',2)] : variants
                : browseFlag==='BrowseMetadata' && ['11','12'].includes(objectId) ? [variants[Number(objectId)-11]] : [];
            return {result:wrapDidl(result.join('')),numberReturned:result.length,totalMatches:result.length};
        }
    };
    let opens=0;
    const library={
        findItem: async id=>id===1?item:null,
        findThumbnail:async()=>null,
        hasLiveChannel:async id=>id===2,
        openLive:async()=>{ opens++; return fs.createReadStream(file,{highWaterMark:188*80}); }
    };
    const server=http.createServer();
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const host='127.0.0.1:'+server.address().port;
    const base='http://'+host;
    t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections()}));
    const trace=[];
    const controller=new Soap(directory,123);
    const handler=createDlnaHttpHandler({
        host,servedAddress:{address:'127.0.0.1',netmask:'255.0.0.0'},udn:'uuid:acab168a-3739-45fe-9224-2221dff913ed',friendlyName:'EPGStation A/B Probe',
        streamer:new Stream({library,limiter:new Limiter(4),liveSi:false}),
        soap:{async handle(req){const reply=await controller.handle(req); const signal=reduceTrace(req,reply); if(signal && trace.length<20)trace.push(signal);return reply;}}
    });
    server.on('request',(req,res)=>{
        if(req.url==='/media/1.ts') req.url='/media/1';
        return handler(req,res);
    });
    const send=(action,service,body)=>fetch(base+(service===CD?'/control/cd':'/control/cm'),{method:'POST',headers:{'Content-Type':'text/xml; charset=utf-8',SOAPAction:'"'+service+'#'+action+'"'},body:'<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><u:'+action+' xmlns:u="'+service+'">'+body+'</u:'+action+'></s:Body></s:Envelope>'});
    const desc=await fetch(base+'/description.xml');
    assert.equal(desc.status,200);
    const cm=await send('GetProtocolInfo',CM,'');
    assert.equal(cm.status,200);
    assert.match(await cm.text(),/http-get:\*:video\/mpeg:\*/);
    const cat=await send('Browse',CD,'<ObjectID>test</ObjectID><BrowseFlag>BrowseDirectChildren</BrowseFlag><Filter>*</Filter><StartingIndex>0</StartingIndex><RequestedCount>0</RequestedCount><SortCriteria></SortCriteria>');
    const cs=await cat.text();
    assert.equal(XMLValidator.validate(cs),true);
    const parsed=parser.parse(cs).Envelope.Body.BrowseResponse;
    assert.equal(parsed.TotalMatches,2);
    const didl=parser.parse(parsed.Result)['DIDL-Lite'].item;
    assert.equal(didl[0].class,didl[1].class);
    assert.equal(didl[0].res['@_protocolInfo'],didl[1].res['@_protocolInfo']);
    assert.ok(didl.every(x=>x.res['#text'].endsWith('.ts')));
    assert.equal(Number(didl[0].res['@_size']),bytes.length);
    assert.match(didl[0].res['@_duration'],/^0:00:0[56]$/);
    assert.equal(didl[1].res['@_size'],undefined);
    assert.equal(didl[1].res['@_duration'],undefined);
    const [a,b]=didl.map(x=>x.res['#text']);
    const headA=await fetch(a,{method:'HEAD'});
    const headB=await fetch(b,{method:'HEAD'});
    assert.equal(headA.headers.get('content-type'),headB.headers.get('content-type'));
    assert.equal(Number(headA.headers.get('content-length')),bytes.length);
    assert.equal(headB.headers.get('content-length'),null);
    assert.equal(headA.headers.get('accept-ranges'),'bytes');
    assert.equal(headB.headers.get('accept-ranges'),'none');
    assert.equal(opens,0);
    const ra=await fetch(a,{headers:{Range:'bytes=0-187'}});
    assert.equal(ra.status,206);
    assert.equal((await ra.arrayBuffer()).byteLength,188);
    assert.equal((await fetch(b,{headers:{Range:'bytes=0-187'}})).status,416);
    for(const url of [a,b]){
        const r=await fetch(url);
        assert.equal(r.status,200);
        assert.equal(createHash('sha256').update(Buffer.from(await r.arrayBuffer())).digest('hex'), createHash('sha256').update(bytes).digest('hex'));
    }
    assert.equal(opens,1);
    assert.deepEqual(trace,[{action:'GetProtocolInfo',status:200,returned:null,total:null,fault:null},{action:'Browse',status:200,returned:2,total:2,fault:null}]);
    console.log(JSON.stringify({cases:2,seconds:durationMs/1000,bytes:bytes.length,codecs:localMeta.streams.map(x=>x.codec_name),samePayload:true,traceFields:Object.keys(trace[0]),listeners:'loopback only; auto-close'}));
});