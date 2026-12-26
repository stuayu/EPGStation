'use strict';
const assert=require('node:assert/strict');
const W=2**33, START=Date.UTC(2026,0,5,4,0,0);
const crc32=b=>{let r=0xffffffff;for(const x of b){r=(r^(x<<24))>>>0;for(let i=0;i<8;i++)r=((r<<1)^((r>>>31)*0x04c11db7))>>>0;}return r;};
const crc16=b=>{let c=0;for(const x of b){c^=x<<8;for(let i=0;i<8;i++)c=((c<<1)^((c>>15)*0x1021))&65535;}return c;};
const withCrc32=b=>{const end=Buffer.alloc(4);end.writeUInt32BE(crc32(b));return Buffer.concat([b,end]);};
function tab(id,body) {return withCrc32(Buffer.concat([Buffer.from([id,0xb0,(body.length+4)]),body]));}
function pkt(pid,cc,data,start=true){assert.ok(data.length<=184);const b=Buffer.alloc(188,255);b[0]=0x47;b[1]=(start?64:0)|(pid>>8);b[2]=pid&255;b[3]=16|cc;data.copy(b,4);return b;}
const sec=(pid,cc,s)=>pkt(pid,cc,Buffer.concat([Buffer.of(0),s]));
function pcr(pid,t){const b=Buffer.alloc(188,255);b[0]=0x47;b[1]=pid>>8;b[2]=pid&255;b[3]=32;b[4]=183;b[5]=16;
    t=((t%W)+W)%W;b.writeUInt32BE(Math.floor(t/2),6);b[10]=((t%2)<<7)|126;b[11]=0;return b;}
const bcd=n=>Math.floor(n/10)*16+n%10;
function timeTable(ms,tot){
    const j=new Date(ms+9*3600000),mjd=Math.floor(j.getTime()/86400000)+40587;
    const t=Buffer.of(tot?0x73:0x70,0x70,tot?11:5,mjd>>8,mjd&255,bcd(j.getUTCHours()),bcd(j.getUTCMinutes()),bcd(j.getUTCSeconds()));
    return tot?withCrc32(Buffer.concat([t,Buffer.of(0xf0,0)])):t;}
const desc=Buffer.of(6,0xe1,0x14,0xf0,7,0x52,1,0x30,0xfd,2,0,8);
const pat=(tsid=1)=>tab(0,Buffer.of(tsid>>8,tsid&255,0xc1,0,0,0,1,0xf0,0,0,2,0xf0,1));
const pmt=(sid=1,type=2,pcrPid=256,video=256,caption=0x114)=>{
    const d=Buffer.from(desc);d[1]=0xe0|(caption>>8);d[2]=caption&255;
    return tab(2,Buffer.concat([Buffer.of(0,sid,0xc1,0,0,0xe0|(pcrPid>>8),pcrPid&255,0xf0,0,type,0xe0|(video>>8),video&255,0xf0,0),d]));};
function captionPacketBytes(letter,long=false){
    const jis=letter==='前'?[0x41,0x30]:[0x38,0x65],txt=Buffer.from(long?Array.from({length:100},()=>jis).flat():jis);
    const unit=Buffer.concat([Buffer.of(31,32,0,0,txt.length),txt]);
    const body=Buffer.concat([Buffer.of(0,0,0,unit.length),unit]);
    const grp=Buffer.concat([Buffer.of(4,0,0,body.length>>8,body.length),body]);
    const crc=Buffer.alloc(2);crc.writeUInt16BE(crc16(grp));
    return Buffer.concat([Buffer.of(0x80,0xff,0xf0),grp,crc]);}
function pes(pts,b){pts=(pts+W)%W;const h=Buffer.of(0x21+(Math.floor(pts/2**30)%8)*2,Math.floor(pts/2**22)%256,
    (Math.floor(pts/2**15)%128)*2+1,Math.floor(pts/128)%256,(pts%128)*2+1);
    return Buffer.concat([Buffer.of(0,0,1,0xbd,(8+b.length)>>8,8+b.length,0x80,0x80,5),h,b]);}
function captionPks(pts,b,pid=0x114){const p=pes(pts,b),r=[];for(let j=0;j<p.length;j+=184)r.push(pkt(pid,(j/184)%16,p.subarray(j,j+184),j===0));return r;}
function synth({origin=90000,base=START,text='前',long=false,clock='both',jumpMs=0,ccBad=false,group=1,unitType=0x20,pcrPid=256}={}){
    const raw=captionPacketBytes(text,long), cue=(origin+45000)%W;
    raw[3]=group<<2;raw[13]=unitType;raw.writeUInt16BE(crc16(raw.subarray(3,-2)),raw.length-2);
    const packets=[sec(0,0,pat()),sec(4097,0,pmt(2,2,300,300,0x115)),sec(4096,0,pmt(1,2,pcrPid)),pcr(pcrPid,origin)];
    if(clock!=='none')packets.push(sec(20,0,timeTable(base,false)));
    packets.push(pcr(pcrPid,origin+900),...captionPks((cue+4500)%W,captionPacketBytes(text==='前'?'後':'前'),0x115),...captionPks(cue,raw),pcr(pcrPid,origin+89550));
    if(clock==='both')packets.push(sec(20,ccBad?3:1,timeTable(base+1000+jumpMs,true)));
    packets.push(pcr(pcrPid,origin+90450));
    return {bytes:Buffer.concat(packets),raw,cue};}
function annotateRealTS(buf,{base,letter,cuePts}){
    const out=[],raw=captionPacketBytes(letter);let clockCc=0,first=null,numPcr=0,haveCue=false;
    for(let at=0;at<buf.length;at+=188){
        const p=Buffer.from(buf.subarray(at,at+188)),pid=p.readUInt16BE(1)&8191,af=(p[3]>>4)&3;
        if(pid===4096 && (p[1]&64)){
            const pos=(af&2?5+p[4]:4),off=pos+1+p[pos],end=off+3+(p.readUInt16BE(off+1)&4095);
            assert.equal(p[off],2);const pre=Buffer.concat([p.subarray(off,end-4),desc]),len=pre.length+4-3;
            pre[1]=(pre[1]&0xf0)|(len>>8);pre[2]=len&255;assert.ok(off+pre.length+4<=188);
            withCrc32(pre).copy(p,off);
        }
        out.push(p);
        if(pid===256 && (af&2) && p[4]>=7 && (p[5]&16)){
            const tick=p.readUInt32BE(6)*2+(p[10]>>7);if(first===null)first=tick;
            if((++numPcr)%2===1 && tick-first<160000)out.push(sec(20,(clockCc++)%16,timeTable(base+tick/90,(clockCc%2)===0)));
            if(!haveCue && tick>cuePts-9000){out.push(...captionPks(cuePts,raw));haveCue=true;}
        }
    }
    assert.ok(haveCue && numPcr>=12);return Buffer.concat(out);}
module.exports={W,START,crc32,pcr,pkt,sec,pat,pmt,synth,captionPacketBytes,annotateRealTS};
