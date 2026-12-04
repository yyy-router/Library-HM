const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
global.Observed=value=>value;
const load=file=>require(path.resolve('.local/ci/logic/dist',file));
const {Book,BookFormat}=load('domain/model/Book.js');
const {BookSearchPage}=load('domain/model/BookSearchPage.js');
const {RemoteBookSource}=load('domain/model/RemoteBookSource.js');
const {AccountSession}=load('domain/model/AccountSession.js');
const {HomeViewModel}=load('features/home/HomeViewModel.js');
const {MemoryBookshelfRepository}=load('data/local/MemoryBookshelfRepository.js');
const {MemorySessionVault}=load('core/security/SessionVault.js');
const {AppError}=load('core/error/AppError.js');
const {HttpResponse}=load('core/network/HttpTypes.js');
const {AppContainer}=load('app/AppContainer.js');
const origin='https://example.invalid';
const book=(id,hash='a')=>new Book(`remote:${id}:${hash}`,`Book ${id}`,'',BookFormat.EPUB,'','',false,'',0.75,'',undefined,new RemoteBookSource(origin,String(id),hash));
const page=(books,index=1,more=false)=>new BookSearchPage(books,index,more);
const raw=id=>({id,title:`Book ${id}`,hash:'a',extension:'epub'});
function deferred(){let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};}
async function fixture(search){
 const calls=[],catalog={search:async(query,index)=>{calls.push({query,index});return search(query,index);},getPopular:async()=>[],getRecommended:async()=>[]};
 const account={getSession:async()=>undefined,signOut:async()=>{}},shelf=new MemoryBookshelfRepository();
 const home=new HomeViewModel(catalog,shelf,account);home.keyword='old';await home.search();return{home,calls,shelf};
}
async function remote(response){
 const calls=[],app=new AppContainer({send:async request=>{calls.push(request);return new HttpResponse(200,JSON.stringify(response()));}},origin,new MemorySessionVault());
 await app.api.sessions.set('42','synthetic-key',new AccountSession('42','Reader'));return{app,calls};
}

