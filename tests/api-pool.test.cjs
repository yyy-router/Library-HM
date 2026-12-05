const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const vm=require('node:vm');
const ts=require('typescript');
global.Observed=value=>value;
const root=path.resolve('.local/ci/logic/dist'),load=file=>require(path.join(root,file));
const {EapiEndpointPool}=load('data/remote/EapiEndpointPool.js');
const {EapiSessionStore}=load('data/remote/EapiSessionStore.js');
const {EapiClient}=load('data/remote/EapiClient.js');
const {BookSourceIdentity}=load('domain/model/BookSourceIdentity.js');
const {Book,BookFormat}=load('domain/model/Book.js');
const {RemoteBookSource}=load('domain/model/RemoteBookSource.js');
const {AccountSession}=load('domain/model/AccountSession.js');
const {BookSnapshot}=load('data/local/BookSnapshot.js');
const {MemorySessionVault}=load('core/security/SessionVault.js');
const {HttpResponse,PreparedHttpRequest,HttpMethod,HttpResponseType}=load('core/network/HttpTypes.js');
const {HttpError,HttpErrorCode}=load('core/network/HttpError.js');
const {AppContainer}=load('app/AppContainer.js');
const [A,B,C,D]=BookSourceIdentity.zlibraryOrigins();
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function gate(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};}
const json=(value,status=200)=>new HttpResponse(status,JSON.stringify(value));
const books=()=>json({success:1,books:[{id:7,title:'Pool book',hash:'abc',cover:'/covers/a.jpg'}]});
const selected=(origin=D,id='7',hash='abc')=>new Book(`remote:${id}:legacy`,'Saved','','EPUB','', '',false,'',0.75,'',undefined,new RemoteBookSource(origin,id,hash));
function signal(){let cancelled=false;const listeners=new Set();return{get cancelled(){return cancelled;},subscribe(fn){if(cancelled)fn();else listeners.add(fn);return()=>listeners.delete(fn);},cancel(){cancelled=true;for(const fn of [...listeners])fn();listeners.clear();}};}
function fixture(handler,origins=[A,B,C],now=()=>1000){const calls=[];const transport={send:async(request,token)=>{calls.push(request);return handler(request,token);}};return{calls,transport,pool:new EapiEndpointPool(transport,origins,now)};}
async function authenticated(handler){const calls=[],vault=new MemorySessionVault(),app=new AppContainer({send:async(request,token)=>{calls.push(request);return handler(request,token);}},A,vault);await app.api.sessions.set('42','synthetic-key',new AccountSession('42','Reader'));return{app,calls,vault};}

