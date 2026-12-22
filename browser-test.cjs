const {test,expect}=require('@playwright/test');
test('synthetic archive workflow',async({page})=>{
 const external=[];page.on('request',r=>{if(!r.url().startsWith('http://127.0.0.1:8000/')&&!r.url().startsWith('blob:'))external.push(r.url())});
 await page.goto('http://127.0.0.1:8000/');
 await page.getByRole('button',{name:'Load sample'}).click();
 await expect(page.getByText('My workspace theme is dark.')).toBeVisible();
 await page.getByRole('searchbox').fill('nonexistent');
 await expect(page.locator('#count')).toHaveText('0 / 1');
 await page.getByRole('searchbox').fill('');
 await page.getByLabel('Backup passphrase').fill('synthetic passphrase');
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
  await page.locator('#password').fill(pass);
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
  await page.locator('#password').fill(pass);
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
    await tab.locator('#password').fill(pass);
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
