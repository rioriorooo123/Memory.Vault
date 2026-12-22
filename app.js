"use strict";
const $=id=>document.getElementById(id);
const setStatus=t=>{$("status").textContent=t;};
const P=Portable;
let state=P.empty(), revision=null, busy=false, dirty=false, limit=50, itemLimit=30;
const scope=()=>$("scope").value.trim()||"default";
const pass=()=>$("password").value;
const element=(tag,label)=>{const e=document.createElement(tag);e.textContent=label;return e;};
function button(label,action){
  const b=element("button",label);
  b.onclick=()=>{if(!busy)action();};
  return b;
}
function download(name,text){
  const a=document.createElement("a");
  a.href=URL.createObjectURL(new Blob([text],{type:"application/octet-stream"}));
  a.download=name;a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),10000);
}
function plaintext(name,data){
  if(confirm("Download unencrypted text? Anyone with this file can read it."))download(name,data);
}
// Compare revisions inside one transaction to avoid overwriting another tab's save.
function local(action,box){
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open("memory-vault",1);
    req.onupgradeneeded=()=>req.result.createObjectStore("snapshots");
    req.onerror=()=>reject(req.error);
    req.onblocked=()=>reject(Error("Storage blocked"));
    req.onsuccess=()=>{
      const db=req.result,tx=db.transaction("snapshots",action==="read"?"readonly":"readwrite");
      const store=tx.objectStore("snapshots"),get=store.get("current");
      let result;
      get.onsuccess=()=>{
        result=get.result;
        if(action==="read")return;
        if((result?.revision??null)!==revision){tx.abort();return;}
        if(action==="erase"){store.delete("current");result=null;}
        else{result={revision:crypto.randomUUID(),box};store.put(result,"current");}
      };
      tx.oncomplete=()=>{db.close();resolve(result);};
      tx.onabort=()=>{db.close();reject(Error("Local save unavailable or changed"));};
    };
  });
}
function run(id,fn){
  $(id).onclick=async()=>{
    if(busy)return;
    busy=true;
    $("file").disabled=true;
    $("status").setAttribute("aria-busy","true");
    document.querySelector("main").inert=true;
    try{await fn();}
    catch{
      setStatus(["persist","erase"].includes(id)?"Save unchanged. Check passphrase length, available storage and unlock the latest save first.":
        "No changes made. Check the file, limits, local save and passphrase.");
    }finally{
      $("password").value="";
      document.querySelector("main").inert=false;
      $("file").disabled=false;
      $("status").setAttribute("aria-busy","false");
      busy=false;
    }
  };
}
function showMessages(){
  const all=P.rows(state.records),rows=Vault.search(all,$("query").value);
  $("count").textContent=rows.length+" / "+all.length;
  const results=$("results");results.replaceChildren();
  for(const r of rows.slice(0,limit)){
    const article=element("article",""),actions=element("div","");
    actions.className="actions";
    actions.append(button("Use as memory",()=>edit({type:"memory",scope:scope(),value:r.text,source_ids:[r.id]})),
      button("Remove from session",()=>remove({type:"message",id:r.id})));
    article.append(element("strong",r.title.slice(0,240)+" · "+r.role),element("p",r.text),actions);
    results.append(article);
  }
  $("more").hidden=rows.length<=limit;
}
function preview(){
  const out=P.retrieve(state.records,scope(),$("find").value);
  $("preview").textContent=JSON.stringify(out,null,2);
  return JSON.stringify(out);
}
function showItems(){
  const items=state.records.filter(P.review);
  $("items").replaceChildren();
  $("scopes").replaceChildren(...[...new Set(items.map(r=>r.scope))].map(x=>element("option",x)));
  const sorted=items.sort((a,b)=>Number(b.scope===scope())-Number(a.scope===scope()));
  for(const r of sorted.slice(0,itemLimit)){
    const voice=r.type==="profile",article=element("article",""),actions=element("div","");
    actions.className="actions";
    article.append(element("strong",r.scope+" · "+r.status+" · "+(voice?"Profile v"+r.version:r.subject_key)),
      element("p",voice?r.tone:r.value));
    actions.append(button(r.status==="approved"?"Edit":"Review",()=>edit(r)),button("Forget",()=>remove(r)));
    if(voice&&r.status==="approved")actions.append(button("Export profile",()=>plaintext("profile.json",JSON.stringify({...P.restoreProfile(r),scope:r.scope}))));
    article.append(actions);$("items").append(article);
  }
  $("nextItems").hidden=items.length<=itemLimit;
  preview();
}
function render(){
  showMessages();showItems();
  $("storage").textContent=(revision?"Local save unlocked. ":"Session only. ")+(dirty?"Unsaved changes. ":"")+"Use the same browser and address to reopen a local save.";
}
function change(next,notice){
  state=next;dirty=true;render();setStatus(notice);
}
function remove(r){
  if(r.type!=="message"&&!confirm("Forget this item? Earlier backups will stay unchanged."))return;
  try{change(P.forget(state,r),"Removed with any linked facts. Save locally to keep this change.");}
  catch{setStatus("Removal failed. Check storage limits.");}
}
function reset(){
  state=P.empty();revision=null;dirty=false;limit=50;itemLimit=30;
  for(const e of document.querySelectorAll("input,textarea"))e.value=e.defaultValue;
  $("origin").textContent="";$("approve").onclick=null;
  render();setStatus("Session cleared. Local saves and downloaded files are unchanged.");
}
function edit(r){
  const voice=r.type==="profile";
  $("editing").textContent=voice?"Personality profile":"Memory";
  $("target").value=r.scope;
  $("fact").hidden=voice;$("voice").hidden=!voice;
  $("subject").value=r.subject_key??"";$("value").value=r.value??"";
  $("tone").value=r.tone??"";$("examples").value=(r.examples??[]).join("\n");
  $("boundaries").value=(r.boundaries??[]).join("\n");
  const sources=new Set(r.source_ids);
  $("origin").textContent=P.rows(state.records).filter(m=>sources.has(m.id)).map(m=>m.title.slice(0,240)+" · "+m.text).join("\n");
  $("error").textContent="";
  $("approve").onclick=()=>{
    const common={type:r.type,id:r.id??crypto.randomUUID(),scope:$("target").value.trim()};
    const lines=id=>$(id).value.split("\n").filter(x=>x.trim());
    const item=voice?{...common,version:(r.version??1)+(r.status==="approved"?1:0),tone:$("tone").value,
      examples:lines("examples"),boundaries:lines("boundaries")}:
      {...common,subject_key:$("subject").value.trim(),value:$("value").value,source_ids:r.source_ids??[]};
    try{
      const next=P.approve(state,item);
      $("scope").value=item.scope;$("editor").close();
      change(next,"Approved for this scope. Save locally to keep changes.");
    }catch{$("error").textContent="Check required fields and archive size.";}
  };
  $("editor").showModal();
}
$("cancel").onclick=()=>$("editor").close();
$("editor").onclose=()=>{
  $("approve").onclick=null;$("origin").textContent="";
  for(const e of document.querySelectorAll("dialog input,dialog textarea"))e.value="";
};
$("newFact").onclick=()=>edit({type:"memory",scope:scope()});
$("newProfile").onclick=()=>edit({type:"profile",scope:scope()});
$("scope").oninput=showItems;$("find").oninput=preview;
$("query").oninput=()=>{limit=50;showMessages();};
$("more").onclick=()=>{limit+=50;showMessages();};
$("nextItems").onclick=()=>{itemLimit+=30;showItems();};
$("handoff").onclick=()=>plaintext("context.json",preview());
$("plain").onclick=()=>plaintext("archive.jsonl",P.portable(state.records));
$("clear").onclick=()=>{if(!busy&&(!dirty||confirm("Clear unsaved changes and lock this tab?")))reset();};