test('pool configuration accepts only exact HTTPS origins belonging to one registered source',()=>{
 const transport={send:async()=>json({success:1})};
 for(const origins of [[],[A,A],[A,'https://evil.invalid'],[A,A+'/path'],['http://z-lib.by'],[A,'https://z-lib.by.evil.invalid'],[A,'https://z-lib.by:443']])assert.throws(()=>new EapiEndpointPool(transport,origins),{code:'API_POOL_CONFIG'});
 assert.equal(new EapiEndpointPool(transport,[A,B]).sourceId,'zlibrary');
 const pool=new EapiEndpointPool(transport,[A,B]),copy=pool.origins;copy.push('https://evil.invalid');assert.deepEqual(pool.origins,[A,B]);
});
test('metadata failures switch nodes once each and successful nodes are reused',async()=>{
 const f=fixture(request=>request.url.startsWith(A)?new HttpResponse(504,'gateway'):books());
 const read=()=>f.pool.read(http=>http.get('/eapi/book/most-popular'));
 await read();await read();assert.deepEqual(f.calls.map(call=>new URL(call.url).origin),[A,B,B]);assert.equal(f.pool.current.baseUrl,B);
});
for(const status of [301,307,500,502,503,504])test(`safe reads switch after HTTP ${status}`,async()=>{
 const f=fixture(request=>request.url.startsWith(A)?new HttpResponse(status,''):books());await f.pool.read(http=>http.get('/read'));assert.equal(f.pool.current.baseUrl,B);assert.equal(f.calls.length,2);
});
for(const status of [400,401,403,404,429])test(`HTTP ${status} does not trigger a read replay`,async()=>{
 const f=fixture(()=>new HttpResponse(status,''));await assert.rejects(f.pool.read(http=>http.get('/read')),{status});assert.equal(f.calls.length,1);
});
test('a logical read tries at most three nodes and cooling nodes are skipped until their cooldown ends',async()=>{
 let now=1000;const f=fixture(()=>{throw new HttpError(HttpErrorCode.Timeout);},[A,B,C,D],()=>now);
 await assert.rejects(f.pool.read(http=>http.get('/read')),{code:HttpErrorCode.Timeout});assert.equal(f.calls.length,3);
 await assert.rejects(f.pool.read(http=>http.get('/read')),{code:HttpErrorCode.Timeout});assert.equal(f.calls.length,4);
 await assert.rejects(f.pool.read(http=>http.get('/read')),{code:'API_POOL_UNAVAILABLE'});assert.equal(f.calls.length,4);
 now+=30001;await assert.rejects(f.pool.read(http=>http.get('/read')));assert.equal(f.calls.length,7);
});
test('a late successful request cannot replace a node selected by a newer request',async()=>{
 const pending=gate(),f=fixture(()=>books());const old=f.pool.read(http=>http.baseUrl===A?pending.promise:http.get('/old'));
 await f.pool.read(http=>http.baseUrl===A?Promise.reject(new HttpError(HttpErrorCode.Network)):http.get('/new'));
 assert.equal(f.pool.current.baseUrl,B);pending.resolve(books());await old;assert.equal(f.pool.current.baseUrl,B);
});
test('one metadata operation shares a total deadline and clamps later-node request timeouts',async()=>{
 let now=1000;
 const f=fixture(request=>{if(request.url.startsWith(A)){now+=40000;throw new HttpError(HttpErrorCode.Timeout);}return json({success:1,book:{id:7,title:'Detail'}});},[A,B,C],()=>now);
 const api=new EapiClient(f.pool,new EapiSessionStore(new MemorySessionVault(),'zlibrary'));
 await api.getBookDetails(selected());assert.equal(f.calls.length,2);assert.equal(f.calls[1].connectTimeoutMs,20000);assert.equal(f.calls[1].readTimeoutMs,20000);
 const stopped=fixture(()=>{now+=60001;throw new HttpError(HttpErrorCode.Timeout);},[A,B,C],()=>now);
 await assert.rejects(stopped.pool.read(http=>http.get('/read')),{code:HttpErrorCode.Timeout});assert.equal(stopped.calls.length,1);
});
test('cancellation neither switches nodes nor poisons their health',async()=>{
 const pending=gate(),token=signal(),f=fixture(()=>pending.promise);
 const loading=f.pool.read(http=>http.get('/read',{cancellation:token}),token),rejected=assert.rejects(loading,{code:HttpErrorCode.Cancelled});
 token.cancel();pending.resolve(books());await rejected;assert.equal(f.calls.length,1);
 await f.pool.read(async http=>http.baseUrl);assert.equal(f.pool.current.baseUrl,A);
});
test('side-effecting calls probe anonymously first, submit once, and only a later explicit call tries another node',async()=>{
 const f=fixture(request=>request.url.endsWith('/eapi/info')?json({success:1}):new HttpResponse(504,''));
 await assert.rejects(f.pool.single(http=>http.postForm('/rpc.php',[])),{status:504});
 assert.deepEqual(f.calls.map(call=>new URL(call.url).pathname),['/eapi/info','/rpc.php']);
 await assert.rejects(f.pool.single(http=>http.postForm('/rpc.php',[])),{status:504});
 assert.deepEqual(f.calls.map(call=>new URL(call.url).origin),[A,A,B,B]);
 for(const call of f.calls.filter(call=>call.url.endsWith('/eapi/info')))assert.equal(call.headers['remix-userkey'],undefined);
});
test('shared anonymous preparation is not cancelled by one waiting caller',async()=>{
 const pending=gate(),token=signal(),f=fixture(()=>pending.promise);let submits=0;
 const one=f.pool.single(async()=>{submits++;},token),rejected=assert.rejects(one,{code:HttpErrorCode.Cancelled});
 const two=f.pool.single(async()=>{submits++;return'accepted';});token.cancel();await rejected;
 pending.resolve(json({success:1}));assert.equal(await two,'accepted');assert.equal(submits,1);assert.equal(f.calls.length,1);
});
test('a stale health probe does not route a later single submission through a node already marked failed',async()=>{
 const pending=gate(),f=fixture(()=>books());let sent='';
 f.transport.send=async request=>{f.calls.push(request);if(request.url.endsWith('/eapi/info'))return pending.promise;return books();};
 const submit=f.pool.single(async http=>{sent=http.baseUrl;});
 await f.pool.read(http=>http.baseUrl===A?Promise.reject(new HttpError(HttpErrorCode.Network)):http.get('/metadata'));
 pending.resolve(json({success:1}));await submit;assert.equal(sent,B);
});

