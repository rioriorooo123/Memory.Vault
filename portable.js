"use strict";
// Experimental portable JSONL validator. No network or persistent writes.
const MAX_BYTES=20*1024*1024, MAX_RECORDS=10000;
function parsePortable(input){
  if(typeof input!=="string"||input.length>MAX_BYTES||new TextEncoder().encode(input).length>MAX_BYTES)throw Error("Invalid or oversized input");
  const lines=input.trim().split(/\r?\n/);
  if(lines.length>MAX_RECORDS+1)throw Error("Too many records");
  const [manifest,...records]=lines.map(line=>JSON.parse(line));
  if(manifest?.type!=="manifest"||manifest.schema_version!==1||typeof manifest.archive_id!=="string"||!manifest.archive_id)throw Error("Unsupported manifest");
  const conversations=new Map(),messages=new Map();
  const validId=x=>typeof x==="string"&&x.length>0&&x.length<=2048;
  for(const r of records){
    if(!r||!validId(r.id))throw Error("Invalid record ID");
    if(r.type==="conversation"){
      if(conversations.has(r.id)||!validId(r.provider)||!validId(r.source_id))throw Error("Invalid conversation");
      conversations.set(r.id,r);
    }else if(r.type==="message"){
      if(messages.has(r.id)||!validId(r.conversation_id)||!validId(r.source_id)||!validId(r.role)||!(r.parent_id===null||validId(r.parent_id))||!(r.created_at===null||Number.isFinite(r.created_at))||!Array.isArray(r.parts)||!r.parts.every(p=>p?.kind==="text"&&typeof p.text==="string"))throw Error("Invalid message");
      messages.set(r.id,r);
    }else throw Error("Unsupported record type");
  }
  if(manifest.counts?.conversations!==conversations.size||manifest.counts?.messages!==messages.size)throw Error("Count mismatch");
  for(const m of messages.values()){
    if(!conversations.has(m.conversation_id))throw Error("Missing conversation");
    if(m.parent_id!==null&&messages.get(m.parent_id)?.conversation_id!==m.conversation_id)throw Error("Invalid parent");
  }
  for(const c of conversations.values())if(c.active_leaf!==null&&messages.get(c.active_leaf)?.conversation_id!==c.id)throw Error("Invalid active leaf");
  const done=new Set();
  for(const m of messages.values()){
    const path=new Set();let id=m.id;
    while(id!==null&&!done.has(id)){
      if(path.has(id))throw Error("Parent cycle");
      path.add(id);id=messages.get(id).parent_id;
    }
    for(const id of path)done.add(id);
  }
  return {manifest,records};
}

function toRows(input){
 const {records}=parsePortable(input);
 const titles=new Map(records.filter(r=>r.type==="conversation").map(r=>[r.id,r.title||r.source_id]));
 return records.filter(r=>r.type==="message").map(r=>({id:r.id,title:titles.get(r.conversation_id),role:r.role,text:r.parts.map(p=>p.text).join("\n"),parent:r.parent_id,time:r.created_at??0}));
}
function importClaude(data,namespace){
 if(!Array.isArray(data)||typeof namespace!=="string"||!namespace)throw Error("Expected Claude conversation array and source namespace");
 const rows=[];let skipped=0;
 for(const c of data){
  if(typeof c?.uuid!=="string"||!Array.isArray(c.chat_messages))throw Error("Unsupported Claude export");
  let parent=null;
  for(const m of c.chat_messages){
   if(typeof m?.uuid!=="string"||!["human","assistant"].includes(m.sender))throw Error("Invalid Claude message");
   const id=JSON.stringify(["claude",namespace,c.uuid,m.uuid]);
   if(typeof m.text!=="string"){skipped++;continue}
   rows.push({id,title:typeof c.name==="string"?c.name:"Untitled",role:m.sender==="human"?"user":"assistant",text:m.text,parent,time:Number.isFinite(Date.parse(m.created_at))?Date.parse(m.created_at)/1000:0});parent=id;
  }
 }
 return {rows,skipped};
}
function restoreProfile(p){
 if(p?.type!=="profile"||typeof p.id!=="string"||!p.id||!Number.isSafeInteger(p.version)||p.version<1||typeof p.tone!=="string"||!Array.isArray(p.examples)||!p.examples.every(x=>typeof x==="string")||!Array.isArray(p.boundaries)||!p.boundaries.every(x=>typeof x==="string"))throw Error("Invalid profile");
 return {type:"profile",id:p.id,version:p.version,tone:p.tone,examples:[...p.examples],boundaries:[...p.boundaries]};
}
const portableApi={parsePortable,toRows,importClaude,restoreProfile};
if(typeof module!=="undefined")module.exports=portableApi;else globalThis.Portable=portableApi;