function reviewImport(report){
  const dialog=$("reviewImport");
  $("report").textContent=report;
  dialog.returnValue="";
  return new Promise(resolve=>{
    dialog.onclose=()=>resolve(dialog.returnValue==="accept");
    $("acceptImport").onclick=()=>dialog.close("accept");
    $("cancelImport").onclick=()=>dialog.close("cancel");
    dialog.showModal();
  });
}
run("import",async()=>{
  const selected=$("file").files[0];
  if(!selected){setStatus("Choose a file first.");return;}
  setStatus("Reading and validating file…");
  const input=await Imports.load(selected,pass(),$("namespace").value.trim());
  if(await stage(input)&&$("file").files[0]===selected)$("file").value="";
});
run("pasteImport",async()=>{
  const raw=$("pasted").value;
  if(!raw.trim()){setStatus("Paste JSON or JSONL first.");return;}
  const input=await Imports.read(raw,pass(),$("namespace").value.trim());
  if(await stage(input))$("pasted").value="";
});
async function stage(input){
  // An external file may supply historical deletions for an empty workspace only.
  const base=!revision&&!state.records.length&&!state.deleted.length&&input.deleted?{...state,deleted:input.deleted}:state;
  const m=P.merge(base,input.records);
  const report=input.format+" · "+m.added+" new records, "+m.duplicates+" repeats, "+m.conflicts+
    " conflicts (existing kept), "+m.blocked+" blocked by deletions, "+input.skipped+" skipped parts.";
  if((m.conflicts||input.skipped||input.deleted?.length||input.records.some(P.review))&&
    !await reviewImport(report)){
    setStatus("Import cancelled. Session unchanged.");
    return;
  }
  change(m.next,report);
  return true;
}
run("demo",async()=>{
  const f=Imports.provider([{role:"user",content:"My workspace theme is dark.",title:"Example conversation",id:"sample"}],"sample");
  const m=P.merge(state,f.records);
  change(m.next,m.blocked?"Sample was previously removed. Clear the session to try again.":"Synthetic example loaded.");
});
async function encrypt(){
  if(!state.records.length&&!state.deleted.length)throw Error("Empty session");
  return Vault.encrypt(P.snapshot(state),pass());
}
run("save",async()=>{
  const box=await encrypt();
  download("memory.vault.json",JSON.stringify(box));setStatus("Encrypted backup prepared.");
});
run("persist",async()=>{
  const box=await encrypt();
  if(revision&&!confirm("Replace the local save using the entered passphrase?"))return;
  const result=await local("write",box);
  revision=result.revision;dirty=false;render();setStatus("Encrypted local save complete.");
});
run("unlock",async()=>{
  const result=await local("read");
  if(!result){setStatus("No local save at this browser address.");return;}
  const next=P.restore(await Vault.decrypt(result.box,pass()));
  if(dirty&&!confirm("Replace this session with the local save? Unsaved changes will be lost."))return;
  reset();state=next;revision=result.revision;render();setStatus("Local save unlocked.");
});
run("erase",async()=>{
  if(!revision){setStatus("Unlock the local save before erasing it.");return;}
  if(!confirm("Permanently erase this browser save and clear this session?"))return;
  await local("erase");reset();setStatus("Local save erased. Downloaded copies remain.");
});
render();
