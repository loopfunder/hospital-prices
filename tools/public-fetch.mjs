/** HTTPS-only, public-address requests. DNS is resolved and checked by the socket's
 * lookup callback, so a second DNS lookup cannot rebind a checked hostname. */
import dns from 'node:dns';
import https from 'node:https';
import net from 'node:net';
import { Readable } from 'node:stream';

export function isPublicAddress(raw) {
  const address = raw.replace(/^\[|\]$/g, '').toLowerCase();
  const family = net.isIP(address);
  if (family === 4) {
    const [a,b] = address.split('.').map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && [0,168].includes(b)) ||
      (a === 198 && [18,19,51].includes(b)) || (a === 203 && b === 0));
  }
  // Only global unicast IPv6; reject mapped IPv4, ULA, loopback, link-local,
  // multicast, documentation and protocol-assignment space conservatively.
  if (family === 6) {
    const [first,second] = address.split(':').map(x => parseInt(x || '0',16));
    return first >= 0x2000 && first <= 0x3ffe && first !== 0x2002 &&
      !(first === 0x2001 && (second < 0x200 || second === 0xdb8));
  }
  return false;
}

export function assertPublicUrl(raw, allowedHost = null) {
  const url = new URL(raw);
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) throw new Error('Forbidden URL: public HTTPS without credentials on port 443 required');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) && !isPublicAddress(host)) throw new Error(`Forbidden non-public address: ${host}`);
  if (host === 'localhost' || host.endsWith('.localhost') || !host.includes('.')) throw new Error(`Forbidden non-public hostname: ${host}`);
  if (allowedHost && url.hostname.toLowerCase() !== allowedHost.toLowerCase()) throw new Error('Provenance redirect must stay on registered host');
  return url;
}

export function publicLookup(hostname, options, callback) {
  dns.lookup(hostname, {all:true,verbatim:true}, (error, addresses) => {
    if (error) return callback(error);
    if (!addresses.length || addresses.some(({address}) => !isPublicAddress(address))) return callback(new Error(`Forbidden non-public DNS answer for ${hostname}`));
    if (options?.all) callback(null, addresses);
    else callback(null, addresses[0].address, addresses[0].family);
  });
}

async function request(url, {headers, timeoutMs}) {
  return new Promise((resolve,reject) => {
    const req = https.get(url, {headers, lookup:publicLookup, agent:false}, res => {
      const body = Readable.toWeb(res);
      resolve(new Response(body, {status:res.statusCode,headers:res.headers}));
    });
    // Absolute request/body deadline, including slow trickles.
    const timer = setTimeout(() => req.destroy(new Error('HTTPS request timeout')), timeoutMs);
    req.on('error', reject);
    req.on('close', () => clearTimeout(timer));
  });
}

export async function publicFetch(raw, {fetchImpl = null, allowedHost = null, headers = {}, timeoutMs = 120000, maxRedirects = 5} = {}) {
  let url = assertPublicUrl(raw, allowedHost);
  for (let redirects = 0; ; redirects++) {
    // Native transport pins checked DNS results. fetchImpl is a test-only seam.
    const res = await (fetchImpl || request)(url.href, {headers,timeoutMs,redirect:'manual',signal:AbortSignal.timeout(timeoutMs)});
    if (![301,302,303,307,308].includes(res.status)) return res;
    await res.body?.cancel();
    if (redirects >= maxRedirects) throw new Error('HTTPS redirect limit exceeded');
    const location = res.headers?.get('location');
    if (!location) throw new Error('HTTPS redirect missing Location');
    url = assertPublicUrl(new URL(location,url).href, allowedHost);
  }
}

export async function boundedText(res, maxBytes = 8 * 1024 * 1024) {
  // The text() fallback supports existing dependency-injected fixture responses.
  if (!res.body) {
    const text = await res.text();
    if (Buffer.byteLength(text) > maxBytes) throw new Error('Provenance text size limit exceeded');
    return text;
  }
  const chunks=[]; let size=0;
  for await (const chunk of Readable.fromWeb(res.body)) {
    size += chunk.length;
    if (size > maxBytes) throw new Error('Provenance text size limit exceeded');
    chunks.push(chunk);
  }
  return new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks));
}