test('legacy domain-bound sessions migrate to a source identity and restore through another mirror',async()=>{
 const vault=new MemorySessionVault();await vault.write(JSON.stringify({origin:D,id:'42',key:'synthetic-key'}));
 const sessions=new EapiSessionStore(vault,A);await sessions.restore();assert.equal(sessions.display.accountId,'42');
 const stored=JSON.parse(await vault.read());assert.equal(stored.version,2);assert.equal(stored.sourceId,'zlibrary');assert.equal(stored.origin,undefined);
 const next=new EapiSessionStore(vault,C);await next.restore();assert.equal(next.headers()['remix-userkey'],'synthetic-key');
});
test('unregistered legacy origins and future session versions are preserved rather than promoted or erased',async()=>{
 const vault=new MemorySessionVault(),foreign=JSON.stringify({origin:'https://z-lib.by.evil.invalid',id:'42',key:'synthetic-key'});await vault.write(foreign);
 const sessions=new EapiSessionStore(vault,A);await sessions.restore();assert.equal(sessions.display,undefined);assert.equal(await vault.read(),foreign);
 const future=JSON.stringify({version:99,unknown:'future data'});await vault.write(future);
 await assert.rejects(new EapiSessionStore(vault,A).restore(),{code:'SESSION_STORAGE'});assert.equal(await vault.read(),future);
});

test('foreign source records are preserved before applying current-source credential rules',async()=>{
 for(const record of [
  {version:2,sourceId:'other-provider',id:'reader-alice',key:'synthetic-key'},
  {version:2,sourceId:'other-provider',id:'0',key:'synthetic-key'},
  {version:2,sourceId:'other-provider',id:'42',key:123},
  {version:2,sourceId:'other-provider',credential:{opaque:'synthetic-value'}},
  {origin:'https://other.example.invalid',id:'reader-alice',key:'synthetic-key'}
 ]){
  const vault=new MemorySessionVault(),original=JSON.stringify(record);await vault.write(original);
  const sessions=new EapiSessionStore(vault,'zlibrary');await sessions.restore();await sessions.restore();
  assert.equal(await vault.read(),original);assert.equal(sessions.display,undefined);assert.throws(()=>sessions.headers(),{code:'AUTH_REQUIRED'});
 }
});

