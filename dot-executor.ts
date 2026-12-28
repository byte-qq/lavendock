import {stripVTControlCharacters} from "node:util";
import {spawn, type ChildProcessWithoutNullStreams} from "node:child_process";
import {homedir} from "node:os";
import {dotIdentity, DotError} from "./dots-service";

// Desktop's Local Work executor retries the process. The CLI retries the socket.
export function retryDelay(failures:number, random = Math.random()) {
  return Math.max(1000, Math.round(Math.min(1000 * 2 ** failures, 60000) * (0.5 + random * 0.5)));
}

// Some CLI builds still emit ANSI traces even with LOG_FORMAT=json.
export function connectionOutcome(line:string):string | undefined {
  const clean = stripVTControlCharacters(line);
  if (!clean.includes("rendezvous_connection")) return;
  if (clean.startsWith("{")) {
    try {
      const fields = JSON.parse(clean).fields;
      if (fields?.noise_event === "rendezvous_connection") return fields.noise_outcome;
    } catch { /* malformed log */ }
  } else if (clean.includes("codex_exec_server::remote") && clean.includes('noise_event="rendezvous_connection"')) {
    return clean.match(/noise_outcome="(ok|disconnected|error)"/)?.[1];
  }
}

function launch(environmentId:string) {
  const env:NodeJS.ProcessEnv = {CODEX_EXEC_SERVER_EXIT_ON_STDIN_CLOSE:"true",
    LOG_FORMAT:"json", RUST_LOG:"warn,codex_exec_server::remote=info"};
  for (const [key,value] of Object.entries(process.env)) {
    if (/^(home|path|codex_home|https?_proxy|no_proxy|all_proxy|ssl_cert_file|ssl_cert_dir|lang|systemroot|userprofile|temp|tmp)$/i.test(key)) env[key] = value;
  }
  return spawn("codex", ["-c",'forced_login_method="chatgpt"', "exec-server",
    "--concurrent-requests","32","--remote","https://codex-cloud-environments.chatgpt.com/api",
    "--environment-id",environmentId], {cwd:homedir(),env,stdio:"pipe"});
}

export function createExecutor(auth:()=>Promise<any>, {
  installation = process.env.LAVENDOCK_EXECUTOR_INSTALLATION,
  owner = process.env.LAVENDOCK_EXECUTOR_OWNER,
  name = process.env.LAVENDOCK_EXECUTOR_NAME || "Lavendock Linux",
  http = fetch, run = launch, delay = retryDelay, now = Date.now,
} = {}) {
  let lifetime:AbortController | undefined;
  let child:ChildProcessWithoutNullStreams | undefined;
  let timer:ReturnType<typeof setTimeout> | undefined;
  let failures = 0;
  let readySince:number | undefined;

  function offline() {
    if (readySince !== undefined && now()-readySince >= 60000) failures = 0;
    readySince = undefined;
  }

  function retry(signal:AbortSignal) {
    if (signal.aborted || timer) return;
    const ms = delay(failures++);
    console.warn("[executor] retry in",ms,"ms");
    timer = setTimeout(() => { timer = undefined; void startOnce(signal); },ms);
  }

  function monitor(proc:ChildProcessWithoutNullStreams, signal:AbortSignal) {
    for (const stream of [proc.stdout, proc.stderr]) {
      let pending = "";
      stream.setEncoding("utf8");
      stream.on("data", chunk => {
        if (signal.aborted || child !== proc) return;
        const lines = (pending+chunk).split("\n");
        pending = lines.pop()!.slice(0,16384);
        for (const line of lines) {
          const outcome = connectionOutcome(line);
          if (!outcome) continue;
          if (outcome === "ok") {
            readySince ??= now();
            console.info("[executor] connected");
          } else {
            offline();
            console.warn("[executor] reconnecting");
          }
        }
      });
    }
    proc.stdin.on("error", () => {}); // The child can exit while stdin is closing.
    const ended = () => {
      if (child !== proc) return;
      child = undefined;
      offline();
      if (!signal.aborted) retry(signal);
      else if (lifetime) void startOnce(lifetime.signal);
    };
    proc.once("error", ended);
    proc.once("exit", ended);
  }

  async function startOnce(signal:AbortSignal) {
    try {
      const identity = dotIdentity(await auth());
      if (signal.aborted) return;
      if (identity.owner !== owner) {
        console.warn("[executor] waiting for configured account");
        return;
      }
      const res = await http("https://chatgpt.com/backend-api/flora/cca/executor", {
        method:"POST", redirect:"error", signal:AbortSignal.any([signal,AbortSignal.timeout(15000)]),
        headers:{...identity.headers,"content-type":"application/json"},
        body: JSON.stringify({installation_id:installation,displayName:name,selected_capability_roots:[]}),
      });
      if (!res.ok || res.headers.get("cf-mitigated")==="challenge") {
        await res.body?.cancel();
        console.warn("[executor] registration failed",res.status);
        if (res.headers.get("cf-mitigated")!=="challenge" &&
            ([401,408,429].includes(res.status) || res.status>=500)) retry(signal);
        return;
      }
      const {executor_id:id} = await res.json() as {executor_id:string};
      if (signal.aborted) return;
      if (typeof id !== "string" || !id.trim()) throw Error();
      child = run(id);
      monitor(child,signal);
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof DotError && error.status===401) {
        console.warn("[executor] waiting for ChatGPT login");
        return;
      }
      retry(signal);
    }
  }

  return {
    start() {
      if (lifetime || !installation || !owner) return;
      lifetime = new AbortController();
      if (!child) void startOnce(lifetime.signal);
    },
    stop() {
      lifetime?.abort();
      lifetime = undefined;
      clearTimeout(timer);
      timer = undefined;
      failures = 0;
      readySince = undefined;
      if (child) {
        child.stdin.end();
        child.kill();
      }
    },
  };
}
