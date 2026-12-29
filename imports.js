(function(root){
"use strict";
const P=root.Portable||require("./portable"), V=root.Vault||require("./vault");
const MiB=1024*1024, utf8=b=>new TextDecoder("utf-8",{fatal:true}).decode(b);
const time=x=>Number.isFinite(x)?x:typeof x==="string"&&Number.isFinite(Date.parse(x))?Date.parse(x)/1000:null;
const text=s=>({kind:"text",text:s});
const identity=(...fields)=>JSON.stringify(fields);
function fingerprint(value){
  const text=String(value??"");
  let hash=2166136261;
  for(let i=0;i<text.length;i++){
    hash^=text.charCodeAt(i);
    hash=Math.imul(hash,16777619);
  }
  return (hash>>>0).toString(16)+"-"+text.length.toString(16);
}
function generatedId(role,parts,at,seen){
  const body=fingerprint(JSON.stringify([role,parts,time(at)]));
  const n=seen.get(body)||0;
  seen.set(body,n+1);
  return n?identity(body,n):body;
}
function htmlText(html){
  return String(html??"")
    .replace(/<script[\s\S]*?<\/script>/gi,"")
    .replace(/<style[\s\S]*?<\/style>/gi,"")
    .replace(/<br\s*\/?>/gi,"\n")
    .replace(/<\/p>/gi,"\n")
    .replace(/<[^>]+>/g,"")
    .replace(/ /g," ")
    .replace(/&nbsp;/gi," ")
    .replace(/&#(\d+);/g,(_,n)=>String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi,(_,n)=>String.fromCharCode(parseInt(n,16)))
    .replace(/&quot;/g,'"')
    .replace(/&#39;/g,"'")
    .replace(/&lt;/g,"<")
    .replace(/&gt;/g,">")
    .replace(/&amp;/g,"&")
    .replace(/\s+\n/g,"\n")
    .trim();
}
function chatgptParts(content){
  const visible=[],thoughts=[];
  if(!content||typeof content!=="object")return {visible,thoughts,skipped:1};
  let skipped=0;
  const push=(list,value)=>{if(typeof value==="string"&&value)list.push(value);};
  if(Array.isArray(content.parts)){
    for(const part of content.parts){
      if(typeof part==="string")push(visible,part);
      else if(part&&typeof part==="object"){
        if(typeof part.text==="string"&&part.text){
          if(part.content_type==="audio_transcription"||!part.content_type||part.content_type==="text")push(visible,part.text);
          else if(part.content_type==="thoughts")push(thoughts,part.text);
          else skipped++;
        }else skipped++;
      }else skipped++;
    }
  }
  if(content.content_type==="code"&&typeof content.text==="string"&&content.text){
    const lang=typeof content.language==="string"&&content.language&&content.language!=="unknown"?content.language:"";
    visible.push(lang?"```"+lang+"\n"+content.text+"\n```":"```\n"+content.text+"\n```");
  }else if((content.content_type==="audio_transcription"||content.content_type==="execution_output")&&typeof content.text==="string"){
    push(visible,content.text);
  }else if(typeof content.text==="string"&&content.text&&!visible.length)push(visible,content.text);
  if(content.content_type==="thoughts"&&Array.isArray(content.thoughts)){
    for(const thought of content.thoughts){
      const chunk=[thought?.summary,thought?.content].filter(x=>typeof x==="string"&&x).join("\n");
      if(chunk)thoughts.push(chunk);else skipped++;
    }
  }else if(content.content_type==="reasoning_recap"&&typeof content.content==="string"&&content.content){
    thoughts.push(content.content);
  }
  return {visible,thoughts,skipped};
}
function geminiHeader(entry){
  return ["Gemini","Gemini Apps","Bard"].includes(entry?.header)&&typeof entry.title==="string"&&time(entry.time)!==null;
}
function geminiAnswers(entry){
  const answers=[];
  if(Array.isArray(entry.safeHtmlItem)){
    for(const item of entry.safeHtmlItem){
      const text=htmlText(item?.html);
      if(text)answers.push(text);
    }
  }
  if(Array.isArray(entry.details)){
    for(const detail of entry.details){
      if(typeof detail?.value==="string"&&detail.value&&/response/i.test(detail.name||""))answers.push(detail.value);
    }
  }
  if(Array.isArray(entry.userInteractions)){
    for(const item of entry.userInteractions){
      const raw=item?.userInteraction?.response;
      if(typeof raw==="string"&&raw.trim()){
        try{
          const parsed=JSON.parse(raw);
          const text=JSON.stringify(parsed);
          if(text&&text!=="[]"&&text!=="{}")answers.push(typeof parsed==="string"?parsed:raw);
        }catch{answers.push(raw);}
      }
    }
  }
  return answers;
}
function geminiPrompt(entry){
  if(Array.isArray(entry.details)){
    const request=entry.details.find(detail=>typeof detail?.value==="string"&&/request/i.test(detail.name||""));
    if(request)return request.value;
  }
  return entry.title.replace(/^(Prompted|Asked)\s+/i,"");
}
function geminiConversationId(entry){
  const urls=[entry.titleUrl,...(Array.isArray(entry.details)?entry.details.map(d=>d?.url):[])].filter(x=>typeof x==="string");
  for(const url of urls){
    const match=/gemini\.google\.com\/app\/(?:c\/)?([A-Za-z0-9_-]+)/i.exec(url);
    if(match)return match[1];
  }
  return null;
}

function provider(data,namespace="default"){
  if(!P.id(namespace)||!Array.isArray(data)||!data.length)throw Error("Unknown export");
  const records=[];
  let skipped=0,format;
  function thread(platform,source,title){
    if(!P.id(source))throw Error("Missing thread ID");
    const id=identity(platform,namespace,source);
    const c={type:"conversation",provider:platform,id,source_id:source,
      title:typeof title==="string"?title:"Untitled",active_leaf:null};
    records.push(c);
    function add(mid,role,at,parts,parent=c.active_leaf){
      if(!P.id(mid))throw Error("Missing message ID");
      if(!parts.length){skipped++;return null;}
      const id=identity(platform,namespace,source,mid);
      records.push({type:"message",id,conversation_id:c.id,source_id:mid,parent_id:parent,
        role,created_at:time(at),parts:parts.map(text)});
      if(records.length>10000)throw Error("Too many records");
      c.active_leaf=id;
      return id;
    }
    return {c,add};
  }
  if(data.every(c=>c?.mapping&&typeof c.mapping==="object"&&!Array.isArray(c.mapping))){
    format="ChatGPT";
    for(const entry of data){
      const {c,add}=thread("chatgpt",entry.id??entry.conversation_id,entry.title);
      const links=new Map(),start=records.length;
      for(const [mid,node] of Object.entries(entry.mapping)){
        const m=node?.message;
        let target=null;
        if(m){
          const extracted=chatgptParts(m.content);
          skipped+=extracted.skipped;
          const parent=node.parent??null;
          if(extracted.thoughts.length){
            const thoughtId=add(identity(mid,"thought"),"thought",m.create_time,extracted.thoughts,parent);
            target=add(mid,m.author?.role??"unknown",m.create_time,extracted.visible,thoughtId??parent);
          }else target=add(mid,m.author?.role??"unknown",m.create_time,extracted.visible,parent);
        }
        links.set(mid,{target,parent:node?.parent??null});
      }
      // Skip empty roots and non-text nodes, keeping the nearest retained ancestor.
      function resolve(mid){
        if(mid!=null&&!links.has(mid))return mid;
        const path=new Set();
        while(mid!=null&&!links.get(mid)?.target){
          if(path.has(mid)||!links.has(mid))throw Error("Invalid source graph");
          path.add(mid);mid=links.get(mid).parent;
        }
        const result=links.get(mid)?.target??null;
        for(const x of path)links.set(x,{target:result,parent:null});
        return result;
      }
      for(let i=start;i<records.length;i++)records[i].parent_id=resolve(records[i].parent_id);
      c.active_leaf=resolve(entry.current_node);
    }
  }else if(data.every(c=>Array.isArray(c?.chat_messages))){
    format="Claude";
    for(const c of data){
      const {add}=thread("claude",c.uuid,c.name);
      for(const m of c.chat_messages){
        if(!["human","assistant"].includes(m.sender))throw Error("Unknown sender");
        const blocks=Array.isArray(m.content)?m.content:[];
        const parts=blocks.filter(b=>b?.type==="text"&&typeof b.text==="string").map(b=>b.text);
        if(parts.length||m.text)skipped+=blocks.length-parts.length;
        if(!parts.length&&typeof m.text==="string"&&m.text)parts.push(m.text);
        skipped+=(m.attachments?.length||0)+(m.files?.length||0);
        add(m.uuid,m.sender==="human"?"user":"assistant",m.created_at,parts);
      }
    }
  }else if(data.some(geminiHeader)){
    const entries=data.filter(geminiHeader);
    skipped+=data.length-entries.length;
    format=entries.some(a=>geminiAnswers(a).length)?"Gemini activity":"Gemini activity (titles only)";
    const threads=new Map();
    const seen=new Map();
    for(const a of entries){
      const source=geminiConversationId(a)||"activity";
      if(!threads.has(source))threads.set(source,{...thread("gemini-activity",source,source==="activity"?"Activity log":"Gemini conversation"),index:0,seen:new Map()});
      const t=threads.get(source);
      const prompt=geminiPrompt(a);
      const answers=geminiAnswers(a);
      const promptId=a.titleUrl?identity(a.time,a.titleUrl,prompt):generatedId("user",[prompt],a.time,t.seen);
      const user=t.add(promptId,answers.length||/^prompted\s+/i.test(a.title)?"user":"activity",a.time,[prompt],t.c.active_leaf);
      for(const [i,answer] of answers.entries())t.add(identity(promptId,"answer",i),"assistant",a.time,[answer],user);
      t.index++;
    }
    void seen;
  }else if(data.every(m=>["user","model"].includes(m?.role)&&Array.isArray(m.parts))){
    format="Gemini contents";
    const {add}=thread("gemini", "contents","Gemini contents");
    const seen=new Map();
    data.forEach(m=>{
      const parts=m.parts.filter(p=>typeof p?.text==="string").map(p=>p.text);
      if(parts.length)skipped+=m.parts.length-parts.length;
      const role=m.role==="model"?"assistant":"user";
      add(generatedId(role,parts,m.time,seen),role,m.time,parts);
    });
  }else if(data.every(m=>["user","assistant","system","tool"].includes(m?.role)&&typeof m.content==="string")){
    format="Role-labelled chat";
    const threads=new Map();
    for(const m of data){
      const source=m.conversation_id??"local";
      if(!threads.has(source))threads.set(source,{...thread("local",source,m.title??"Local chat"),seen:new Map()});
      const t=threads.get(source);
      t.add(m.id??generatedId(m.role,[m.content],m.created_at,t.seen),m.role,m.created_at,[m.content]);
    }
  }else throw Error("Unsupported or mixed format");
  return {format,records:P.validate(records),skipped};
}
function legacy(rows){
  const ids=new Set(rows.map(r=>r.id));
  const c={type:"conversation",id:"legacy-v1",provider:"legacy",source_id:"v1",active_leaf:null};
  const records=[c,...rows.map(r=>({type:"message",id:r.id,conversation_id:c.id,source_id:r.id,
    parent_id:ids.has(r.parent)?r.parent:null,role:r.role,created_at:r.time,parts:[text(r.text)],legacy_title:r.title}))];
  return {format:"Legacy v1",records:P.validate(records),skipped:0};
}
async function read(raw,pass,namespace="default"){
  if(P.bytes(raw)>30*MiB)throw Error("File too large");
  let data;
  try{data=JSON.parse(raw);}
  catch{
    const lines=raw.trim().split(/\r?\n/,10002);
    if(lines.length>10001)throw Error("Too many records");
    if(JSON.parse(lines[0])?.type==="manifest")return {format:"Portable v1",records:P.parsePortable(raw).records,skipped:0};
    data=lines.map(line=>JSON.parse(line));
  }
  if(data?.format==="memory-vault-encrypted"){
    if(!pass)throw Error("Enter a passphrase");
    if(data.version===1)return {...legacy(await V.open(data,pass)),encrypted:true};
    const state=P.restore(await V.decrypt(data,pass));
    return {format:"Encrypted v2",records:state.records,deleted:state.deleted,skipped:0,encrypted:true,exact:state};
  }
  if(P.bytes(raw)>20*MiB)throw Error("Decoded input too large");
  if(data?.type==="manifest")return {format:"Portable v1",records:P.parsePortable(raw).records,skipped:0};
  if(data?.type==="profile")return {format:"Profile",records:P.validate([data]),skipped:0};
  if(data?.format==="memory-vault")return legacy(V.parse(data).rows);
  if(data?.mapping||data?.chat_messages||data?.role)data=[data];
  return provider(data?.contents??data?.messages??data,namespace);
}

function wantedZipName(name){
  return /(^|\/)((conversations|myactivity)(-\d+)?|conversations)\.json$/i.test(name);
}
async function inflateEntry(a,entry,end,u16,u32,fail){
  const {offset,method,size,packed,name,crc}=entry;
  if(u32(offset)!==0x04034b50||u16(offset+8)!==method||(u16(offset+6)&1)||![0,8].includes(method))fail();
  const start=offset+30+u16(offset+26)+u16(offset+28);
  if(start+packed>u32(end+16)||utf8(a.slice(offset+30,offset+30+u16(offset+26)))!==name)fail();
  const content=a.slice(start,start+packed);
  const plain=method===0?content:await V.transform(content,false,"deflate-raw");
  if(plain.length!==size)fail();
  let check=-1;
  for(const b of plain){
    check^=b;
    for(let i=0;i<8;i++)check=(check>>>1)^((check&1)?0xedb88320:0);
  }
  if((~check>>>0)!==crc)fail();
  return plain;
}
// Read known JSON entries in memory. Never create files from archive paths.
async function unzip(a){
  const files=await unzipAll(a);
  if(files.length!==1)throw Error("Invalid or unsupported ZIP");
  return files[0].bytes;
}
async function unzipAll(a){
  const view=new DataView(a.buffer,a.byteOffset,a.byteLength);
  const u16=i=>view.getUint16(i,true),u32=i=>view.getUint32(i,true);
  const fail=()=>{throw Error("Invalid or unsupported ZIP");};
  let end=a.length-22;
  while(end>=0&&end>=a.length-65557&&u32(end)!==0x06054b50)end--;
  if(end<0||u32(end)!==0x06054b50||end+22+u16(end+20)!==a.length||u32(end+4)!==0)fail();
  const count=u16(end+10);
  let pos=u32(end+16),total=0;
  const selected=[];
  if(count!==u16(end+8)||count>2048||pos+u32(end+12)!==end)fail();
  for(let i=0;i<count;i++){
    if(u32(pos)!==0x02014b50||(u16(pos+8)&1))fail();
    const n=u16(pos+28),name=utf8(a.slice(pos+46,pos+46+n));
    const size=u32(pos+24),packed=u32(pos+20);
    total+=size;
    if(total>100*MiB||/^[A-Za-z]:|^\/|\\|\0|(^|\/)\.\.(\/|$)/.test(name))fail();
    const nested=/\.(zip|gz|tar|7z)$/i.test(name);
    if(!nested&&wantedZipName(name)){
      if(size>20*MiB||!packed||size>packed*250)fail();
      selected.push({name,size,packed,offset:u32(pos+42),method:u16(pos+10),crc:u32(pos+16)});
    }
    pos+=46+n+u16(pos+30)+u16(pos+32);
  }
  if(!selected.length||pos!==end)fail();
  const files=[];
  for(const entry of selected)files.push({name:entry.name,bytes:await inflateEntry(a,entry,end,u16,u32,fail)});
  return files;
}
async function load(file,pass,namespace){
  if(!file||file.size>30*MiB)throw Error("Choose a file up to 30 MiB");
  // Use the browser file API directly, including when networking is disabled.
  const buffer=typeof FileReader==="undefined"?await file.arrayBuffer():await new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(reader.result);
    reader.onerror=()=>reject(reader.error);
    reader.onabort=()=>reject(Error("Read cancelled"));
    reader.readAsArrayBuffer(file);
  });
  let a=new Uint8Array(buffer);
  if(a[0]===80&&a[1]===75){
    const files=await unzipAll(a);
    if(files.length===1)return read(utf8(files[0].bytes),pass,namespace);
    const records=[];
    let skipped=0,deleted,format=[];
    for(const file of files){
      const part=await read(utf8(file.bytes),pass,namespace);
      records.push(...part.records);
      skipped+=part.skipped||0;
      if(part.deleted)deleted=[...(deleted||[]),...part.deleted];
      format.push(part.format);
    }
    if(records.length>10000)throw Error("Too many records");
    return {format:format.join(" + "),records:P.validate(records),skipped,deleted};
  }
  if(a[0]===31&&a[1]===139)a=await V.transform(a,false);
  return read(utf8(a),pass,namespace);
}
const api={load,read,provider,unzip,unzipAll,fingerprint,chatgptParts,htmlText};
if(typeof module!=="undefined")module.exports=api;else root.Imports=api;
})(globalThis);
