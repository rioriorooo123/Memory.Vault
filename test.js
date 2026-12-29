const test=require("node:test"),assert=require("node:assert/strict"),v=require("./vault");
const sample=[{id:"1",title:"Demo",role:"user",text:"Blue lamp",parent:null,time:0}];
test("portable round trip",()=>assert.deepEqual(v.parse({format:"memory-vault",version:1,messages:sample}).rows,sample));
test("invalid and duplicate IDs",()=>{assert.throws(()=>v.validate([{}]));assert.throws(()=>v.validate([...sample,...sample]))});
test("import branches and unsupported parts",()=>{const r=v.parse([{id:"c",mapping:{a:{message:{content:{parts:["hello",{}]}}},b:{parent:"a",message:{content:{parts:["world"]}}}}}]);assert.equal(r.skipped,1);assert.equal(r.rows[1].parent,r.rows[0].id)});
test("dedup and conflict",()=>{assert.equal(v.merge(sample,sample).rows.length,1);assert.equal(v.merge(sample,[{...sample[0],text:"red"}]).conflicts,1)});
test("search",()=>{assert.equal(v.search(sample,"BLUE lamp").length,1);assert.equal(v.search(sample,"red").length,0)});
test("encrypted round trip and rejection",async()=>{const p="synthetic passphrase",j=await v.seal(sample,p);assert.deepEqual(await v.open(j,p),sample);await assert.rejects(v.open(j,"incorrect passphrase"));const bytes=Buffer.from(j.data,"base64");bytes[0]^=1;await assert.rejects(v.open({...j,data:bytes.toString("base64")},p));await assert.rejects(v.seal(sample,"short"))});

const {parsePortable}=require("./portable");
const conv={type:"conversation",id:"demo:c",provider:"generic",source_id:"c",active_leaf:"demo:c:b"};
const msg=(id,parent)=>({type:"message",id:"demo:c:"+id,conversation_id:conv.id,source_id:id,parent_id:parent,role:"user",created_at:null,parts:[{kind:"text",text:"Blue lamp 🦋"}]});
const records=[conv,msg("a",null),msg("b","demo:c:a"),msg("c","demo:c:a")];
const jsonl=(rs=records)=>[{type:"manifest",schema_version:1,archive_id:"synthetic",counts:{conversations:rs.filter(r=>r.type==="conversation").length,messages:rs.filter(r=>r.type==="message").length}},...rs].map(r=>JSON.stringify(r)).join("\n");
test("portable JSONL preserves two branches and Unicode",()=>assert.deepEqual(parsePortable(jsonl()).records,records));
test("portable JSONL rejects duplicates and dangling parents",()=>{assert.throws(()=>parsePortable(jsonl([...records,records[1]])));assert.throws(()=>parsePortable(jsonl([conv,{...records[1],parent_id:"missing"},...records.slice(2)])))});
test("portable JSONL rejects cycles and unsupported versions",()=>{assert.throws(()=>parsePortable(jsonl([conv,{...records[1],parent_id:"demo:c:b"},...records.slice(2)])));assert.throws(()=>parsePortable(jsonl().replace('"schema_version":1','"schema_version":2')))});
test("portable JSONL rejects oversized and malformed inputs",()=>{assert.throws(()=>parsePortable("x".repeat(20*1024*1024+1)));assert.throws(()=>parsePortable("{"));assert.throws(()=>parsePortable(jsonl().replace('"messages":3','"messages":4')))});

const P=require("./portable"), I=require("./imports");
const fixture=name=>require("./fixtures/"+name+".json");
const fact={type:"memory",id:"color",subject_key:"lamp.color",scope:"studio",value:"green",source_ids:["demo:c:b"]};
const profile={type:"profile",id:"voice",scope:"studio",version:1,tone:"concise",examples:["Hello."],boundaries:["Ask first."]};
const seeded=()=>P.merge(P.empty(),records).next;