test('EAPI search requests the selected page and preserves the existing authentication and format filters',async()=>{
 const {app,calls}=await remote(()=>({success:1,books:[raw(1)],pagination:{current:'2',total_pages:'3'}}));
 const result=await app.catalog.search(' 中文 ',2),body=new URLSearchParams(calls[0].body);
 assert.equal(body.get('message'),'中文');assert.equal(body.get('page'),'2');assert.equal(body.get('limit'),'20');
 assert.deepEqual(body.getAll('extensions[]'),['epub','pdf']);assert.equal(calls[0].headers['remix-userkey'],'synthetic-key');
 assert.equal(result.page,2);assert.equal(result.hasMore,true);assert.equal(result.books[0].source.id,'1');
});
test('EAPI end detection honors total pages and otherwise waits for an empty raw page, including clamped short pages',async()=>{
 let response={success:1,books:[raw(1)],pagination:{current:2,total_pages:2}};
 const {app}=await remote(()=>response);assert.equal((await app.catalog.search('book',2)).hasMore,false);
 for(const pagination of [undefined,null,{}]){
  response={success:1,books:[raw(1),raw(1),{id:2}],pagination};
  const result=await app.catalog.search('book',2);assert.equal(result.books.length,1);assert.equal(result.hasMore,true);
 }
 response={success:1,books:[],pagination:{current:3,total_pages:0}};
 assert.equal((await app.catalog.search('book',3)).hasMore,false);
});
test('wrong or malformed EAPI page metadata rejects without clearing the account',async()=>{
 let pagination;const {app}=await remote(()=>({success:1,books:[raw(1)],pagination}));
 for(const invalid of ['invalid',[],{current:1},{current:0},{current:'bad'},{total_pages:-1},{total_pages:'bad'},{total_pages:1}]){
  pagination=invalid;await assert.rejects(app.catalog.search('book',2),{code:'INVALID_RESPONSE'});
 }
 assert.ok(app.api.sessions.display);
});
test('invalid search page input is rejected before making an HTTP request',async()=>{
 const {app,calls}=await remote(()=>({success:1,books:[]}));
 for(const index of [0,-1,1.5,Infinity,Number.MAX_SAFE_INTEGER+1])await assert.rejects(app.catalog.search('book',index),{code:'INVALID_PAGE'});
 assert.equal(calls.length,0);
});
test('pagination appends unique source IDs while preserving existing cards, search viewport and discovery revision',async()=>{
 const first=Array.from({length:20},(_,i)=>book(i+1)),next=[book(20,'new-hash'),...Array.from({length:19},(_,i)=>book(i+21))];
 const {home,calls}=await fixture((_,index)=>page(index===1?first:next,index,index===1));
 const searchRevision=home.searchResultRevision,discoveryRevision=home.discoveryRevision;
 await home.loadMore();assert.equal(home.results.length,39);assert.equal(home.results[0],first[0]);assert.equal(home.results[19],first[19]);
 assert.equal(home.searchResultRevision,searchRevision);assert.equal(home.discoveryRevision,discoveryRevision);
 assert.deepEqual(calls,[{query:'old',index:1},{query:'old',index:2}]);assert.equal(home.hasMoreResults,false);
 await home.loadMore();assert.equal(calls.length,2);
});
test('repeated reach-end notifications share one request and do not lock the main search action',async()=>{
 const pending=deferred(),{home,calls}=await fixture((_,index)=>index===1?page([book(1)],1,true):pending.promise);
 const loading=home.loadMore();assert.equal(home.loadingMore,true);assert.equal(home.busy,false);
 await home.loadMore();await home.loadMore();assert.equal(calls.length,2);
 pending.resolve(page([book(2)],2,false));await loading;assert.equal(home.loadingMore,false);assert.equal(home.results.length,2);
});
test('page failure retains the accepted list and retries the same page only after explicit retry',async()=>{
 let fail=true;const {home,calls}=await fixture((_,index)=>{
  if(index===1)return page([book(1)],1,true);if(fail)throw new AppError('NETWORK_ERROR','网络异常');return page([book(2)],2,false);
 });
 const previous=home.results;await home.loadMore();assert.equal(home.results,previous);assert.equal(home.loadingMore,false);assert.equal(home.loadMoreMessage,'网络异常');
 await home.loadMore();assert.equal(calls.length,2);fail=false;await home.loadMore(true);
 assert.deepEqual(calls.map(call=>call.index),[1,2,2]);assert.equal(home.results.length,2);assert.equal(home.loadMoreMessage,'');
});
for(const failure of [false,true])test(`a superseded page cannot append or unlock a newer page request: failure=${failure}`,async()=>{
 const old=deferred(),next=deferred(),{home}=await fixture((query,index)=>index===1?page([book(query==='old'?1:3)],1,true):query==='old'?old.promise:next.promise);
 const stale=home.loadMore();home.keyword='new';await home.search();const current=home.loadMore();
 if(failure)old.reject(new AppError('AUTH_REQUIRED','旧鉴权错误'));else old.resolve(page([book(2)],2,false));
 await stale;assert.equal(home.loadingMore,true);assert.deepEqual(home.results.map(item=>item.source.id),['3']);assert.equal(home.message,'');
 next.resolve(page([book(4)],2,false));await current;assert.deepEqual(home.results.map(item=>item.source.id),['3','4']);assert.equal(home.loadingMore,false);
});
test('editing the draft query discards an in-flight page and never searches the new draft as an old next page',async()=>{
 const pending=deferred(),{home,calls}=await fixture((_,index)=>index===1?page([book(1)],1,true):pending.promise);
 const loading=home.loadMore();home.keyword='draft';pending.resolve(page([book(2)],2,false));await loading;
 assert.equal(home.results.length,1);assert.equal(home.loadingMore,false);await home.loadMore();assert.equal(calls.length,2);
 home.keyword='old';await home.loadMore();assert.deepEqual(calls.at(-1),{query:'old',index:2});assert.equal(home.results.length,2);
});
test('returning to discovery invalidates pending page data and preserves the discovery list',async()=>{
 const pending=deferred(),{home,calls}=await fixture((_,index)=>index===1?page([book(1)],1,true):pending.promise);
 const discovery=[book(9)];home.recommendations=discovery;const loading=home.loadMore();home.clearSearch();
 pending.resolve(page([book(2)],2,false));await loading;assert.equal(home.searched,false);assert.deepEqual(home.results,[]);
 assert.equal(home.recommendations,discovery);assert.equal(home.loadingMore,false);assert.equal(home.hasMoreResults,false);await home.loadMore();assert.equal(calls.length,2);
});
test('an account change during pagination discards both old books and old authentication failures',async()=>{
 for(const failure of [false,true]){
  const pending=deferred(),{home}=await fixture((_,index)=>index===1?page([book(1)],1,true):pending.promise);
  const loading=home.loadMore();const session=new AccountSession('other','Other');home.session=session;
  if(failure)pending.reject(new AppError('AUTH_REQUIRED','旧会话'));else pending.resolve(page([book(2)],2,false));
  await loading;assert.equal(home.session,session);assert.equal(home.results.length,1);assert.equal(home.loadingMore,false);assert.equal(home.message,'');
 }
});
test('confirmed current-page authentication failure returns to public discovery and ends the loading state',async()=>{
 const {home}=await fixture((_,index)=>{if(index===1)return page([book(1)],1,true);throw new AppError('AUTH_REQUIRED','登录已失效');});
 await home.loadMore();assert.equal(home.searched,false);assert.equal(home.loadingMore,false);assert.equal(home.session,undefined);assert.equal(home.message,'登录已失效');
});
test('a duplicate-only page pauses automatic loading and permits explicit continuation to a later page',async()=>{
 const {home,calls}=await fixture((_,index)=>page([book(index<3?1:2)],index,index<3));
 await home.loadMore();assert.equal(home.loadMorePaused,true);assert.equal(home.results.length,1);
 await home.loadMore();assert.equal(calls.length,2);await home.loadMore(true);
 assert.deepEqual(calls.map(call=>call.index),[1,2,3]);assert.equal(home.results.length,2);assert.equal(home.loadMorePaused,false);
});
test('logout wins over a pending page without resurrecting results or reporting a stale error',async()=>{
 const pending=deferred(),{home}=await fixture((_,index)=>index===1?page([book(1)],1,true):pending.promise);
 const loading=home.loadMore();await home.signOut();pending.reject(new AppError('AUTH_REQUIRED','迟到鉴权错误'));await loading;
 assert.equal(home.message,'已退出登录。');assert.equal(home.searched,false);assert.equal(home.loadingMore,false);assert.deepEqual(home.results,[]);
});
test('a failed new search retains the old accepted page so returning to its query can continue correctly',async()=>{
 const {home,calls}=await fixture((query,index)=>{if(query==='new')throw new AppError('NETWORK_ERROR','新搜索失败');return page([book(index)],index,index===1);});
 const revision=home.searchResultRevision;home.keyword='new';await home.search();assert.equal(home.searchResultRevision,revision);assert.equal(home.results[0].source.id,'1');
 home.keyword='old';await home.loadMore();assert.deepEqual(calls.at(-1),{query:'old',index:2});assert.equal(home.results.length,2);
});
for(const failure of [false,true])test(`editing the query invalidates pending first-page results and errors: failure=${failure}`,async()=>{
 const pending=deferred(),{home,calls}=await fixture(query=>query==='old'?page([book(1)],1,true):pending.promise);
 const previous=home.results,revision=home.searchResultRevision,session=new AccountSession('42','Reader');home.session=session;
 home.keyword='A';const searching=home.search();home.keyword='B';
 if(failure)pending.reject(new AppError('AUTH_REQUIRED','旧搜索的鉴权错误'));else pending.resolve(page([book(2)],1,true));
 await searching;assert.equal(home.results,previous);assert.equal(home.searchResultRevision,revision);assert.equal(home.message,'');
 assert.equal(home.session,session);assert.equal(home.busy,false);assert.equal(home.loadingMore,false);
 await home.loadMore();assert.deepEqual(calls.map(call=>call.query),['old','A']);
});
