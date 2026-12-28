import {watchRoom} from "./dot-activity";
import {createHash, randomUUID} from "node:crypto";

// ChatGPT Dot transport, following codex-rs/tui/src/dot at rust-v0.180.0.
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export class DotError extends Error {
  constructor(public status: number) { super("Dot request failed"); }
}

const validRoom = (id:unknown): id is string => typeof id === "string" && (uuid.test(id) || /^[a-f0-9]{32}$/i.test(id));
const visible = (m:any) => !m.deleted_at && (m.content?.text || m.content?.attachments?.length);

export function dotIdentity(auth:any) {
  if (auth?.authMethod !== "chatgpt" || !auth.authToken || auth.requiresOpenaiAuth === false) throw new DotError(401);
  let claims;
  try {
    claims = JSON.parse(Buffer.from(auth.authToken.split(".")[1], "base64url").toString())["https://api.openai.com/auth"];
  } catch { throw new DotError(401); }
  const account = claims?.chatgpt_account_id, user = claims?.chatgpt_user_id;
  if (!account || !user) throw new DotError(401);
  const owner = createHash("sha256").update(JSON.stringify([account,user,claims.chatgpt_account_user_id])).digest("hex");
  const headers = {authorization: "Bearer " + auth.authToken, "chatgpt-account-id": account,
    "user-agent": "Lavendock", accept:"application/json"};
  return {owner,headers,user,account,claims};
}

