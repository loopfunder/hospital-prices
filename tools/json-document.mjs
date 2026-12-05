/** Streaming JSON grammar validator. Retains one bounded MRF item, not the file.
 * Only a root standard_charge_information array supplies charge items. All other
 * values are still syntax checked; duplicate keys and truncated files fail closed. */
export function createJsonDocumentScanner(onItem, {maxRecordBytes = 32 * 1024 * 1024} = {}) {
  const stack=[]; let activeKeyBytes=0; let rootDone=false, sawArray=false, first=true;
  let token='', tokenKind=null, escaped=false;
  let capture=null, captureDepth=0, captureBytes=0, count=0;
  let hospitalName=null, templateVersion='unknown';
  const fail = message => { throw new Error(`Invalid CMS JSON: ${message}`); };
  const top = () => stack.at(-1);
  function valueDone(value) {
    const parent=top();
    if (!parent) { rootDone=true; return; }
    if (parent.kind==='object') {
      if (parent.state!=='value') fail('unexpected value');
      if (stack.length===1) {
        if (parent.key==='hospital_name') hospitalName=typeof value==='string'?value:null;
        if (parent.key==='version') templateVersion=typeof value==='string'?value:'unknown';
      }
      parent.state='comma';
    } else {
      if (!['value','first'].includes(parent.state)) fail('unexpected array value');
      parent.state='comma';
    }
  }
  function accept(kind,value) {
    const parent=top();
    if (kind==='string' && parent?.kind==='object' && ['key','first'].includes(parent.state)) {
      if (parent.keys.has(value)) fail('duplicate object key');
      if (parent.keys.size>=10000) fail('object key limit exceeded');
      const keyBytes=Buffer.byteLength(value);
      activeKeyBytes+=keyBytes; parent.keyBytes+=keyBytes;
      if(activeKeyBytes>maxRecordBytes) fail('object key byte limit exceeded');
      parent.keys.add(value); parent.key=value; parent.state='colon'; return;
    }
    if (kind===':' && parent?.kind==='object' && parent.state==='colon') { parent.state='value'; return; }
    if (kind===',') {
      if (!parent || parent.state!=='comma') fail('unexpected comma');
      parent.state=parent.kind==='object'?'key':'value'; return;
    }
    if (kind==='}' || kind===']') {
      if (!parent || (kind==='}' ? parent.kind!=='object':parent.kind!=='array') || !['first','comma'].includes(parent.state)) fail('unexpected closing delimiter');
      activeKeyBytes-=parent.keyBytes;
      stack.pop();
      if (capture!==null && stack.length===captureDepth) {
        const item=capture; capture=null; count++; onItem(item);
      }
      valueDone(null); return;
    }
    if (rootDone) fail('trailing content');
    if (parent && !['value','first'].includes(parent.state)) fail('expected comma, colon or key');
    if (!parent && kind!=='{') fail('root must be an object');
    if (parent?.kind==='array' && parent.chargeArray && kind!=='{') fail('charge array items must be objects');
    if (kind==='{' || kind==='[') {
      const chargeArray = kind==='[' && stack.length===1 && parent.key==='standard_charge_information';
      if (stack.length===1 && parent.key==='standard_charge_information' && !chargeArray) fail('standard_charge_information must be an array');
      if (chargeArray) sawArray=true;
      if (parent?.chargeArray) { capture='{'; captureBytes=1; captureDepth=stack.length; }
      if (stack.length>=128) fail('nesting limit exceeded');
      stack.push({kind:kind==='{'?'object':'array',state:'first',keys:new Set(),keyBytes:0,key:null,chargeArray}); return;
    }
    if (stack.length===1 && parent.key==='standard_charge_information') fail('standard_charge_information must be an array');
    valueDone(value);
  }
  function finishToken() {
    let value;
    try { value=JSON.parse(token); } catch { fail('malformed token'); }
    if (tokenKind==='bare' && typeof value==='object' && value!==null) fail('invalid primitive');
    accept(tokenKind==='string'?'string':'primitive',value); token='';tokenKind=null;
  }
  function push(text) {
    if (first) { first=false; if (text.charCodeAt(0)===0xfeff) text=text.slice(1); }
    for (const ch of text) {
      if (capture!==null) {
        capture+=ch;
        captureBytes += Buffer.byteLength(ch);
        if (captureBytes>maxRecordBytes) fail('JSON record size limit exceeded');
      }
      if (tokenKind==='string') {
        token+=ch;
        if (token.length>maxRecordBytes) fail('JSON token size limit exceeded');
        if (escaped) escaped=false;
        else if (ch==='\\') escaped=true;
        else if (ch==='"') finishToken();
        continue;
      }
      if (tokenKind==='bare') {
        if (!/[\s,\]}]/.test(ch)) { token+=ch; if (token.length>maxRecordBytes) fail('JSON token size limit exceeded'); continue; }
        finishToken();
      }
      if (/\s/.test(ch)) { if (!/[ \t\r\n]/.test(ch)) fail('non-JSON whitespace'); continue; }
      if (ch==='"') { tokenKind='string';token='"'; }
      else if ('{}[]:,'.includes(ch)) accept(ch);
      else { tokenKind='bare';token=ch; }
    }
  }
  return {
    push,
    finish() {
      if (tokenKind==='bare') finishToken();
      if (tokenKind || stack.length || !rootDone) fail('incomplete document');
      if (!sawArray) fail('missing root standard_charge_information array');
      return {hospitalName,templateVersion,format:'json',recordsProcessed:count};
    }
  };
}
