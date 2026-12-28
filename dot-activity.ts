// Codex TUI dot/live.rs: the WebSocket push may precede the HTTP lease ID.
export function activityOf(thread:any) {
  if (thread?.stream_state !== "attached" || typeof thread.is_active !== "boolean") return null;
  if (thread.is_active) return "working";
  if (thread.turn_status === "failed") return "failed";
  return thread.activity_status?.status_type?.toLowerCase() === "needs input" ? "waiting" : "idle";
}

export function watchRoom(room:string, headers:Record<string,string>, closed:()=>void) {
  const base = "https://chatgpt.com/backend-api/";
  const abort = new AbortController();
  const signal = abort.signal;
  const topic = "calpico-room-live:"+room;
  let socket:WebSocket | undefined;
  let id:string | undefined, revision = -1, activity:ReturnType<typeof activityOf> = null;
  const early = new Map<string,any>();
  let idle:ReturnType<typeof setTimeout>;
  const startup = setTimeout(stop,18000);
  const lifetime = setTimeout(stop,300000);
  function stop() {
    if (signal.aborted) return;
    abort.abort();
    clearTimeout(idle);
    clearTimeout(startup);
    clearTimeout(lifetime);
    socket?.close();
    closed();
  }
  function apply(state:any) {
    if (state.subscription_id===id && state.revision>revision) {
      revision = state.revision;
      activity = activityOf(state.threads?.[0]);
    }
  }
  async function presence() {
    const res = await fetch(base+"messaging/rooms/"+room+"/live",{
      method:"POST",headers:{...headers,accept:"text/event-stream"},signal,redirect:"error",
    });
    if (!res.ok || !res.body) return stop();
    let pending = "";
    const decoder = new TextDecoder();
    for await (const bytes of res.body) {
      if (id) continue;
      pending += decoder.decode(bytes,{stream:true});
      if (pending.length>16384) return stop();
      const lines = pending.split("\n");
      pending = lines.pop()!;
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const data = JSON.parse(line.slice(5));
        if (data.type!=="calpico-room-live-ready" || data.version!==1 || data.room_id!==room ||
            typeof data.subscription_id!=="string") continue;
        id = data.subscription_id;
        clearTimeout(startup);
        if (early.has(id!)) apply(early.get(id!));
        early.clear();
        break;
      }
    }
    stop();
  }
  async function connect() {
    const res = await fetch(base+"celsius/ws/user",{headers,signal,redirect:"error"});
    if (!res.ok) return stop();
    const url = new URL((await res.json() as any).websocket_url);
    if (signal.aborted || url.origin!=="wss://ws.chatgpt.com") return stop();
    const ws = socket = new WebSocket(url.href,{proxy:process.env.HTTPS_PROXY || process.env.https_proxy} as any);
    ws.onerror = ws.onclose = stop;
    ws.onopen = () => ws.send(JSON.stringify([
      {id:1,command:{type:"connect",presence:{type:"presence",state:"foreground"}}},
      {id:3,command:{type:"subscribe",topic_id:topic}},
    ]));
    let subscribed = false;
    ws.onmessage = event => {
      try {
        for (const push of JSON.parse(String(event.data))) {
          if (!subscribed && push.id===3 && push.reply?.topic_id===topic) {
            subscribed = true;
            void presence().catch(stop);
          }
          const state = push.payload?.payload;
          if (push.topic_id!==topic || push.payload?.type!=="calpico-room-live" ||
              state?.version!==1 || state.room_id!==room || state.type!=="calpico-room-live-state" ||
              !Number.isSafeInteger(state.revision) || typeof state.subscription_id!=="string") continue;
          if (id) apply(state);
          else if (early.size<16 && (early.get(state.subscription_id)?.revision ?? -1)<state.revision)
            early.set(state.subscription_id,state);
        }
      } catch { stop(); }
    };
  }
  void connect().catch(stop);
  return {stop, sample() {
    clearTimeout(idle);
    idle = setTimeout(stop,20000);
    return activity;
  }};
}