test('invalid credentials for the current source are still cleared after identity selection',async()=>{
 for(const credentials of [{id:'reader-alice',key:'synthetic-key'},{id:'0',key:'synthetic-key'},{id:'42',key:123},{id:'42'}]){
  const vault=new MemorySessionVault();await vault.write(JSON.stringify({version:2,sourceId:'zlibrary',...credentials}));
  const sessions=new EapiSessionStore(vault,'zlibrary');await sessions.restore();
  assert.equal(await vault.read(),undefined);assert.equal(sessions.display,undefined);
 }
});
test('legacy session migration failure retains its old value and can be retried',async()=>{
 const original=JSON.stringify({origin:D,id:'42',key:'synthetic-key'});let stored=original,fail=true;
 const vault={read:async()=>stored,write:async value=>{if(fail)throw new Error('write failure');stored=value;},clear:async()=>{stored=undefined;}};
 const sessions=new EapiSessionStore(vault,A);await assert.rejects(sessions.restore());assert.equal(stored,original);assert.equal(sessions.display,undefined);
 fail=false;await sessions.restore();assert.equal(sessions.display.accountId,'42');assert.equal(JSON.parse(stored).sourceId,'zlibrary');
});
test('logout wins over a legacy migration already waiting for its secure write',async()=>{
 const entered=gate(),pending=gate();let stored=JSON.stringify({origin:D,id:'42',key:'synthetic-key'});
 const vault={read:async()=>stored,write:async value=>{entered.resolve();await pending.promise;stored=value;},clear:async()=>{stored=undefined;}};
 const sessions=new EapiSessionStore(vault,A),restore=sessions.restore();await entered.promise;const logout=sessions.clear();pending.resolve();await restore;await logout;
 assert.equal(stored,undefined);assert.equal(sessions.display,undefined);
});
for(const response of [()=>new HttpResponse(401,''),()=>json({success:0,error:'Please login'},403),()=>json({success:0,error:'Invalid credentials'})])test('a mirror rejecting credentials retains the shared session without replaying it elsewhere',async()=>{
 const {app,calls,vault}=await authenticated(response),before=await vault.read();
 await assert.rejects(app.catalog.getRecommended(),{code:'SESSION_REJECTED'});assert.equal(calls.length,1);assert.equal(await vault.read(),before);assert.equal(app.api.sessions.display.accountId,'42');
});
test('public and authenticated metadata use the pool, and non-JSON validation pages fail over',async()=>{
 const {app,calls}=await authenticated(request=>request.url.startsWith(A)?new HttpResponse(200,'<html>verification</html>'):books());
 const found=await app.catalog.search('query');assert.equal(found.books.length,1);assert.equal(found.books[0].source.sourceId,'zlibrary');assert.equal(found.books[0].source.origin,B);
 assert.equal(found.books[0].source.coverUrl,B+'/covers/a.jpg');assert.equal(calls[0].headers['remix-userkey'],'synthetic-key');
 await app.catalog.getPopular();assert.equal(calls.at(-1).headers['remix-userkey'],undefined);assert.equal(calls.at(-1).headers.cookie,undefined);
});
test('business errors and download quotas do not initiate a pool replay',async()=>{
 const {app,calls,vault}=await authenticated(request=>request.url.endsWith('/eapi/info')?json({success:1}):json({success:0,error:'Daily download limit reached'},403));
 await assert.rejects(app.api.getDownloadLink(selected()),{code:'DOWNLOAD_LIMIT'});assert.equal(calls.filter(call=>call.url.endsWith('/file')).length,1);assert.ok(await vault.read());
});

test('a rejected health probe blocks login and download links without failover, credential loss or cooldown',async()=>{
 for(const success of [0,false])for(const kind of ['login','download']){
  let reject=true;
  const {app,calls,vault}=await authenticated(request=>{
   if(request.url.endsWith('/eapi/info'))return json(reject&&request.url.startsWith(A)?{success,error:'Access denied'}:{success:1});
   return json({success:1,response:{user_id:42,user_key:'synthetic-key'},file:{downloadLink:'https://files.example.invalid/book.epub'}});
  });
  const before=await vault.read();
  const submit=()=>kind==='login'?app.api.login('reader@example.invalid','synthetic-password'):app.api.getDownloadLink(selected());
  await assert.rejects(submit(),{code:'REMOTE_REJECTED'});
  assert.deepEqual(calls.map(call=>call.url),[A+'/eapi/info']);assert.equal(app.api.http.baseUrl,A);assert.equal(await vault.read(),before);
  assert.equal(calls[0].headers['remix-userkey'],undefined);assert.equal(calls[0].body,undefined);
  reject=false;await submit();
  assert.deepEqual(calls.map(call=>call.url),[A+'/eapi/info',A+'/eapi/info',A+(kind==='login'?'/rpc.php':'/eapi/book/7/abc/file')]);
 }
});