test("ChatGPT mapping retains branches, selection and real parent IDs in any order",()=>{
  const {records:r,skipped}=I.provider(fixture("chatgpt"));
  assert.equal(skipped,1);
  assert.equal(r[0].active_leaf,r[1].id);
  assert.equal(r[1].parent_id,r[2].id);
  assert.equal(r[3].parent_id,r[2].id);
  assert.equal(r[2].parent_id,null);
  assert.deepEqual(P.parsePortable(P.portable(r)).records,r);
});
test("Claude blocks and dates, distinct source labels and overlap",async()=>{
  const data=fixture("claude");
  const {rows,skipped}=P.importClaude(data,"one");
  assert.equal(rows[1].parent,rows[0].id);
  assert.equal(rows[0].time,1735689600);
  assert.equal(skipped,1);
  const a=I.provider(data,"one"),b=I.provider(data,"two");
  const s=P.merge(P.empty(),a.records).next;
  assert.equal(P.merge(s,a.records).duplicates,3);
  assert.equal(P.merge(s,b.records).added,3);
  const changed=structuredClone(a.records);
  changed[1].parts[0].text="Changed";
  const m=P.merge(s,changed);
  assert.equal(m.conflicts,1);
  assert.deepEqual(m.next,s);
});
test("Gemini activity never synthesizes answers, contents map model roles",async()=>{
  const log=I.provider(fixture("gemini"));
  assert.deepEqual(P.rows(log.records).map(r=>r.role),["user"]);
  assert.equal(P.rows(log.records).some(r=>r.role==="assistant"),false);
  const r=await I.read(JSON.stringify({contents:[{role:"model",parts:[{text:"Hi"}]}]}));
  assert.equal(P.rows(r.records)[0].role,"assistant");
});
test("local JSONL, gzip, unknown input and mixed schemas",async()=>{
  const raw='{"role":"user","content":"猫"}\n{"role":"assistant","content":"猫"}';
  const file=new Blob([require("node:zlib").gzipSync(raw)]);
  const result=await I.load(file);
  assert.equal(P.rows(result.records).length,2);
  await assert.rejects(I.read('[{"title":"no role"}]'));
  await assert.rejects(I.read('[{"role":"user","content":"x"},{}]'));
  await assert.rejects(I.load({size:31*1024*1024}));
});
test("ZIP extracts one JSON entry, rejects traversal, damage and expansion",async()=>{
  const packed=Buffer.from("UEsDBBQAAAAIABFhll2xXvVQtwAAAAMBAAAZAAAAZXhwb3J0L2NvbnZlcnNhdGlvbnMuanNvbk2PQQrCQAxF9z3FkLVCLbjpUrcuXVlKCW3sDLQzMsmARXoD7+AZvJlHMHVRhCySn+S/pHpASq6DEsRGwg424HEkrU+ut+J8r0prUZqRmLEnhrLKjFnXri6y6AyT7yiqYNOIXgWhu2h5tCEwGTRtGEI0n9fzvTgqS6hrcBkp8mK/zXca5zwvf3GBefNPiXQbpn8KMjsW9Au6DV5Is7J6gEy35fgffL3hMCRSw7XrRn0E5nrO6rnOvlBLAQIUAxQAAAAIABFhll2xXvVQtwAAAAMBAAAZAAAAAAAAAAAAAACAAQAAAABleHBvcnQvY29udmVyc2F0aW9ucy5qc29uUEsFBgAAAAABAAEARwAAAO4AAAAAAA==","base64");
  assert.equal((await I.load(new Blob([packed]))).format,"Claude");
  for(const modify of [
    b=>b.write("../x/y/",b.lastIndexOf("export/")),
    b=>b[70]^=4,
    b=>b.writeUInt32LE(21*1024*1024,b.lastIndexOf("export/")-22)
  ]){
    const b=Buffer.from(packed);modify(b);
    await assert.rejects(I.unzip(b));
  }
});
test("legacy encrypted backups keep titles and remain readable",async()=>{
  const pass="synthetic passphrase";
  const r=await I.read(JSON.stringify(await v.seal(sample,pass)),pass);
  assert.deepEqual(P.rows(r.records).map(({id,title,role,text,parent,time})=>({id,title,role,text,parent,time})),sample);
});
test("encrypted snapshot preserves approvals locally and quarantines file imports",async()=>{
  const s=P.approve(P.approve(seeded(),fact),profile);
  const pass="synthetic passphrase";
  const box=await v.encrypt(P.snapshot(s),pass);
  const second=await v.encrypt(P.snapshot(s),pass);
  assert.notEqual(box.iv,second.iv);assert.notEqual(box.salt,second.salt);
  assert.ok(!JSON.stringify(box).includes("lamp.color"));
  assert.deepEqual(P.restore(await v.decrypt(box,pass)),s);
  const r=await I.read(JSON.stringify(box),pass);
  assert.deepEqual(P.retrieve(P.merge(P.empty(),r.records).next.records,"studio"),{profile:null,memories:[]});
  await assert.rejects(v.decrypt(box,"incorrect passphrase"));
  await assert.rejects(v.decrypt({...box,version:1},pass));
  await assert.rejects(v.decrypt({...box,iv:"short"},pass));
  await assert.rejects(v.decrypt({...box,data:"AAAA"+box.data.slice(4)},pass));
});
test("approve, correct, restore stale backup, forget and scope",()=>{
  const old=P.approve(P.approve(seeded(),fact),profile);
  const s=P.approve(old,{...fact,id:"updated",value:"blue"});
  const restored=P.merge(s,old.records);
  assert.equal(restored.blocked,1);
  const ctx=P.retrieve(restored.next.records,"studio","lamp");
  assert.deepEqual(ctx.memories,[{key:"lamp.color",value:"blue"}]);
  assert.equal(ctx.profile.tone,"concise");
  assert.deepEqual(P.retrieve(s.records,"other"),{profile:null,memories:[]});
  const removed=P.forget(s,records[2]);
  const clean=P.merge(P.restore(P.snapshot(removed)),s.records).next;
  assert.equal(P.retrieve(clean.records,"studio").memories.length,0);
  assert.equal(clean.records[0].active_leaf,"demo:c:a");
  assert.equal(P.retrieve(s.records,"studio","",50).profile,null);
});
test("source integrity, invalid profiles, scope and aggregate caps",()=>{
  assert.throws(()=>P.validate([fact]));
  assert.throws(()=>P.restoreProfile({...profile,version:0}));
  assert.throws(()=>P.validate([{...profile,scope:""}]));
  assert.throws(()=>P.validate(Array(10001).fill(profile)));
  const huge={...profile,examples:["x".repeat(11*1024*1024)]};
  const first=P.merge(P.empty(),[huge]).next;
  assert.throws(()=>P.merge(first,[{...huge,id:"another"}]));
  assert.equal(first.records.length,1);
});
test("gzip expansion is bounded",async()=>{
  await assert.rejects(v.transform(require("node:zlib").gzipSync(Buffer.alloc(21*1024*1024)),false));
});
test("optional counts in earlier manifests, standalone profile and portable round trip",async()=>{
  const bundle=[...records,fact,profile];
  assert.deepEqual((await I.read(jsonl(bundle))).records,bundle);
  assert.deepEqual((await I.read(JSON.stringify(profile))).records,[profile]);
  assert.deepEqual(P.parsePortable(P.portable(bundle)).records,bundle);
  assert.throws(()=>P.parsePortable(P.portable(bundle).replace('"profiles":1','"profiles":0')));
});
test("passphrase strength flags short and trivial secrets without blocking ordinary phrases",()=>{
  assert.equal(v.passphraseStrength("short"),"short");
  assert.equal(v.passphraseStrength("aaaaaaaaaaaa"),"weak");
  assert.equal(v.passphraseStrength("abababababab"),"weak");
  assert.equal(v.passphraseStrength("123456789012"),"weak");
  assert.equal(v.passphraseStrength("abcdefghijkl"),"weak");
  assert.equal(v.passphraseStrength("synthetic passphrase"),"ok");
});
test("forgetting a message reparents children and keeps a surviving active branch",()=>{
  const chain=[conv,msg("a",null),msg("b","demo:c:a"),{...msg("d","demo:c:b"),id:"demo:c:d",source_id:"d"}];
  const branched={...conv,active_leaf:"demo:c:d"};
  const start=P.merge(P.empty(),[branched,...chain.slice(1)]).next;
  const withoutMiddle=P.forget(start,chain[2]);
  const child=withoutMiddle.records.find(r=>r.id==="demo:c:d");
  assert.equal(child.parent_id,"demo:c:a");
  assert.equal(withoutMiddle.records[0].active_leaf,"demo:c:d");
  const withoutLeaf=P.forget(start,chain[3]);
  assert.equal(withoutLeaf.records.find(r=>r.type==="conversation").active_leaf,"demo:c:b");
  assert.equal(withoutLeaf.records.some(r=>r.id==="demo:c:d"),false);
  const withoutRoot=P.forget(P.merge(P.empty(),records).next,records[1]);
  assert.equal(withoutRoot.records.find(r=>r.id==="demo:c:b").parent_id,null);
  assert.equal(withoutRoot.records.find(r=>r.id==="demo:c:c").parent_id,null);
  assert.equal(withoutRoot.records.find(r=>r.type==="conversation").active_leaf,"demo:c:b");
});
test("reimport updates conversation title and active branch without overwriting edited messages",()=>{
  const start=P.merge(P.empty(),records).next;
  const edited=start.records.map(r=>r.id==="demo:c:b"?{...r,parts:[{kind:"text",text:"Edited locally"}]}:r);
  const local={records:edited,deleted:[]};
  const incoming=[{...conv,title:"Renamed thread",active_leaf:"demo:c:c"},...records.slice(1)];
  const m=P.merge(local,incoming);
  assert.equal(m.updated,1);
  assert.equal(m.conflicts,1);
  assert.equal(m.next.records.find(r=>r.type==="conversation").title,"Renamed thread");
  assert.equal(m.next.records.find(r=>r.type==="conversation").active_leaf,"demo:c:c");
  assert.equal(m.next.records.find(r=>r.id==="demo:c:b").parts[0].text,"Edited locally");
  const again=P.merge(m.next,incoming);
  assert.equal(again.updated,0);
  assert.equal(again.conflicts,1);
});
test("offline gzip works on multiple chunks without Blob I/O",async()=>{
  const data=new Uint8Array(150000).map((_,i)=>i%251);
  const before=globalThis.Blob;
  try{
    globalThis.Blob=class {constructor(){throw Error("Blob unavailable");}};
    const packed=await v.transform(data,true);
    assert.deepEqual(await v.transform(packed,false),data);
  }finally{globalThis.Blob=before;}
});

