const test=require("node:test"),assert=require("node:assert/strict"),v=require("./vault");
const sample=[{id:"1",title:"Demo",role:"user",text:"Blue lamp",parent:null,time:0}];
test("portable round trip",()=>assert.deepEqual(v.parse({format:"memory-vault",version:1,messages:sample}).rows,sample));
test("invalid and duplicate IDs",()=>{assert.throws(()=>v.validate([{}]));assert.throws(()=>v.validate([...sample,...sample]))});
test("import branches and unsupported parts",()=>{const r=v.parse([{id:"c",mapping:{a:{message:{content:{parts:["hello",{}]}}},b:{parent:"a",message:{content:{parts:["world"]}}}}}]);assert.equal(r.skipped,1);assert.equal(r.rows[1].parent,"a")});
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
