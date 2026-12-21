// Driven by the workbench's isolated bench:baseline command. No production hooks.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { clearInheritedTestStorage } from './test-isolated.mjs';
import { mockCodex } from '../tests/fixtures/codex-rpc.mjs';
import { readerLayoutPdf, readerLayoutText } from '../tests/fixtures/reader-layout.mjs';
import { createVaultStore } from '../server/vault-store.mjs';

function seed(root, vaultDir, size, track) {
  const store = createVaultStore({ vaultDir, recoveryDir:path.join(root,'recovery') });
  store.writeLibrary({ folders:[], theme:'forest' }, null);
  fs.mkdirSync(store.pdfDir, {recursive:true});
  const timestamp = '2026-12-01T00:00:00.000Z';
  let current;
  for (let n=1; n<=size; n++) {
    const number=String(n).padStart(4,'0');
    const id=`00000000-0000-4000-8000-00000000${number}`;
    const bytes=readerLayoutPdf({pageCount:4,variant:'baseline-'+number});
    const document = {
      id, sha256:createHash('sha256').update(bytes).digest('hex'),
      title:'Synthetic paper '+number, filename:number+'.pdf', page_count:4, byte_size:bytes.length,
      created_at:timestamp, updated_at:timestamp, text_available:1,
      notes_zh:'合成阅读笔记 '+number+'\n', notes_en:'', last_page:1, folder_id:null,
    };
    const pdf=store.pdfPath(id);
    fs.writeFileSync(pdf,bytes);
    const record=store.writeDocument({document,annotations:[],annotationRequests:[],positionWriters:[],bookmarks:[]},null);
    track(pdf,id,{pdf:true});
    track(record.notePath,id,{unrelated:n!==1});
    if(n===1) current=document;
  }
  return current;
}

async function measureAI(api, measure, mock, libraryId, doc) {
  const base=`/documents/${doc.id}/codex`;
  const connection='/codex/connection';
  const preview=async()=>{
    const capture={libraryId,documentId:doc.id,pdfSha256:doc.sha256,capturedAt:Date.now(),
      page:1,visible:[],selection:null,annotationId:null,includeContext:true,mode:'follow'};
    const {previewId}=await api(base+'/context',{libraryId,capture});
    assert.ok(previewId);
    return {capture,previewId};
  };
  const check=async()=>assert.equal((await api(connection,{})).state,'ready');
  await measure('ai-check',check);
  await measure('ai-status',async()=>assert.equal((await api(connection)).state,'ready'));
  await measure('ai-preview',preview);
  const {session}=await api(base+'/sessions',{libraryId,pdfSha256:doc.sha256,ownerId:randomUUID(),requestId:randomUUID()});
  const route=base+'/sessions/'+session.id;
  const send=async()=>{
    // Direct send captures the current page on every click, including after
    // a long idle period. Keep the same 15-second freshness check as the UI.
    const {capture,previewId}=await preview();
    const {session:next,replayed}=await api(route+'/turns',{
      libraryId,requestId:randomUUID(),question:'Explain this synthetic page.',capture,previewId,
      modelSelection:{model:'synthetic-model',effort:'low'},
    });
    assert.equal(replayed,false);
    assert.equal(next.turns.at(-1).status,'running');
    return {threadId:next.threadId,turnId:next.turns.at(-1).turnId};
  };
  const poll=async (status,text)=>{
    const result=await api(route+'?libraryId='+libraryId);
    const turn=result.session.turns.at(-1);
    assert.equal(turn.status,status);
    assert.equal(turn.items[0]?.text,text);
  };
  const first=await send();
  await measure('ai-waiting',()=>poll('running'));
  mock.rpc.emit('notification',{method:'item/agentMessage/delta',
    params:{...first,itemId:'a',delta:'Synthetic'}});
  await measure('ai-generating',()=>poll('running','Synthetic'));
  mock.finish(first.threadId,'Synthetic final answer.');
  await measure('ai-idle',()=>poll('completed','Synthetic final answer.'));
  // One live thread. Settle each synthetic turn outside the timed dispatch.
  await check();
  const discoveries=()=>mock.calls.filter(c=>['model/list','account/read'].includes(c.method)).length;
  const before=discoveries();
  await measure('ai-warm-send',send,({threadId})=>mock.finish(threadId,'Done.'));
  assert.equal(discoveries(),before,'a warm dispatch repeated model discovery');
}

export async function benchmarkReading({root,size,client,measure,track}) {
  clearInheritedTestStorage();
  const {createApp}=await import('../server/app.mjs');
  const vaultDir=path.join(root,'vault');
  fs.mkdirSync(path.join(vaultDir,'.obsidian'),{recursive:true});
  const doc=seed(root,vaultDir,size,track);
  const mock=mockCodex();
  const runtime=createApp({vaultDir,dataDir:path.join(root,'data'),codexOptions:{runtimeFactory:async()=>mock.rpc}});
  let server;
  try {
    await runtime.ready;
    server=runtime.app.listen(0,'127.0.0.1');
    await once(server,'listening');
    const api=client('http://127.0.0.1:'+server.address().port);
    const {libraryId}=await api('/plugin/status');
    assert.ok(libraryId);
    const session=randomUUID(), positionWriterId=randomUUID();
    const pulse=async(page,share={})=>{
      const reply=await api('/reader-sessions/'+session,{
        documentId:doc.id,page,expectedLibraryId:libraryId,selection:null,notesDirty:false,visible:true,...share,
      });
      assert.equal(reply.document.id,doc.id);
      assert.equal(reply.session.page,page);
      assert.equal(reply.libraryId,libraryId);
      return reply;
    };
    await measure('reading',()=>pulse(1));
    let page=1, positionSequence=0;
    await measure('page-change',()=>{
      page=3-page;
      return pulse(page);
    });
    await measure('position-save',async()=>{
      const lastPage=positionSequence%2===0?2:1;
      const result=await api('/documents/'+doc.id,{lastPage,positionWriterId,positionSequence:++positionSequence},'PATCH');
      assert.equal(result.document.lastPage,lastPage);
      assert.equal(result.positionStale,false);
      assert.equal(result.positionReplayed,false);
    });
    await measure('library-list',async()=>assert.equal((await api('/documents')).documents.length,size));
    await measure('plugin-identity',async()=>assert.equal((await api('/plugin/status')).libraryId,libraryId));
    await pulse(1);
    const context='/reader-context?sessionId='+session;
    await measure('plugin-context',async()=>assert.equal((await api(context)).documentId,doc.id));
    const selection={kind:'text',text:readerLayoutText(1),rects:[{x:0.1,y:0.2,width:0.4,height:0.05}]};
    await measure('share-selection',async()=>{
      const result=await pulse(1,{selection,selectionId:randomUUID(),expectedPdfSha256:doc.sha256});
      assert.equal(result.evidence.pdfSha256,doc.sha256);
    });
    await measure('plugin-shared',async()=>assert.equal((await api(context)).selection.text,selection.text));
    await pulse(1);
    await measureAI(api,measure,mock,libraryId,doc);
  } finally {
    if(server) {
      server.closeAllConnections();
      await new Promise(resolve=>server.close(resolve));
    }
    await runtime.close();
  }
}