test('malformed health-probe JSON still permits failover before a single login submission',async()=>{
 const calls=[],app=new AppContainer({send:async request=>{
  calls.push(request);if(request.url.startsWith(A))return new HttpResponse(200,'<html>gateway</html>');
  return request.url.endsWith('/eapi/info')?json({success:1}):json({response:{user_id:42,user_key:'synthetic-key'}});
 }},A);
 await app.api.login('reader@example.invalid','synthetic-password');
 assert.deepEqual(calls.map(call=>call.url),[A+'/eapi/info',B+'/eapi/info',B+'/rpc.php']);
 for(const call of calls.slice(0,2)){assert.equal(call.headers['remix-userkey'],undefined);assert.equal(call.body,undefined);}
});

test('HTTP authentication and rate limits during health probing preserve the session and never submit business calls',async()=>{
 for(const status of [401,403,429]){
  const {app,calls,vault}=await authenticated(()=>new HttpResponse(status,'')),before=await vault.read();
  await assert.rejects(app.api.getDownloadLink(selected()),{code:HttpErrorCode.Status,status});
  assert.deepEqual(calls.map(call=>call.url),[A+'/eapi/info']);assert.equal(await vault.read(),before);
 }
});
test('a login probes without credentials and never repeats its password submission after a gateway failure',async()=>{
 const calls=[],app=new AppContainer({send:async request=>{calls.push(request);return request.url.endsWith('/eapi/info')?json({success:1}):new HttpResponse(504,'');}},A);
 await assert.rejects(app.account.signIn('reader@example.invalid','synthetic-password'),{status:504});
 assert.equal(calls.filter(call=>call.method==='POST').length,1);assert.equal(calls[0].body,undefined);assert.equal(calls[0].headers['remix-userkey'],undefined);
 assert.equal(new URLSearchParams(calls[1].body).get('redirectUrl'),A+'/');
});

test('anonymous preflight chooses a live mirror before login and old saved books obtain links from that mirror',async()=>{
 const calls=[],app=new AppContainer({send:async request=>{
  calls.push(request);
  if(request.url.startsWith(A))return new HttpResponse(504,'');
  if(request.url.endsWith('/eapi/info'))return json({success:1});
  if(request.url.endsWith('/rpc.php'))return json({response:{user_id:42,user_key:'synthetic-key'}});
  if(request.url.endsWith('/eapi/user/profile'))return json({success:1,user:{id:42,name:'Reader'}});
  return json({success:1,file:{downloadLink:'/download/temporary'}});
 }},A);
 await app.account.signIn('reader@example.invalid','synthetic-password');
 const login=calls.find(call=>call.url.endsWith('/rpc.php'));assert.equal(new URL(login.url).origin,B);
 assert.equal(new URLSearchParams(login.body).get('redirectUrl'),B+'/');assert.equal(calls.filter(call=>call.url.endsWith('/rpc.php')).length,1);
 for(const call of calls.filter(call=>call.url.endsWith('/eapi/info')||call.url.endsWith('/rpc.php')))assert.equal(call.headers['remix-userkey'],undefined);
 assert.equal(await app.api.getDownloadLink(selected()),B+'/download/temporary');assert.equal(calls.at(-1).headers['remix-userkey'],'synthetic-key');
 assert.equal(calls.filter(call=>call.url.endsWith('/file')).length,1);
});
test('download-link submission is single and cancellation while probing prevents it from being sent',async()=>{
 const {app,calls}=await authenticated(request=>request.url.endsWith('/eapi/info')?json({success:1}):new HttpResponse(504,''));
 await assert.rejects(app.api.getDownloadLink(selected()),{status:504});assert.equal(calls.filter(call=>call.url.endsWith('/file')).length,1);
 const pending=gate(),token=signal(),f=await authenticated(()=>pending.promise),loading=f.app.api.getDownloadLink(selected(),token),rejected=assert.rejects(loading,{code:HttpErrorCode.Cancelled});
 await tick();token.cancel();await rejected;pending.resolve(json({success:1}));await tick();assert.equal(f.calls.filter(call=>call.url.endsWith('/file')).length,0);
});

