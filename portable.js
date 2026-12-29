(function(root){
"use strict";
const MAX_BYTES=20*1024*1024, MAX_RECORDS=10000;
const bytes=s=>new TextEncoder().encode(s).length;
const id=x=>typeof x==="string"&&x.trim()!==""&&x.length<=2048;
const list=a=>Array.isArray(a)&&a.every(x=>typeof x==="string");
const review=r=>r.type==="memory"||r.type==="profile";
const key=r=>JSON.stringify([r.type,r.id]);
const counts=records=>{
  const c={conversations:0,messages:0,memories:0,profiles:0};
  for(const r of records)c[r.type==="memory"?"memories":r.type+"s"]++;
  return c;
};
function restoreProfile(p){
  if(p?.type!=="profile"||!id(p.id)||!Number.isSafeInteger(p.version)||p.version<1||
    !id(p.tone)||!list(p.examples)||!list(p.boundaries))throw Error("Invalid profile");
  return {type:"profile",id:p.id,version:p.version,tone:p.tone,examples:[...p.examples],boundaries:[...p.boundaries]};
}
function validate(records){
  if(!Array.isArray(records)||records.length>MAX_RECORDS)throw Error("Too many records");
  const conversations=new Map(),messages=new Map(),seen=new Set();
  for(const r of records){
    if(!r||!id(r.id)||seen.has(key(r)))throw Error("Invalid or duplicate record ID");
    seen.add(key(r));
    if(r.type==="conversation"){
      if(!id(r.provider)||!id(r.source_id)||(r.title!==undefined&&typeof r.title!=="string"))throw Error("Invalid conversation");
      conversations.set(r.id,r);
    }else if(r.type==="message"){
      if((r.legacy_title!==undefined&&typeof r.legacy_title!=="string")||!id(r.conversation_id)||!id(r.source_id)||!id(r.role)||
        !(r.parent_id===null||id(r.parent_id))||!(r.created_at===null||Number.isFinite(r.created_at))||
        !Array.isArray(r.parts)||!r.parts.every(p=>p?.kind==="text"&&typeof p.text==="string"))throw Error("Invalid message");
      messages.set(r.id,r);
    }else if(review(r)){
      if((r.status!==undefined&&!["pending","approved"].includes(r.status))||(r.scope!==undefined&&!id(r.scope)))throw Error("Invalid approval or scope");
      if(r.type==="profile")restoreProfile(r);
      else if(!id(r.scope)||!id(r.subject_key)||typeof r.value!=="string"||!r.value.trim()||
        !Array.isArray(r.source_ids)||!r.source_ids.every(id))throw Error("Invalid memory");
    }else throw Error("Unsupported record type");
  }
  for(const m of messages.values()){
    if(!conversations.has(m.conversation_id))throw Error("Missing conversation");
    if(m.parent_id!==null&&messages.get(m.parent_id)?.conversation_id!==m.conversation_id)throw Error("Invalid parent");
  }
  for(const c of conversations.values())if(c.active_leaf!==null&&messages.get(c.active_leaf)?.conversation_id!==c.id)throw Error("Invalid active leaf");
  for(const r of records)if(r.type==="memory"&&r.source_ids.some(x=>!messages.has(x)))throw Error("Missing memory source");
  const done=new Set();
  for(const m of messages.values()){
    const path=new Set();let node=m.id;
    while(node!==null&&!done.has(node)){
      if(path.has(node))throw Error("Parent cycle");
      path.add(node);node=messages.get(node).parent_id;
    }
    for(const x of path)done.add(x);
  }
  return records;
}
function parsePortable(input){
  if(typeof input!=="string"||input.length>MAX_BYTES||bytes(input)>MAX_BYTES)throw Error("Invalid or oversized input");
  const lines=input.trim().split(/\r?\n/,MAX_RECORDS+2);
  if(lines.length>MAX_RECORDS+1)throw Error("Too many records");
  const [manifest,...records]=lines.map(line=>JSON.parse(line));
  if(manifest?.type!=="manifest"||manifest.schema_version!==1||!id(manifest.archive_id))throw Error("Unsupported manifest");
  validate(records);
  for(const [k,n] of Object.entries(counts(records))){
    const optional=k==="memories"||k==="profiles";
    if(optional&&manifest.counts?.[k]===undefined)continue;
    if(manifest.counts?.[k]!==n)throw Error("Count mismatch");
  }
  return {manifest,records};
}
function portable(records){
  validate(records);
  const manifest={type:"manifest",schema_version:1,archive_id:crypto.randomUUID(),counts:counts(records)};
  const text=[manifest,...records].map(r=>JSON.stringify(r)).join("\n")+"\n";
  if(bytes(text)>MAX_BYTES)throw Error("Archive exceeds 20 MiB");
  return text;
}
function rows(records){
  const titles=new Map(records.filter(r=>r.type==="conversation").map(r=>[r.id,r.title||r.source_id]));
  return records.filter(r=>r.type==="message").map(r=>({
    id:r.id,title:r.legacy_title??titles.get(r.conversation_id),role:r.role,text:r.parts.map(p=>p.text).join("\n"),
    parent:r.parent_id,time:r.created_at??0
  }));
}
const toRows=input=>rows(parsePortable(input).records);
const empty=()=>({records:[],deleted:[]});
function snapshot(state){
  validate(state.records);
  if(!list(state.deleted)||state.deleted.length>20000)throw Error("Invalid deletion history");
  const text=JSON.stringify({version:2,records:state.records,deleted:state.deleted});
  if(bytes(text)>MAX_BYTES)throw Error("Archive exceeds 20 MiB");
  portable(state.records);
  return text;
}
function restore(text){
  const {version,records,deleted}=JSON.parse(text);
  if(version!==2)throw Error("Unknown snapshot");
  snapshot({records,deleted});
  return {records,deleted};
}
function survivingAncestor(start,original,ids){
  let node=start;const seen=new Set();
  while(node!==null&&!ids.has(node)){
    if(seen.has(node))return null;
    seen.add(node);
    node=original.get(node)?.parent_id??null;
  }
  return node!==null&&ids.has(node)?node:null;
}
function fallbackLeaf(messages){
  if(!messages.length)return null;
  const leaves=messages.filter(m=>!messages.some(child=>child.parent_id===m.id));
  return (leaves.at(-1)??messages.at(-1)).id;
}
// A deleted message cannot leave an invalid parent, active branch or derived fact.
function prune(records,deleted){
  const original=new Map(records.filter(r=>r.type==="message").map(r=>[r.id,r]));
  const kept=records.filter(r=>!deleted.has(key(r)));
  const ids=new Set(kept.filter(r=>r.type==="message").map(r=>r.id));
  const repaired=kept.filter(r=>r.type!=="memory"||r.source_ids.every(x=>ids.has(x))).map(r=>{
    if(r.type==="message"&&r.parent_id!==null&&!ids.has(r.parent_id))return {...r,parent_id:survivingAncestor(r.parent_id,original,ids)};
    return r;
  });
  const byConversation=new Map();
  for(const r of repaired)if(r.type==="message"){
    if(!byConversation.has(r.conversation_id))byConversation.set(r.conversation_id,[]);
    byConversation.get(r.conversation_id).push(r);
  }
  return repaired.map(r=>{
    if(r.type!=="conversation"||r.active_leaf===null||ids.has(r.active_leaf))return r;
    const nextLeaf=survivingAncestor(r.active_leaf,original,ids)??fallbackLeaf(byConversation.get(r.id)??[]);
    return {...r,active_leaf:nextLeaf};
  });
}
function forget(state,r){
  const deleted=new Set([...state.deleted,key(r)]);
  for(const x of state.records)if(r.type==="message"&&x.type==="memory"&&x.source_ids.includes(r.id))deleted.add(key(x));
  const next={records:prune(state.records,deleted),deleted:[...deleted]};
  snapshot(next);
  return next;
}
function approve(state,item){
  // One current value per scope/key and one current voice per scope.
  let next=state;
  for(const r of state.records)if(r.type===item.type&&r.scope===item.scope&&r.id!==item.id&&
    r.status==="approved"&&(r.type==="profile"||r.subject_key===item.subject_key))next=forget(next,r);
  next={...next,records:[...next.records.filter(r=>key(r)!==key(item)),{...item,status:"approved"}]};
  snapshot(next);
  return next;
}
function merge(state,incoming){
  validate(incoming);
  const map=new Map(state.records.map(r=>[key(r),r]));
  const deleted=new Set(state.deleted);
  const candidates=prune(incoming,deleted);
  let added=0,duplicates=0,conflicts=0,updated=0;
  const comparable=r=>JSON.stringify({...r,...(review(r)?{status:"pending"}:{})},
    (_,value)=>value&&typeof value==="object"&&!Array.isArray(value)
      ?Object.fromEntries(Object.keys(value).sort().map(k=>[k,value[k]])):value);
  const conversationMeta=r=>JSON.stringify({provider:r.provider,source_id:r.source_id});
  const pendingMeta=[];
  for(const r of candidates){
    const x=review(r)?{...r,scope:r.scope??"default",status:"pending"}:r;
    const old=map.get(key(x));
    if(!old){map.set(key(x),x);added++;}
    else if(comparable(old)===comparable(x))duplicates++;
    else if(x.type==="conversation"&&old.type==="conversation"&&conversationMeta(old)===conversationMeta(x))pendingMeta.push(x);
    else conflicts++;
  }
  const messageIds=new Set([...map.values()].filter(r=>r.type==="message").map(r=>r.id));
  for(const x of pendingMeta){
    const old=map.get(key(x));
    const title=typeof x.title==="string"?x.title:old.title;
    const active_leaf=x.active_leaf===null||messageIds.has(x.active_leaf)?x.active_leaf:old.active_leaf;
    const nextConversation={...old,title,active_leaf};
    if(comparable(old)===comparable(nextConversation))duplicates++;
    else{map.set(key(x),nextConversation);updated++;}
  }
  const next={records:[...map.values()],deleted:state.deleted};
  snapshot(next);
  return {next,added,duplicates,conflicts,updated,blocked:incoming.length-candidates.length};
}
function retrieve(records,scope,query="",budget=4096){
  const terms=query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const out={profile:null,memories:[]};
  const fits=x=>bytes(JSON.stringify(x))<=budget;
  if(!fits(out))throw Error("Context budget too small");
  const active=records.filter(r=>review(r)&&r.status==="approved"&&r.scope===scope);
  const p=active.find(r=>r.type==="profile");
  if(p&&fits({...out,profile:restoreProfile(p)}))out.profile=restoreProfile(p);
  for(const r of active){
    if(r.type!=="memory"||!terms.every(t=>(r.subject_key+" "+r.value).toLowerCase().includes(t)))continue;
    out.memories.push({key:r.subject_key,value:r.value});
    if(!fits(out))out.memories.pop();
  }
  return out;
}
function importClaude(data,namespace){
  const {records,skipped,format}=(root.Imports||require("./imports")).provider(data,namespace);
  if(format!=="Claude"||!id(namespace))throw Error("Invalid Claude export");
  return {rows:rows(records),skipped};
}
const api={importClaude,id,bytes,parsePortable,toRows,rows,restoreProfile,portable,validate,review,empty,snapshot,restore,merge,forget,approve,retrieve};
if(typeof module!=="undefined")module.exports=api;else root.Portable=api;
})(globalThis);