export function createDots(authStatus: () => Promise<any>, http = fetch) {
  const counts = new Map<string,{stamp:string,count:number}>();
  const watches = new Map<string,ReturnType<typeof watchRoom>>();
  const changing = new Set<string>();
  const rooms = new Map<string, {owner:string, path:string, id:string, roomId:string, personal:boolean, uploads:Map<string,string>, viewer:string, member:string, latest?:{id:string,at:string}, expires:number}>();
  return async function dots(input: any) {
    const auth = await authStatus();
    const {owner,headers,user,account,claims} = dotIdentity(auth);
    async function api(path:string, method="GET", body?:unknown) {
      const result = await http("https://chatgpt.com/backend-api/" + path, {
        method, redirect:"error", signal:AbortSignal.timeout(15000),
        headers:body ? {...headers,"content-type":"application/json"} : headers,
        body:body ? JSON.stringify(body) : undefined,
      });
      if (!result.ok) throw new DotError([401,403,404,429].includes(result.status) ? result.status : 502);
      if (path.endsWith("/read") || result.status===204) return null;
      return await result.json() as any;
    }

    async function unread(entry:any) {
      const room = entry.messaging_room_preview;
      const latest = room?.message_preview?.latest_item_timestamp;
      if (!latest || !validRoom(room.id) || room.aeon_id !== entry.id ||
          (entry.messaging_room_id && entry.scope !== "shared" && entry.messaging_room_id !== room.id)) return 0;
      const member = room.members?.find((m:any) => m.aeon_id === entry.id)?.account_user_id;
      const read = Date.parse(room.last_read_at || "") || 0;
      if (!member || Date.parse(latest) <= read) return 0;
      const key = owner + "/" + room.id;
      const stamp = JSON.stringify([latest,read,room.updated_at]);
      const cached = counts.get(key);
      if (cached?.stamp === stamp) return cached.count;
      let count = 0, before = "";
      for (let i=0; i<5; i++) {
        const query = new URLSearchParams({limit:"20"});
        if (before) query.set("before",before);
        const page = await api("messaging/rooms/"+room.id+"/messages?"+query);
        const items = page.items;
        count += items.filter((m:any) => m.role === "user" && m.account_user_id === member &&
          visible(m) && Date.parse(m.created_at)>read).length;
        if (!items.length || Date.parse(items[0].created_at)<=read) break;
        const next = page.prev_cursor || (items.length===20 ? items[0].id : null);
        if (!next || next === before) break;
        before = next;
      }
      if (counts.size>=256) counts.delete(counts.keys().next().value!);
      counts.set(key,{stamp,count});
      return count;
    }

    if (input?.action === "list") {
      const entries = new Map();
      const seen = new Set();
      let cursor = "";
      do {
        if (seen.has(cursor) || seen.size >= 100) throw new DotError(502);
        seen.add(cursor);
        const query = new URLSearchParams({limit:"25",include_room_preview:"true"});
        if (cursor) query.set("cursor",cursor);
        const page = await api("tbo?" + query);
        for (const entry of page.items) {
          if (entry.status !== "deleting" && entry.id && entry.display_name) entries.set(entry.id,entry);
        }
        cursor = page.cursor;
      } while (cursor);
      if (![...entries.values()].some(e => e.is_primary != null)) {
        const primary = await api("tbo/primary").catch(() => null);
        const p = primary?.profile;
        if (p && p.status !== "deleting") entries.set(p.id,{...p,...entries.get(p.id),is_primary:true});
      }
      return {owner, dots:await Promise.all([...entries.values()].map(async e => ({
        id:e.id, name:e.display_name, primary:e.is_primary === true, shared:e.scope === "shared",
        unread:await unread(e).catch(() => null),
      })))};
    }

    if (input?.owner !== owner) throw new DotError(409);
    if (input.action === "open") {
      const id = input.id;
      if (typeof id !== "string" || !/^[\w~-]{1,160}$/.test(id)) throw new DotError(400);
      const [entry, inventory] = await Promise.all([api("tbo/"+id),api("wham/accounts/check")]);
      const matches = inventory.accounts.filter((a:any) => a.id === account);
      const a = matches[0];
      if (entry.id !== id || entry.status === "deleting" || matches.length !== 1 ||
          inventory.inventory_complete === false || a.is_deactivated || a.is_fedramp_compliant_workspace ||
          a.can_access_with_session === false) throw new DotError(403);
      const viewer = a.structure === "personal" ? user :
        a.structure === "workspace" ? claims.chatgpt_account_user_id : null;
      if (!viewer) throw new DotError(403);
      const roomId = entry.scope === "shared" ? (await api("messaging/dots/"+id+"/dm","POST")).id : entry.messaging_room_id;
      if (!validRoom(roomId)) throw new DotError(404);
      const path = "messaging/rooms/"+roomId;
      const room = await api(path);
      const humans = room.members.filter((m:any) => m.aeon_id == null);
      const member = room.members.find((m:any) => m.aeon_id === id)?.account_user_id;
      if (room.id !== roomId || room.aeon_id !== id || room.membership_status !== "active" ||
          humans.length !== 1 || humans[0].account_user_id !== viewer || !member) throw new DotError(403);
      const key = randomUUID();
      for (const [k,v] of rooms) if (v.expires <= Date.now()) rooms.delete(k);
      if (rooms.size >= 128) rooms.delete(rooms.keys().next().value!);
      rooms.set(key,{owner,id,roomId,personal:entry.scope==="personal",uploads:new Map(),path:path+"/messages",viewer,member,expires:Date.now()+3600000});
      return {key,personal:entry.scope==="personal",paused:entry.is_paused===true};
    }

    const room = rooms.get(input.key);
    if (!room || room.owner !== owner || room.expires <= Date.now()) throw new DotError(409);
    if (input.action === "upload") {
      const file = input.file;
      if (!(file instanceof File) || !file.size || !file.name || file.name.length>255 ||
          /[\x00-\x1f\x7f/\\]/.test(file.name)) throw new DotError(400);
      if (file.size>20*1024*1024) throw new DotError(413);
      const body = new FormData();
      body.append("file",file);
      const result = await http("https://chatgpt.com/backend-api/"+room.path.replace(/messages$/,"files"),{
        method:"POST",headers,redirect:"error",signal:AbortSignal.timeout(180000),body,
      });
      if (!result.ok) throw new DotError([403,413,415,429].includes(result.status)?result.status:502);
      const {id} = await result.json() as any;
      if (!id || typeof id!=="string") throw new DotError(502);
      const token = randomUUID();
      if (room.uploads.size>=100) room.uploads.delete(room.uploads.keys().next().value!);
      room.uploads.set(token,id);
      return {token};
    }
    if (input.action === "runtime") {
      if (!room.personal) throw new DotError(403);
      const path = "tbo/"+room.id;
      const profile = async () => {
        const p = await api(path);
        if (p.id!==room.id || p.scope!=="personal" || p.messaging_room_id!==room.roomId ||
            typeof p.is_paused!=="boolean") throw new DotError(409);
        return p;
      };
      const op = input.operation;
      if (!["status","pause","resume","cycle"].includes(op)) throw new DotError(400);
      if (changing.has(path)) throw new DotError(423);
      changing.add(path);
      try {
        let p = await profile();
        if (op!=="status") {
          if (p.is_admin_paused || p.status==="deleting") throw new DotError(403);
          if ((op==="resume")!==p.is_paused) throw new DotError(409);
          for (const command of op==="cycle"?["pause","resume"]:[op]) {
            await api(path+"/runtime/"+command,"POST");
            p = await profile();
            if (p.is_paused!==(command==="pause")) throw new DotError(502);
          }
        }
        return {paused:p.is_paused,locked:!!p.is_admin_paused};
      } finally { changing.delete(path); }
    }
    const message = (m:any) => ({
      id:m.id, createdAt:m.created_at, mine:m.account_user_id === room.viewer, text:typeof m.content?.text === "string" ? m.content.text : "",
      files:!!m.content?.attachments?.length,
      names:Array.isArray(m.content?.attachments) ? m.content.attachments.map((a:any)=>a?.file?.name).filter((n:any)=>typeof n==="string") : [], deleted:!!m.deleted_at, requestId:m.request_id,
    });
    if (input.action === "history") {
      const query = new URLSearchParams({limit:"20"});
      if (input.before) query.set("before", input.before);
      const page = await api(room.path+"?"+query);
      if (!input.before) {
        const last = page.items.findLast((m:any) => m.role === "user" && m.account_user_id === room.member && visible(m));
        if (last && Date.parse(last.created_at) && (!room.latest || Date.parse(last.created_at)>=Date.parse(room.latest.at))) {
          room.latest = {id:last.id,at:last.created_at};
        }
      }
      let activity = null;
      if (input.live===true && !input.before) {
        const watchKey = owner+"/"+room.roomId;
        if (!watches.has(watchKey) && watches.size<8)
          watches.set(watchKey,watchRoom(room.roomId,headers,()=>watches.delete(watchKey)));
        activity = watches.get(watchKey)?.sample() ?? null;
      }
      return {activity,before:page.prev_cursor || (page.items.length === 20 ? page.items[0].id : null),
        messages:page.items.filter((m:any) => m.role === "user" &&
          [room.viewer,room.member].includes(m.account_user_id)).map(message)};
    }
    if (input.action === "read") {
      if (!room.latest || input.id !== room.latest.id) throw new DotError(409);
      await api(room.path.replace(/messages$/, "read"),"POST",{last_read_at:room.latest.at});
      return {ok:true};
    }
    if (input.action === "send") {
      const {text, requestId, tokens=[]} = input;
      if (!Array.isArray(tokens) || tokens.length>10 || new Set(tokens).size!==tokens.length ||
          tokens.some(token=>!room.uploads.has(token))) throw new DotError(400);
      const attachments = tokens.map(token=>({type:"file",file_id:room.uploads.get(token)}));
      if (typeof text !== "string" || (!text.trim() && !attachments.length) || text.length > 16000 ||
          typeof requestId !== "string" || !uuid.test(requestId)) throw new DotError(400);
      const sent = await api(room.path,"POST",{content:{text,attachments},request_id:requestId,idempotency_token:requestId});
      if (sent.request_id !== requestId || sent.account_user_id !== room.viewer) throw new DotError(502);
      return {message:message(sent)};
    }
    throw new DotError(400);
  };
}
