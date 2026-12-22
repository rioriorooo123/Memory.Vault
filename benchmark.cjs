// A deliberately repetitive workload for checking round trips, not a prediction of compression.
const assert=require("node:assert/strict");
const P=require("./portable"), I=require("./imports"), V=require("./vault");
async function measure(messages){
  const data=Array.from({length:messages},(_,i)=>({
    role:"user",content:("Synthetic message number "+i+" ").padEnd(1000,"abcde ")
  }));
  const start=performance.now();
  const state=P.merge(P.empty(),I.provider(data).records).next;
  const raw=P.snapshot(state),loaded=performance.now();
  const box=await V.encrypt(raw,"synthetic passphrase"),saved=performance.now();
  const restored=P.restore(await V.decrypt(box,"synthetic passphrase"));
  const end=performance.now();
  assert.deepEqual(restored,state);
  return {messages,rawBytes:P.bytes(raw),encryptedBytes:P.bytes(JSON.stringify(box)),
    importMs:Math.round(loaded-start),saveMs:Math.round(saved-loaded),restoreMs:Math.round(end-saved)};
}
(async()=>{for(const n of [1000,9900])console.log(await measure(n));})();
