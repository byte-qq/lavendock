import assert from 'node:assert/strict';
import {mkdtemp, mkdir, readFile, rename, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join, delimiter} from 'node:path';
import {chromium} from 'playwright';
import {launchOptions, root} from './browser-runtime.mjs';

const fixture = await mkdtemp(join(tmpdir(), 'lezi-agents-'));
const profile = join(fixture, 'profile');
const project = join(fixture, 'project');
let server, browser;

try {
  await mkdir(profile);
  await mkdir(project);
  await writeFile(join(fixture, 'codex'), `#!/usr/bin/env bun
import {createInterface} from 'node:readline';
import {appendFileSync, readFileSync, existsSync, unlinkSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
const fixture = process.env.TEST_AGENT_FIXTURE;
const database = join(fixture, 'threads.json');
const threads = new Map(existsSync(database) ? JSON.parse(readFileSync(database, 'utf8')) : []);
const save = () => writeFileSync(database, JSON.stringify([...threads]));
const control = join(fixture, 'control.json');
writeFileSync(join(fixture, 'pid'), String(process.pid));
const waiting = new Map();
const send = message => console.log(JSON.stringify(message));
let next = [...threads.keys()].filter(id => /^thread-[0-9]+$/.test(id)).length;
setInterval(() => {
  if (!existsSync(control)) return;
  const command = JSON.parse(readFileSync(control, 'utf8'));
  unlinkSync(control);
  if (command.action === 'approval') {
    const thread = threads.get(command.threadId);
    const turn = thread.turns.at(-1);
    const item = {id: 'command-' + command.id, type: 'commandExecution', command: 'echo review this command'};
    turn.items.push({...item, status: 'inProgress'});
    send({method: 'item/started', params: {threadId: thread.id, turnId: turn.id, item}});
    waiting.set(command.id, thread.id);
    send({id: command.id, method: 'item/commandExecution/requestApproval', params: {
      threadId: thread.id, turnId: turn.id, itemId: item.id, command: item.command,
    }});
  } else if (command.action === 'disconnect') {
    const completed = threads.get(command.completed);
    completed.turns.at(-1).status = 'completed';
    completed.status = {type: 'idle'};
    const stale = threads.get(command.unknown);
    stale.status = {type: 'notLoaded'};
    stale.turns.unshift({id: 'unrelated-turn', status: 'completed', items: []});
    save();
    process.exit(0);
  }
}, 25);
for await (const line of createInterface({input: process.stdin})) {
  const message = JSON.parse(line);
  const {id, method, params} = message;
  if (id === undefined) continue;
  if (!method && waiting.has(id)) {
    appendFileSync(join(fixture, 'decisions.jsonl'), JSON.stringify(message) + '\\n');
    send({method: 'serverRequest/resolved', params: {requestId: id, threadId: waiting.get(id)}});
    waiting.delete(id);
    continue;
  }
  let result = {};
  if (method === 'initialize') result = {codexHome: process.env.CODEX_HOME};
  if (method === 'thread/list') result = {data: [...threads.values()]};
  if (method === 'model/list') result = {data: [
    {id: 'mock-model', model: 'mock-model', displayName: 'Mock model', isDefault: true,
      supportedReasoningEfforts: [{reasoningEffort: 'low'}], defaultReasoningEffort: 'low'},
    {id: 'review-model', model: 'review-model', displayName: 'Review model',
      supportedReasoningEfforts: [{reasoningEffort: 'high'}], defaultReasoningEffort: 'high'},
  ]};
  if (method === 'thread/start') {
    appendFileSync(process.env.TEST_AGENT_REQUESTS, JSON.stringify(params) + '\\n');
    const thread = {id: 'thread-' + ++next, cwd: params.cwd, turns: [], preview: '', status: {type: 'idle'}, modelProvider: 'test'};
    threads.set(thread.id, thread);
    save();
    result = {thread};
  }
  if (method === 'turn/start') {
    appendFileSync(join(fixture, 'turns.jsonl'), JSON.stringify(params) + '\\n');
    const thread = threads.get(params.threadId);
    const childId = thread.id + '-child';
    const turn = {id: thread.id + '-turn', status: 'inProgress', items: [{id: thread.id + '-spawn', type: 'collabAgentToolCall', tool: 'spawnAgent',
      receiverThreadIds: [childId], prompt: 'Review changes', agentsStates: {[childId]: {status: 'running'}}}]};
    thread.turns.push(turn);
    thread.status = {type: 'active', activeFlags: []};
    threads.set(childId, {id: childId, cwd: thread.cwd, status: {type: 'active', activeFlags: []},
      turns: [{id: childId + '-turn', status: 'inProgress', items: []}]});
    save();
    send({method: 'turn/started', params: {threadId: thread.id, turn}});
    result = {turn};
  }
  if (method === 'turn/interrupt') {
    const thread = threads.get(params.threadId);
    const turn = thread.turns.find(turn => turn.id === params.turnId);
    turn.status = 'interrupted';
    thread.status = {type: 'idle'};
    save();
    send({method: 'turn/completed', params: {threadId: thread.id, turn}});
  }
  if (method === 'thread/read' || method === 'thread/resume') result = {thread: threads.get(params.threadId)};
  if (method === 'thread/turns/list') result = {data: [...(threads.get(params.threadId)?.turns || [])].reverse()};
  send({id, result});
}
`, {mode: 0o700});

  const port = await new Promise((resolve, reject) => {
    const listener = createServer().once('error', reject).listen(0, '127.0.0.1', () => {
      const {port} = listener.address();
      listener.close(error => error ? reject(error) : resolve(port));
    });
  });
  const base = 'http://127.0.0.1:' + port;
  server = Bun.spawn(['bun', 'run', 'server.ts'], {
    cwd: root,
    env: {...process.env, HOST: '127.0.0.1', PORT: String(port), PATH: fixture + delimiter + process.env.PATH,
      CODEX_HOME: profile, CODEX_WEBUI_CWD: project, CODEX_WEBUI_REVIEW_ROOT: fixture,
      TEST_AGENT_FIXTURE: fixture, TEST_AGENT_REQUESTS: join(fixture, 'requests.jsonl')},
    stdout: 'ignore', stderr: 'inherit',
  });
  const deadline = Date.now() + 15000;
  while (!await fetch(base + '/api/health').then(async response => (await response.json()).codex, () => false)) {
    if (Date.now() >= deadline) throw new Error('Lezi did not start');
    await Bun.sleep(75);
  }

  browser = await chromium.launch(launchOptions());
  const page = await browser.newPage({viewport: {width: 1280, height: 900}});
  await page.addInitScript(() => {
    if (window === window.top) {
      localStorage.setItem('codex-webui-locale', 'en');
      localStorage.setItem('codex-webui-permission-full-access', 'true');
    }
  });
  page.on('pageerror', error => console.error(error.message));
  await page.goto(base);
  await page.locator('#openAgentPanel').click();
  await page.locator('#agentProfileName').fill('Review');
  await page.locator('#agentInstructions').fill('Review the code.');
  await page.locator('#agentProfileModel').selectOption({label: 'Review model'});
  await page.locator('#saveAgentProfile').click();
  await page.locator('#agentMessage').filter({hasText: 'Agent profile saved'}).waitFor();
  await page.locator('#agentTaskProfile option').filter({hasText: 'Review'}).waitFor({state: 'attached'});
  assert.equal(await page.locator('#agentTaskEffort').inputValue(), 'low');
  await page.locator('#agentTaskProfile').selectOption({label: 'Review'});
  assert.equal(await page.locator('#agentTaskEffort').inputValue(), '');
  await page.locator('#agentTaskEffort').selectOption('high');

  async function start(label) {
    await page.locator('#agentPrompt').fill(label);
    await page.locator('#startAgentTask').click();
    const row = page.locator('.agent-task').filter({hasText: label});
    await row.locator('.agent-task-status').filter({hasText: /^Running$/}).waitFor();
    return row;
  }

  const first = await start('First isolated task');
  await page.locator('#agentTaskPermissions').selectOption('full-access');
  page.once('dialog', dialog => dialog.accept());
  const second = await start('Second isolated task');
  const requests = (await readFile(join(fixture, 'requests.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.equal(requests.length, 2);
  assert.ok(requests.every(params => params.model === 'review-model' && params.developerInstructions === 'Review the code.'));
  assert.deepEqual(requests.map(params => params.sandbox), ['workspace-write', 'danger-full-access']);
  const turns = (await readFile(join(fixture, 'turns.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(turns.map(params => params.effort), ['high', 'high']);
  assert.deepEqual(turns.map(params => params.sandboxPolicy.type), ['workspaceWrite', 'dangerFullAccess']);
  assert.equal(await page.evaluate(() => window.__codexWebuiDebug.state.permissionMode), 'default');
  const agentDialog = page.locator('#agentDialog');
  async function sendControl(data) {
    await writeFile(join(fixture, 'control.tmp'), JSON.stringify(data));
    await rename(join(fixture, 'control.tmp'), join(fixture, 'control.json'));
  }
  async function bridge(method, params, endpoint = 'rpc') {
    const response = await fetch(base + '/api/' + endpoint, {method: 'POST',
      headers: {'content-type': 'application/json'}, body: JSON.stringify({id: 1, method, params, ...params})});
    return response.json();
  }
  await second.getByRole('button', {name: 'Open chat'}).click();
  await agentDialog.waitFor({state: 'hidden'});
  await page.waitForFunction(() => window.__codexWebuiDebug.state.active?.id === 'thread-2');

  await sendControl({action: 'approval', threadId: 'thread-1-child', id: 700});
  await page.locator('#openAgentPanel').click();
  await first.getByRole('button', {name: 'Waiting for approval'}).waitFor();
  assert.equal(await second.locator('.agent-task-status').textContent(), 'Running');
  assert.equal(await page.locator('.approval-card').count(), 0);

  await page.reload();
  await page.locator('#openAgentPanel').click();
  await first.getByRole('button', {name: 'Waiting for approval'}).click();
  await agentDialog.waitFor({state: 'hidden'});
  const approval = page.locator('.approval-card').filter({hasText: 'echo review this command'});
  await approval.waitFor();
  await page.waitForFunction(() => document.activeElement?.classList.contains('approval-primary'));
  assert.equal(await page.evaluate(() => window.__codexWebuiDebug.state.active?.id), 'thread-1-child');
  const stale = await bridge(null, {requestId: 700, result: {decision: 'accept'}, approvalToken: 'stale'}, 'codex/respond');
  assert.equal(stale.type, 'rpc/error');
  await approval.getByRole('button', {name: 'Deny'}).click();
  await approval.waitFor({state: 'detached'});
  await page.locator('#openAgentPanel').click();
  await first.locator('.agent-task-status').filter({hasText: /^Running$/}).waitFor();
  const decisionDeadline = Date.now() + 3000;
  let decisions = '';
  while (!decisions && Date.now() < decisionDeadline) {
    decisions = await readFile(join(fixture, 'decisions.jsonl'), 'utf8').catch(() => '');
    if (!decisions) await Bun.sleep(25);
  }
  assert.deepEqual(decisions.trim().split('\n').map(line => JSON.parse(line)), [{id: 700, result: {decision: 'decline'}}]);

  await first.getByRole('button', {name: 'Delegation history'}).click();
  await first.getByText('Review changes').click();
  await sendControl({action: 'approval', threadId: 'thread-1', id: 701});
  await first.getByRole('button', {name: 'Waiting for approval'}).waitFor();
  const fallback = await browser.newPage();
  await fallback.addInitScript(() => {
    if (window === window.top) localStorage.setItem('codex-webui-locale', 'en');
  });
  await fallback.routeWebSocket('**/ws', socket => socket.close({code: 1011}));
  await fallback.goto(base);
  await fallback.waitForFunction(() => window.__codexWebuiDebug?.state.connected &&
    window.__codexWebuiDebug.state.transport === 'sse');
  await fallback.locator('#openAgentPanel').click();
  await fallback.locator('.agent-task').filter({hasText: 'First isolated task'})
    .getByRole('button', {name: 'Waiting for approval'}).click();
  await fallback.locator('.approval-card').getByRole('button', {name: 'Deny'}).click();
  await fallback.locator('.approval-card').waitFor({state: 'detached'});
  await first.locator('.agent-task-status').filter({hasText: /^Running$/}).waitFor();
  await fallback.close();

  await sendControl({action: 'approval', threadId: 'thread-1', id: 702});
  await first.getByRole('button', {name: 'Waiting for approval'}).waitFor();
  await first.getByRole('button', {name: 'Stop task'}).click();
  await first.locator('.agent-task-status').filter({hasText: /^Interrupted$/}).waitFor();
  assert.equal(await second.locator('.agent-task-status').textContent(), 'Running');

  await page.locator('#editAgentInstructions').click();
  await page.locator('#agentFileText').fill('# Project instructions');
  await page.locator('#saveAgentFile').click();
  await page.locator('#agentMessage').filter({hasText: 'File saved'}).waitFor();
  assert.equal(await readFile(join(project, 'AGENTS.md'), 'utf8'), '# Project instructions');

  await page.locator('#editAgentConfig').click();
  await page.locator('#agentFileName').filter({hasText: 'config.toml'}).waitFor();
  await page.locator('#agentFileText').fill('model = [');
  await page.locator('#saveAgentFile').click();
  await page.locator('#agentMessage').filter({hasText: 'Invalid TOML configuration'}).waitFor();
  await page.locator('#agentFileText').fill('model = "mock-model"');
  await page.locator('#saveAgentFile').click();
  await page.locator('#agentMessage').filter({hasText: 'File saved'}).waitFor();
  await writeFile(join(profile, 'config.toml'), 'model = "elsewhere"');
  await page.locator('#agentFileText').fill('model = "mine"');
  await page.locator('#saveAgentFile').click();
  await page.locator('#agentMessage').filter({hasText: 'File changed elsewhere.'}).waitFor();
  assert.equal(await readFile(join(profile, 'config.toml'), 'utf8'), 'model = "elsewhere"');
  assert.equal(await page.locator('#agentFileText').inputValue(), 'model = "mine"');

  await page.reload();
  await page.locator('#openAgentPanel').click();
  await page.locator('#agentProfileChoice option').filter({hasText: 'Review'}).waitFor({state: 'attached'});
  await page.locator('.agent-task').filter({hasText: 'Second isolated task'}).getByText('Running').waitFor();
  const complete = await start('Task finished during reconnect');
  const unknown = await start('Task without a confirmed outcome');
  const oldPid = await readFile(join(fixture, 'pid'), 'utf8');
  await sendControl({action: 'disconnect', completed: 'thread-3', unknown: 'thread-4'});
  const restartDeadline = Date.now() + 8000;
  while (await readFile(join(fixture, 'pid'), 'utf8') === oldPid && Date.now() < restartDeadline) await Bun.sleep(50);
  assert.notEqual(await readFile(join(fixture, 'pid'), 'utf8'), oldPid);
  await complete.locator('.agent-task-status').filter({hasText: /^Completed$/}).waitFor();
  await unknown.locator('.agent-task-status').filter({hasText: /^Unknown$/}).waitFor();
  assert.equal(await unknown.getByRole('button', {name: 'Stop task'}).count(), 0);
  assert.equal(await second.locator('.agent-task-status').textContent(), 'Running');
  assert.equal((await readFile(join(fixture, 'requests.jsonl'), 'utf8')).trim().split('\n').length, 4);
  await page.locator('#closeAgentPanel').click();
  await page.evaluate(() => window.__codexWebuiDebug.openSettings('schedule'));
  const schedule = page.locator('.schedule-form');
  await schedule.getByLabel('Task', {exact: true}).fill('Scheduled review');
  const scheduleEffort = schedule.getByLabel('Reasoning effort');
  const schedulePermissions = schedule.getByLabel('Permissions');
  assert.equal(await scheduleEffort.inputValue(), '');
  assert.equal(await schedulePermissions.inputValue(), 'read-only');
  await scheduleEffort.selectOption('low');
  await schedulePermissions.selectOption('workspace-write');
  await schedule.getByRole('button', {name: 'Schedule task'}).click();
  const scheduled = page.locator('.lx-row').filter({hasText: 'Scheduled review'});
  await scheduled.getByText('Workspace write', {exact: false}).waitFor();
  const saved = JSON.parse(await readFile(join(profile, 'lezi-schedules.json'), 'utf8'));
  assert.equal(saved[0].effort, 'low');
  assert.equal(saved[0].access, 'workspace-write');
  await page.setViewportSize({width: 390, height: 844});
  assert.equal(await scheduleEffort.isVisible(), true);
  assert.equal(await schedulePermissions.isVisible(), true);
  assert.equal(await schedule.evaluate(form => form.scrollWidth <= form.clientWidth + 1), true);
  await page.evaluate(() => window.__codexWebuiDebug.closeSettings());
  await page.locator('#settingsDialog').waitFor({state: 'hidden'});
  const sidebarToggle = page.locator('#toggleSidebar');
  if (await sidebarToggle.isVisible() && await sidebarToggle.getAttribute('aria-expanded') === 'false') {
    await sidebarToggle.click();
  }
  await page.locator('#openAgentPanel').click();
  assert.equal(await page.locator('#agentTaskEffort').isVisible(), true);
  assert.equal(await page.locator('#agentTaskPermissions').isVisible(), true);
  const fits = await page.locator('#agentDialog').evaluate(dialog => {
    const bounds = dialog.getBoundingClientRect();
    return bounds.left >= 0 && bounds.right <= innerWidth && dialog.scrollWidth <= dialog.clientWidth + 1;
  });
  assert.equal(fits, true);
  console.log('Agent tasks and scheduling: effort, permissions, approvals, reconnect, profiles, and narrow layouts passed.');
} finally {
  await browser?.close();
  server?.kill();
  if (server) await server.exited;
  await rm(fixture, {recursive: true, force: true});
}
