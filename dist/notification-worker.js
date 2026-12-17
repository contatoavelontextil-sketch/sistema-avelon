// Notifications only. Never cache company data, authentication tokens or documents.
self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()));
self.addEventListener('push',event=>{
 let data={};try{data=event.data?.json()||{}}catch{}
 event.waitUntil(self.registration.showNotification('Avelon · Notificações',{
  body:data.kind==='reminder'?'Há um lembrete ou vencimento para conferir. Abra o Avelon.':'Há novas movimentações no sistema. Abra o Avelon para ver os detalhes.',
  icon:'icons/avelon-192.png',badge:'icons/avelon-192.png',tag:'avelon-updates',renotify:true,
  data:{url:new URL('./#notifications',self.registration.scope).href}
 }));
});
self.addEventListener('notificationclick',event=>{
 event.notification.close();event.waitUntil((async()=>{
  const url=new URL('./#notifications',self.registration.scope).href;
  for(const client of await self.clients.matchAll({type:'window',includeUncontrolled:true})){
   if(client.url.startsWith(self.registration.scope)){await client.focus();client.postMessage({type:'avelon-notification'});return}
  }
  await self.clients.openWindow(url);
 })());
});
