import {createExecutor} from "./dot-executor";
import {createDots, DotError} from "./dots-service";
import {leziVersion as clientVersion} from "./package.json";
import {createChromiumService} from "./chromium-service.js";
import {createPreviewService} from "./preview-service.js";
import {readWorkspaceGit, readWorkspaceGitDiff, updateWorkspaceGit, WorkspaceGitError} from "./workspace-git.js";
import {archiveWorkspaceFolder, updateWorkspaceTree, uploadWorkspaceEntries, WorkspaceError} from "./workspace-tree.js";
import {workspaceTransferBytes} from "./public/workspace-entries.js";
import {buildWorkspaceEditor} from "./build-workspace-editor.ts";
import {workspaceFile} from "./workspace-file.js";
import {desktop} from "./desktop.js";
import {createDraftStore} from "./draft-service.js";
import {createPreferences} from "./preferences.js";
import {isApprovalRequest} from "./public/codex-surfaces.js";
import {createAgentTasks} from "./agent-tasks.js";
import {scheduler} from "./schedules.js";
import { createHash, randomUUID } from "node:crypto";
import { statSync, createReadStream, existsSync, readFileSync } from "node:fs";
import { lstat, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, relative, resolve, extname, basename, isAbsolute, sep } from "node:path";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { networkInterfaces, tmpdir } from "node:os";
import { WebSocketServer, WebSocket } from "ws";
import { defaultBrowseRoots, isDirectory, listFolders, resolveBrowsePath } from "./folder-service.js";
import { applyReviewPatch } from "./review-service.js";
import { ReviewDiffStore, parseReviewPatchRequest } from "./review-state.js";
import { unifiedDiffFromFileChanges } from "./public/codex-surfaces.js";
import { rpcErrorPayload } from "./public/bridge-errors.js";
import { createTerminalSession, normalizeTerminalResize, resolveTerminalCwd } from "./terminal-service.js";
import { readWorkspaceContext } from "./workspace-context.js";
import { searchWorkspaceFiles } from "./file-search.js";
import { resolveLocalFile, previewMime, byteRange } from "./file-service.js";
import { resolveLocalImage } from "./image-service.js";
import { createSidebarProjects } from "./sidebar-projects.js";
import { LiveSessionStore } from "./live-session-service.js";
import {
  createPasswordSession,
  createStoredPassword,
  isAllowedBrowserRpcMethod,
  isAuthorizedHttpRequest,
  isRequestAuthorized,
  passwordSessionCookie,
  resolvePublicAsset,
  resolveSafeRegularFile,
  storedPasswordSessionSecret,
  unauthorizedResponse,
  verifyStoredPassword,
} from "./server-security.js";
import { loadStoredPassword, passwordStorePath, saveStoredPassword, type StoredPassword } from "./password-store.js";
import {
  createAccountIdentityLoader,
  fetchProfileAvatar,
  resolveAccountIdentity,
  toPublicAccountIdentity,
} from "./profile-service.js";

let codexVersion: string | null = null;
const host = process.env.HOST || "127.0.0.1";
const port = Number(process.env.PORT || 8899);
const accessToken = process.env.CODEX_WEBUI_ACCESS_TOKEN || null;
const environmentPassword = process.env.CODEX_WEBUI_PASSWORD || null;
const managedPasswordPath = passwordStorePath();
let managedPassword: StoredPassword | null = environmentPassword || accessToken ? null : loadStoredPassword(managedPasswordPath);
let authSecret = environmentPassword || accessToken || storedPasswordSessionSecret(managedPassword);
let passwordSetupInProgress = false;
const previewService = createPreviewService(process.env, {appPort: port, host});
const localhostOnly = host === "127.0.0.1" || host === "::1" || host === "localhost";
const appRoot = existsSync(resolve(import.meta.dir, "public")) ? import.meta.dir : resolve(import.meta.dir, "..");
const publicDir = resolve(appRoot, "public");
const chromiumService = createChromiumService(process.env, resolve(appRoot, "chromium-mcp.js"));
const homeDir = process.env.HOME || process.cwd();
const projectless = process.env.CODEX_WEBUI_PROJECTLESS === "true";
const configuredReviewRoot = process.env.CODEX_WEBUI_REVIEW_ROOT || null;
const ntfyTopic = process.env.CODEX_WEBUI_NTFY_TOPIC || null;
const ntfyUrl = (process.env.CODEX_WEBUI_NTFY_URL || "https://ntfy.sh").replace(/\/+$/, "");
if (projectless && !configuredReviewRoot) {
  throw new Error("CODEX_WEBUI_REVIEW_ROOT is required when CODEX_WEBUI_PROJECTLESS=true");
}
const defaultCwd = resolve(process.env.CODEX_WEBUI_CWD || (projectless ? homeDir : appRoot));
const browseRoots = [...new Set([...defaultBrowseRoots(homeDir), defaultCwd, ...(configuredReviewRoot ? [resolve(configuredReviewRoot)] : [])])];
const uploadRoot = resolve(appRoot, "tmp");
function validateUploadedImages(input: unknown) {
  if (!Array.isArray(input)) return;
  for (const entry of input) {
    if (entry?.type !== "localImage") continue;
    const path = entry.path;
    if (typeof path !== "string" || !isAbsolute(path)) throw new Error("Invalid attachment path");
    const child = relative(uploadRoot, path);
    const parts = child.split(sep);
    if (parts.length !== 2 || !/^attachment-[a-zA-Z0-9]+$/.test(parts[0]) ||
        resolve(uploadRoot, child) !== path || !resolveSafeRegularFile(uploadRoot, child)) {
      throw new Error("Image unavailable. Attach it again.");
    }
  }
}

const imageRoots = [...new Set([...browseRoots, uploadRoot, resolve(tmpdir()), resolve("/tmp")])];
const fileRoots = imageRoots;
let workspaceTransferActive = false;
const reviewRoots = [resolve(configuredReviewRoot || defaultCwd)];
const clients = new Set<WebSocket>();
const sseClients = new Set<ServerResponse>();
const terminalSessions = new Map<WebSocket, ReturnType<typeof createTerminalSession>>();
const pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
const pendingApprovals = new Map<number | string, any>();
const reviewDiffs = new ReviewDiffStore();
const sidebarProjects = createSidebarProjects(request);
const liveSessions = new LiveSessionStore();
const threadPaths = new Map<string, string>();
let codexSessionsRoot = resolve(homeDir, ".codex", "sessions");
let seq = 1;
let codex: ChildProcessWithoutNullStreams | null = null;
let stdoutBuffer = "";
let connected = false;
let shuttingDown = false;
let restartTimer: ReturnType<typeof setTimeout> | null = null;
let httpClosed = false;
const accountLoader = createAccountIdentityLoader(async (refresh) => {
  const account = await request("account/read", { refreshToken: refresh });
  return resolveAccountIdentity(account);
});

