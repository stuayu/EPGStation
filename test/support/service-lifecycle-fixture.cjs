'use strict';
require('reflect-metadata');
// Run only as an owned child of the fixture. No actual config, databases, tuner, discovery or encoding.
const assert=require('node:assert/strict'), express=require('express');
const path=require('node:path'), base=path.resolve(__dirname,'../../dist');
const sub=s=>path.join(base,s), publish=(msg)=>{if(process.connected)process.send(msg,()=>{});};
const override=(s,exports)=>{const id=require.resolve(sub(s));require.cache[id]={id,filename:id,loaded:true,exports,children:[],paths:[]};};
const {ServiceListeners}=require(sub('util/ServiceLifetime'));
const port=Number(process.argv[2]);assert.ok(Number.isInteger(port)&&port>=0);
let bound, query, restores=0;
const listeners=new ServiceListeners();
const ctx={
 get(name){
    const values={IEPGUpdater:{start:async()=>{publish({epg:true});setInterval(()=>{},1000);}},ILoggerModel:{initialize(){},getLogger:()=>({system:{info(m){if(/^http server listening/.test(m))publish({ready:bound.address().port});},debug(){},warn(){},error(){},fatal(e){publish({fatal:e?.code??String(e),restores});}}})},
      IConfigOverlayLoader:{load:async()=>{}},IConfiguration:{getConfig:()=>({auth:{enabled:false}})},
      IHardwareEncoderDetector:{detect:async()=>{}},IEdcbControlModel:{startNotifyWatch(){}},ILogLevelApplier:{apply:async()=>{}},
      IBackendHealthMonitor:{configureSharing(){}},IEncodeFinishModel:{set(){}},IServiceServer:query,
      IStreamManageModel:{getStreamInfos:()=>[],stopAll:async()=>{}},IEncodeManageModel:{getEncodeInfo:()=>({runningQueue:[],waitQueue:[]}),
        restore:async()=>{++restores;if(process.argv[3]==='wait'){publish({restoring:bound.address().port});await new Promise(r=>setTimeout(r,3000));}}},
      IEitPresentStore:{onChange(){}},ISocketIOManageModel:{},IProgramDB:{},IDlnaMediaServerManageModel:{start:async()=>{},stop:async()=>{},getActivity:()=>({live:0,recorded:0})},
      INotificationDispatcher:{},IVideoApiModel:{getMetadataStatus:async()=>({unanalyzed:0})}};
    assert.ok(Object.hasOwn(values,name),'unexpected dependency '+name);return values[name];
 }};
override('model/ModelContainerSetter',{set(){}});
override('model/ModelContainer',{__esModule:true,default:ctx});
override('model/observability/Telemetry',{__esModule:true,default:{initialize:async()=>{},shutdown:async()=>{}}});
const Server=require(sub('model/service/ServiceServer')).default;
query=Object.create(Server.prototype);
query.config={port,auth:{enabled:false}};
query.listeners={open:async (spec,beforeServing)=>{bound=spec[0].server;return listeners.open(spec.map(x=>({...x,host:'127.0.0.1'})),beforeServing);},close:()=>listeners.close()};
query.app=express().get('/ordinary',(_req,res)=>res.json({fixture:true,restores}));
query.log=ctx.get('ILoggerModel').getLogger();
query.socketIoManageModel=query.dataBroadcastingWebSocketServer=query.snsTimelineWebSocketServer={initialize(){}};
require(sub(process.argv[3]==='epg'?'model/epgUpdater/EPGUpdateExecutor':'model/service/ServiceExecutor'));