test('generic mutation and file paths cannot bypass the single-submission policy',async()=>{
 for(const operation of [api=>api.post('/eapi/user/update',[]),api=>api.get('/eapi/book/7/abc/file'),api=>api.getPublic('/unknown')]){
  const {app,calls}=await authenticated(request=>request.url.endsWith('/eapi/info')?json({success:1}):new HttpResponse(504,''));
  await assert.rejects(operation(app.api),{status:504});assert.equal(calls.filter(call=>!call.url.endsWith('/eapi/info')).length,1);
 }
});

test('logout during read failover prevents old credentials from reaching the next mirror',async()=>{
 const pending=gate(),entered=gate(),{app,calls,vault}=await authenticated(()=>{entered.resolve();return pending.promise;});
 const loading=app.catalog.getRecommended(),rejected=assert.rejects(loading,{code:'REQUEST_SUPERSEDED'});
 await entered.promise;await app.api.sessions.clear();pending.reject(new HttpError(HttpErrorCode.Timeout));await rejected;
 assert.equal(calls.length,1);assert.equal(await vault.read(),undefined);
});
test('response URL resolution uses the responding node even when a concurrent request selects another node',async()=>{
 const pending=gate(),entered=gate();let first=true;
 const {app}=await authenticated(request=>{if(first){first=false;entered.resolve();return pending.promise;}if(request.url.startsWith(A))throw new HttpError(HttpErrorCode.Network);return books();});
 const old=app.catalog.getPopular();await entered.promise;await app.catalog.getPopular();assert.equal(app.api.http.baseUrl,B);
 pending.resolve(json({success:1,requestOrigin:'https://evil.invalid',books:[{id:7,title:'Old request',hash:'abc',cover:'/cover.jpg'}]}));
 const result=await old;assert.equal(result[0].source.origin,A);assert.equal(result[0].source.coverUrl,A+'/cover.jpg');assert.equal(app.api.http.baseUrl,B);
});
test('old books work through the new mirror and known mirrors share collection and metadata identity',async()=>{
 const app=new AppContainer({send:async()=>json({success:1,book:{id:7,title:'Detailed',cover:'/detail.jpg'}})},A),old=selected();
 const encoded=JSON.parse(BookSnapshot.encode(old));delete encoded.source.sourceId;const restored=BookSnapshot.decode(JSON.stringify(encoded),old.id);
 assert.equal(restored.id,old.id);assert.equal(restored.source.sourceId,'zlibrary');assert.equal(restored.collectionKey,'remote:7');assert.equal(app.api.bookPath(restored),'/eapi/book/7/abc');
 const incoming=selected(B,'7','new-hash');assert.equal(incoming.collectionKey,restored.collectionKey);
 const sparse=selected(D,'7',''),enriched=sparse.fillMissingMetadata(incoming);assert.equal(enriched.source.hash,'new-hash');assert.equal(enriched.source.origin,D);assert.equal(enriched.id,sparse.id);
 const details=await app.catalog.getDetails(restored);assert.equal(details.book.source.coverUrl,A+'/detail.jpg');assert.equal(details.book.id,old.id);
 const foreign=selected('https://evil.invalid');assert.notEqual(foreign.collectionKey,old.collectionKey);assert.throws(()=>app.api.bookPath(foreign),{code:'INVALID_BOOK_SOURCE'});
 encoded.source.origin='https://evil.invalid';encoded.source.sourceId='zlibrary';assert.throws(()=>BookSnapshot.decode(JSON.stringify(encoded),old.id),{code:'BOOKSHELF_DATA'});
});