function startCodex() {
  if (shuttingDown) return;
  if (codex && codex.exitCode === null) return;
  const child = spawn("codex", [...(chromiumService?.codexArgs || []), "app-server", "--stdio"], {
    cwd: defaultCwd,
    env: process.env,
    stdio: ["pipe", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  codex = child;
  connected = false;
  stdoutBuffer = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    stdoutBuffer += chunk;
    for (;;) {
      const pos = stdoutBuffer.indexOf("\n");
      if (pos < 0) break;
      const line = stdoutBuffer.slice(0, pos).trim();
      stdoutBuffer = stdoutBuffer.slice(pos + 1);
      if (!line) continue;
      try { handleCodex(JSON.parse(line)); }
      catch (error) { console.error("[codex-webui] invalid app-server JSON:", line, error); }
    }
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (data) => console.error("[codex app-server]", String(data).trimEnd()));
  child.on("exit", (code, signal) => {
    connected = false;
    executor.stop();
    removeApprovals(() => true);
    agents.disconnected();
    accountLoader.invalidate();
    reviewDiffs.clear();
    broadcast({ type: "bridge/status", status: "disconnected", code, signal });
    for (const item of pending.values()) item.reject(new Error("Codex app-server exited"));
    pending.clear();
    if (codex === child) codex = null;
    if (shuttingDown) maybeFinishShutdown();
    else restartTimer = setTimeout(startCodex, 1000);
  });
  initialize().catch((error) => {
    console.error("[codex-webui] initialize failed", error);
    terminateCodex();
  });
}

function terminateCodex(signal: NodeJS.Signals = "SIGTERM") {
  const child = codex;
  if (!child || child.exitCode !== null) return;
  if (process.platform !== "win32" && child.pid) {
    try { process.kill(-child.pid, signal); return; }
    catch { /* Fall back to terminating the wrapper process. */ }
  }
  child.kill(signal);
}

function maybeFinishShutdown() {
  if (shuttingDown && httpClosed && !codex) process.exit(0);
}

function sendRaw(message: any) {
  if (shuttingDown) throw new Error("Codex WebUI is shutting down");
  startCodex();
  codex!.stdin.write(JSON.stringify(message) + "\n");
}

function request(method: string, params: any = {}) {
  const id = seq++;
  sendRaw({ id, method, params });
  return new Promise<any>((resolvePromise, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Codex request timed out: ${method}`));
    }, 30000);
    pending.set(id, {
      resolve: (value) => { clearTimeout(timer); resolvePromise(value); },
      reject: (error) => { clearTimeout(timer); reject(error); },
    });
  });
}

async function initialize() {
  const result = await request("initialize", {
    clientInfo: { name: "codex-webui", title: "Codex WebUI", version: clientVersion },
    capabilities: { experimentalApi: true },
  });
  sendRaw({ method: "initialized", params: {} });
  if (typeof result?.codexHome === "string") codexSessionsRoot = resolve(result.codexHome, "sessions");
  sidebarProjects.invalidate();
  const userAgent = typeof result?.userAgent === "string" ? result.userAgent : "";
  codexVersion = userAgent.match(/^[^/\s]+\/(\d+\.\d+\.\d+(?:[-+][\w.+-]+)?)(?:\s|$)/)?.[1] ?? null;
  connected = true;
  executor.start();
  broadcast({ type: "bridge/status", status: "connected", info: result, codexVersion });
  void agents.reconcile().catch(() => console.error("Could not reconcile agent tasks"));
}

const desk=desktop({request,root:()=>codexSessionsRoot,safe:resolveSafeRegularFile,validateImages:validateUploadedImages,broadcast,home:process.env.CODEX_HOME||resolve(homeDir,'.codex')});
const agents = createAgentTasks({
  home: process.env.CODEX_HOME || resolve(homeDir, ".codex"),
  request,
  approvals: () => [...pendingApprovals.values()],
  projectDirectory: (cwd: string) => {
    const directory = resolveBrowsePath(cwd || defaultCwd, reviewRoots);
    if (!isDirectory(directory)) throw new Error("Project directory is unavailable");
    return directory;
  },
  editFile: ({file, cwd, update}: {file: string; cwd?: string; update?: {text: string; revision: string}}) => {
    if (file === "instructions") return workspaceFile(cwd || defaultCwd, "AGENTS.md", reviewRoots, update, {create: true});
    if (file !== "config") throw new Error("Unknown settings file");
    const directory = process.env.CODEX_HOME || resolve(homeDir, ".codex");
    return workspaceFile(directory, "config.toml", [directory], update, {
      create: true,
      validate: (text: string) => {
        try { Bun.TOML.parse(text); }
        catch { throw new Error("Invalid TOML configuration"); }
      },
    });
  },
  changed: () => broadcast({type: "codex/notification", payload: {method: "desktop/agents", params: {}}}),
});
const dotAuth = () => request("getAuthStatus", {includeToken:true, refreshToken:false});
const dots = createDots(dotAuth);
const executor = createExecutor(dotAuth);
const drafts = createDraftStore(process.env.CODEX_HOME || resolve(homeDir, ".codex"));
const preferences=createPreferences({home:process.env.CODEX_HOME||resolve(homeDir,'.codex'),broadcast});
const jobs=scheduler({home:process.env.CODEX_HOME||resolve(homeDir,'.codex'),root:reviewRoots[0],request,ready:()=>connected&&!shuttingDown});
setInterval(()=>jobs.tick().catch(()=>console.error("Schedule processing failed")),10000).unref();

function approvalSnapshot() {
  return {type: "codex/approvals", requests: [...pendingApprovals.values()]};
}

function removeApprovals(matches: (request: any) => boolean) {
  let changed = false;
  for (const [id, request] of pendingApprovals) {
    if (matches(request)) {
      pendingApprovals.delete(id);
      changed = true;
    }
  }
  if (changed) broadcast(approvalSnapshot());
}

function handleCodex(message: any) {
  if (message.id !== undefined && ("result" in message || "error" in message)) {
    const item = pending.get(Number(message.id));
    if (item) {
      pending.delete(Number(message.id));
      if (message.error) item.reject(new Error(message.error.message || JSON.stringify(message.error)));
      else item.resolve(message.result);
      return;
    }
  }
  if (message.id !== undefined && message.method) {
    if (isApprovalRequest(message.method)) {
      pendingApprovals.set(message.id, {...message, approvalToken: randomUUID()});
      broadcast(approvalSnapshot());
    } else {
      broadcast({ type: "codex/request", payload: message });
    }
    return;
  }
  if (message.method) {
    const params = message.params || {};
    if (message.method === "serverRequest/resolved") {
      removeApprovals(approval => approval.id === params.requestId);
    } else if (message.method === "turn/completed") {
      removeApprovals(approval => approval.params?.threadId === params.threadId &&
        (!approval.params?.turnId || approval.params.turnId === params.turn?.id));
    } else if (message.method === "item/completed" || message.method === "item/started") {
      agents.onItem(params);
      if (message.method === "item/completed" && params.item?.id) {
        removeApprovals(approval => approval.params?.threadId === params.threadId &&
          approval.params?.itemId === params.item.id);
      }
    }
    if (message.method === "project/changed" || message.method === "thread/project/updated") sidebarProjects.invalidate();
    if (message.method === "account/updated") {
      accountLoader.invalidate();
      executor.stop();
      if (connected && !shuttingDown && params.authMode === "chatgpt") executor.start();
    }
    if (message.method === "turn/diff/updated") reviewDiffs.record(message.params || {});
    if (message.method === "item/fileChange/patchUpdated") recordFileChangeDiff(message.params || {});
    if (message.method === "item/completed" && message.params?.item?.type === "fileChange") {
      recordFileChangeDiff({ ...message.params, changes: message.params.item.changes });
    }
    if (message.method === "turn/started" || message.method === "turn/completed") {
      try { agents.onTurn(message.method, message.params || {}); }
      catch { console.error("Agent task status unavailable"); }
    }
    if (message.method === "turn/completed") { desk.completed(message.params||{}); notifyNtfyTurnCompleted(message.params || {}); try {jobs.completed(message.params||{})} catch {console.error("Schedule status unavailable")} }
    broadcast({ type: "codex/notification", payload: message });
  }
}

async function notifyNtfyTurnCompleted(params: any) {
  if (!ntfyTopic) return;
  const turnId = typeof params?.turn?.id === "string" ? params.turn.id : "";
  const threadId = typeof params?.threadId === "string" ? params.threadId : "";
  const body = `Codex task completed${threadId ? ` (thread ${threadId.slice(0, 8)})` : ""}`;
  try {
    await fetch(`${ntfyUrl}/${encodeURIComponent(ntfyTopic)}`, {
      method: "POST",
      headers: { Title: "Codex task completed", Tags: "white_check_mark", ...(turnId ? { "X-Turn-Id": turnId } : {}) },
      body,
      signal: AbortSignal.timeout(10000),
    });
  } catch (error) {
    console.error("ntfy notification failed:", error instanceof Error ? error.message : error);
  }
}

function recordFileChangeDiff({ threadId, turnId, changes }: any) {
  const diff = unifiedDiffFromFileChanges(Array.isArray(changes) ? changes : []);
  if (diff) reviewDiffs.record({ threadId, turnId, diff });
}

function recordReviewDiffsFromRpc(method: string, params: any, result: any) {
  if (!["thread/read", "thread/resume", "thread/turns/list"].includes(method)) return;
  const threadId = result?.thread?.id || params?.threadId;
  const turns = result?.thread?.turns || result?.data || [];
  if (typeof threadId !== "string" || !Array.isArray(turns)) return;
  for (const turn of turns) {
    const changes = (turn?.items || []).flatMap((item: any) => item?.type === "fileChange" && Array.isArray(item.changes) ? item.changes : []);
    const diff = unifiedDiffFromFileChanges(changes);
    if (typeof turn?.id === "string" && diff) reviewDiffs.record({ threadId, turnId: turn.id, diff });
  }
}

function recordThreadPathsFromRpc(result: any) {
  const threads = [result?.thread, ...(Array.isArray(result?.data) ? result.data : [])].filter(Boolean);
  for (const thread of threads) {
    if (typeof thread?.id === "string" && typeof thread?.path === "string") threadPaths.set(thread.id, thread.path);
  }
}

async function readLiveThread(threadId: unknown) {
  if (typeof threadId !== "string" || !threadId) throw new Error("Invalid thread id");
  let path = threadPaths.get(threadId);
  if (!path) {
    const result = await request("thread/read", { threadId, includeTurns: false });
    recordThreadPathsFromRpc(result);
    path = threadPaths.get(threadId);
  }
  if (!path) return { active: false, turn: null, lastEventAt: null };
  const child = relative(codexSessionsRoot, resolve(path));
  const safePath = child && !child.startsWith("..") ? resolveSafeRegularFile(codexSessionsRoot, child) : null;
  if (!safePath) throw new Error("Thread rollout is outside the Codex sessions directory");
  return liveSessions.read(safePath);
}

function broadcast(data: any) {
  const text = JSON.stringify(data);
  for (const client of clients) if (client.readyState === WebSocket.OPEN) client.send(text);
  for (const client of sseClients) if (!client.writableEnded) client.write(`data: ${text}\n\n`);
}

async function dispatchBrowserMessage(message: any) {
  const id = message?.id;
  if (message?.type === "rpc") {
    try {
      if (!isAllowedBrowserRpcMethod(message.method)) throw new Error("RPC method is not available to browser clients");
      const params = message.params || {};
      if (message.method === "turn/start" || message.method === "turn/steer") validateUploadedImages(params.input);
      const result = message.method === "host/search" ? await desk.search(params)
        : message.method === "host/messageTimes" ? await desk.messageTimes(params,threadPaths)
        : message.method === "host/inspect" ? await desk.inspect(params)
        : message.method === "host/queue" ? await desk.queue(params)
        : message.method === "host/preferences" ? preferences(params)
        : message.method === "host/agents" ? await agents.manage(params)
        : message.method === "host/mcp" ? await desk.mcp(params)
        : message.method === "host/schedules" ? jobs.manage(params) : message.method === "host/thread/live"
        ? await readLiveThread(params.threadId)
        : await request(message.method, params);
      if ((message.method === "thread/list" || message.method === "host/search") && Array.isArray(result.data)) {
        result.data = await sidebarProjects.group(result.data, resolve(codexSessionsRoot, ".."));
      } else if (["thread/start", "thread/read", "thread/fork"].includes(message.method) && result.thread) {
        [result.thread] = await sidebarProjects.group([result.thread], resolve(codexSessionsRoot, ".."));
      }
      recordThreadPathsFromRpc(result);
      recordReviewDiffsFromRpc(message.method, params, result);
      return { type: "rpc/result", id, result };
    } catch (error) {
      return rpcErrorPayload(id, error);
    }
  }
  if (message?.type === "codex/response" || message?.type === "codex/error") {
    const approval = pendingApprovals.get(message.requestId);
    if (!connected || !approval || message.approvalToken !== approval.approvalToken) {
      return rpcErrorPayload(id, new Error("Approval request is no longer available"));
    }
    sendRaw(message.type === "codex/response" ?
      {id: approval.id, result: message.result} : {id: approval.id, error: message.error});
    removeApprovals(request => request === approval);
    return {type: "rpc/result", id, result: {}};
  }
  if (message?.type === "ping") return { type: "pong" };
  throw new Error("Unsupported browser bridge message");
}

async function handleClient(client: WebSocket, message: any) {
  try { client.send(JSON.stringify(await dispatchBrowserMessage(message))); }
  catch (error) { client.send(JSON.stringify(rpcErrorPayload(message?.id, error))); }
}

function readJsonBody(req: IncomingMessage, maxBytes = 256_000) {
  return new Promise<any>((resolvePromise, reject) => {
    let body = "", tooLarge = false;
    req.setEncoding("utf8");
    req.on("data", chunk => {
      if (tooLarge) return;
      if (Buffer.byteLength(body) + Buffer.byteLength(chunk) > maxBytes) { tooLarge = true; return; }
      body += chunk;
    });
    req.on("error", reject);
    req.on("end", () => {
      if (tooLarge) return reject(new Error("Bridge payload too large"));
      try { resolvePromise(JSON.parse(body || "{}")); }
      catch { reject(new Error("Invalid JSON payload")); }
    });
  });
}

function passwordSetupRequired() {
  return !localhostOnly && !authSecret;
}

function browserPasswordConfigured() {
  return Boolean(environmentPassword || managedPassword || accessToken);
}

function requestMatchesSecret(req: IncomingMessage, submittedPassword: string, expectedSecret: string | null) {
  if (!submittedPassword || !expectedSecret) return false;
  return isRequestAuthorized({
    remoteAddress: req.socket.remoteAddress,
    hostHeader: req.headers.host,
    authorization: `Bearer ${submittedPassword}`,
    accessToken: expectedSecret,
    origin: req.headers.origin,
    fetchSite: req.headers["sec-fetch-site"],
    forwardedFor: req.headers["x-forwarded-for"],
    forwarded: req.headers.forwarded,
    realIp: req.headers["x-real-ip"],
    allowLoopback: false,
  });
}

function validBrowserPassword(req: IncomingMessage, submittedPassword: string) {
  if (environmentPassword) return requestMatchesSecret(req, submittedPassword, environmentPassword);
  if (managedPassword) {
    if (!requestMatchesSecret(req, submittedPassword, submittedPassword)) return false;
    return verifyStoredPassword(submittedPassword, managedPassword);
  }
  return requestMatchesSecret(req, submittedPassword, accessToken);
}

function sendAuthError(res: ServerResponse, status: number, error: string, extraHeaders: Record<string, string> = {}) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...extraHeaders,
  });
  res.end(JSON.stringify({ error }));
}

function issueBrowserSession(req: IncomingMessage, res: ServerResponse) {
  if (!authSecret) throw new Error("Authentication is not configured");
  const session = createPasswordSession(authSecret);
  res.writeHead(200, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "set-cookie": passwordSessionCookie(session.token, { secure: Boolean((req.socket as any).encrypted) }),
    "x-content-type-options": "nosniff",
  });
  res.end(JSON.stringify({ ok: true }));
}

function encodeContentDispositionFilename(filename: string) {
  return encodeURIComponent(filename).replace(/[!'()*]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

const mime: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon",
};

const clientConfig = { clientVersion, home: homeDir, defaultCwd, reviewRoot: reviewRoots[0], projectless, previewPorts: previewService?.ports || [], chromium: Boolean(chromiumService) };
const versionedAssets = new Set(["/style.css", "/app.bundle.js", "/auth-bootstrap.js", "/favicon.svg"]);
const assetVersions = new Map<string, { stamp: string; version: string }>();

function assetVersion(path: string) {
  const file = resolvePublicAsset(path, publicDir);
  if (!file) return null;
  const stat = statSync(file);
  const stamp = `${stat.ino}:${stat.mtimeMs}:${stat.size}`;
  const cached = assetVersions.get(path);
  if (cached?.stamp === stamp) return cached.version;
  const version = createHash("sha256").update(readFileSync(file)).digest("hex").slice(0, 20);
  assetVersions.set(path, { stamp, version });
  return version;
}

function sendShell(res: ServerResponse, authenticated: boolean) {
  const file = resolvePublicAsset("/", publicDir);
  if (!file) {
    res.writeHead(404);
    res.end("Not found");
    return;
  }
  const startup = authenticated
    ? `<meta name="webui-config" content="${encodeURIComponent(JSON.stringify(clientConfig))}">`
    : passwordSetupRequired() ? '<meta name="webui-setup">' : "";
  const styles = authenticated ? '<link rel="stylesheet" href="/vendor/katex/katex.min.css"><link rel="stylesheet" href="/vendor/xterm/xterm.css">' : "";
  const html = readFileSync(file, "utf8")
    .replace("__ENTRY__", authenticated ? "/app.bundle.js" : "/auth-bootstrap.js")
    .replace("__STYLES__", styles)
    .replace(/(href|src)="(\/[^"]+)"/g, (tag, attr, path) => {
      const version = versionedAssets.has(path) && assetVersion(path);
      return version ? `${attr}="${path}?v=${version}"` : tag;
    })
    .replace("__STARTUP__", startup);
  res.writeHead(200, { "content-type": mime[".html"], "cache-control": "private, no-store" });
  res.end(html);
}

const server = createServer(async (req, res) => {
  let url: URL;
  try { url = new URL(req.url || "/", "http://localhost"); }
  catch {
    res.writeHead(400, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
    res.end(JSON.stringify({ error: "Invalid request URL" }));
    return;
  }
  let decodedPathname = url.pathname;
  try { decodedPathname = decodeURIComponent(url.pathname); } catch {}
  const appRoute = req.method === "GET" && (decodedPathname === "/" || /^\/settings(?:\/[^/]+)?\/?$/.test(decodedPathname));
  const authenticated = isAuthorizedHttpRequest(req, authSecret);
  if (appRoute || decodedPathname === "/" || decodedPathname === "/index.html") {
    sendShell(res, authenticated);
    return;
  }
  const loginAssets = new Set(["/style.css", "/favicon.svg", "/auth-bootstrap.js", "/i18n.js", "/ru.js"]);
  if (url.pathname === "/api/auth/status") {
    res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
    res.end(JSON.stringify({
      setupRequired: passwordSetupRequired() && !authenticated,
      passwordRequired: browserPasswordConfigured(),
      authenticated,
    }));
    return;
  }
  if (url.pathname === "/api/auth/setup") {
    if (req.method !== "POST") {
      sendAuthError(res, 405, "Method not allowed", { allow: "POST" });
      return;
    }
    let payload: any;
    try { payload = await readJsonBody(req, 4096); }
    catch (error) {
      sendAuthError(res, 400, error instanceof Error ? error.message : "Invalid setup request");
      return;
    }
    const submittedPassword = typeof payload?.password === "string" ? payload.password : "";
    if (submittedPassword.length < 12 || submittedPassword.length > 256) {
      sendAuthError(res, 400, "Password must be between 12 and 256 characters");
      return;
    }
    if (!requestMatchesSecret(req, submittedPassword, submittedPassword)) {
      sendAuthError(res, 403, "Password setup request was rejected");
      return;
    }
    if (!passwordSetupRequired() || passwordSetupInProgress) {
      sendAuthError(res, 409, "Password setup is no longer available");
      return;
    }
    passwordSetupInProgress = true;
    try {
      const credential = createStoredPassword(submittedPassword) as StoredPassword;
      saveStoredPassword(managedPasswordPath, credential);
      managedPassword = credential;
      authSecret = storedPasswordSessionSecret(credential);
      issueBrowserSession(req, res);
    } catch (error: any) {
      if (error?.code === "EEXIST") {
        try {
          managedPassword = loadStoredPassword(managedPasswordPath);
          authSecret = storedPasswordSessionSecret(managedPassword);
        } catch { /* Keep the original exclusive-create failure as the response. */ }
        sendAuthError(res, 409, "Password setup is no longer available");
      } else {
        console.error("[codex-webui] password setup failed", error);
        sendAuthError(res, 500, "Unable to save the password");
      }
    } finally {
      passwordSetupInProgress = false;
    }
    return;
  }
  if (url.pathname === "/api/auth/login") {
    if (req.method !== "POST") {
      sendAuthError(res, 405, "Method not allowed", { allow: "POST" });
      return;
    }
    let payload: any;
    try { payload = await readJsonBody(req, 4096); }
    catch {
      sendAuthError(res, 401, "Incorrect password");
      return;
    }
    const submittedPassword = typeof payload?.password === "string" ? payload.password : "";
    if (!validBrowserPassword(req, submittedPassword)) {
      sendAuthError(res, 401, "Incorrect password");
      return;
    }
    issueBrowserSession(req, res);
    return;
  }
  if (!authenticated && !loginAssets.has(url.pathname)) {
    unauthorizedResponse(res);
    return;
  }
  if (url.pathname === "/api/dots" || url.pathname === "/api/dots/upload") {
    res.setHeader("cache-control", "no-store");
    res.setHeader("content-type", "application/json");
    try {
      if (req.method !== "POST") throw new DotError(405);
      if (req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"] !== "same-origin") throw new DotError(403);
      if (url.pathname.endsWith("/upload")) {
        const meta = req.headers["x-dot-file"];
        if (typeof meta!=="string" || req.headers["content-type"]!=="application/octet-stream") throw new DotError(415);
        let info;
        try { info = JSON.parse(decodeURIComponent(meta)); } catch { throw new DotError(400); }
        if (typeof info?.name!=="string") throw new DotError(400);
        const chunks:Buffer[] = [];
        let size = 0;
        for await (const chunk of req.iterator({destroyOnReturn:false})) {
          size += chunk.length;
          if (size>20*1024*1024) { req.resume(); throw new DotError(413); }
          chunks.push(chunk);
        }
        const type = /^[\w.+-]+\/[\w.+-]+$/.test(info.type) ? info.type : "application/octet-stream";
        const file = new File(chunks,info.name,{type});
        res.end(JSON.stringify(await dots({action:"upload",owner:info.owner,key:info.key,file})));
        return;
      }
      if (req.headers["content-type"]?.split(";")[0] !== "application/json") throw new DotError(415);
      const input = await readJsonBody(req, 100000).catch(() => { throw new DotError(400); });
      res.end(JSON.stringify(await dots(input)));
    } catch (error) {
      res.statusCode = error instanceof DotError ? error.status : 502;
      res.end(JSON.stringify({error:"Dot request failed"}));
    }
    return;
  }
  if (url.pathname === "/api/events") {
    if (req.method !== "GET") {
      res.writeHead(405, { "content-type": "application/json; charset=utf-8", allow: "GET" });
      res.end(JSON.stringify({ error: "Method not allowed" }));
      return;
    }
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
      "x-content-type-options": "nosniff",
    });
    res.flushHeaders?.();
    res.write("retry: 1000\n\n");
    sseClients.add(res);
    res.write(`data: ${JSON.stringify({ type: "bridge/status", status: connected ? "connected" : "connecting", codexVersion })}\n\n`);
    res.write("data: " + JSON.stringify(approvalSnapshot()) + "\n\n");
    req.on("close", () => sseClients.delete(res));
    return;
  }
  if (url.pathname === "/api/rpc" || url.pathname === "/api/codex/respond") {
    if (req.method !== "POST") {
      res.writeHead(405, { "content-type": "application/json; charset=utf-8", allow: "POST" });
      res.end(JSON.stringify({ error: "Method not allowed" }));
      return;
    }
    try {
      const payload = await readJsonBody(req);
      const message = url.pathname === "/api/rpc"
        ? { type: "rpc", id: payload.id, method: payload.method, params: payload.params || {} }
        : { type: payload.error ? "codex/error" : "codex/response", id: payload.id, requestId: payload.requestId,
            approvalToken: payload.approvalToken, result: payload.result, error: payload.error };
      const reply = await dispatchBrowserMessage(message);
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
      res.end(JSON.stringify(reply));
    } catch (error) {
      res.writeHead(400, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
      res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
    }
    return;
  }
  if (url.pathname === "/api/health") {
    res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify({ ok: true, codex: connected, version: "0.2.0" }));
    return;
  }
  if (url.pathname === "/api/config") {
    res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    res.end(JSON.stringify(clientConfig));
    return;
  }
  if (url.pathname === "/api/workspace/context") {
    try {
      const context = readWorkspaceContext(url.searchParams.get("cwd") || defaultCwd, browseRoots);
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify(context));
    } catch (error) {
      res.writeHead(400, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
    }
    return;
  }
  if (url.pathname === "/api/chromium/frame") {
    if (!chromiumService) return sendAuthError(res, 404, "Chromium is not configured");
    if (!isAuthorizedHttpRequest(req, authSecret, false)) return unauthorizedResponse(res);
    if (req.method !== "GET") return sendAuthError(res, 405, "Method not allowed", { allow: "GET" });
    if (req.headers["sec-fetch-site"] && req.headers["sec-fetch-site"] !== "same-origin") {
      return sendAuthError(res, 403, "Chromium frames require a same-origin request");
    }
    try {
      const frame = await chromiumService.frame();
      res.writeHead(frame ? 200 : 204, {
        "cache-control": "no-store",
        "content-type": "image/jpeg",
        "cross-origin-resource-policy": "same-origin",
        "x-content-type-options": "nosniff",
      });
      return res.end(frame ?? undefined);
    } catch {
      return sendAuthError(res, 503, "Chromium frame unavailable");
    }
  }
  if (url.pathname === "/api/workspace/preview") {
    if (!previewService) return sendAuthError(res, 404, "Preview is not configured on the server");
    if (req.method !== "POST") return sendAuthError(res, 405, "Method not allowed", {allow: "POST"});
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] || "")) {
      return sendAuthError(res, 415, "JSON required");
    }
    try {
      const {port} = await readJsonBody(req, 1024);
      const ticket = previewService.createTicket(req, port);
      if (!ticket) return sendAuthError(res, 400, "Preview port is not allowed");
      res.writeHead(200, {
        "content-type": "application/json; charset=utf-8", "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      });
      return res.end(JSON.stringify(ticket));
    } catch {
      return sendAuthError(res, 400, "Could not open preview");
    }
  }
  if (url.pathname === "/api/workspace/git") {
    const reply = (status: number, data: object) => {
      res.writeHead(status, {"content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff"});
      res.end(JSON.stringify(data));
    };
    if (req.method !== "GET" && req.method !== "POST") return reply(405, {error: "Method not allowed"});
    if (req.method === "POST" && !/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] || "")) {
      return reply(415, {error: "JSON required"});
    }
    const root = url.searchParams.get("cwd");
    try {
      if (req.method === "GET" && url.searchParams.has("diff")) {
        const diff = await readWorkspaceGitDiff(root, reviewRoots, url.searchParams.get("path"), url.searchParams.get("diff"));
        return reply(200, {diff});
      }
      const repository = req.method === "GET" ? await readWorkspaceGit(root, reviewRoots) :
        await updateWorkspaceGit(root, reviewRoots, await readJsonBody(req, 16_384));
      reply(200, {repository});
    } catch (error) {
      if (error instanceof WorkspaceGitError) reply(error.status, {error: error.message});
      else reply(400, {error: "Git operation failed. Check the repository in the terminal."});
    }
    return;
  }
  if (url.pathname === "/api/workspace/tree") {
    const reply = (status: number, data: object) => {
      res.writeHead(status, {"content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff"});
      res.end(JSON.stringify(data));
    };
    const root = url.searchParams.get("cwd"), path = url.searchParams.get("path");
    const contentType = req.headers["content-type"] || "";
    const multipart = /^multipart\/form-data;/i.test(contentType);
    if (req.method !== "GET" && req.method !== "POST") return reply(405, {error: "Method not allowed"});
    if (req.method === "POST" && !multipart && !/^application\/json(?:\s*;|$)/i.test(contentType)) {
      return reply(415, {error: "Unsupported project request"});
    }
    const transfer = req.method === "GET" || multipart;
    if (transfer && workspaceTransferActive) {
      req.resume();
      return reply(429, {error: "Another project transfer is in progress"});
    }
    if (transfer) workspaceTransferActive = true;
    try {
      if (req.method === "GET") {
        const archive = await archiveWorkspaceFolder(root, path, reviewRoots);
        res.writeHead(200, {
          "content-type": "application/gzip",
          "content-length": String(archive.bytes.byteLength),
          "content-disposition": `attachment; filename="workspace.tar.gz"; filename*=UTF-8''${encodeContentDispositionFilename(archive.filename)}`,
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
        });
        res.end(archive.bytes);
        // Keep the transfer slot until Node has handed off the buffered response.
        await new Promise<void>(resolve => {
          if (res.writableFinished || res.destroyed) resolve();
          else { res.once("finish", resolve); res.once("close", resolve); }
        });
        return;
      }
      if (multipart) {
        const limit = workspaceTransferBytes + 2 * 1024 * 1024;
        if (Number(req.headers["content-length"]) > limit) {
          req.resume();
          return reply(413, {error: "Project transfer exceeds 50 MiB"});
        }
        let size = 0;
        const chunks: Buffer[] = [];
        for await (const chunk of req.iterator({destroyOnReturn: false})) {
          size += chunk.length;
          if (size > limit) {
            req.resume();
            return reply(413, {error: "Project transfer exceeds 50 MiB"});
          }
          chunks.push(chunk);
        }
        const form = await new Response(Buffer.concat(chunks, size), {headers: {"content-type": contentType}}).formData();
        await uploadWorkspaceEntries(root, path, reviewRoots, form);
      } else {
        updateWorkspaceTree(root, reviewRoots, await readJsonBody(req, 16_384));
      }
      reply(200, {ok: true});
    } catch (error) {
      if (!res.headersSent) {
        if (error instanceof WorkspaceError) reply(error.status, {error: error.message});
        else reply(400, {error: "Could not complete the file operation"});
      }
    } finally {
      if (transfer) workspaceTransferActive = false;
    }
    return;
  }
  if (url.pathname === "/api/workspace/file") {
    const reply = (status: number, data: object) => {
      res.writeHead(status, {"content-type": "application/json; charset=utf-8", "cache-control": "no-store"});
      res.end(JSON.stringify(data));
    };
    if (req.method !== "GET" && req.method !== "PUT") {
      reply(405, {error: "Method not allowed"});
      return;
    }
    if (req.method === "PUT" && !/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] || "")) {
      reply(415, {error: "JSON required"});
      return;
    }
    try {
      const root = url.searchParams.get("cwd"), path = url.searchParams.get("path");
      const update = req.method === "PUT" ? await readJsonBody(req, 3_200_000) : undefined;
      if (req.method === "PUT" && !update) throw new Error("Missing edit");
      const result = workspaceFile(root, path, reviewRoots, update);
      reply(result.conflict ? 409 : 200, result);
    } catch {
      reply(400, {error: "File unavailable"});
    }
    return;
  }
  if (url.pathname === "/api/drafts") {
    const reply = (status: number, data: object) => {
      res.writeHead(status, {"content-type": "application/json; charset=utf-8", "cache-control": "no-store"});
      res.end(JSON.stringify(data));
    };
    const threadId = url.searchParams.get("threadId");
    if (req.method === "PUT" && !/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] || "")) {
      reply(415, {error: "JSON required"});
      return;
    }
    try {
      if (req.method === "GET") reply(200, drafts.read(threadId));
      else if (req.method === "PUT") {
        const payload = await readJsonBody(req);
        if (Array.isArray(payload?.images)) validateUploadedImages(payload.images.map((path: unknown) => ({type: "localImage", path})));
        const {draft, conflict} = drafts.save(threadId, payload);
        reply(conflict ? 409 : 200, draft);
      } else reply(405, {error: "Method not allowed"});
    } catch {
      reply(400, {error: "Could not synchronize draft"});
    }
    return;
  }
  if (url.pathname === "/api/files/search") {
    try {
      const cwd = url.searchParams.get("cwd") || defaultCwd;
      const query = url.searchParams.get("query") || "";
      const items = await searchWorkspaceFiles(cwd, query, { allowedRoots: browseRoots, limit: 30 });
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify({ cwd, query, items }));
    } catch (error) {
      res.writeHead(400, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
    }
    return;
  }
  if (url.pathname === "/api/files/upload") {
    const reply = (status: number, payload: object) => {
      res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", allow: "POST" });
      res.end(JSON.stringify(payload));
    };
    if (req.method !== "POST") return reply(405, { error: "Method not allowed" });
    if (req.headers["content-type"] !== "application/octet-stream") {
      return reply(415, { error: "Expected a binary file upload" });
    }
    const maxBytes = 25 * 1024 * 1024;
    const name = basename((url.searchParams.get("name") || "").replaceAll("\\", "/"))
      .replace(/[\u0000-\u001f\u007f]/g, "_");
    if (!name || name === "." || name === ".." || Buffer.byteLength(name) > 255) {
      return reply(400, { error: "Invalid file name" });
    }
    if (Number(req.headers["content-length"]) > maxBytes) {
      req.resume();
      return reply(413, { error: "Files must be 25 MB or smaller" });
    }
    let directory: string | undefined;
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > maxBytes) {
          req.resume();
          return reply(413, { error: "Files must be 25 MB or smaller" });
        }
        chunks.push(chunk);
      }
      const root = uploadRoot;
      await mkdir(root, { recursive: true, mode: 0o700 });
      if (!(await lstat(root)).isDirectory()) throw new Error("Upload directory is unavailable");
      directory = await mkdtemp(join(root, "attachment-"));
      const path = join(directory, name);
      await writeFile(path, Buffer.concat(chunks, size), { flag: "wx", mode: 0o600 });
      reply(201, { path });
    } catch {
      if (directory) await rm(directory, { recursive: true, force: true }).catch(() => {});
      reply(500, { error: "Could not save the attachment" });
    }
    return;
  }
  if (url.pathname === "/api/files/download" || url.pathname === "/api/files/preview") {
    const preview = url.pathname.endsWith("/preview");
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { "content-type": "application/json; charset=utf-8", allow: "GET, HEAD", "cache-control": "no-store" });
      res.end(JSON.stringify({ error: "Method not allowed" }));
      return;
    }
    try {
      const file = resolveLocalFile(url.searchParams.get("path"), {
        cwd: url.searchParams.get("cwd") || defaultCwd,
        home: homeDir,
        allowedRoots: fileRoots,
      });
      if (preview) {
        const mime = previewMime(file);
        const range = byteRange(req.headers.range, file.size);
        if (!range) {
          res.writeHead(416, {"content-range": "bytes */" + file.size, "cache-control": "no-store"});
          res.end();
          return;
        }
        const {start, end} = range;
        if (req.headers.range) res.setHeader("content-range", `bytes ${start}-${end}/${file.size}`);
        res.writeHead(req.headers.range ? 206 : 200, {
          "content-type": mime, "content-disposition": `inline; filename*=UTF-8''${encodeContentDispositionFilename(file.filename)}`, "accept-ranges": "bytes",
          "content-length": String(end - start + 1), "cache-control": "no-store",
          "x-content-type-options": "nosniff", "cross-origin-resource-policy": "same-origin",
          "content-security-policy": "default-src 'none'; object-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'"
        });
        if (req.method === "HEAD") { res.end(); return; }
        const stream = createReadStream(file.path, {start,end});
        stream.on("error", () => res.destroy());
        res.on("close", () => stream.destroy());
        stream.pipe(res);
        return;
      }
      res.writeHead(200, {
        "content-type": "application/octet-stream",
        "content-length": String(file.size),
        "content-disposition": `attachment; filename="download"; filename*=UTF-8''${encodeContentDispositionFilename(file.filename)}`,
        "cache-control": "no-store",
        "cross-origin-resource-policy": "same-origin",
        "x-content-type-options": "nosniff",
      });
      if (req.method === "HEAD") { res.end(); return; }
      const stream = createReadStream(file.path);
      stream.on("error", () => res.destroy());
      req.on("aborted", () => stream.destroy());
      stream.pipe(res);
    } catch {
      res.writeHead(404, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
      res.end(JSON.stringify({ error: "File unavailable" }));
    }
    return;
  }
  if (url.pathname === "/api/images/local") {
    if (req.method !== "GET") {
      res.writeHead(405, { "content-type": "application/json; charset=utf-8", allow: "GET", "cache-control": "no-store" });
      res.end(JSON.stringify({ error: "Method not allowed" }));
      return;
    }
    try {
      const image = resolveLocalImage(url.searchParams.get("path"), {
        cwd: url.searchParams.get("cwd") || defaultCwd,
        home: homeDir,
        allowedRoots: imageRoots,
      });
      res.writeHead(200, {
        "content-type": image.contentType,
        "content-length": String(image.size),
        "content-disposition": `inline; filename*=UTF-8''${encodeURIComponent(image.filename)}`,
        "cache-control": "private, max-age=60",
        "cross-origin-resource-policy": "same-origin",
        "x-content-type-options": "nosniff",
      });
      res.end(readFileSync(image.path));
    } catch {
      res.writeHead(404, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
      res.end(JSON.stringify({ error: "Image unavailable" }));
    }
    return;
  }
  if (url.pathname === "/api/account" || url.pathname === "/api/account/avatar") {
    const fetchSite = req.headers["sec-fetch-site"];
    if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
      res.writeHead(403, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify({ error: "Account identity requires a same-origin request" }));
      return;
    }
    try {
      const account = await accountLoader.get(url.searchParams.get("refresh") === "1");
      if (url.pathname === "/api/account") {
        res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
        res.end(JSON.stringify(toPublicAccountIdentity(account)));
        return;
      }
      if (!account.imageUrl) {
        res.writeHead(404, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        res.end(JSON.stringify({ error: "No profile avatar" }));
        return;
      }
      const avatar = await fetchProfileAvatar(account.imageUrl);
      res.writeHead(200, {
        "content-type": avatar.contentType,
        "content-length": String(avatar.body.byteLength),
        "cache-control": "private, no-store",
        "cross-origin-resource-policy": "same-origin",
        "x-content-type-options": "nosniff",
      });
      res.end(avatar.body);
    } catch (error) {
      console.warn("[codex-webui] account request failed:", error instanceof Error ? error.message : String(error));
      if (url.pathname === "/api/account/avatar") {
        res.writeHead(502, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        res.end(JSON.stringify({ error: "Profile avatar unavailable" }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify(toPublicAccountIdentity(await resolveAccountIdentity({ account: null, requiresOpenaiAuth: true }))));
    }
    return;
  }
  if (url.pathname === "/api/folders") {
    try {
      const workspaceRoot = url.searchParams.get("workspaceRoot");
      const roots = workspaceRoot ? [resolveBrowsePath(workspaceRoot, [...browseRoots, defaultCwd], homeDir)] : browseRoots;
      const path = resolveBrowsePath(url.searchParams.get("path") || workspaceRoot || "~", roots, homeDir);
      if (!isDirectory(path)) throw new Error("Directory not found");
      const listing = listFolders(path, roots, { includeFiles: Boolean(workspaceRoot) });
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify(listing));
    } catch (error) {
      res.writeHead(400, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
    }
    return;
  }
  if (url.pathname === "/api/review/patch") {
    if (req.method !== "POST") {
      res.writeHead(405, { "content-type": "application/json; charset=utf-8", allow: "POST" });
      res.end(JSON.stringify({ error: "Method not allowed" }));
      return;
    }
    let body = "";
    req.setEncoding("utf8");
    req.on("data", chunk => {
      body += chunk;
      if (body.length > 2_000_000) req.destroy(new Error("Review patch payload too large"));
    });
    req.on("end", async () => {
      let requestPayload: ReturnType<typeof parseReviewPatchRequest> | null = null;
      let operationStarted = false;
      let success = false;
      try {
        const payload = JSON.parse(body || "{}");
        requestPayload = parseReviewPatchRequest(payload);
        const stored = reviewDiffs.begin(requestPayload.threadId, requestPayload.turnId, requestPayload.action);
        operationStarted = true;
        const threadResult = await request("thread/read", { threadId: requestPayload.threadId, includeTurns: false });
        const cwd = threadResult?.thread?.cwd;
        if (typeof cwd !== "string" || !cwd) throw new Error("Thread working directory is unavailable");
        const result = await applyReviewPatch({ cwd, diff: stored.diff, action: requestPayload.action }, reviewRoots);
        success = true;
        res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        res.end(JSON.stringify(result));
      } catch (error) {
        res.writeHead(400, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        res.end(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
      } finally {
        if (operationStarted && requestPayload) reviewDiffs.finish(requestPayload.threadId, requestPayload.turnId, requestPayload.action, success);
      }
    });
    return;
  }
  if (url.pathname.startsWith("/vendor/katex/")) {
    let relative;
    try { relative = decodeURIComponent(url.pathname.slice("/vendor/katex/".length)); }
    catch { res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }); res.end("Not found"); return; }
    const katexDir = resolve(appRoot, "node_modules/katex/dist");
    const file = resolveSafeRegularFile(katexDir, relative);
    if (!file) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }); res.end("Not found"); return;
    }
    res.writeHead(200, { "content-type": mime[extname(file)] || "application/octet-stream", "cache-control": "public, max-age=86400" });
    res.end(readFileSync(file));
    return;
  }
  if (url.pathname === "/vendor/xterm/xterm.css") {
    const xtermDir = resolve(appRoot, "node_modules/@xterm/xterm/css");
    const file = resolveSafeRegularFile(xtermDir, "xterm.css");
    if (!file) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }); res.end("Not found"); return;
    }
    res.writeHead(200, { "content-type": "text/css; charset=utf-8", "cache-control": "public, max-age=86400" });
    res.end(readFileSync(file));
    return;
  }
  const editorAsset = workspaceEditorAssets.get(url.pathname);
  if (editorAsset) {
    res.writeHead(200, {
      "content-type": editorAsset.type,
      "cache-control": "private, no-cache",
      "x-content-type-options": "nosniff",
    });
    res.end(editorAsset.body);
    return;
  }
  const file = resolvePublicAsset(url.pathname, publicDir);
  if (!file) {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }); res.end("Not found"); return;
  }
  const version = url.searchParams.get("v");
  const immutable = version && versionedAssets.has(url.pathname) && version === assetVersion(url.pathname);
  res.writeHead(200, {
    "content-type": mime[extname(file)] || "application/octet-stream",
    "cache-control": immutable ? "private, max-age=31536000, immutable" : "no-store",
  });
  res.end(readFileSync(file));
});

const sseKeepalive = setInterval(() => {
  for (const client of sseClients) if (!client.writableEnded) client.write(": keepalive\n\n");
}, 25_000);
sseKeepalive.unref();

const wss = new WebSocketServer({ noServer: true });
const terminalWss = new WebSocketServer({ noServer: true });
server.on("upgrade", (req, socket, head) => {
  let pathname = "";
  try { pathname = new URL(req.url || "/", "http://localhost").pathname; }
  catch { socket.destroy(); return; }
  if ((pathname !== "/ws" && pathname !== "/terminal") || !isAuthorizedHttpRequest(req, authSecret)) {
    const body = JSON.stringify({ error: "Authentication required" });
    socket.end([
      "HTTP/1.1 401 Unauthorized",
      "Connection: close",
      'WWW-Authenticate: Basic realm="Codex WebUI", charset="UTF-8"',
      "Content-Type: application/json; charset=utf-8",
      `Content-Length: ${Buffer.byteLength(body)}`,
      "X-Content-Type-Options: nosniff",
      "",
      body,
    ].join("\r\n"));
    return;
  }
  const target = pathname === "/terminal" ? terminalWss : wss;
  target.handleUpgrade(req, socket, head, client => target.emit("connection", client, req));
});
wss.on("connection", (client) => {
  clients.add(client);
  client.send(JSON.stringify({ type: "bridge/status", status: connected ? "connected" : "connecting", codexVersion }));
  client.send(JSON.stringify(approvalSnapshot()));
  client.on("message", (raw) => {
    try { handleClient(client, JSON.parse(String(raw))); }
    catch (error) { client.send(JSON.stringify({ type: "rpc/error", error: String(error) })); }
  });
  client.on("close", () => clients.delete(client));
});
terminalWss.on("connection", (client, req) => {
  let terminal: ReturnType<typeof createTerminalSession> | null = null;
  try {
    const url = new URL(req.url || "/terminal", "http://localhost");
    const cwd = resolveTerminalCwd(url.searchParams.get("cwd"), browseRoots, defaultCwd);
    terminal = createTerminalSession({
      cwd,
      cols: 100,
      rows: 24,
      onData: data => { if (client.readyState === WebSocket.OPEN) client.send(data); },
      onExit: event => {
        if (client.readyState === WebSocket.OPEN) {
          client.send(`\r\n[Process exited ${event.exitCode}]\r\n`);
          client.close(1000, "Terminal exited");
        }
      },
    });
    terminalSessions.set(client, terminal);
  } catch (error) {
    console.error("[codex-webui] terminal failed", error);
    client.close(1011, "Terminal unavailable");
    return;
  }
  client.on("message", (raw, isBinary) => {
    if (!terminal || raw.byteLength > 1_000_000) return;
    if (isBinary) {
      terminal.write(Buffer.from(raw as Buffer).toString("utf8"));
      return;
    }
    try {
      const resize = normalizeTerminalResize(JSON.parse(String(raw)));
      if (resize) terminal.resize(resize.cols, resize.rows);
    } catch { /* Terminal input is sent as binary; ignore malformed control frames. */ }
  });
  client.on("close", () => {
    terminalSessions.delete(client);
    terminal?.kill();
    terminal = null;
  });
  client.on("error", () => client.close());
});

const frontendBuild = await Bun.build({
  entrypoints: [resolve(publicDir, "app.js")],
  outdir: publicDir,
  naming: "app.bundle.js",
  target: "browser",
  minify: false,
});
if (!frontendBuild.success) throw new Error(`Frontend build failed: ${frontendBuild.logs.join("\n")}`);

const workspaceEditorAssets = await buildWorkspaceEditor(appRoot);

await previewService?.listen();

startCodex();
server.listen(port, host, () => {
  console.log(`Codex WebUI listening on http://${host}:${port}`);
  if (passwordSetupRequired()) console.warn(`[codex-webui] LAN password setup is required; the first LAN visitor will create it in ${managedPasswordPath}`);
  if (!localhostOnly) {
    const addresses = Object.values(networkInterfaces()).flat().filter((entry): entry is NonNullable<typeof entry> => !!entry && entry.family === "IPv4" && !entry.internal);
    for (const entry of addresses) console.log(`LAN: http://${entry.address}:${port} (authentication required)`);
  }
});

function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  executor.stop();
  previewService?.close();
  connected = false;
  if (restartTimer) clearTimeout(restartTimer);
  restartTimer = null;
  clearInterval(sseKeepalive);
  for (const item of pending.values()) item.reject(new Error("Codex WebUI is shutting down"));
  pending.clear();
  for (const client of clients) client.terminate();
  clients.clear();
  for (const client of sseClients) client.end();
  sseClients.clear();
  wss.close();
  for (const [client, terminal] of terminalSessions) { terminal.kill(); client.terminate(); }
  terminalSessions.clear();
  terminalWss.close();
  terminateCodex();
  server.close(() => { httpClosed = true; maybeFinishShutdown(); });
  server.closeAllConnections?.();
  const forceExit = setTimeout(() => {
    terminateCodex("SIGKILL");
    process.exit(0);
  }, 5000);
  forceExit.unref();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
