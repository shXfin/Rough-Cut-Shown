// Live test of the cutting tools (premiere_trim, premiere_split, premiere_remove_clips, premiere_nest, premiere_link,
// premiere_tracks, premiere_remove_effects, premiere_clean_voice, premiere_ease, premiere_apply_look, premiere_version)
// premiere_freeze, premiere_speed_ramp, premiere_switch_camera and of speed changes late in a file, inside Premiere, on the SCRATCH project only:
//
//   node bridge/test/scratch-premiere.mjs <scratch folder> open     (opens the scratch project)
//   node bridge/test/scratch-cut.mjs <scratch folder> [trim|tools|nest|speed|freeze|ramp|camera]     (one part, or all: about 3 minutes)
//
// Its clips are silent. Numbers are frames at 23.976.
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findTool } from "../v2/lib/files.mjs";

const ROOT = path.resolve(process.argv[2] || ""), PART = process.argv[3], PROJ = path.join(ROOT, "ClaudeBridgeV2_scratch.prproj"), m = path.join(ROOT, "media") + "/", F = 10594584000;
if (!fs.existsSync(PROJ)) { console.error("Usage: node scratch-cut.mjs <scratch folder> (run scratch-premiere.mjs <folder> open first)"); process.exit(2); }
for (const n of ["a", "b"]) if (!fs.existsSync(m + n + ".mov")) execFileSync(findTool("ffmpeg"), ["-nostdin", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=1280x720:r=24000/1001:d=60", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", "60", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-g", "24", "-c:a", "pcm_s16le", m + n + ".mov"]);
const srv = spawn(process.execPath, [path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "server.mjs")], { stdio: ["pipe", "pipe", "ignore"] });
const waiting = new Map();
let buf = "", id = 0, pass = 0, failed = 0, r;
srv.stdout.on("data", (d) => { buf += d; for (let i; (i = buf.indexOf("\n")) >= 0; buf = buf.slice(i + 1)) { const x = JSON.parse(buf.slice(0, i)); waiting.get(x.id)?.(x); } });
const rpc = (method, params) => new Promise((ok) => { waiting.set(++id, ok); srv.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"); });
const b = {
  async tool(name, args = {}) {
    const x = await rpc("tools/call", { name, arguments: name === "premiere_build_sequence" || name === "premiere_open_project" ? args : { project: PROJ, ...args } }), text = (x.result?.content || []).filter((c) => c.type === "text").map((c) => c.text);
    let data = text[0];
    try { data = JSON.parse(text[0]); } catch {}
    return { error: x.error ? x.error.message : x.result.isError ? text.join("\n") : null, data };
  },
  jsx(body) { return b.tool("premiere_run_jsx", { script: `(function(){if(String(app.project.path)!==${JSON.stringify(PROJ)})throw new Error("the scratch project isn't in front");${body}})()` }); }
};
function ok(c, what, d) { c ? pass++ : failed++; console.log(`  ${c ? "PASS" : "FAIL"}  ${what}${c || d === undefined ? "" : `\n        ${(typeof d === "string" ? d : JSON.stringify(d)).slice(0, 900)}`}`); }
const part = (n) => !PART || PART === n;
await rpc("initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "scratch-cut", version: "1" } });
await b.tool("premiere_open_project", { path: PROJ });
const mk=async(music)=>{r=await b.tool("premiere_build_sequence",{name:"C "+Date.now()%1e6,segments:[[2,7],[12,17],[22,27],[32,37]].map(([i,o])=>({path:m+"a.mov",in:i,out:o}))}); const X=r.data.sequence.id; await b.tool("premiere_open_sequence",{sequence_id:X}); if(music)await b.tool("premiere_place_clip",{sequence_id:X,source:{path:m+"b.mov"},src_in:5,src_out:25,at:0,audio_track:"A2",snapshot:false}); return X;};
const lay=async(X)=>(await b.jsx(`var s;for(var i=0;i<app.project.sequences.numSequences;i++)if(String(app.project.sequences[i].sequenceID)==="${X}")s=app.project.sequences[i];var o={},g=[["V1",s.videoTracks[0]],["A1",s.audioTracks[0]],["A2",s.audioTracks[1]]];for(var k=0;k<3;k++){var c=g[k][1].clips,z=[];for(var j=0;j<c.numItems;j++)z.push([Math.round(c[j].start.ticks/${F}),Math.round(c[j].end.ticks/${F}),Math.round(c[j].inPoint.ticks/${F}),Math.round(c[j].outPoint.ticks/${F})].join(" "));o[g[k][0]]=z.join(", ");}return o;`)).data;
const P=(s)=>s.split(", ").map(x=>x.split(" ").map(Number)); const len=(L)=>L.every(c=>Math.abs((c[1]-c[0])-(c[3]-c[2]))<=1);
const fx=async(X,tr,i)=>(await b.jsx(`var s;for(var i=0;i<app.project.sequences.numSequences;i++)if(String(app.project.sequences[i].sequenceID)==="${X}")s=app.project.sequences[i];var c=s.${tr}Tracks[0].clips[${i}],o=[];for(var k=0;k<c.components.numItems;k++)o.push(c.components[k].displayName);return o;`)).data;
const C=(at,t="V1")=>({track:t,at}), sn={snapshot:false};
if(part("trim")){
let X=await mk(true); const L0=await lay(X), V0=P(L0.V1); console.log(JSON.stringify(L0));
const t=async(name,args,check)=>{const a=await lay(X); const r=await b.tool("premiere_trim",{sequence_id:X,snapshot:false,...args}); const z=await lay(X); let good=false; try{good=!r.error&&check(P(a.V1),P(z.V1),P(a.A1),P(z.A1),a,z)&&len(P(z.V1))&&len(P(z.A1));}catch(e){} ok(good,name,r.error||{note:r.data?.note,a:a,z});return r;};
await t("roll end +12f moves only the cut",{clip:C(6),mode:"roll",by:"12f"},(a,z,A,Z,x,y)=>z[1][1]===a[1][1]+12&&z[2][0]===a[2][0]+12&&z[2][2]===a[2][2]+12&&z[3][0]===a[3][0]&&Z[1][1]===A[1][1]+12&&x.A2===y.A2);
await t("roll back with to",{clip:C(6),mode:"roll",to:V0[1][1]+"f"},(a,z)=>z[1][1]===V0[1][1]&&z[2][0]===V0[2][0]&&z[2][2]===V0[2][2]);
await t("J cut: only the sound rolls",{clip:{track:"A1",at:12},mode:"roll",edge:"start",by:"-10f",include_linked:false},(a,z,A,Z)=>JSON.stringify(a)===JSON.stringify(z)&&Z[2][0]===A[2][0]-10&&Z[1][1]===A[1][1]-10);
await t("undo the J cut",{clip:{track:"A1",at:12},mode:"roll",edge:"start",by:"10f",include_linked:false},(a,z,A,Z)=>Z[2][0]===A[2][0]+10);
await t("slip +1 s",{clip:C(6),mode:"slip",by:1},(a,z,A,Z)=>z[1][0]===a[1][0]&&z[1][1]===a[1][1]&&z[1][2]===a[1][2]+24&&Z[1][2]===A[1][2]+24);
await t("slide +12f",{clip:C(6),mode:"slide",by:"12f"},(a,z,A,Z)=>z[1][0]===a[1][0]+12&&z[1][2]===a[1][2]&&z[0][1]===a[0][1]+12&&z[2][0]===a[2][0]+12&&z[2][2]===a[2][2]+12&&Z[0][1]===A[0][1]+12);
await t("slide back -12f",{clip:C(6),mode:"slide",by:"-12f"},(a,z)=>z[1][0]===a[1][0]-12&&z[0][1]===a[0][1]-12&&z[2][0]===a[2][0]-12);
await t("edge: shorten end, leaves a gap",{clip:C(6),mode:"edge",by:"-24f"},(a,z)=>z[1][1]===a[1][1]-24&&z[2][0]===a[2][0]);
await t("edge: back out into the gap",{clip:C(6),mode:"edge",by:"24f"},(a,z)=>z[1][1]===a[1][1]+24);
await t("ripple shorter on own tracks leaves the music alone",{clip:C(6),mode:"ripple",by:"-24f",ripple:"track"},(a,z,A,Z,x,y)=>z[1][1]===a[1][1]-24&&z[2][0]===a[2][0]-24&&z[3][0]===a[3][0]-24&&x.A2===y.A2);
await t("ripple longer on own tracks",{clip:C(6),mode:"ripple",by:"24f",ripple:"track"},(a,z,A,Z,x,y)=>z[1][1]===a[1][1]+24&&z[2][0]===a[2][0]+24&&Z[2][0]===A[2][0]+24&&x.A2===y.A2);
await t("ripple head off (start later)",{clip:C(6),mode:"ripple",edge:"start",by:"12f",ripple:"track"},(a,z)=>z[1][0]===a[1][0]&&z[1][2]===a[1][2]+12&&z[2][0]===a[2][0]-12);
await t("ripple head back on",{clip:C(6),mode:"ripple",edge:"start",by:"-12f",ripple:"track"},(a,z)=>z[1][0]===a[1][0]&&z[1][2]===a[1][2]-12&&z[2][0]===a[2][0]+12);
await t("ripple on every track also cuts the music",{clip:C(6),mode:"ripple",by:"-12f"},(a,z,A,Z,x,y)=>z[3][0]===a[3][0]-12&&P(y.A2).length===2);
r=await t("ripple longer, tells about the hole",{clip:C(1),mode:"ripple",by:"12f"},(a,z)=>z[0][1]===a[0][1]+12&&z[1][0]===a[1][0]+12); ok(/A2/.test(r.data?.note||""),"  the note names A2",r.data?.note);
const no=async(name,args,re)=>{const a=JSON.stringify(await lay(X)); const r=await b.tool("premiere_trim",{sequence_id:X,...args}); ok(r.error&&re.test(r.error)&&a===JSON.stringify(await lay(X)),"refuses, unchanged: "+name,r.error||r.data);};
await no("edge into the next clip",{clip:C(6),mode:"edge",by:1},/run into/); await no("past the file's start",{clip:C(1),mode:"slip",by:-5},/left before its start/); await no("past the file's end",{clip:C(17),mode:"slip",by:40},/left after its end/); await no("longer than itself",{clip:C(6),mode:"edge",by:-9},/nothing would be left/); await no("zero",{clip:C(6),mode:"edge",by:0},/Nothing to do/);
await b.tool("premiere_transition",{sequence_id:X,clip:C(6),edge:"start",action:"add",name:"Cross Dissolve",duration:.5,snapshot:false}); const tr=async()=>(await b.jsx(`var s=app.project.activeSequence.videoTracks[0].transitions,o=[];for(var i=0;i<s.numItems;i++)o.push(Math.round((Number(s[i].start.ticks)+Number(s[i].end.ticks))/2/${F}));return o;`)).data; const t1=await tr();
await t("roll a cut with a dissolve on it",{clip:C(6),mode:"roll",edge:"start",by:"12f"},(a,z)=>z[1][0]===a[1][0]+12); const t2=await tr(); ok(t1.length===1&&t2.length===1&&Math.abs(t2[0]-t1[0]-12)<=1,"  the dissolve moved with it",{t1,t2});
}
if(part("tools")){
let X=await mk(true), a, z;
r=await b.tool("premiere_split",{sequence_id:X,at:[2,"60f",7],...sn}); z=await lay(X); ok(!r.error&&P(z.V1).length===7&&P(z.A1).length===7&&P(z.A2).length===4,"split at 3 times on every track",r.error||z);
r=await b.tool("premiere_split",{sequence_id:X,at:12,tracks:["V1"],...sn}); z=await lay(X); ok(P(z.V1).length===8&&P(z.A1).length===7,"split one track only",r.error||z);
r=await b.tool("premiere_split",{sequence_id:X,at:12,tracks:["V1"],...sn}); ok(/nothing to cut/.test(r.error||""),"split where a cut already is: says so",r);
a=await lay(X); r=await b.tool("premiere_remove_clips",{sequence_id:X,clips:[C(6)],...sn}); z=await lay(X); ok(!r.error&&P(z.V1).length===7&&P(z.A1).length===6&&P(z.V1).at(-1)[0]===P(a.V1).at(-1)[0]&&z.A2===a.A2,"remove a clip and its sound, gap stays",r.error||z);
a=z; r=await b.tool("premiere_remove_clips",{sequence_id:X,clips:[C(1),C(16)],close_gap:true,...sn}); z=await lay(X); ok(!r.error&&P(z.V1).length===5&&P(z.V1)[0][0]===0&&z.A2===a.A2,"remove two and close up, music stays",r.error||{a,z});
X=await mk(false); r=await b.tool("premiere_link",{sequence_id:X,clips:[C(1)],link:false}); let li=(await b.jsx(`var c=app.project.activeSequence.videoTracks[0].clips[0].getLinkedItems();return c?c.numItems:0;`)).data; ok(!r.error&&!li,"unlink",r.error||li);
r=await b.tool("premiere_link",{sequence_id:X,clips:[C(1),C(1,"A1")],link:true}); li=(await b.jsx(`var c=app.project.activeSequence.videoTracks[0].clips[0].getLinkedItems();return c?c.numItems:0;`)).data; ok(!r.error&&li===2,"link again",r.error||li);
r=await b.tool("premiere_tracks",{sequence_id:X,changes:[{track:"A1",name:"Interview",muted:true},{track:"V2",locked:true}]}); ok(!r.error&&r.data.tracks[0].name==="Interview"&&r.data.tracks[0].muted&&r.data.tracks[1].locked,"rename, mute, lock",r.error||r.data);
r=await b.tool("premiere_tracks",{sequence_id:X,changes:[{track:"A1",muted:false},{track:"V2",locked:false}]}); ok(!r.error&&!r.data.tracks[0].muted&&!r.data.tracks[1].locked,"and back",r.error||r.data);
r=await b.tool("premiere_change_clips",{sequence_id:X,changes:[{tracks:["V1"],set:[{effect:"Gaussian Blur (Legacy)",param:"Blurriness",value:5,add_if_missing:true}]}],...sn}); if(r.error)console.log(r.error.slice(0,300));
r=await b.tool("premiere_clean_voice",{sequence_id:X,tracks:["A1"],...sn}); ok(!r.error&&r.data.clips===4&&/isolation/.test(r.data.with)&&(await fx(X,"audio",2)).includes("AUSoundIsolation"),"voice clean-up on a whole track",r.error||r.data);
r=await b.tool("premiere_clean_voice",{sequence_id:X,clips:[C(1,"A1")],method:"premiere",...sn}); let f=await fx(X,"audio",0); ok(!r.error&&f.includes("DeNoise")&&f.includes("DeReverb")&&!f.includes("AUSoundIsolation"),"other method replaces the first",r.error||f);
r=await b.tool("premiere_clean_voice",{sequence_id:X,tracks:["A1"],off:true,...sn}); f=[await fx(X,"audio",0),await fx(X,"audio",3)]; ok(!r.error&&f.every(x=>x.length===2),"and off again",r.error||f);
r=await b.tool("premiere_remove_effects",{sequence_id:X,clips:[C(1),C(6)],effects:["Gaussian Blur"],...sn}); f=[await fx(X,"video",0),await fx(X,"video",2)]; ok(!r.error&&r.data.clips.length===2&&f[0].length===2&&f[1].length===3,"take a blur off two clips only",r.error||f);
r=await b.tool("premiere_remove_effects",{sequence_id:X,clips:[C(1)],...sn}); ok(/added effect/.test(r.error||""),"nothing left to take off: says so",r);
r=await b.tool("premiere_apply_look",{find:"fuji"}); const look=r.data?.looks?.[0]; ok(r.data?.count>3,"find looks ("+r.data?.count+")",r.error); r=await b.tool("premiere_apply_look",{sequence_id:X,clips:[C(1)],look,...sn}); f=[await fx(X,"video",0),await fx(X,"video",1)]; ok(!r.error&&f[0].includes("Lumetri Color")&&!f[1].includes("Lumetri Color"),"look on one clip only",r.error||f);
}
if(part("nest")){
let X, a, z;
const seqs=async(n)=>(await b.jsx(`for(var i=0;i<app.project.sequences.numSequences;i++){var s=app.project.sequences[i];if(s.name===${JSON.stringify(n)}){var c=s.videoTracks[0].clips,o=[];for(var k=0;k<c.numItems;k++)o.push(Math.round(c[k].start.ticks/${F})+"-"+Math.round(c[k].end.ticks/${F}));return [String(s.sequenceID),s.frameSizeHorizontal+"x"+s.frameSizeVertical,o,s.audioTracks[1].clips.numItems];}}return null;`)).data;
X=await mk(true); const N="Nest "+Date.now()%1e6; a=await lay(X); r=await b.tool("premiere_nest",{sequence_id:X,start:2.502500,end:12.512500,name:N,...sn}); z=await lay(X); let n=await seqs(N); ok(!r.error&&P(z.V1).length===4&&P(z.V1)[1][0]===60&&P(z.V1)[1][1]===300&&n[2].join()==="0-60,60-180,180-240","nest a stretch: its clips are inside, one clip stands in",r.error||{z,n,p:r.data});
X=await mk(true); a=await lay(X); r=await b.tool("premiere_nest",{sequence_id:X,start:"120f",end:"360f",tracks:["V1","A1"],name:N+" b",...sn}); z=await lay(X); n=await seqs(N+" b"); ok(!r.error&&z.A2===a.A2&&n[3]===0&&P(z.V1).length===3&&P(z.A1).length===3,"nest V1 and A1 only: the music stays out",r.error||{a,z,n});
r=await b.tool("premiere_version",{sequence_id:X,name:N+" v2"}); n=await seqs(N+" v2"); ok(!r.error&&n&&n[2].length===3,"a plain copy under a new name",r.error||n); r=await b.tool("premiere_version",{sequence_id:X,name:N+" v2"}); ok(/already/.test(r.error||""),"same name twice: refuses",r);
r=await b.tool("premiere_version",{sequence_id:X,name:N+" tall",ratio:"9:16"}); ok(!r.error&&/405x720/.test(r.data.size),"9:16 version",r.error||r.data); const front=(await b.jsx(`return String(app.project.activeSequence.sequenceID);`)).data; ok(front===X,"the sequence in front is still the same",{front,X});
X=await mk(false); for(const [t,v] of [[0,100],[2,200]])r=await b.tool("premiere_set_effect_param",{sequence_id:X,clip:C(1),effect:"Motion",param:"Scale",clip_time:t,value:v}); const val=async()=>(await b.jsx(`var c=app.project.activeSequence.videoTracks[0].clips[0],p;for(var i=0;i<c.components.numItems;i++)if(c.components[i].displayName==="Motion")p=c.components[i].properties[1];var o=[];for(i=0;i<5;i++)o.push(Math.round(Number(p.getValueAtTime(c.inPoint.seconds+i*0.5))));return o.join(" ");`)).data; const v0=await val();
r=await b.tool("premiere_ease",{sequence_id:X,clip:C(1),effect:"Motion",param:"Scale",shape:"ease"}); const v1=await val(); r=await b.tool("premiere_ease",{sequence_id:X,clip:C(1),effect:"Motion",shape:"hold"}); const v2=await val(); r=await b.tool("premiere_ease",{sequence_id:X,clip:C(1),effect:"Motion",shape:"linear"}); const v3=await val(); ok(v0==="100 125 150 175 200"&&v1==="100 115 150 185 200"&&v2==="100 100 100 100 200"&&v3===v0,"ease, hold and back to straight",{v0,v1,v2,v3}); r=await b.tool("premiere_ease",{sequence_id:X,clip:C(1),effect:"Motion",param:"Rotation",shape:"ease"}); ok(/no keyframes/.test(r.error||""),"no keyframes: says so",r);
r=await b.tool("premiere_set_speed",{sequence_id:X,clip:C(6),speed:"150%",...sn}); a=P((await lay(X)).V1); r=await b.tool("premiere_trim",{sequence_id:X,clip:C(6),mode:"roll",by:"12f",...sn}); z=P((await lay(X)).V1); ok(!r.error&&z[1][1]===a[1][1]+12&&z[2][2]===a[2][2]+12,"roll on a 150% clip",r.error||{a,z}); r=await b.tool("premiere_trim",{sequence_id:X,clip:C(6),mode:"slip",by:"10f",...sn}); z=P((await lay(X)).V1); ok(!r.error&&z[1][2]===a[1][2]+10,"slip on a 150% clip",r.error||{a,z});
r=await b.tool("premiere_split",{sequence_id:X,at:"150f",...sn}); ok(!r.error&&r.data.cuts>=1,"and it can still be cut",r.error);
}
if(["freeze","ramp","camera"].some(part)){
// A white bar whose edge is at 4 x the frame number, so a picture tells which frame of the file it is; the colour tells the camera.
const ff=findTool("ffmpeg"), ruler=(n,col,rate)=>{if(fs.existsSync(m+n))return; execFileSync(ff,["-nostdin","-v","error","-f","lavfi","-i",`color=c=${col}:s=640x360:r=${rate}:d=40`,"-f","lavfi","-i",`color=c=white:s=640x360:r=${rate}:d=40`,"-f","lavfi","-i","anullsrc=r=48000:cl=stereo","-filter_complex","[0][1]overlay=x='4*mod(n,160)-640':y=0:eval=frame","-map","2:a","-shortest","-c:v","prores_ks","-profile:v","0","-c:a","pcm_s16le",m+"part-"+n]); fs.renameSync(m+"part-"+n,m+n);};
ruler("cam1.mov","0x800000","24000/1001"); ruler("cam2.mov","0x000080","24000/1001"); ruler("cam60.mov","0x008000","60000/1001");
const look=(p)=>{const d=execFileSync(ff,["-nostdin","-v","error","-i",p,"-vf","crop=iw:2:0:180","-frames:v","1","-f","rawvideo","-pix_fmt","rgb24","-"]), w=d.length/6; let best=0,at=0; for(let x=1;x<w;x++){const g=Math.abs(d[x*3]-d[x*3-3])+Math.abs(d[x*3+1]-d[x*3-2])+Math.abs(d[x*3+2]-d[x*3-1]); if(g>best){best=g;at=x;}} const e=(w-3)*3; return {f:at/w*160,cam:d[e]>90?1:d[e+2]>90?2:60};};
const see=async(X,list)=>{const z=await b.tool("premiere_render_frames",{sequence_id:X,times:list.map(f=>f+"f")}); if(z.error)return list.map(()=>({f:-999,e:z.error})); return list.map(f=>look(z.data.frames.find(x=>x.frame===f).path));};
const near=(got,want,tol=.6)=>got.every((g,i)=>{const d=Math.abs(g.f-((want[i]%160)+160)%160); return Math.min(d,160-d)<=tol;}), say=(got,want)=>({got:got.map(g=>Math.round(g.f*10)/10+(g.e||"")),want:want.map(w=>Math.round(w%160*10)/10)});
const build=async(name,segs)=>{r=await b.tool("premiere_build_sequence",{name:name+" "+Date.now()%1e6,segments:segs.map(([f,i,o])=>({path:m+f,in:i,out:o}))}); const X=r.data.sequence.id; await b.tool("premiere_open_sequence",{sequence_id:X}); return X;};
let X, a, z, V, g; const sh=[];
const no=async(what,name,args,re)=>{const q=JSON.stringify(await lay(X)); const y=await b.tool(name,{sequence_id:X,...args}); ok(y.error&&re.test(y.error)&&q===JSON.stringify(await lay(X)),"refuses, unchanged: "+what,y.error||y.data);};
if(part("freeze")){
X=await build("T",[["cam1.mov",2,5],["cam1.mov",10,13],["cam60.mov",5,8],["cam1.mov",20,23]]); a=await lay(X); V=P(a.V1);
// freezes: to the end, held, on the first frame, on 59.94 footage, with a dissolve at the clip's end
const k=V[1], at=k[0]+30; r=await b.tool("premiere_freeze",{sequence_id:X,clip:C(3.5),at:at+"f",...sn}); z=await lay(X); ok(!r.error&&P(z.V1).length===5&&z.A1===a.A1&&P(z.V1).at(-1)[1]===V.at(-1)[1],"freeze to the clip's end: nothing moves, the sound stays whole",r.error||z);
sh.push([at-1,k[2]+29],[at,k[2]+30],[k[1]-1,k[2]+30]);   // Premiere may round the start of a take a frame up or down, hence the frame of room below
a=z; V=P(a.V1); const h=V[3], ho=h[0]+20; r=await b.tool("premiere_freeze",{sequence_id:X,clip:C(7),at:ho+"f",hold:"36f",...sn}); z=await lay(X); ok(!r.error&&P(z.V1).at(-1)[0]===V.at(-1)[0]+35&&P(z.A1).at(-1)[0]===P(a.A1).at(-1)[0]+35,"hold a frame of 59.94 footage for 36 frames: the rest moves 35",r.error||z);
const src60=(5*60000/1001+20*2.5); g=await see(X,[...sh.map(s=>s[0]),ho,ho+18,ho+35,ho+36]); ok(near(g.slice(0,3),sh.map(s=>s[1]),1.1)&&g[1].f===g[2].f&&Math.abs(g[1].f-g[0].f-1)<.3,"  the frozen picture, first to last frame",say(g,sh.map(s=>s[1]))); ok(near(g.slice(3,6),[src60,src60,src60],2.6)&&g[3].f===g[4].f&&g[4].f===g[5].f&&g[6].f>g[5].f,"  and on 59.94",say(g.slice(3),[src60,src60,src60,src60+2.5]));
V=P(z.V1); r=await b.tool("premiere_freeze",{sequence_id:X,clip:C(1),at:"0f",hold:"24f",ripple:"track",...sn}); z=await lay(X); ok(!r.error&&P(z.V1)[0][1]===24&&P(z.V1)[1][0]===24,"hold the very first frame",r.error||z);
await no("freeze outside the clip","premiere_freeze",{clip:C(1.5),at:9},/isn't inside/); await no("freeze a sound clip","premiere_freeze",{clip:C(5,"A1"),at:5},/sound clip/);
}
if(part("ramp")){
X=await build("R",[["cam1.mov",2,5],["cam1.mov",10,13],["cam60.mov",5,8],["cam1.mov",36,39]]); a=await lay(X); V=P(a.V1);
const pts=[[0,1],[12,1],[30,4],[42,4],[60,.5]], {travel}=await import("../v2/lib/ramp.mjs"), T=travel(pts.map(([f,speed])=>({f,speed})),72), args=(o)=>({points:pts.map(([f,speed])=>({at:f+"f",speed})),...sn,...o}), tf=[0,8,16,22,28,36,45,55,70];
const zoom="var s=app.project.activeSequence,c=s.videoTracks[0].clips[1],p=null,i,k;for(i=0;i<c.components.numItems;i++)if(c.components[i].displayName==='Motion')for(k=0;k<c.components[i].properties.numItems;k++)if(c.components[i].properties[k].displayName==='Scale')p=c.components[i].properties[k];", keysOf=async()=>(await b.jsx(zoom+"var o=[];k=p.isTimeVarying()?p.getKeys():[];for(i=0;i<k.length;i++)o.push(Math.round((k[i].seconds-c.inPoint.seconds)*50)/50+'='+Math.round(p.getValueAtKey(k[i])));return o.join(' ');")).data;
r=await b.jsx(zoom+"p.setTimeVarying(true);for(i=0;i<2;i++){var t=new Time();t.seconds=c.inPoint.seconds+0.5+i*2;p.addKey(t);p.setValueAtKey(t,100+40*i,true);}return 1;"); const k0=await keysOf();
await b.tool("premiere_change_clips",{sequence_id:X,changes:[{clips:[C(4)],set:[{effect:"Gaussian Blur (Legacy)",param:"Blurriness",value:0,add_if_missing:true}]}],...sn}); await b.tool("premiere_transition",{sequence_id:X,clip:C(4),edge:"start",action:"add",name:"Cross Dissolve",duration:.25,snapshot:false});
const trs=async()=>(await b.jsx(`var s=app.project.activeSequence.videoTracks[0].transitions,o=[];for(var i=0;i<s.numItems;i++)o.push(Math.round(s[i].start.ticks/${F}));return o.join(" ");`)).data, t0=await trs();
r=await b.tool("premiere_speed_ramp",{sequence_id:X,clip:C(4.5),...args()}); z=await lay(X); ok(!r.error&&z.A1===a.A1&&P(z.V1).every((c,j)=>c[0]===V[j][0]&&c[1]===V[j][1]),"ramp keeps the clip's place and length and the sound",r.error||z); ok(t0&&await trs()===t0,"  the dissolve is still on it",[t0,await trs()]);
const names=await fx(X,"video",1), k1=await keysOf(); ok(/Blur/.test(names||""),"  its effect is still on it",names); ok(k0&&k1===k0,"  and its zoom keyframes",[k0,k1]);
r=await b.jsx(zoom+"p.setTimeVarying(false);p.setValue(100,true);return 1;"); r=await b.tool("premiere_speed_ramp",{sequence_id:X,clip:C(7),...args()}); ok(!r.error,"ramp on 59.94 footage",r.error);
g=await see(X,[...tf.slice(1).map(f=>V[1][0]+f),...tf.map(f=>V[2][0]+f)]); ok(near(g.slice(0,8),tf.slice(1).map(f=>V[1][2]+T[f]),1.6),"  every picture within a frame of the curve",say(g.slice(0,8),tf.slice(1).map(f=>V[1][2]+T[f]))); const w60=tf.map(f=>(V[2][2]+T[f])*2.5); ok(near(g.slice(8),w60,4),"  and on 59.94",say(g.slice(8),w60));
await no("ramp past the end of the file","premiere_speed_ramp",{clip:C(10),...args()},/are left after the clip's start/); await no("ramp point past the clip","premiere_speed_ramp",{clip:C(1),...args({points:[{at:0,speed:1},{at:9,speed:2}]})},/past its end/);
}
if(part("camera")){
const cut=await build("CUT",[["cam1.mov",4,6],["cam1.mov",12,15]]), sync=await build("SYNC",[["cam1.mov",0,38]]); r=await b.tool("premiere_place_clip",{sequence_id:sync,source:{path:m+"cam2.mov"},src_in:3,src_out:38,at:1,video_track:"V2",...sn}); await b.tool("premiere_open_sequence",{sequence_id:cut});
r=await b.tool("premiere_switch_camera",{sequence_id:cut,sync_sequence_id:sync,clips:[C(1),C(4)]}); ok(!r.error&&r.data.clips.every(c=>c.other_cameras.length===1&&c.other_cameras[0].track==="V2"),"lists the other cameras",r.error||r.data);
a=await lay(cut); r=await b.tool("premiere_switch_camera",{sequence_id:cut,sync_sequence_id:sync,clips:[C(4)],to_track:"V2",...sn}); z=await lay(cut); V=P(z.V1); ok(!r.error&&z.A1===a.A1&&V.length===2&&V[1][0]===P(a.V1)[1][0]&&V[1][1]===P(a.V1)[1][1]&&Math.abs(V[1][2]-P(a.V1)[1][2]-48)<=1,"switch: same moment, same length, the sound stays",r.error||{a,z});
g=await see(cut,[10,V[1][0],V[1][1]-1]); ok(g[0].cam===1&&g[1].cam===2&&g[2].cam===2&&near(g.slice(1),[V[1][2],V[1][2]+V[1][1]-V[1][0]-1]),"  the other camera's picture",g); X=cut; await no("a camera that isn't there","premiere_switch_camera",{sync_sequence_id:sync,clips:[C(1)],to_track:"V3"},/has nothing at the moment/);
}
}
if(part("speed")){
for(const [i,o,sp,rip] of [[50,55,"150%","sequence"],[50,55,"200%","track"],[55,60,"150%","sequence"],[55,60,"137%","sequence"],[54,60,"400%","none"],[30,35,"300%","sequence"],[10,15,"150%","sequence"],[50,55,"50%","sequence"]]){
 r=await b.tool("premiere_build_sequence",{name:"L "+Date.now()%1e6,segments:[[0,5],[i,o],[20,25]].map(([i,o])=>({path:m+"a.mov",in:i,out:o}))}); const X=r.data.sequence.id; await b.tool("premiere_open_sequence",{sequence_id:X});
 const G=`var s=app.project.activeSequence,o=[],g=[s.videoTracks[0],s.audioTracks[0]];for(var k=0;k<2;k++){var c=g[k].clips[1],n=g[k].clips[2];o.push([c.inPoint.seconds*c.getSpeed(),c.getSpeed(),Math.round((c.end.ticks-c.start.ticks)/10594584000),n?Math.round((n.start.ticks-c.end.ticks)/10594584000):0]);}return o;`;
 const a=(await b.jsx(G)).data; r=await b.tool("premiere_set_speed",{sequence_id:X,clip:{track:"V1",at:6},speed:sp,ripple:rip}); const z=(await b.jsx(G)).data, off=[0,1].map(k=>(z[k][0]-a[k][0])*24);
 ok(!r.error&&z.every(x=>Math.abs(x[1]*100-parseFloat(sp))<.2)&&off.every(x=>Math.abs(x)<0.6)&&(rip==="none"||z.every(x=>x[3]===0)),`${i}-${o} at ${sp} ${rip}: speeds ${z.map(x=>x[1].toFixed(3))}, source moved ${off.map(x=>x.toFixed(2))} frames, gap after ${z.map(x=>x[3])}`,r.error||r.data); }
}
console.log(`\n${pass} passed, ${failed} failed`);
srv.kill();
process.exit(failed ? 1 : 0);