function nativeApi(handler){
 const state={sessions:[],requests:[],cancelled:0,closed:0};
 class Request{constructor(url,method,headers,content){Object.assign(this,{url,method,headers,content});}}
 const rcp={Request,createSession(configuration){state.sessions.push(configuration);return{fetch(request){state.requests.push(request);return handler(request);},cancel(){state.cancelled++;},close(){state.closed++;}};}};
 const relative='platform/network/HarmonyApiHttpTransport.ets',source=fs.readFileSync(path.join('entry/src/main/ets',relative),'utf8');
 const module={exports:{}},js=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
 vm.runInNewContext(js,{module,exports:module.exports,ArrayBuffer,Uint8Array,Promise,
  require:name=>name==='@kit.RemoteCommunicationKit'?{rcp}:name==='@kit.ArkTS'?{util:{TextDecoder:class{decodeToString(bytes){return new TextDecoder().decode(bytes);}}}}:name.startsWith('@kit.')?{}:require(path.resolve(root,path.dirname(relative),name))});
 return{state,transport:new module.exports.HarmonyApiHttpTransport()};
}
const prepared=(max=5242880)=>new PreparedHttpRequest(A+'/eapi/info',HttpMethod.GET,{accept:'application/json'},undefined,10000,30000,max,HttpResponseType.Text);
test('native API transport disables redirects and cookies, applies timeouts, and copies chunk data',async()=>{
 const f=nativeApi(async request=>{const first=new TextEncoder().encode('{"success":1}');request.destination(first.buffer);first.fill(0);return{statusCode:200,headers:{'content-type':'application/json'}};});
 const response=await f.transport.send(prepared());assert.equal(response.json().success,1);assert.equal(f.state.sessions[0].requestConfiguration.transfer.autoRedirect,false);
 assert.equal(f.state.sessions[0].requestConfiguration.transfer.timeout.connectMs,10000);assert.equal(f.state.sessions[0].requestConfiguration.transfer.timeout.transferMs,30000);
 assert.equal(f.state.sessions[0].cookieRepository,undefined);assert.equal(f.state.sessions[0].cookies,undefined);assert.equal(f.state.closed,1);
});
test('native API transport returns redirects without forwarding the request and bounds received bytes',async()=>{
 const redirect=nativeApi(async()=>({statusCode:307,headers:{location:'https://evil.invalid'}}));
 assert.equal((await redirect.transport.send(prepared())).status,307);assert.equal(redirect.state.requests.length,1);
 const oversized=nativeApi(async request=>{request.destination(new Uint8Array(5).buffer);return{statusCode:200,headers:{}};});
 await assert.rejects(oversized.transport.send(prepared(4)),{code:HttpErrorCode.InvalidResponse});assert.equal(oversized.state.cancelled,1);assert.equal(oversized.state.closed,1);
});
test('native API cancellation rejects immediately and ignores data delivered after close',async()=>{
 const pending=gate(),token=signal(),f=nativeApi(()=>pending.promise),loading=f.transport.send(prepared(),token),rejected=assert.rejects(loading,{code:HttpErrorCode.Cancelled});
 token.cancel();await rejected;assert.equal(f.state.cancelled,1);assert.equal(f.state.closed,1);
 f.state.requests[0].destination(new Uint8Array(8).buffer);pending.resolve({statusCode:200,headers:{}});await tick();assert.equal(f.state.closed,1);
});

test('native cancellation during subscription never sends the request or leaves a rejected promise unhandled',async()=>{
 let cancelled=false;const token={get cancelled(){return cancelled;},subscribe(fn){cancelled=true;fn();return()=>{};}};
 const f=nativeApi(async()=>({statusCode:200,headers:{}}));
 await assert.rejects(f.transport.send(prepared(),token),{code:HttpErrorCode.Cancelled});await tick();
 assert.equal(f.state.requests.length,0);assert.equal(f.state.closed,1);
});

test('native synchronous fetch failure closes its session and preserves timeout classification',async()=>{
 const f=nativeApi(()=>{throw{code:1007900028};});
 await assert.rejects(f.transport.send(prepared()),{code:HttpErrorCode.Timeout});assert.equal(f.state.closed,1);
});
