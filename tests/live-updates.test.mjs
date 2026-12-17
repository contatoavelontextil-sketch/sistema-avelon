import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import {freshEvents,canRefreshScreen,realtimeJoin} from '../dist/js/core/live-updates.js';
test('reconexão ordena movimentos sem repetir eventos, incluindo IDs grandes',()=>{
 const rows=[{id:'9007199254740994'},{id:'9007199254740992'},{id:'9007199254740993'}];
 assert.deepEqual(freshEvents(rows,'9007199254740992').map(r=>r.id),['9007199254740993','9007199254740994']);
});
test('atualização automática preserva formulário, diálogo, foco e edição suja',()=>{
 const doc=(dialog=false,dirty=false,tag='BUTTON')=>({querySelector:s=>s==='dialog[open]'?dialog:dirty,activeElement:{tagName:tag}});
 assert.equal(canRefreshScreen('workflow',doc()),true);
 for(const page of ['quote','settings','client-new','product-new','view','receipt'])assert.equal(canRefreshScreen(page,doc()),false);
 assert.equal(canRefreshScreen('finance',doc(true)),false);assert.equal(canRefreshScreen('finance',doc(false,true)),false);assert.equal(canRefreshScreen('finance',doc(false,false,'INPUT')),false);
});
test('canal de atualização é autenticado e filtrado por destinatário',()=>{
 const join=realtimeJoin('user-123','private-token');assert.equal(join.payload.access_token,'private-token');
 assert.deepEqual(join.payload.config.postgres_changes,[{event:'INSERT',schema:'public',table:'app_notifications',filter:'recipient_id=eq.user-123'}]);
 assert.ok(!JSON.stringify(join).includes('fin_entries'));
});
test('push mantém dados financeiros fora da tela bloqueada e abre o próprio sistema',async()=>{
 const events={},calls=[];const self={addEventListener:(name,fn)=>events[name]=fn,skipWaiting(){},clients:{claim(){},matchAll:async()=>[],openWindow:async url=>calls.push({url})},registration:{scope:'https://example.com/sistema-avelon/',showNotification:async(title,options)=>calls.push({title,options})}};
 vm.runInNewContext(fs.readFileSync(new URL('../dist/notification-worker.js',import.meta.url),'utf8'),{self,URL});
 let pending;events.push({data:{json:()=>({kind:'movement',body:'Cliente X R$ 1000,00',url:'https://evil.test/'})},waitUntil:p=>pending=p});await pending;
 assert.ok(!calls[0].options.body.includes('1000'));assert.ok(!calls[0].options.body.includes('Cliente'));assert.equal(calls[0].options.data.url,'https://example.com/sistema-avelon/#notifications');
 events.notificationclick({notification:{close(){}},waitUntil:p=>pending=p});await pending;assert.equal(calls[1].url,'https://example.com/sistema-avelon/#notifications');
});
