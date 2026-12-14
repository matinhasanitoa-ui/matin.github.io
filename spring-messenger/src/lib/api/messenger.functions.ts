import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { bindings } from '../bindings.server';

const id = () => crypto.randomUUID();
const enc = new TextEncoder();
async function hash(value: string) {
  const data = await crypto.subtle.digest('SHA-256', enc.encode(value));
  return [...new Uint8Array(data)].map(x => x.toString(16).padStart(2, '0')).join('');
}
async function passwordHash(password: string, salt: string) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: enc.encode(salt), iterations: 120000, hash: 'SHA-256' }, key, 256);
  return [...new Uint8Array(bits)].map(x => x.toString(16).padStart(2, '0')).join('');
}
async function currentUser(token: string) {
  const { DB } = bindings();
  if (!DB || !token) throw new Error('ابتدا وارد حساب شوید.');
  const tokenHash = await hash(token);
  const row = await DB.prepare(`SELECT u.id,u.name,u.username,u.email,u.bio,u.avatar_key,u.cover_key,u.verified FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>datetime('now')`).bind(tokenHash).first<any>();
  if (!row) throw new Error('نشست شما منقضی شده است. دوباره وارد شوید.');
  return row;
}
const authSchema = z.object({ email: z.string().email(), password: z.string().min(8).max(100) });
export const register = createServerFn({ method: 'POST' }).validator(z.object({ name: z.string().min(2).max(60), username: z.string().min(3).max(24).regex(/^[a-zA-Z0-9_]+$/), email: z.string().email(), password: z.string().min(8).max(100) })).handler(async ({ data }) => {
  const { DB } = bindings(); if (!DB) throw new Error('پایگاه داده هنوز فعال نشده است.');
  const userId = id(), token = crypto.randomUUID() + crypto.randomUUID(), salt = crypto.randomUUID();
  const pwh = `${salt}:${await passwordHash(data.password, salt)}`;
  try {
    await DB.prepare('INSERT INTO users(id,name,username,email,password_hash) VALUES(?,?,?,?,?)').bind(userId,data.name,data.username,data.email,pwh).run();
    await DB.prepare('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,datetime(\'now\',\'+30 days\'))').bind(await hash(token),userId).run();
  } catch { throw new Error('این ایمیل یا نام کاربری قبلاً ثبت شده است.'); }
  return { token, user: { id:userId,name:data.name,username:data.username,email:data.email,bio:'',avatar_key:null,cover_key:null,verified:0 } };
});
export const login = createServerFn({ method: 'POST' }).validator(authSchema).handler(async ({ data }) => {
  const { DB } = bindings(); if (!DB) throw new Error('پایگاه داده هنوز فعال نشده است.');
  const user = await DB.prepare('SELECT * FROM users WHERE email=? COLLATE NOCASE').bind(data.email).first<any>();
  if (!user) throw new Error('ایمیل یا رمز عبور اشتباه است.');
  const [salt, expected] = String(user.password_hash).split(':');
  if (await passwordHash(data.password,salt) !== expected) throw new Error('ایمیل یا رمز عبور اشتباه است.');
  const token = crypto.randomUUID()+crypto.randomUUID();
  await DB.prepare('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,datetime(\'now\',\'+30 days\'))').bind(await hash(token),user.id).run();
  delete user.password_hash; return { token, user };
});
export const me = createServerFn({ method:'POST' }).validator(z.object({token:z.string()})).handler(async ({data}) => currentUser(data.token));
export const logout = createServerFn({ method:'POST' }).validator(z.object({token:z.string()})).handler(async ({data}) => { const {DB}=bindings(); if(DB) await DB.prepare('DELETE FROM sessions WHERE token_hash=?').bind(await hash(data.token)).run(); return {ok:true}; });
export const listRooms = createServerFn({ method:'POST' }).validator(z.object({token:z.string()})).handler(async ({data}) => {
  const {DB}=bindings(); const u=await currentUser(data.token);
  return (await DB!.prepare(`SELECT r.*, (SELECT body FROM messages WHERE room_id=r.id ORDER BY created_at DESC LIMIT 1) last_message, (SELECT created_at FROM messages WHERE room_id=r.id ORDER BY created_at DESC LIMIT 1) last_at FROM rooms r JOIN room_members m ON m.room_id=r.id WHERE m.user_id=? ORDER BY COALESCE(last_at,r.created_at) DESC`).bind(u.id).all<any>()).results as any[];
});
export const listMessages = createServerFn({ method:'POST' }).validator(z.object({token:z.string(),roomId:z.string()})).handler(async ({data}) => {
  const {DB}=bindings(); const u=await currentUser(data.token);
  const member=await DB!.prepare('SELECT 1 FROM room_members WHERE room_id=? AND user_id=?').bind(data.roomId,u.id).first(); if(!member) throw new Error('به این گفت‌وگو دسترسی ندارید.');
  return ((await DB!.prepare(`SELECT m.*,u.name,u.username,u.avatar_key FROM messages m JOIN users u ON u.id=m.sender_id WHERE m.room_id=? ORDER BY m.created_at DESC LIMIT 100`).bind(data.roomId).all<any>()).results as any[]).reverse();
});
export const sendMessage = createServerFn({ method:'POST' }).validator(z.object({token:z.string(),roomId:z.string(),body:z.string().max(4000),attachmentKey:z.string().optional(),attachmentType:z.string().optional()})).handler(async ({data}) => {
  const {DB,ROOMS}=bindings(); const u=await currentUser(data.token); const member=await DB!.prepare('SELECT 1 FROM room_members WHERE room_id=? AND user_id=?').bind(data.roomId,u.id).first(); if(!member) throw new Error('دسترسی ندارید.');
  const msg={id:id(),room_id:data.roomId,sender_id:u.id,body:data.body,attachment_key:data.attachmentKey??null,attachment_type:data.attachmentType??null,created_at:new Date().toISOString(),name:u.name,username:u.username,avatar_key:u.avatar_key};
  await DB!.prepare('INSERT INTO messages(id,room_id,sender_id,body,attachment_key,attachment_type) VALUES(?,?,?,?,?,?)').bind(msg.id,msg.room_id,msg.sender_id,msg.body,msg.attachment_key,msg.attachment_type).run();
  if(ROOMS){const stub=ROOMS.get(ROOMS.idFromName(data.roomId)); await stub.fetch('https://realtime/broadcast',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({type:'message',message:msg})});}
  return msg;
});
export const createRoom = createServerFn({ method:'POST' }).validator(z.object({token:z.string(),title:z.string().min(2).max(80),kind:z.enum(['group','channel']),description:z.string().max(240).optional()})).handler(async ({data}) => {
  const {DB}=bindings(); const u=await currentUser(data.token); const roomId=id();
  await DB!.prepare('INSERT INTO rooms(id,title,kind,owner_id,description) VALUES(?,?,?,?,?)').bind(roomId,data.title,data.kind,u.id,data.description??'').run();
  await DB!.prepare('INSERT INTO room_members(room_id,user_id,role) VALUES(?,?,?)').bind(roomId,u.id,'owner').run(); return {id:roomId,title:data.title,kind:data.kind,owner_id:u.id};
});
export const searchUsers = createServerFn({ method:'POST' }).validator(z.object({token:z.string(),query:z.string().min(1)})).handler(async ({data}) => {
  const {DB}=bindings(); const u=await currentUser(data.token); return (await DB!.prepare('SELECT id,name,username,bio,avatar_key,verified FROM users WHERE id!=? AND (username LIKE ? OR name LIKE ?) LIMIT 20').bind(u.id,`%${data.query}%`,`%${data.query}%`).all<any>()).results as any[];
});
export const startDirect = createServerFn({ method:'POST' }).validator(z.object({token:z.string(),userId:z.string()})).handler(async ({data}) => {
  const {DB}=bindings(); const u=await currentUser(data.token); const other=await DB!.prepare('SELECT id,name,username FROM users WHERE id=?').bind(data.userId).first<any>(); if(!other) throw new Error('کاربر پیدا نشد.');
  let room=await DB!.prepare(`SELECT r.id,r.title,r.kind FROM rooms r JOIN room_members a ON a.room_id=r.id AND a.user_id=? JOIN room_members b ON b.room_id=r.id AND b.user_id=? WHERE r.kind='direct' LIMIT 1`).bind(u.id,other.id).first<any>();
  if(!room){const rid=id(); await DB!.prepare('INSERT INTO rooms(id,title,kind,owner_id) VALUES(?,?,?,?)').bind(rid,other.name,'direct',u.id).run(); await DB!.prepare('INSERT INTO room_members(room_id,user_id) VALUES(?,?),(?,?)').bind(rid,u.id,rid,other.id).run(); room={id:rid,title:other.name,kind:'direct'};}
  return room;
});
export const feed = createServerFn({method:'POST'}).validator(z.object({token:z.string()})).handler(async ({data})=>{const {DB}=bindings(); const u=await currentUser(data.token); return (await DB!.prepare(`SELECT p.*,u.name,u.username,u.avatar_key,u.verified,(SELECT COUNT(*) FROM post_likes l WHERE l.post_id=p.id) likes,EXISTS(SELECT 1 FROM post_likes l WHERE l.post_id=p.id AND l.user_id=?) liked FROM posts p JOIN users u ON u.id=p.user_id ORDER BY p.created_at DESC LIMIT 80`).bind(u.id).all<any>()).results as any[];});
export const createPost = createServerFn({method:'POST'}).validator(z.object({token:z.string(),body:z.string().min(1).max(1200)})).handler(async ({data})=>{const {DB}=bindings();const u=await currentUser(data.token);const post={id:id(),user_id:u.id,body:data.body};await DB!.prepare('INSERT INTO posts(id,user_id,body) VALUES(?,?,?)').bind(post.id,post.user_id,post.body).run();return post;});
export const likePost = createServerFn({method:'POST'}).validator(z.object({token:z.string(),postId:z.string()})).handler(async ({data})=>{const {DB}=bindings();const u=await currentUser(data.token);const exists=await DB!.prepare('SELECT 1 FROM post_likes WHERE post_id=? AND user_id=?').bind(data.postId,u.id).first();if(exists) await DB!.prepare('DELETE FROM post_likes WHERE post_id=? AND user_id=?').bind(data.postId,u.id).run();else await DB!.prepare('INSERT INTO post_likes(post_id,user_id) VALUES(?,?)').bind(data.postId,u.id).run();return {liked:!exists};});
export const updateProfile = createServerFn({method:'POST'}).validator(z.object({token:z.string(),name:z.string().min(2).max(60),bio:z.string().max(240),avatarKey:z.string().optional(),coverKey:z.string().optional()})).handler(async ({data})=>{const {DB}=bindings();const u=await currentUser(data.token);await DB!.prepare('UPDATE users SET name=?,bio=?,avatar_key=COALESCE(?,avatar_key),cover_key=COALESCE(?,cover_key) WHERE id=?').bind(data.name,data.bio,data.avatarKey??null,data.coverKey??null,u.id).run();return {name:data.name,bio:data.bio,avatar_key:data.avatarKey??u.avatar_key,cover_key:data.coverKey??u.cover_key};});
export const followUser = createServerFn({method:'POST'}).validator(z.object({token:z.string(),userId:z.string()})).handler(async ({data})=>{const {DB}=bindings();const u=await currentUser(data.token);await DB!.prepare('INSERT OR IGNORE INTO follows(follower_id,following_id) VALUES(?,?)').bind(u.id,data.userId).run();return {ok:true};});
export const uploadMedia = createServerFn({method:'POST'}).validator(z.object({token:z.string(),filename:z.string().max(120),contentType:z.enum(['image/jpeg','image/png','image/webp','audio/webm','audio/mp4']),base64:z.string().max(8_000_000)})).handler(async ({data})=>{const {DB,STORAGE}=bindings();const u=await currentUser(data.token);if(!STORAGE)throw new Error('ذخیره‌سازی فایل هنوز فعال نشده است.');const bytes=Uint8Array.from(atob(data.base64),c=>c.charCodeAt(0));const key=`${u.id}/${crypto.randomUUID()}-${data.filename.replace(/[^a-zA-Z0-9._-]/g,'_')}`;await STORAGE.put(key,bytes,{httpMetadata:{contentType:data.contentType}});return {key};});

export const addRoomMember = createServerFn({method:'POST'}).validator(z.object({token:z.string(),roomId:z.string(),username:z.string().min(3)})).handler(async ({data})=>{const {DB}=bindings();const u=await currentUser(data.token);const room=await DB!.prepare('SELECT owner_id,kind FROM rooms WHERE id=?').bind(data.roomId).first<any>();if(!room||room.owner_id!==u.id)throw new Error('فقط سازنده فضا می‌تواند عضو اضافه کند.');const target=await DB!.prepare('SELECT id,name,username FROM users WHERE username=? COLLATE NOCASE').bind(data.username.replace(/^@/, '')).first<any>();if(!target)throw new Error('این نام کاربری پیدا نشد.');await DB!.prepare('INSERT OR IGNORE INTO room_members(room_id,user_id) VALUES(?,?)').bind(data.roomId,target.id).run();return target;});
