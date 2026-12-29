const {test,expect}=require('@playwright/test');
test('synthetic archive workflow',async({page})=>{
 const external=[];page.on('request',r=>{if(!r.url().startsWith('http://127.0.0.1:8000/')&&!r.url().startsWith('blob:'))external.push(r.url())});
 page.on('dialog',d=>d.accept());
 await page.goto('http://127.0.0.1:8000/');
 await page.getByRole('button',{name:'Load sample'}).click();
 await expect(page.getByText('My workspace theme is dark.')).toBeVisible();
 await page.getByRole('searchbox').fill('nonexistent');
 await expect(page.locator('#count')).toHaveText('0 / 1');
 await page.getByRole('searchbox').fill('');
 await page.getByLabel('Backup passphrase').fill('synthetic passphrase');
 await page.locator('#passwordConfirm').fill('synthetic passphrase');
 const [file]=await Promise.all([
  page.waitForEvent('download'),
  page.getByRole('button',{name:'Encrypted backup',exact:true}).click()
 ]);
 const path=await file.path();
 await page.reload();
 await expect(page.locator('#count')).toHaveText('0 / 0');
 await page.locator('#file').setInputFiles(path);
 await page.getByLabel('Backup passphrase').fill('synthetic passphrase');
 await page.getByRole('button',{name:'Import / unlock'}).click();
 await expect(page.getByText('My workspace theme is dark.')).toBeVisible();
 await page.getByRole('button',{name:'Remove from session'}).click();
 await expect(page.locator('#count')).toHaveText('0 / 0');
 expect(external).toEqual([]);
});
test('imported markup is inert',async({page})=>{
 await page.goto('http://127.0.0.1:8000/');
 await page.locator('#file').setInputFiles({name:'synthetic.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({format:'memory-vault',version:1,messages:[{id:'x',title:'Demo',role:'user',text:'<img src=x onerror=alert(1)>'}]}))});
 await page.getByRole('button',{name:'Import / unlock'}).click();
 await expect(page.getByText('<img src=x onerror=alert(1)>',{exact:true})).toBeVisible();
 await expect(page.locator('#results img')).toHaveCount(0);
});

const url='http://127.0.0.1:8000/';
const pass='synthetic passphrase';
const file=data=>({name:'fixture.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(data))});
async function importData(page,data,review){
  await expect(page.locator('#file')).toBeEnabled();
  // Exercise real file-picker paths offline, without in-memory payload injection.
  const input=page.locator('#file');
  const source=typeof data==='string'?require.resolve('./fixtures/'+data+'.json'):file(data);
  await input.setInputFiles(source);
  await expect.poll(()=>input.evaluate(e=>e.files[0]?.size??0)).toBeGreaterThan(0);
  await page.locator('#import').click();
  if(review){
    await expect(page.locator('#report')).toContainText(review);
    await page.locator('#acceptImport').click();
  }
  await expect(page.locator('#status')).toHaveAttribute('aria-busy','false');
}
async function unlock(page,password=pass){
  await page.locator('#password').fill(password);
  await page.locator('#unlock').click();
}
async function fillSavePass(page,password=pass){
  await page.locator('#password').fill(password);
  await page.locator('#passwordConfirm').fill(password);
}
test('network-blocked provider imports, repeats, scoped review and inert profile',async({page,browserName})=>{
  const external=[];
  page.on('request',r=>{if(!r.url().startsWith(url))external.push(r.url())});
  page.on('dialog',d=>d.accept());
  await page.goto(url);
  // Block every HTTP(S) request including localhost and fail on attempts.
  // WebKit's simulated offline mode also interferes with local file selection.
  const requests=[];
  await page.context().route(/^https?:/,route=>{
    requests.push(route.request().resourceType());
    return route.abort('internetdisconnected');
  });
  if(browserName!=='webkit'){
    await page.context().setOffline(true);
    await expect.poll(()=>page.evaluate(()=>navigator.onLine)).toBe(false);
  }
  await importData(page,'chatgpt','ChatGPT');
  await expect(page.locator('#count')).toHaveText('3 / 3');
  await importData(page,'claude','Claude');
  await expect(page.locator('#count')).toHaveText('5 / 5');
  await importData(page,'claude','3 repeats');
  await expect(page.locator('#status')).toContainText('3 repeats');
  await importData(page,'gemini');
  await expect(page.locator('#count')).toHaveText('6 / 6');
  await importData(page,'voice','Profile');
  await expect(page.locator('#preview')).not.toContainText('short');
  await page.getByRole('button',{name:'Review',exact:true}).click();
  await page.locator('#approve').click();
  await expect(page.locator('#preview')).toContainText('short');
  await expect(page.locator('#preview b')).toHaveCount(0);
  await page.locator('#scope').fill('different');
  await expect(page.locator('#preview')).not.toContainText('short');
  expect(external).toEqual([]);
  expect(requests).toEqual([]);
});
test('local encryption, restart, correction, lock and erase',async({page})=>{
  page.on('dialog',d=>d.accept());
  await page.goto(url);
  await page.locator('#demo').click();
  await page.getByText('Use as memory').click();
  await page.locator('#subject').fill('theme');
  await page.locator('#value').fill('dark');
  await page.locator('#approve').click();
  await page.getByRole('button',{name:'Edit',exact:true}).click();
  await page.locator('#value').fill('light');
  await page.locator('#approve').click();
  await fillSavePass(page);
  await page.locator('#persist').click();
  await expect(page.locator('#status')).toContainText('save complete');
  const stored=await page.evaluate(()=>new Promise(resolve=>{
    const request=indexedDB.open('memory-vault');
    request.onsuccess=()=>{
      const get=request.result.transaction('snapshots').objectStore('snapshots').get('current');
      get.onsuccess=()=>{resolve(JSON.stringify(get.result));request.result.close();};
    };
  }));
  expect(stored).not.toContain('theme');
  expect(stored).not.toContain(pass);
  await page.reload();
  await expect(page.locator('#count')).toHaveText('0 / 0');
  await unlock(page,'incorrect passphrase');
  await expect(page.locator('#status')).toContainText('No changes');
  await unlock(page);
  await expect(page.locator('#preview')).toContainText('light');
  await expect(page.locator('#preview')).not.toContainText('dark');
  await page.getByText('Forget',{exact:true}).click();
  await expect(page.locator('#preview')).not.toContainText('light');
  await fillSavePass(page);
  await page.locator('#persist').click();
  await expect(page.locator('#storage')).not.toContainText('Unsaved');
  await page.locator('#clear').click();
  await expect(page.locator('#results')).toBeEmpty();
  await unlock(page);
  await expect(page.locator('#count')).toHaveText('1 / 1');
  await expect(page.locator('#preview')).not.toContainText('light');
  await page.getByText('Export or erase').click();
  await page.locator('#erase').click();
  await expect(page.locator('#status')).toContainText('erased');
  await unlock(page);
  await expect(page.locator('#status')).toContainText('No local save');
});
test('reject tampering without losing the open session',async({page})=>{
  await page.goto(url);
  await page.locator('#demo').click();
  const box=await page.evaluate(async()=>{
    const box=await Vault.encrypt(Portable.snapshot(Portable.empty()),'synthetic passphrase');
    box.data=(box.data[0]==='A'?'B':'A')+box.data.slice(1);
    return box;
  });
  await page.locator('#password').fill(pass);
  await importData(page,box);
  await expect(page.locator('#status')).toContainText('No changes');
  await expect(page.locator('#count')).toHaveText('1 / 1');
});
test('a stale tab cannot overwrite a newer local snapshot',async({page,context})=>{
  page.on('dialog',d=>d.accept());
  await page.goto(url);
  await page.locator('#demo').click();
  async function save(tab){
    await fillSavePass(tab);
    await tab.locator('#persist').click();
  }
  await save(page);
  await expect(page.locator('#status')).toContainText('complete');
  const tab=await context.newPage();
  tab.on('dialog',d=>d.accept());
  await tab.goto(url);
  await unlock(tab);
  await expect(tab.locator('#count')).toHaveText('1 / 1');
  await page.getByText('Remove from session').click();
  await save(page);
  await expect(page.locator('#status')).toContainText('complete');
  await save(tab);
  await expect(tab.locator('#status')).toContainText('unchanged');
  await unlock(tab);
  await expect(tab.locator('#count')).toHaveText('0 / 0');
});
test('cancelled stage preserves the original session and permits retry',async({page})=>{
  await page.goto(url);
  await page.locator('#demo').click();
  await page.locator('#file').setInputFiles(file(require('./fixtures/chatgpt.json')));
  await page.locator('#import').click();
  await page.locator('#cancelImport').click();
  await expect(page.locator('#status')).toContainText('cancelled');
  await expect(page.locator('#count')).toHaveText('1 / 1');
  await page.locator('#import').click();
  await page.locator('#acceptImport').click();
  await expect(page.locator('#count')).toHaveText('4 / 4');
});
test('offline parsing, merge, encryption and restore from selected bytes',async({page})=>{
  await page.goto(url);
  const data=['chatgpt','claude','gemini'].map(name=>JSON.stringify(require('./fixtures/'+name+'.json')));
  await page.context().setOffline(true);
  await expect.poll(()=>page.evaluate(()=>navigator.onLine)).toBe(false);
  const result=await page.evaluate(async files=>{
    let s=Portable.empty();
    for(const raw of files){
      const parsed=await Imports.read(raw);
      s=Portable.merge(s,parsed.records).next;
    }
    const box=await Vault.encrypt(Portable.snapshot(s),'synthetic passphrase');
    const restored=Portable.restore(await Vault.decrypt(box,'synthetic passphrase'));
    return {messages:Portable.rows(restored.records).length,match:JSON.stringify(s)===JSON.stringify(restored)};
  },data);
  expect(result).toEqual({messages:6,match:true});
});
test('paste UI imports and deduplicates synthetic text with simulated offline mode',async({page})=>{
  await page.goto(url);
  await page.context().setOffline(true);
  await expect.poll(()=>page.evaluate(()=>navigator.onLine)).toBe(false);
  await page.getByText('Import text without a file picker').click();
  for(const name of ['chatgpt','claude','claude','gemini']){
    await page.locator('#pasted').fill(JSON.stringify(require('./fixtures/'+name+'.json')));
    await page.locator('#pasteImport').click();
    if(name!=='gemini')await page.locator('#acceptImport').click();
    await expect(page.locator('#pasted')).toHaveValue('');
  }
  await expect(page.locator('#count')).toHaveText('6 / 6');
});
test('passphrase confirmation, visibility toggle and weak-secret warning',async({page})=>{
  page.on('dialog',d=>d.accept());
  await page.goto(url);
  await page.locator('#demo').click();
  await page.locator('#password').fill('aaaaaaaaaaaa');
  await expect(page.locator('#passHint')).toContainText('easy to guess');
  await page.locator('#togglePassword').click();
  await expect(page.locator('#password')).toHaveAttribute('type','text');
  await expect(page.locator('#password')).toHaveValue('aaaaaaaaaaaa');
  await page.locator('#togglePassword').click();
  await expect(page.locator('#password')).toHaveAttribute('type','password');
  await fillSavePass(page,'synthetic passphrase');
  await page.locator('#passwordConfirm').fill('different passphrase');
  await page.locator('#persist').click();
  await expect(page.locator('#status')).toContainText('confirmation does not match');
  await expect(page.locator('#storage')).toContainText('Unsaved');
  await fillSavePass(page,'aaaaaaaaaaaa');
  await page.locator('#persist').click();
  await expect(page.locator('#status')).toContainText('save complete');
});
test('unsaved changes request a leave warning',async({page})=>{
  await page.goto(url);
  const clean=await page.evaluate(()=>{
    const event=new Event('beforeunload',{cancelable:true});
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(clean).toBe(false);
  await page.locator('#demo').click();
  await expect(page.locator('#storage')).toContainText('Unsaved');
  const dirty=await page.evaluate(()=>{
    const event=new Event('beforeunload',{cancelable:true});
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(dirty).toBe(true);
});
test('removing a parent reparents children and asks before cascading memories',async({page})=>{
  const dialogs=[];
  page.on('dialog',d=>{dialogs.push(d.message());d.accept();});
  await page.goto(url);
  await importData(page,{format:'memory-vault',version:1,messages:[
    {id:'root',title:'Branch demo',role:'user',text:'Root turn',parent:null,time:1},
    {id:'child',title:'Branch demo',role:'assistant',text:'Child turn',parent:'root',time:2}
  ]});
  await expect(page.locator('#count')).toHaveText('2 / 2');
  await page.getByText('Root turn').locator('xpath=ancestor::article').getByRole('button',{name:'Use as memory'}).click();
  await page.locator('#subject').fill('branch.root');
  await page.locator('#value').fill('keep?');
  await page.locator('#approve').click();
  await page.getByText('Root turn').locator('xpath=ancestor::article').getByRole('button',{name:'Remove from session'}).click();
  await expect(page.locator('#count')).toHaveText('1 / 1');
  await expect(page.getByText('Child turn')).toBeVisible();
  await expect(page.locator('#preview')).not.toContainText('keep?');
  expect(dialogs.some(text=>text.includes('linked'))).toBe(true);
});
test('local saves keep previous encrypted snapshots that can be restored',async({page})=>{
  page.on('dialog',d=>d.accept());
  await page.goto(url);
  await page.locator('#demo').click();
  await fillSavePass(page);
  await page.locator('#persist').click();
  await expect(page.locator('#status')).toContainText('save complete');
  await page.getByText('Use as memory').click();
  await page.locator('#subject').fill('theme');
  await page.locator('#value').fill('dark');
  await page.locator('#approve').click();
  await fillSavePass(page);
  await page.locator('#persist').click();
  await expect(page.locator('#status')).toContainText('save complete');
  await expect(page.locator('#historyBox')).toBeVisible();
  const stored=await page.evaluate(()=>new Promise(resolve=>{
    const request=indexedDB.open('memory-vault');
    request.onsuccess=()=>{
      const tx=request.result.transaction('snapshots');
      const current=tx.objectStore('snapshots').get('current');
      const history=tx.objectStore('snapshots').get('history');
      current.onsuccess=()=>{history.onsuccess=()=>{resolve({current:JSON.stringify(current.result),history:history.result,historyText:JSON.stringify(history.result)});request.result.close();};};
    };
  }));
  expect(stored.history).toHaveLength(1);
  expect(stored.current).not.toContain('theme');
  expect(stored.historyText).not.toContain(pass);
  expect(stored.historyText).not.toContain('My workspace theme');
  await page.locator('#historyBox').locator('summary').click();
  await page.locator('#password').fill(pass);
  await page.getByRole('button',{name:'Restore this save'}).click();
  await expect(page.locator('#status')).toContainText('Previous save restored');
  await expect(page.locator('#preview')).not.toContainText('dark');
  await expect(page.locator('#count')).toHaveText('1 / 1');
});
test('reimport applies a newer conversation title after review',async({page})=>{
  await page.goto(url);
  const original=[{role:'user',content:'Keep this turn',title:'Original title',id:'m1',conversation_id:'c1'}];
  const renamed=[{role:'user',content:'Keep this turn',title:'Updated title',id:'m1',conversation_id:'c1'}];
  await importData(page,original);
  await expect(page.getByText('Original title')).toBeVisible();
  await importData(page,renamed,'metadata updates');
  await expect(page.getByText('Updated title')).toBeVisible();
  await expect(page.getByText('Original title')).toHaveCount(0);
  await expect(page.getByText('Keep this turn')).toBeVisible();
});
test('optional encrypted account sync stays off until configured and round-trips',async({page,browser})=>{
  test.setTimeout(180000);
  page.on('dialog',d=>d.accept());
  const syncPass='synthetic sync passphrase';
  await page.goto(url);
  await expect(page.locator('#syncUrl')).toHaveValue('');
  await page.locator('#demo').click();
  await page.locator('#syncUrl').fill('http://127.0.0.1:8787');
  await page.locator('#saveSyncUrl').click();
  await page.waitForURL(url);
  await expect(page.locator('#syncUrl')).toHaveValue('http://127.0.0.1:8787');
  const user='user'+Date.now()+Math.floor(Math.random()*1000);
  await page.locator('#accountUser').fill(user);
  await page.locator('#accountPass').fill(syncPass);
  await page.locator('#accountPassConfirm').fill(syncPass);
  await page.locator('#createAccount').click();
  await expect(page.locator('#status')).toContainText('Account created');
  await page.locator('#demo').click();
  await page.locator('#accountPass').fill(syncPass);
  await page.locator('#syncNow').click();
  await expect(page.locator('#status')).toContainText('Sync complete');
  await expect(page.locator('#syncStatus')).toContainText('Last sync');
  const stored=await page.evaluate(()=>JSON.stringify({local:{...localStorage},session:{...sessionStorage}}));
  expect(stored).not.toContain(syncPass);
  const other=await browser.newPage();
  other.on('dialog',d=>d.accept());
  await other.goto(url);
  await other.locator('#syncUrl').fill('http://127.0.0.1:8787');
  await other.locator('#saveSyncUrl').click();
  await other.waitForURL(url);
  await other.locator('#accountUser').fill(user);
  await other.locator('#accountPass').fill(syncPass);
  await other.locator('#signIn').click();
  await expect(other.locator('#status')).toContainText('Signed in');
  await other.locator('#accountPass').fill(syncPass);
  await other.locator('#syncNow').click();
  await expect(other.locator('#status')).toContainText('Sync complete');
  await expect(other.getByText('My workspace theme is dark.')).toBeVisible();
  await other.locator('#accountPass').fill(syncPass);
  await other.locator('#deleteAccount').click();
  await expect(other.locator('#status')).toContainText('Account deleted');
  await other.close();
});
test('csp allows only the configured sync origin',async({page})=>{
  await page.goto(url);
  const blocked=await page.evaluate(async()=>{
    try{await fetch('http://127.0.0.1:8787/health');return false;}
    catch{return true;}
  });
  expect(blocked).toBe(true);
  await page.locator('#syncUrl').fill('http://127.0.0.1:8787');
  await page.locator('#saveSyncUrl').click();
  await page.waitForURL(url);
  const allowed=await page.evaluate(async()=>{
    const res=await fetch('http://127.0.0.1:8787/health');
    return res.ok;
  });
  expect(allowed).toBe(true);
  const other=await page.evaluate(async()=>{
    try{await fetch('https://example.com');return false;}
    catch{return true;}
  });
  expect(other).toBe(true);
});
