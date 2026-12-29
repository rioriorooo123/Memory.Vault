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
  assert.deepEqual(P.rows(log.records).map(r=>r.role),["activity"]);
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
  assert.deepEqual(P.rows(r.records),sample);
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
});
