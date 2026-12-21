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
