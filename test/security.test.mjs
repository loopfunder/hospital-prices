import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Readable } from 'node:stream';
import zlib from 'node:zlib';
import { extractFromStream, extractFromUrl } from '../tools/extract.mjs';
import { verifySourceUrl as verifyEncompass } from '../adapters/encompass-health.mjs';
import { getAdapter } from '../adapters/index.mjs';
import { validateAtlasItem } from '../tools/desk-check/atlas-item.mjs';
const opts = { hospitalId: 'fixture-hospital', sourceUrl: 'https://hospital.example.org/mrf.json' };
const fixture = fs.readFileSync('test/fixtures/cms-v3-json.json', 'utf8');
const run = (s, extra = {}) => extractFromStream(Readable.from([Buffer.from(s)]), {...opts, ...extra});
test('remote extraction rejects loopback literals before network access', async () => {
  await assert.rejects(() => extractFromUrl('https://127.0.0.1/mrf.json', opts), /public|forbidden/i);
});
test('provenance fetch does not follow a redirect off the registered host', async () => {
  let calls = 0;
  const slot = {registered_domain:'www.encompasshealth.com', cms_hpt_url:'https://www.encompasshealth.com/cms-hpt.txt',mrf_url:'https://edge.sitecorecloud.io/a.csv'};
  await assert.rejects(() => verifyEncompass(slot, {fetchImpl: async () => { calls++; return {ok:true,status:302,headers:new Headers({location:'https://127.0.0.1/metadata'}), text:async()=>`mrf-url: ${slot.mrf_url}`}; }}), /public|forbidden|redirect/i);
  assert.equal(calls, 1);
});
test('rejects truncated JSON before producing a canonical attestation', async () => {
  await assert.rejects(() => run(fixture.slice(0, fixture.lastIndexOf(']'))), /JSON|incomplete|truncat/i);
});
test('rejects duplicate top-level arrays rather than attesting the first array', async () => {
  const smuggled = fixture.trim().slice(0, -1) + ',"standard_charge_information": []}';
  await assert.rejects(() => run(smuggled), /duplicate|JSON/i);
});
test('rejects nested decoy charge array and trailing non-JSON payload', async () => {
  const decoy = '{"decoy":' + fixture + ',"standard_charge_information":[]}';
  const out = await run(decoy);
  assert.equal(out.record.procedures['70551'].gross_charge, null);
  await assert.rejects(() => run(fixture + 'UNTRUSTED'), /JSON|trailing/i);
});
test('bounds CSV logical records, including multiline quoted records', async () => {
  for (const huge of ['x'.repeat(2048), '"' + ('x\n'.repeat(1024))]) {
    await assert.rejects(() => run(huge, {limits:{maxRecordBytes:1024}}), /limit|large/i);
  }
});
test('bounds JSON objects even when code prefilter would skip them', async () => {
  const huge = JSON.stringify({standard_charge_information:[{description:'x'.repeat(2048)}]});
  await assert.rejects(() => run(huge, {limits:{maxRecordBytes:1024}}), /limit|large/i);
});
function zip(payload) {
  const deflated = zlib.deflateRawSync(payload); const name=Buffer.from('mrf.json'); const h=Buffer.alloc(30);
  h.writeUInt32LE(0x04034b50); h.writeUInt16LE(8,8); h.writeUInt32LE(deflated.length,18); h.writeUInt32LE(payload.length,22); h.writeUInt16LE(name.length,26);
  return Buffer.concat([h,name,deflated]);
}
test('ZIP expansion limit rejects as a promise without uncaught data-handler errors', async () => {
  await assert.rejects(() => extractFromStream(Readable.from([zip(Buffer.from(fixture))]), {...opts,limits:{maxExpandedBytes:1024}}), /limit|large/i);
});
test('adapter names cannot resolve Object.prototype entries', () => {
  for (const name of ['__proto__','constructor','toString']) assert.throws(() => getAdapter(name), /Unknown adapter/);
});
test('canonical checker rejects duplicate keys and prototype smuggling', async () => {
  const base = (await run(fixture)).canonical;
  const slot={id:opts.hospitalId,registered_domain:'hospital.example.org'};
  for (const raw of [base.replace('{','{"__proto__":{"polluted":true},'),base.replace('"attested_original": true','"attested_original": false, "attested_original": true')]) assert.equal(validateAtlasItem(raw,slot).ok,false);
  assert.equal({}.polluted,undefined);
});

test('bounds total unique accumulator values rather than retaining unlimited payer keys', async () => {
  const obj=JSON.parse(fixture);
  obj.standard_charge_information[0].standard_charges[0].payers_information = Array.from({length:20},(_,i)=>({payer_name:`payer-${i}`,plan_name:'plan',standard_charge_dollar:i+1}));
  await assert.rejects(()=>run(JSON.stringify(obj),{limits:{maxAccumulatorEntries:10}}),/limit/i);
});

