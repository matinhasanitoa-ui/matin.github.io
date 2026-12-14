import './lib/error-capture';
import { consumeLastCapturedError } from './lib/error-capture';
import { renderErrorPage } from './lib/error-page';
import { applySecurityHeaders } from './lib/security-headers.server';
import { DurableObject } from 'cloudflare:workers';
import type { D1Database, DurableObjectNamespace, R2Bucket } from '@cloudflare/workers-types';

type Env = { ROOMS?: DurableObjectNamespace; STORAGE?: R2Bucket; DB?: D1Database; };
type ServerEntry = { fetch: (request: Request, env: unknown, ctx: unknown) => Promise<Response> | Response };
let serverEntryPromise: Promise<ServerEntry> | undefined;
async function getServerEntry(): Promise<ServerEntry> {
  if (!serverEntryPromise) serverEntryPromise = import('@tanstack/react-start/server-entry').then(m => (m.default ?? m) as ServerEntry);
  return serverEntryPromise;
}
async function normalize(response: Response) {
  if(response.status<500)return response; const ct=response.headers.get('content-type')??''; if(!ct.includes('application/json'))return response;
  const body=await response.clone().text(); if(!body.includes('"unhandled":true'))return response;
  console.error(consumeLastCapturedError()??new Error(body)); return new Response(renderErrorPage(),{status:500,headers:{'content-type':'text/html; charset=utf-8'}});
}
export class RealtimeHub extends DurableObject {
  sockets = new Set<WebSocket>();
  async fetch(request: Request) {
    if(request.headers.get('Upgrade')?.toLowerCase()==='websocket'){
      const Pair=(globalThis as any).WebSocketPair; const pair=new Pair(); const client=pair[0], server=pair[1]; server.accept(); this.sockets.add(server);
      server.addEventListener('message',(event: MessageEvent)=>{let packet:any;try{packet=JSON.parse(String(event.data));}catch{return;}if(packet?.type!=='signal'||!['offer','answer','ice'].includes(packet?.data?.type))return;for(const socket of this.sockets){if(socket!==server&&socket.readyState===1)socket.send(JSON.stringify(packet));}});
      const close=()=>this.sockets.delete(server); server.addEventListener('close',close); server.addEventListener('error',close);
      return new Response(null,{status:101,webSocket:client} as any);
    }
    if(request.url.endsWith('/broadcast')&&request.method==='POST'){
      const payload=await request.text(); for(const socket of this.sockets){if(socket.readyState===1)socket.send(payload);} return new Response('ok');
    }
    return new Response('not found',{status:404});
  }
}
export default {
  async fetch(request: Request, env: Env, ctx: any) {
    try {
      const url=new URL(request.url);
      if(url.pathname.startsWith('/ws/')){
        if(!env.ROOMS||!env.DB)return new Response('Realtime unavailable',{status:503});
        const roomId=decodeURIComponent(url.pathname.slice(4));
        const token=url.searchParams.get('token')||'';
        const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token));
        const tokenHash=[...new Uint8Array(digest)].map(x=>x.toString(16).padStart(2,'0')).join('');
        const session=await env.DB.prepare("SELECT user_id FROM sessions WHERE token_hash=? AND expires_at>datetime('now')").bind(tokenHash).first<{user_id:string}>();
        if(!session)return new Response('Unauthorized',{status:401});
        const member=await env.DB.prepare('SELECT 1 FROM room_members WHERE room_id=? AND user_id=?').bind(roomId,session.user_id).first();
        if(!member)return new Response('Forbidden',{status:403});
        const stub=env.ROOMS.get(env.ROOMS.idFromName(roomId));
        return stub.fetch(request as any);
      }
      if(url.pathname.startsWith('/media/')){
        if(!env.STORAGE)return new Response('Storage unavailable',{status:503});
        const key=decodeURIComponent(url.pathname.slice(7)); const object=await env.STORAGE.get(key);
        if(!object)return new Response('Not found',{status:404});
        const contentType=object.httpMetadata?.contentType||'application/octet-stream';
        if(contentType.startsWith('audio/')){
          if(!env.DB)return new Response('Storage unavailable',{status:503});
          const token=url.searchParams.get('token')||'';
          const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token));
          const tokenHash=[...new Uint8Array(digest)].map(x=>x.toString(16).padStart(2,'0')).join('');
          const session=await env.DB.prepare("SELECT user_id FROM sessions WHERE token_hash=? AND expires_at>datetime('now')").bind(tokenHash).first<{user_id:string}>();
          if(!session)return new Response('Unauthorized',{status:401});
          const allowed=await env.DB.prepare('SELECT 1 FROM messages m JOIN room_members rm ON rm.room_id=m.room_id WHERE m.attachment_key=? AND rm.user_id=?').bind(key,session.user_id).first();
          if(!allowed)return new Response('Forbidden',{status:403});
        }
        const headers=new Headers(); object.writeHttpMetadata(headers as any); headers.set('Cache-Control','private, max-age=3600'); headers.set('X-Content-Type-Options','nosniff'); return new Response(object.body as any,{headers} as any);
      }
      const handler=await getServerEntry(); return applySecurityHeaders(await normalize(await handler.fetch(request,env,ctx)));
    } catch(error) { console.error(error); return applySecurityHeaders(new Response(renderErrorPage(),{status:500,headers:{'content-type':'text/html; charset=utf-8'}})); }
  }
};
