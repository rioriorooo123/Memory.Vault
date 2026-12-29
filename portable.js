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
function cleanRecord(r){
  if(r.type==="conversation"){
    const out={type:"conversation",id:r.id,provider:r.provider,source_id:r.source_id,active_leaf:r.active_leaf??null};
    if(typeof r.title==="string")out.title=r.title;
    return out;
  }
  if(r.type==="message"){
    const out={type:"message",id:r.id,conversation_id:r.conversation_id,source_id:r.source_id,parent_id:r.parent_id??null,
      role:r.role,created_at:r.created_at??null,parts:r.parts.map(p=>({kind:"text",text:p.text}))};
    if(typeof r.legacy_title==="string")out.legacy_title=r.legacy_title;
    return out;
  }
  if(r.type==="memory"){
    const out={type:"memory",id:r.id,subject_key:r.subject_key,scope:r.scope,value:r.value,source_ids:[...r.source_ids]};
    if(r.status!==undefined)out.status=r.status;
    return out;
  }
  const out=restoreProfile(r);
  if(r.scope!==undefined)out.scope=r.scope;
  if(r.status!==undefined)out.status=r.status;
  return out;
}
function uniqueApprovals(records){
  const memory=new Map(),profile=new Map();
  for(const r of records){
    if(r.status!=="approved")continue;
    if(r.type==="memory"){
      const slot=JSON.stringify([r.scope,r.subject_key]);
      if(memory.has(slot)&&memory.get(slot)!==r.id)throw Error("Duplicate approved memory");
      memory.set(slot,r.id);
    }else if(r.type==="profile"){
      if(profile.has(r.scope)&&profile.get(r.scope)!==r.id)throw Error("Duplicate approved profile");
      profile.set(r.scope,r.id);
    }
  }
}
function validate(records){
  if(!Array.isArray(records)||records.length>MAX_RECORDS)throw Error("Too many records");
  const conversations=new Map(),messages=new Map(),seen=new Set(),cleaned=[];
  for(const raw of records){
    const r=raw;
    if(!r||!id(r.id)||seen.has(key(r)))throw Error("Invalid or duplicate record ID");
    seen.add(key(r));
    if(r.type==="conversation"){
      if(!id(r.provider)||!id(r.source_id)||(r.title!==undefined&&typeof r.title!=="string")||
        !(r.active_leaf===undefined||r.active_leaf===null||id(r.active_leaf)))throw Error("Invalid conversation");
      conversations.set(r.id,r);
    }else if(r.type==="message"){
      if((r.legacy_title!==undefined&&typeof r.legacy_title!=="string")||!id(r.conversation_id)||!id(r.source_id)||!id(r.role)||
        !(r.parent_id===null||r.parent_id===undefined||id(r.parent_id))||!(r.created_at===null||r.created_at===undefined||Number.isFinite(r.created_at))||
        !Array.isArray(r.parts)||!r.parts.every(p=>p?.kind==="text"&&typeof p.text==="string"))throw Error("Invalid message");
      messages.set(r.id,r);
    }else if(review(r)){
      if((r.status!==undefined&&!["pending","approved"].includes(r.status))||(r.scope!==undefined&&!id(r.scope)))throw Error("Invalid approval or scope");
      if(r.type==="profile")restoreProfile(r);
      else if(!id(r.scope)||!id(r.subject_key)||typeof r.value!=="string"||!r.value.trim()||
        !Array.isArray(r.source_ids)||!r.source_ids.every(id))throw Error("Invalid memory");
    }else throw Error("Unsupported record type");
    cleaned.push(cleanRecord(r));
  }
  for(const m of messages.values()){
    if(!conversations.has(m.conversation_id))throw Error("Missing conversation");
    const parent=m.parent_id??null;
    if(parent!==null&&messages.get(parent)?.conversation_id!==m.conversation_id)throw Error("Invalid parent");
  }
  for(const c of conversations.values()){
    const leaf=c.active_leaf??null;
    if(leaf!==null&&messages.get(leaf)?.conversation_id!==c.id)throw Error("Invalid active leaf");
  }
  for(const r of records)if(r.type==="memory"&&r.source_ids.some(x=>!messages.has(x)))throw Error("Missing memory source");
  const done=new Set();
  for(const m of messages.values()){
    const path=new Set();let node=m.id;
    while(node!==null&&!done.has(node)){
      if(path.has(node))throw Error("Parent cycle");
      path.add(node);node=messages.get(node).parent_id??null;
    }
    for(const x of path)done.add(x);
  }
  uniqueApprovals(cleaned);
  return cleaned;
}
function parsePortable(input){
  if(typeof input!=="string"||input.length>MAX_BYTES||bytes(input)>MAX_BYTES)throw Error("Invalid or oversized input");
  const lines=input.trim().split(/\r?\n/,MAX_RECORDS+2);
  if(lines.length>MAX_RECORDS+1)throw Error("Too many records");
  const [manifest,...records]=lines.map(line=>JSON.parse(line));
  if(manifest?.type!=="manifest"||manifest.schema_version!==1||!id(manifest.archive_id))throw Error("Unsupported manifest");
  const cleaned=validate(records);
  for(const [k,n] of Object.entries(counts(cleaned))){
    const optional=k==="memories"||k==="profiles";
    if(optional&&manifest.counts?.[k]===undefined)continue;
    if(manifest.counts?.[k]!==n)throw Error("Count mismatch");
  }
  return {manifest,records:cleaned};
}
function portable(records){
  const cleaned=validate(records);
  const manifest={type:"manifest",schema_version:1,archive_id:crypto.randomUUID(),counts:counts(cleaned)};
  const text=[manifest,...cleaned].map(r=>JSON.stringify(r)).join("\n")+"\n";
  if(bytes(text)>MAX_BYTES)throw Error("Archive exceeds 20 MiB");
  return text;
}
function rows(records){
  const conversations=new Map(records.filter(r=>r.type==="conversation").map(r=>[r.id,r]));
  return records.filter(r=>r.type==="message").map(r=>{
    const conversation=conversations.get(r.conversation_id);
    return {
      id:r.id,title:r.legacy_title??conversation?.title??conversation?.source_id,role:r.role,text:r.parts.map(p=>p.text).join("\n"),
      parent:r.parent_id,time:r.created_at??0,conversation_id:r.conversation_id,provider:conversation?.provider??"",
      created_at:r.created_at
    };
  });
}
const toRows=input=>rows(parsePortable(input).records);
const empty=()=>({records:[],deleted:[]});
const MAX_DELETED=20000;
function conversationKey(id){return JSON.stringify(["conversation",id]);}
function parseDeletedKey(item){
  try{
    const parsed=JSON.parse(item);
    return Array.isArray(parsed)&&typeof parsed[0]==="string"&&typeof parsed[1]==="string"?parsed:null;
  }catch{return null;}
}
function compactDeleted(deleted,records=[],messageIdsByConversation=null){
  if(!list(deleted))throw Error("Invalid deletion history");
  const unique=[...new Set(deleted)];
  const gone=new Set();
  for(const item of unique){
    const parsed=parseDeletedKey(item);
    if(parsed?.[0]==="conversation")gone.add(parsed[1]);
  }
  const live=new Set((records||[]).filter(r=>r.type==="conversation").map(r=>r.id));
  const dropMessages=new Set();
  if(messageIdsByConversation){
    for(const [conversationId,ids] of messageIdsByConversation){
      if(gone.has(conversationId)&&!live.has(conversationId))for(const id of ids)dropMessages.add(JSON.stringify(["message",id]));
    }
  }
  const compacted=unique.filter(item=>!dropMessages.has(item));
  if(compacted.length>MAX_DELETED)throw Error("Invalid deletion history");
  return compacted;
}
function snapshot(state){
  const records=validate(state.records);
  const deleted=compactDeleted(state.deleted,records);
  const text=JSON.stringify({version:2,records,deleted});
  if(bytes(text)>MAX_BYTES)throw Error("Archive exceeds 20 MiB");
  portable(records);
  return text;
}
function restore(text){
  const {version,records,deleted}=JSON.parse(text);
  if(version!==2)throw Error("Unknown snapshot");
  const cleaned=validate(records);
  const nextDeleted=compactDeleted(deleted,cleaned);
  snapshot({records:cleaned,deleted:nextDeleted});
  return {records:cleaned,deleted:nextDeleted};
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
function blockedRecord(r,deleted){
  if(deleted.has(key(r)))return true;
  if(r.type==="message"&&deleted.has(conversationKey(r.conversation_id)))return true;
  return false;
}
function prune(records,deleted){
  const original=new Map(records.filter(r=>r.type==="message").map(r=>[r.id,r]));
  const kept=records.filter(r=>!blockedRecord(r,deleted));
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
  const next={records:prune(state.records,deleted),deleted:compactDeleted([...deleted],prune(state.records,deleted))};
  snapshot(next);
  return next;
}
function forgetConversation(state,conversationId){
  const conversation=state.records.find(r=>r.type==="conversation"&&r.id===conversationId);
  if(!conversation)throw Error("Missing conversation");
  const messages=state.records.filter(r=>r.type==="message"&&r.conversation_id===conversationId);
  const messageIds=messages.map(m=>m.id);
  const deleted=new Set([...state.deleted,conversationKey(conversationId)]);
  for(const message of messages)deleted.add(key(message));
  for(const x of state.records)if(x.type==="memory"&&x.source_ids.some(id=>messageIds.includes(id)))deleted.add(key(x));
  const records=prune(state.records,deleted);
  const grouped=new Map([[conversationId,messageIds]]);
  const next={records,deleted:compactDeleted([...deleted],records,grouped)};
  snapshot(next);
  return next;
}
function approveAll(state){
  let next=state;
  const pending=state.records.filter(r=>review(r)&&r.status!=="approved");
  for(const item of pending)next=approve(next,{...item,status:"approved"});
  return next;
}
function keepApprovals(records){
  return records.map(r=>review(r)?{...r,status:r.status==="approved"?"approved":"pending"}:r);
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
function reconcileApprovals(records){
  const memory=new Map(),profile=new Map();
  return records.map(r=>{
    if(r.status!=="approved")return r;
    if(r.type==="memory"){
      const slot=JSON.stringify([r.scope,r.subject_key]);
      if(memory.has(slot))return {...r,status:"pending"};
      memory.set(slot,r.id);
    }else if(r.type==="profile"){
      if(profile.has(r.scope))return {...r,status:"pending"};
      profile.set(r.scope,r.id);
    }
    return r;
  });
}
function merge(state,incoming,options={}){
  incoming=validate(incoming);
  const map=new Map(state.records.map(r=>[key(r),r]));
  const deleted=new Set(state.deleted);
  const candidates=prune(incoming,deleted);
  let added=0,duplicates=0,conflicts=0,updated=0;
  const comparable=r=>JSON.stringify({...r,...(review(r)&&!options.keepApprovals?{status:"pending"}:{})},
    (_,value)=>value&&typeof value==="object"&&!Array.isArray(value)
      ?Object.fromEntries(Object.keys(value).sort().map(k=>[k,value[k]])):value);
  const conversationMeta=r=>JSON.stringify({provider:r.provider,source_id:r.source_id});
  const pendingMeta=[];
  for(const r of candidates){
    const x=review(r)?{...r,scope:r.scope??"default",status:options.keepApprovals&&r.status==="approved"?"approved":"pending"}:r;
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
  const records=options.keepApprovals?reconcileApprovals([...map.values()]):[...map.values()];
  const next={records,deleted:compactDeleted(state.deleted,records)};
  snapshot(next);
  return {next,added,duplicates,conflicts,updated,blocked:incoming.length-candidates.length};
}
function fold(text){
  return String(text??"").normalize("NFD").replace(/\p{M}+/gu,"").toLowerCase();
}
function retrieve(records,scope,query="",budget=4096){
  const terms=fold(query).trim().split(/\s+/).filter(Boolean);
  const out={profile:null,memories:[]};
  const fits=x=>bytes(JSON.stringify(x))<=budget;
  if(!fits(out))throw Error("Context budget too small");
  const active=records.filter(r=>review(r)&&r.status==="approved"&&r.scope===scope);
  const p=active.find(r=>r.type==="profile");
  if(p&&fits({...out,profile:restoreProfile(p)}))out.profile=restoreProfile(p);
  for(const r of active){
    if(r.type!=="memory"||!terms.every(t=>fold(r.subject_key+" "+r.value).includes(t)))continue;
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
function searchArchive(records,query="",filters={}){
  const terms=fold(query).trim().split(/\s+/).filter(Boolean);
  const provider=filters.provider||"";
  const conversation=filters.conversation||"";
  const from=filters.from===""||filters.from==null?null:Number(filters.from);
  const to=filters.to===""||filters.to==null?null:Number(filters.to);
  const messageRows=rows(records).filter(r=>{
    if(provider&&r.provider!==provider)return false;
    if(conversation&&r.conversation_id!==conversation)return false;
    if(from!=null&&Number.isFinite(from)&&(r.created_at==null||r.created_at<from))return false;
    if(to!=null&&Number.isFinite(to)&&(r.created_at==null||r.created_at>to))return false;
    if(!terms.length)return true;
    const title=fold(r.title),body=fold(r.text);
    return terms.every(term=>title.includes(term)||body.includes(term));
  });
  const memories=records.filter(r=>r.type==="memory").filter(r=>{
    if(conversation||provider)return false;
    if(!terms.length)return true;
    return terms.every(term=>fold(r.subject_key+" "+r.value+" "+r.scope).includes(term));
  });
  const groups=[];
  const byConversation=new Map();
  for(const row of messageRows){
    if(!byConversation.has(row.conversation_id)){
      const group={conversation_id:row.conversation_id,title:row.title,provider:row.provider,messages:[],memories:[]};
      byConversation.set(row.conversation_id,group);
      groups.push(group);
    }
    byConversation.get(row.conversation_id).messages.push(row);
  }
  if(memories.length)groups.push({conversation_id:"",title:"Saved memories",provider:"",messages:[],memories});
  return {groups,messages:messageRows,memories,total:messageRows.length+memories.length};
}
const api={importClaude,id,bytes,parsePortable,toRows,rows,restoreProfile,portable,validate,review,empty,snapshot,restore,merge,forget,forgetConversation,approve,approveAll,keepApprovals,retrieve,fold,searchArchive,compactDeleted,conversationKey,prune};
if(typeof module!=="undefined")module.exports=api;else root.Portable=api;
})(globalThis);
