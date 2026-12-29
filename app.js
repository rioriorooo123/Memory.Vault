"use strict";
const $=id=>document.getElementById(id);
const setStatus=t=>{$("status").textContent=t;};
const P=Portable;
let state=P.empty(), revision=null, busy=false, dirty=false, limit=50, itemLimit=30, persistent=false;
const scope=()=>$("scope").value.trim()||"default";
const pass=()=>$("password").value;
const HISTORY_LIMIT=3;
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
function requestPersistence(){
  try{
    if(!navigator.storage?.persist)return;
    navigator.storage.persist().then(ok=>{
      persistent=!!ok;
      if($("storage"))render();
    }).catch(()=>{persistent=false;});
  }catch{persistent=false;}
}
// Compare revisions inside one transaction to avoid overwriting another tab's save.
function local(action,box){
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open("memory-vault",1);
    req.onupgradeneeded=()=>req.result.createObjectStore("snapshots");
    req.onerror=()=>reject(req.error);
    req.onblocked=()=>reject(Error("Storage blocked"));
    req.onsuccess=()=>{
      const readonly=action==="read"||action==="history";
      const db=req.result,tx=db.transaction("snapshots",readonly?"readonly":"readwrite");
      const store=tx.objectStore("snapshots"),get=store.get("current");
      let result;
      get.onsuccess=()=>{
        const current=get.result;
        if(action==="read"){result=current;return;}
        if(action==="history"){
          const history=store.get("history");
          history.onsuccess=()=>{result={current,history:history.result??[]};};
          return;
        }
        if((current?.revision??null)!==revision){tx.abort();return;}
        if(action==="erase"){store.delete("current");store.delete("history");result=null;return;}
        const history=store.get("history");
        history.onsuccess=()=>{
          const previous=history.result??[];
          const nextHistory=current?[{revision:current.revision,box:current.box,savedAt:current.savedAt??null},...previous].slice(0,HISTORY_LIMIT):previous;
          result={revision:crypto.randomUUID(),box,savedAt:Date.now()};
          store.put(result,"current");
          store.put(nextHistory,"history");
        };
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
      $("passwordConfirm").value="";
      hidePasswords();
      updatePassHint();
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
  $("storage").textContent=(revision?"Local save unlocked. ":"Session only. ")+(dirty?"Unsaved changes. ":"")+(persistent?"Browser storage is marked persistent. ":"")+"Use the same browser and address to reopen a local save.";
  refreshHistory();
}
function change(next,notice){
  state=next;dirty=true;render();setStatus(notice);
}
function linkedMemories(r){
  return r.type==="message"?state.records.filter(x=>x.type==="memory"&&x.source_ids.includes(r.id)):[];
}
function remove(r){
  if(r.type==="message"){
    const linked=linkedMemories(r);
    const extra=linked.length?" This also forgets "+linked.length+" linked memor"+(linked.length===1?"y":"ies")+".":"";
    if(!confirm("Remove this message from the session?"+extra+" Earlier backups will stay unchanged."))return;
  }else if(!confirm("Forget this item? Earlier backups will stay unchanged."))return;
  try{change(P.forget(state,r),r.type==="message"?"Message removed. Save locally to keep this change.":"Removed. Save locally to keep this change.");}
  catch{setStatus("Removal failed. Check storage limits.");}
}
function hidePasswords(){
  $("password").type="password";
  $("passwordConfirm").type="password";
  $("togglePassword").textContent="Show";
  $("togglePassword").setAttribute("aria-pressed","false");
}
function updatePassHint(){
  const hint=$("passHint"),value=pass();
  if(!value){hint.hidden=true;hint.textContent="";return;}
  const level=Vault.passphraseStrength(value);
  if(level==="short"){hint.hidden=false;hint.textContent="Use at least 12 characters.";return;}
  if(level==="weak"){hint.hidden=false;hint.textContent="This passphrase looks easy to guess. A longer unique phrase is safer.";return;}
  hint.hidden=true;hint.textContent="";
}
function reset(){
  state=P.empty();revision=null;dirty=false;limit=50;itemLimit=30;
  for(const e of document.querySelectorAll("input,textarea"))e.value=e.defaultValue;
  $("origin").textContent="";$("approve").onclick=null;
  hidePasswords();updatePassHint();
  syncKeys=null;
  restoreSyncFields();
  render();setStatus("Session cleared. Local saves and downloaded files are unchanged.");
}
async function refreshHistory(){
  try{
    const info=await local("history");
    const items=info?.history??[];
    $("historyBox").hidden=!items.length;
    const root=$("history");root.replaceChildren();
    items.forEach((item,i)=>{
      const article=element("article",""),when=item.savedAt?new Date(item.savedAt).toLocaleString():"Earlier save";
      article.append(element("strong","Previous save "+(i+1)+" · "+when),button("Restore this save",()=>restoreHistory(i)));
      root.append(article);
    });
  }catch{$("historyBox").hidden=true;}
}
async function restoreHistory(index){
  if(busy)return;
  busy=true;
  $("file").disabled=true;
  $("status").setAttribute("aria-busy","true");
  document.querySelector("main").inert=true;
  try{
    const info=await local("history");
    const item=info?.history?.[index];
    if(!item){setStatus("That previous save is no longer available.");return;}
    const next=P.restore(await Vault.decrypt(item.box,pass()));
    if(dirty&&!confirm("Replace this session with the previous save? Unsaved changes will be lost."))return;
    const currentRevision=info.current?.revision??null;
    reset();state=next;revision=currentRevision;dirty=true;render();
    setStatus("Previous save restored into this session. Save locally to make it current.");
  }catch{
    setStatus("No changes made. Check the file, limits, local save and passphrase.");
  }finally{
    $("password").value="";
    $("passwordConfirm").value="";
    hidePasswords();
    updatePassHint();
    document.querySelector("main").inert=false;
    $("file").disabled=false;
    $("status").setAttribute("aria-busy","false");
    busy=false;
  }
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
    " conflicts (existing kept), "+(m.updated??0)+" metadata updates, "+m.blocked+" blocked by deletions, "+input.skipped+" skipped parts.";
  if((m.conflicts||m.updated||input.skipped||input.deleted?.length||input.records.some(P.review))&&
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
function readyToEncrypt(){
  if(pass().length<12){setStatus("Use at least 12 characters.");return false;}
  if(pass()!==$("passwordConfirm").value){setStatus("Passphrase confirmation does not match.");return false;}
  if(Vault.passphraseStrength(pass())==="weak"&&!confirm("This passphrase looks easy to guess. Continue anyway?")){
    setStatus("Save cancelled.");return false;
  }
  return true;
}
async function encrypt(){
  if(!state.records.length&&!state.deleted.length)throw Error("Empty session");
  return Vault.encrypt(P.snapshot(state),pass());
}
run("save",async()=>{
  if(!readyToEncrypt())return;
  const box=await encrypt();
  download("memory.vault.json",JSON.stringify(box));setStatus("Encrypted backup prepared.");
});
run("persist",async()=>{
  if(!readyToEncrypt())return;
  const box=await encrypt();
  if(revision&&!confirm("Replace the local save using the entered passphrase?"))return;
  requestPersistence();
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
$("togglePassword").onclick=()=>{
  const show=$("password").type==="password";
  $("password").type=show?"text":"password";
  $("passwordConfirm").type=show?"text":"password";
  $("togglePassword").textContent=show?"Hide":"Show";
  $("togglePassword").setAttribute("aria-pressed",show?"true":"false");
};
$("password").oninput=updatePassHint;
window.addEventListener("beforeunload",event=>{
  if(!dirty)return;
  event.preventDefault();
  event.returnValue="";
});

let syncKeys=null;
function accountPass(){return $("accountPass").value;}
function restoreSyncFields(){
  $("syncUrl").value=Sync.getUrl();
  const session=Sync.readSession();
  if(session?.username)$("accountUser").value=session.username;
  $("staySignedIn").checked=!!session?.stay;
  renderSyncStatus();
}
function renderSyncStatus(){
  const session=Sync.readSession();
  const last=Sync.readStatus();
  const url=Sync.getUrl();
  const bits=[];
  bits.push(url?"Sync server: "+url+".":"No sync server URL. Local-only mode.");
  bits.push(session?"Signed in as "+session.username+".":"Not signed in.");
  if(session&&!syncKeys)bits.push("Enter the account passphrase and sync to unlock encrypted data.");
  if(last?.at)bits.push("Last sync: "+new Date(last.at).toLocaleString()+".");
  $("syncStatus").textContent=bits.join(" ");
}
function clearAccountSecrets(){
  $("accountPass").value="";
  $("accountPassConfirm").value="";
  syncKeys=null;
  renderSyncStatus();
}
async function accountAction(fn){
  if(busy)return;
  busy=true;
  $("file").disabled=true;
  $("status").setAttribute("aria-busy","true");
  document.querySelector("main").inert=true;
  try{await fn();}
  catch(err){
    setStatus(err?.message||"Sync did not complete. Local data is unchanged.");
  }finally{
    $("accountPass").value="";
    $("accountPassConfirm").value="";
    document.querySelector("main").inert=false;
    $("file").disabled=false;
    $("status").setAttribute("aria-busy","false");
    busy=false;
    renderSyncStatus();
  }
}
$("saveSyncUrl").onclick=()=>{
  try{
    const origin=Sync.setUrl($("syncUrl").value);
    if(!origin){setStatus("Enter a sync server URL first.");return;}
    setStatus("Sync URL saved. Reloading to allow that server only.");
    location.reload();
  }catch{
    setStatus("Use an https sync URL, or http://127.0.0.1 for local testing.");
  }
};
$("clearSyncUrl").onclick=()=>{
  Sync.setUrl("");
  Sync.writeSession(null);
  syncKeys=null;
  setStatus("Local-only mode. Reloading.");
  location.reload();
};
$("createAccount").onclick=()=>accountAction(async()=>{
  if(!Sync.getUrl()){setStatus("Save a sync server URL first.");return;}
  if(accountPass().length<12){setStatus("Use at least 12 characters.");return;}
  if(accountPass()!==$("accountPassConfirm").value){setStatus("Passphrase confirmation does not match.");return;}
  if(!confirm("Create an optional sync account? A forgotten passphrase cannot recover synced data."))return;
  setStatus("Creating account and deriving keys…");
  const created=await Sync.signup({username:$("accountUser").value.trim(),passphrase:accountPass(),stay:$("staySignedIn").checked});
  syncKeys=created;
  setStatus("Account created. Use Sync now to upload this session.");
});
$("signIn").onclick=()=>accountAction(async()=>{
  if(!Sync.getUrl()){setStatus("Save a sync server URL first.");return;}
  if(accountPass().length<12){setStatus("Use at least 12 characters.");return;}
  setStatus("Signing in and deriving keys…");
  const signed=await Sync.signin({username:$("accountUser").value.trim(),passphrase:accountPass(),stay:$("staySignedIn").checked});
  syncKeys=signed;
  setStatus("Signed in. Use Sync now to pull and merge.");
});
$("syncNow").onclick=()=>accountAction(async()=>{
  if(!Sync.readSession()){setStatus("Sign in before syncing.");return;}
  if(accountPass().length<12){setStatus("Enter the account passphrase to unlock sync.");return;}
  setStatus("Syncing encrypted records…");
  const result=await Sync.sync(state,accountPass());
  syncKeys=result;
  state=result.state;dirty=true;render();
  setStatus("Sync complete. Save locally to keep the merged session.");
});
$("changeAccountPass").onclick=()=>accountAction(async()=>{
  if(!Sync.readSession()){setStatus("Sign in before changing the account passphrase.");return;}
  if(accountPass().length<12||$("accountPassConfirm").value.length<12){setStatus("Use at least 12 characters.");return;}
  if(!confirm("Re-encrypt synced data with the new passphrase? The old passphrase will stop working."))return;
  setStatus("Re-encrypting synced records…");
  const current=accountPass(), next=$("accountPassConfirm").value;
  const changed=await Sync.changePassphrase(current,next);
  syncKeys=changed;
  setStatus("Account passphrase changed. Synced records were re-encrypted.");
});
$("signOut").onclick=()=>accountAction(async()=>{
  await Sync.signout();
  syncKeys=null;
  setStatus("Signed out. Local data is unchanged.");
});
$("deleteAccount").onclick=()=>accountAction(async()=>{
  if(!Sync.readSession()){setStatus("Sign in before deleting the account.");return;}
  if(accountPass().length<12){setStatus("Enter the account passphrase to delete the account.");return;}
  if(!confirm("Delete this account and all synced ciphertext? Local saves stay on this browser."))return;
  await Sync.deleteAccount(accountPass());
  syncKeys=null;
  setStatus("Account deleted. Local saves are unchanged.");
});

requestPersistence();
restoreSyncFields();
render();