const Sync=require("./sync");
test("sync record encryption binds ciphertext to the record id",async()=>{
  const keys=await Sync.makeAccountKeys("synthetic passphrase");
  const blob=await Sync.encryptBlob(keys.encKey,"record:demo","secret lamp");
  assert.equal(blob.includes("secret lamp"),false);
  assert.equal(await Sync.decryptBlob(keys.encKey,"record:demo",blob),"secret lamp");
  await assert.rejects(Sync.decryptBlob(keys.encKey,"record:other",blob));
  assert.notEqual(keys.authSalt,keys.encSalt);
});
test("sync chunking keeps unicode intact and merge prefers deletions",()=>{
  const text=("灯"+ "a".repeat(50)).repeat(4000);
  const parts=Sync.splitPlain(text);
  assert.ok(parts.length>1);
  assert.equal(parts.join(""),text);
  const local={records:[{type:"conversation",id:"demo:c",provider:"generic",source_id:"c",active_leaf:null,title:"Demo"}],deleted:[JSON.stringify(["conversation","demo:c"])]};
  const remote={records:[{type:"conversation",id:"demo:c",provider:"generic",source_id:"c",active_leaf:null,title:"Demo"}],deleted:[]};
  const merged=Sync.mergeStates(local,remote);
  assert.equal(merged.records.length,0);
});
test("sync URL helper rejects remote http and keeps an empty default",()=>{
  assert.throws(()=>Sync.normalizeUrl("http://example.com"));
  assert.equal(Sync.normalizeUrl("http://127.0.0.1:8787"),"http://127.0.0.1:8787");
  assert.equal(Sync.normalizeUrl("https://sync.example.com/path"),"https://sync.example.com");
  assert.equal(Sync.validUsername("device-b"),true);
  assert.equal(Sync.validUsername("no"),false);
  assert.match(Sync.explainError(Error("Failed to fetch")),/Can't reach the sync server/);
  assert.match(Sync.explainError(Error("Invalid username")),/hyphens/);
});
test("sync merge takes newer remote records when local is unchanged and keeps approval",()=>{
  const memory=(value,status="approved")=>({type:"memory",id:"color",subject_key:"lamp.color",scope:"studio",value,status,source_ids:["demo:c:a"]});
  const conversation={type:"conversation",id:"demo:c",provider:"generic",source_id:"c",active_leaf:"demo:c:a",title:"Demo"};
  const message={type:"message",id:"demo:c:a",conversation_id:"demo:c",source_id:"a",parent_id:null,role:"user",created_at:null,parts:[{kind:"text",text:"Blue lamp"}]};
  const baseState={records:[conversation,message,memory("green")],deleted:[]};
  const local={records:[conversation,message,memory("green")],deleted:[]};
  const remote={records:[conversation,message,memory("blue")],deleted:[]};
  const prints=Object.fromEntries(baseState.records.map(r=>[JSON.stringify([r.type,r.id]),Sync.fingerprint(r)]));
  const merged=Sync.mergeStates(local,remote,{records:prints,deleted:[]});
  assert.equal(merged.records.find(r=>r.id==="color").value,"blue");
  assert.equal(merged.records.find(r=>r.id==="color").status,"approved");
  const conflict=Sync.mergeStates(
    {records:[conversation,message,memory("local")],deleted:[]},
    {records:[conversation,message,memory("remote")],deleted:[]},
    {records:prints,deleted:[]}
  );
  assert.equal(conflict.conflicts.length,1);
  assert.equal(conflict.records.filter(r=>r.type==="memory").length,2);
  assert.equal(conflict.records.some(r=>r.value==="local"),true);
  assert.equal(conflict.records.some(r=>r.value==="remote"&&r.status==="pending"),true);
});

test("search folds accents, includes memories and groups conversations",()=>{
  const accented=P.merge(P.empty(),[
    {...conv,title:"Café notes",provider:"generic",active_leaf:"demo:c:a"},
    {...msg("a",null),parts:[{kind:"text",text:"Crème brûlée"}]}
  ]).next;
  const withMemory=P.approve(accented,{...fact,value:"creme",source_ids:["demo:c:a"]});
  assert.equal(v.search(P.rows(withMemory.records),"creme brulee").length,1);
  const found=P.searchArchive(withMemory.records,"creme");
  assert.equal(found.messages.length,1);
  assert.equal(found.memories.length,1);
  assert.equal(found.groups[0].title,"Café notes");
  assert.equal(P.searchArchive(withMemory.records,"creme",{provider:"claude"}).messages.length,0);
  assert.equal(P.searchArchive(withMemory.records,"",( {conversation:"demo:c"} )).messages.length,1);
});
test("auto-lock helper waits for idle time or a hidden page",()=>{
  assert.equal(v.shouldLock({now:1000,last:0,minutes:15,hidden:false,lockHidden:false,unlocked:true}),false);
  assert.equal(v.shouldLock({now:15*60*1000,last:0,minutes:15,hidden:false,lockHidden:false,unlocked:true}),true);
  assert.equal(v.shouldLock({now:1000,last:0,minutes:0,hidden:true,lockHidden:true,unlocked:true}),true);
  assert.equal(v.shouldLock({now:1000,last:0,minutes:15,hidden:true,lockHidden:true,unlocked:false}),false);
});
test("error helper names file, size, passphrase and stale-tab failures",()=>{
  assert.match(v.explainError(Error("Choose a file up to 30 MiB")),/30 MiB/);
  assert.match(v.explainError(Error("Unsupported or mixed format")),/not supported/);
  assert.match(v.explainError(Error("Use at least 12 characters")),/12 characters/);
  assert.match(v.explainError(Error("Local save unavailable or changed")),/Another tab/);
  assert.match(v.explainError({name:"OperationError",message:"operation failed"}),/Wrong passphrase/);
  assert.equal(v.explainError(Error("secret lamp text\nprivate"),"No changes made."),"No changes made.");
});
test("ChatGPT import keeps voice, code and separate thought turns",()=>{
  const data=[{id:"voice",title:"Voice",current_node:"code",mapping:{
    root:{message:null},
    spoken:{parent:"root",message:{author:{role:"user"},create_time:1,content:{content_type:"multimodal_text",parts:[{content_type:"audio_transcription",text:"Spoken question"}]}}},
    hidden:{parent:"spoken",message:{author:{role:"assistant"},create_time:2,content:{content_type:"thoughts",thoughts:[{summary:"Plan",content:"Hidden plan"}]}}},
    code:{parent:"hidden",message:{author:{role:"assistant"},create_time:3,content:{content_type:"code",language:"python",text:"print(1)"}}}
  }}];
  const rows=P.rows(I.provider(data).records);
  assert.equal(rows.some(r=>r.text.includes("Spoken question")),true);
  assert.equal(rows.some(r=>r.role==="thought"&&r.text.includes("Hidden plan")),true);
  assert.equal(rows.some(r=>r.text.includes("print(1)")),true);
  assert.equal(rows.find(r=>r.role==="thought").text.includes("print(1)"),false);
});
test("Gemini activity keeps answers and mixed Takeout files keep Gemini rows",()=>{
  const mixed=[
    {header:"YouTube",title:"Watched a clip",time:"2025-01-01T00:00:00Z"},
    {header:"Gemini Apps",title:"Prompted Choose a color",time:"2025-01-01T00:00:01Z",safeHtmlItem:[{html:"<p>Blue &amp; green</p>"}]}
  ];
  const parsed=I.provider(mixed);
  const rows=P.rows(parsed.records);
  assert.equal(parsed.skipped,1);
  assert.equal(rows[0].text,"Choose a color");
  assert.equal(rows[1].role,"assistant");
  assert.equal(rows[1].text.includes("Blue & green"),true);
});
test("generated IDs use content hashes so overlapping exports do not collide",()=>{
  const first=I.provider([{role:"user",content:"alpha"},{role:"assistant",content:"beta"}]);
  const overlap=I.provider([{role:"assistant",content:"beta"},{role:"user",content:"gamma"}]);
  const merged=P.merge(P.merge(P.empty(),first.records).next,overlap.records);
  assert.equal(P.rows(merged.next.records).map(r=>r.text).sort().join(","),"alpha,beta,gamma");
  assert.equal(P.rows(merged.next.records).filter(r=>r.text==="beta").length,1);
});
test("exact restore keeps approvals and bulk approval accepts pending items",async()=>{
  const approved=P.approve(P.approve(seeded(),fact),profile);
  const box=await v.encrypt(P.snapshot(approved),"synthetic passphrase");
  const imported=await I.read(JSON.stringify(box),"synthetic passphrase");
  assert.equal(imported.encrypted,true);
  const reviewed=P.merge(P.empty(),imported.records).next;
  assert.equal(P.retrieve(reviewed.records,"studio").memories.length,0);
  const exact=P.merge(P.empty(),imported.exact.records,{keepApprovals:true}).next;
  assert.deepEqual(P.retrieve(exact.records,"studio").memories,[{key:"lamp.color",value:"green"}]);
  const bulk=P.approveAll(reviewed);
  assert.equal(P.retrieve(bulk.records,"studio").profile.tone,"concise");
});
test("deleting a conversation compact deletion history and blocks reimport",()=>{
  const start=P.merge(P.empty(),records).next;
  const removed=P.forgetConversation(start,"demo:c");
  assert.equal(removed.records.length,0);
  assert.equal(removed.deleted.includes(JSON.stringify(["conversation","demo:c"])),true);
  assert.equal(removed.deleted.some(item=>item.includes("demo:c:a")),false);
  const again=P.merge(removed,records);
  assert.equal(again.next.records.length,0);
  assert.ok(again.blocked>=1);
});
test("unknown record fields are stripped and duplicate approvals are rejected",()=>{
  const cleaned=P.validate([{...conv,extra:"nope"},...records.slice(1)]);
  assert.equal("extra" in cleaned[0],false);
  const approved=P.approve(P.approve(seeded(),fact),profile);
  assert.throws(()=>P.validate([...approved.records,{...fact,id:"other",status:"approved"}]));
});
function crc32(buf){
  let check=-1;
  for(const b of buf){check^=b;for(let i=0;i<8;i++)check=(check>>>1)^((check&1)?0xedb88320:0);}
  return ~check>>>0;
}
function storedZip(files){
  const locals=[],centrals=[];
  let offset=0;
  for(const file of files){
    const name=Buffer.from(file.name),data=Buffer.from(file.data),crc=crc32(data);
    const local=Buffer.alloc(30+name.length);
    local.writeUInt32LE(0x04034b50,0);local.writeUInt16LE(20,4);local.writeUInt16LE(0,6);local.writeUInt16LE(0,8);
    local.writeUInt32LE(crc,14);local.writeUInt32LE(data.length,18);local.writeUInt32LE(data.length,22);local.writeUInt16LE(name.length,26);
    name.copy(local,30);
    const central=Buffer.alloc(46+name.length);
    central.writeUInt32LE(0x02014b50,0);central.writeUInt16LE(20,4);central.writeUInt16LE(20,6);central.writeUInt16LE(0,8);
    central.writeUInt32LE(crc,16);central.writeUInt32LE(data.length,20);central.writeUInt32LE(data.length,24);central.writeUInt16LE(name.length,28);
    central.writeUInt32LE(offset,42);name.copy(central,46);
    locals.push(local,data);centrals.push(central);offset+=local.length+data.length;
  }
  const dir=Buffer.concat(centrals),end=Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(files.length,8);end.writeUInt16LE(files.length,10);
  end.writeUInt32LE(dir.length,12);end.writeUInt32LE(offset,16);
  return Buffer.concat([...locals,dir,end]);
}
test("ZIP imports ignore nested archives and read multiple conversation files",async()=>{
  const zip=storedZip([
    {name:"export/conversations.json",data:JSON.stringify(fixture("chatgpt"))},
    {name:"export/conversations-001.json",data:JSON.stringify(fixture("claude"))},
    {name:"export/nested.zip",data:"PK fake"},
    {name:"export/file-attachment.bin",data:"binary"}
  ]);
  const loaded=await I.load(new Blob([zip]));
  assert.equal(P.rows(loaded.records).length,5);
  await assert.rejects(I.unzip(storedZip([{name:"../conversations.json",data:"[]"}])));
});
test("encrypted import without a passphrase asks for one",async()=>{
  const box=await v.encrypt(P.snapshot(seeded()),"synthetic passphrase");
  await assert.rejects(I.read(JSON.stringify(box),""),/passphrase/i);
});

