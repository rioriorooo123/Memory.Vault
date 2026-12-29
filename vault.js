(function(root){
"use strict";
const cryptoApi=globalThis.crypto||require("node:crypto").webcrypto;
const enc=new TextEncoder(),dec=new TextDecoder("utf-8",{fatal:true});
const LIMIT=20*1024*1024;
function validate(rows){if(!Array.isArray(rows))throw Error("Expected messages array");const ids=new Set();return rows.map(r=>{if(!r||!["id","title","role","text"].every(k=>typeof r[k]==="string")||!r.id||ids.has(r.id))throw Error("Invalid or duplicate message ID");ids.add(r.id);return {id:r.id,title:r.title,role:r.role,text:r.text,parent:typeof r.parent==="string"?r.parent:null,time:Number.isFinite(r.time)?r.time:0}})}
function parse(j){if(j?.format==="memory-vault"&&j.version===1)return {rows:validate(j.messages),skipped:0};if(!Array.isArray(j))throw Error("Unsupported JSON format");let rows=[],skipped=0;for(const c of j){if(!c||typeof c.id!=="string"||!c.mapping||typeof c.mapping!=="object")throw Error("Invalid conversation");for(const [id,n] of Object.entries(c.mapping)){const m=n?.message;if(!m)continue;const parts=m.content?.parts;if(!Array.isArray(parts)){skipped++;continue}skipped+=parts.filter(p=>typeof p!=="string").length;const text=parts.filter(p=>typeof p==="string").join("\n");if(text)rows.push({id:JSON.stringify([c.id,id]),title:String(c.title||"Untitled"),role:String(m.author?.role||"unknown"),text,parent:n.parent?JSON.stringify([c.id,n.parent]):null,time:m.create_time})}}return {rows:validate(rows),skipped}}
function merge(a,b){const map=new Map(validate(a).map(r=>[r.id,r]));let conflicts=0;for(const r of validate(b)){if(map.has(r.id)){if(JSON.stringify(map.get(r.id))!==JSON.stringify(r))conflicts++}else map.set(r.id,r)}return {rows:[...map.values()],conflicts}}
function fold(text){
  return String(text??"").normalize("NFD").replace(/\p{M}+/gu,"").toLowerCase();
}
function search(rows,q){
  const terms=fold(q).trim().split(/\s+/).filter(Boolean);
  if(!terms.length)return rows;
  const titleTerms=new Map();
  return rows.filter(r=>{
    if(!titleTerms.has(r.title)){
      const title=fold(r.title);
      titleTerms.set(r.title,terms.filter(term=>!title.includes(term)));
    }
    const body=fold(r.text);
    return titleTerms.get(r.title).every(t=>body.includes(t));
  });
}
function shouldLock({now,last,minutes,hidden,lockHidden,unlocked}){
  if(!unlocked)return false;
  if(lockHidden&&hidden)return true;
  if(!Number.isFinite(minutes)||minutes<=0)return false;
  return now-last>=minutes*60*1000;
}
function explainError(err,fallback="No changes made."){
  const message=typeof err?.message==="string"?err.message:"";
  const map=[
    [/Choose a file up to 30 MiB|File too large/i,"This file is larger than the 30 MiB limit."],
    [/Decoded input too large|Archive exceeds 20 MiB/i,"Decoded content is larger than the 20 MiB working limit."],
    [/Too many records/i,"This archive has more than 10,000 records."],
    [/Use at least 12 characters/i,"Enter a passphrase of at least 12 characters."],
    [/Invalid encrypted archive|Invalid encryption metadata|Unknown snapshot|Expected legacy backup/i,"This encrypted file is damaged or uses an unsupported version."],
    [/Unsupported or mixed format|Unknown export|Unsupported JSON format|Unsupported record type|Unexpected token|unexpected keyword|Unexpected identifier|is not valid JSON|JSON\.parse|JSON Parse error|Invalid or unexpected/i,"This file type or export shape is not supported."],
    [/Invalid or unsupported ZIP/i,"This ZIP is damaged, encrypted, or does not contain a supported conversation file."],
    [/Local save unavailable or changed|Storage blocked/i,"Another tab changed the local save. Unlock the latest save before writing again."],
    [/Empty session/i,"There is nothing in this session to save."],
    [/Missing passphrase|Enter a passphrase/i,"Enter the passphrase before continuing."],
    [/Read cancelled/i,"File reading was cancelled."],
    [/Duplicate approved memory|Duplicate approved profile/i,"This archive has more than one approved value for the same key or profile."],
    [/Invalid deletion history/i,"Deletion history is too large to save. Delete whole conversations to compact it."]
  ];
  for(const [pattern,text] of map)if(pattern.test(message))return text;
  if(/operation-specific|decrypt|cipher|passphrase/i.test(message)||err?.name==="OperationError")return "Wrong passphrase or damaged encrypted file.";
  if(message&&message.length<120&&!/[\n\r]/.test(message)&&!/secret|password|BEGIN /i.test(message))return message;
  return fallback;
}
const b64=a=>{let s="";for(let i=0;i<a.length;i+=8192)s+=String.fromCharCode(...a.subarray(i,i+8192));return btoa(s)},un=s=>Uint8Array.from(atob(s),x=>x.charCodeAt(0));
// Feed typed arrays straight to the codec. WebKit can route Blob reads through
// its networking process, even for bytes already held in memory.
async function transform(a,zip,codec="gzip"){
  let offset=0;
  const input=new ReadableStream({
    pull(controller){
      if(offset>=a.byteLength){controller.close();return;}
      const end=Math.min(a.byteLength,offset+65536);
      controller.enqueue(a.subarray(offset,end));
      offset=end;
    }
  });
  const stream=zip?new CompressionStream("gzip"):new DecompressionStream(codec);
  const reader=input.pipeThrough(stream).getReader();
  const chunks=[];
  let size=0;
  try{
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>LIMIT)throw Error("Archive exceeds 20 MiB");
      chunks.push(value);
    }
    const bytes=new Uint8Array(size);
    let index=0;
    for(const chunk of chunks){bytes.set(chunk,index);index+=chunk.byteLength;}
    return bytes;
  }finally{
    await reader.cancel();
  }
}
function passphraseStrength(p){
  if(typeof p!=="string"||p.length<12)return "short";
  const unique=new Set(p).size;
  if(unique<=2)return "weak";
  if(/^(.)\1+$/.test(p))return "weak";
  if(/^(.{1,4})\1+$/.test(p))return "weak";
  const lower=p.toLowerCase();
  const sequences=["01234567890123456789","abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz","qwertyuiopasdfghjklzxcvbnm"];
  if(sequences.some(seq=>seq.includes(lower)||[...seq].reverse().join("").includes(lower)))return "weak";
  return "ok";
}
async function key(p,s){if(typeof p!=="string"||p.length<12)throw Error("Use at least 12 characters");const k=await cryptoApi.subtle.importKey("raw",enc.encode(p),"PBKDF2",false,["deriveKey"]);return cryptoApi.subtle.deriveKey({name:"PBKDF2",salt:s,iterations:600000,hash:"SHA-256"},k,{name:"AES-GCM",length:256},false,["encrypt","decrypt"])}
async function encrypt(text,p,version=2) {
  const raw=enc.encode(text);
  if(raw.length>LIMIT)throw Error("Archive exceeds 20 MiB");
  const salt=cryptoApi.getRandomValues(new Uint8Array(16));
  const iv=cryptoApi.getRandomValues(new Uint8Array(12));
  const data=await cryptoApi.subtle.encrypt({
    name:"AES-GCM",iv,additionalData:enc.encode("memory-vault:"+version)
  },await key(p,salt),await transform(raw,true));
  return {format:"memory-vault-encrypted",version,salt:b64(salt),iv:b64(iv),data:b64(new Uint8Array(data))};
}
async function decrypt(j,p) {
  if(j?.format!=="memory-vault-encrypted"||![1,2].includes(j.version)||
     typeof j.data!=="string"||j.data.length>30*1024*1024||
     typeof j.salt!=="string"||j.salt.length!==24||
     typeof j.iv!=="string"||j.iv.length!==16)throw Error("Invalid encrypted archive");
  const salt=un(j.salt),iv=un(j.iv),data=un(j.data);
  if(salt.length!==16||iv.length!==12||data.length<16||
     b64(salt)!==j.salt||b64(iv)!==j.iv||b64(data)!==j.data)throw Error("Invalid encryption metadata");
  const raw=await cryptoApi.subtle.decrypt({
    name:"AES-GCM",iv,additionalData:enc.encode("memory-vault:"+j.version)
  },await key(p,salt),data);
  return dec.decode(await transform(new Uint8Array(raw),false));
}
async function seal(rows,p) {
  return encrypt(JSON.stringify({format:"memory-vault",version:1,messages:validate(rows)}),p,1);
}
async function open(j,p) {
  if(j?.version!==1)throw Error("Expected legacy backup");
  return parse(JSON.parse(await decrypt(j,p))).rows;
}
const api={parse,validate,merge,search,fold,shouldLock,explainError,seal,open,encrypt,decrypt,transform,passphraseStrength};
if(typeof module!=="undefined")module.exports=api;else root.Vault=api;
})(globalThis);