test('sniffs JSON correctly across split BOM and whitespace chunks', async () => {
  const parts=[Buffer.from([0xef]),Buffer.from([0xbb]),Buffer.from([0xbf]),Buffer.from('   '),Buffer.from(fixture)];
  const out=await extractFromStream(Readable.from(parts), opts);
  assert.equal(out.record.procedures['70551'].gross_charge,3500.1);
});

test('streaming JSON scanner is invariant under one-byte chunk boundaries', async () => {
  const bytes=Buffer.from(fixture);
  const out=await extractFromStream(Readable.from([...bytes].map(b=>Buffer.from([b]))),opts);
  assert.equal(out.record.procedures['70551'].gross_charge,3500.1);
});

test('rejects a truncated stored ZIP instead of attesting partial source', async () => {
  const payload=Buffer.from(fixture); const h=Buffer.alloc(30);h.writeUInt32LE(0x04034b50);h.writeUInt16LE(0,8);h.writeUInt32LE(payload.length+100,18);
  await assert.rejects(()=>extractFromStream(Readable.from([Buffer.concat([h,payload])]),opts), /ZIP|truncat/i);
});

test('CI does not persist checkout credentials and has a finite execution timeout', () => {
  const yml=fs.readFileSync('.github/workflows/desk-check.yml','utf8');
  assert.match(yml,/persist-credentials: false/);
  assert.match(yml,/timeout-minutes: [1-9][0-9]*/);
});

test('public fetch rejects redirects to private, mapped, and alternate-form IPs before a second request', async () => {
  const {publicFetch}=await import('../tools/public-fetch.mjs');
  for(const target of ['https://127.1/x','https://2130706433/x','https://10.1.2.3/x','https://169.254.169.254/x','https://[::ffff:127.0.0.1]/x','http://example.com/x']) {
    let calls=0;
    await assert.rejects(()=>publicFetch('https://public.example.org/start',{fetchImpl:async()=>{calls++;return new Response(null,{status:302,headers:{location:target}});}}),/public|forbidden/i);
    assert.equal(calls,1);
  }
});

test('socket DNS lookup rejects mixed public/private answers and pins public answers', async t => {
  const {default:dns}=await import('node:dns');
  const {publicLookup,isPublicAddress}=await import('../tools/public-fetch.mjs');
  const lookup=(answers)=>{t.mock.method(dns,'lookup',(_host,_opts,cb)=>cb(null,answers));return new Promise(resolve=>publicLookup('hospital.example.org',{},(...args)=>resolve(args)));};
  assert.match(String((await lookup([{address:'1.1.1.1',family:4},{address:'10.0.0.1',family:4}]))[0]),/public/i);
  t.mock.restoreAll();
  const pinned=await lookup([{address:'1.1.1.1',family:4}]);
  assert.deepEqual(pinned,[null,'1.1.1.1',4]);
  for(const ip of ['::1','fc00::1','fe80::1','::ffff:192.168.1.1','2001:0000::1','2001:db8::1','3fff::1']) assert.equal(isPublicAddress(ip),false,ip);
  assert.equal(isPublicAddress('2606:4700:4700::1111'),true);
});

test('bounds retained payer-key bytes as well as entry count', async () => {
  const obj=JSON.parse(fixture);
  obj.standard_charge_information[0].standard_charges[0].payers_information = Array.from({length:5},(_,i)=>({payer_name:'x'.repeat(100)+i,plan_name:'plan',standard_charge_dollar:1}));
  await assert.rejects(()=>run(JSON.stringify(obj),{limits:{maxAccumulatorBytes:256}}),/limit/i);
});

test('rejects invalid UTF-8, unclosed quoted CSV, and raw byte overflow',async()=>{
 await assert.rejects(()=>extractFromStream(Readable.from([Buffer.concat([Buffer.from(fixture),Buffer.from([0xff])])]),opts),/encoded|encoding/i);
 await assert.rejects(()=>run('"hospital_name\n'),/Incomplete/i);
 await assert.rejects(()=>run(fixture,{limits:{maxSourceBytes:100}}),/Source.*limit/i);
});

test('multi-chunk ZIP parser failures reject and stop decompression cleanly', {timeout:2000}, async()=>{
 const payload=zip(Buffer.from('{"standard_charge_information":[{"description":"'+ 'x'.repeat(20000) +'"}]}'));
 const parts=Array.from({length:payload.length},(_,i)=>payload.subarray(i,i+1));
 await assert.rejects(()=>extractFromStream(Readable.from(parts),{...opts,limits:{maxRecordBytes:1024}}),/limit/i);
});

test('rejects a high-ratio ZIP even when individual records are small', async()=>{
 const payload=zip(Buffer.from(fixture+' '.repeat(2*1024*1024)));
 await assert.rejects(()=>extractFromStream(Readable.from([payload]),{...opts,limits:{maxExpansionRatio:100}}),/expansion ratio/i);
});
