import {randomUUID} from 'node:crypto';
import {readFileSync, renameSync, writeFileSync, unlinkSync} from 'node:fs';
import {join} from 'node:path';

const terminalStatuses = new Set(['completed', 'interrupted', 'failed']);
const taskIdPattern = /^[a-f0-9-]{36}$/i;

function field(value, maxLength, label, optional = false) {
  if (typeof value !== 'string' || value.length > maxLength || (!optional && !value.trim())) {
    throw new Error('Invalid ' + label);
  }
  return value.trim();
}

function childrenOf(turns) {
  const children = new Map();
  for (const turn of turns ?? []) {
    for (const item of turn.items ?? []) {
      if (item.type === 'collabAgentToolCall') {
        for (const id of item.receiverThreadIds ?? []) {
          children.set(id, {
            id,
            label: item.tool === 'spawnAgent' ? item.prompt : children.get(id)?.label,
            status: item.agentsStates?.[id]?.status || children.get(id)?.status || 'unknown',
          });
        }
      } else if (item.type === 'subAgentActivity' && item.agentThreadId) {
        const id = item.agentThreadId;
        children.set(id, {
          id, label: children.get(id)?.label || item.agentPath,
          status: item.kind === 'interrupted' ? 'interrupted' : children.get(id)?.status || 'unknown',
        });
      }
    }
  }
  return [...children.values()];
}

export function createAgentTasks({home, request, projectDirectory, editFile, changed, approvals}) {
  const path = join(home, 'lezi-agent-tasks.json');
  const starting = new Set();
  const running = new Set();
  const stopping = new Set();
  const delegatedBy = new Map();
  let connection = 0;

  function recordChildren(threadId, turns) {
    for (const {id} of childrenOf(turns)) {
      if (id !== threadId && !delegatedBy.has(id)) delegatedBy.set(id, threadId);
    }
  }

  function approvalFor(task, pending) {
    return pending.find(({params}) => {
      if (params.threadId === task.threadId) return !params.turnId || !task.turnId || params.turnId === task.turnId;
      const visited = new Set();
      let threadId = params.threadId;
      while (threadId && !visited.has(threadId)) {
        if (threadId === task.threadId) return true;
        visited.add(threadId);
        threadId = delegatedBy.get(threadId);
      }
      return false;
    });
  }

  function read() {
    try { return JSON.parse(readFileSync(path, 'utf8')); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return {profiles: [], tasks: []};
    }
  }

  function write(snapshot) {
    const temporary = path + '.' + randomUUID();
    try {
      writeFileSync(temporary, JSON.stringify(snapshot), {mode: 0o600, flag: 'wx', flush: true});
      renameSync(temporary, path);
    } finally {
      try { unlinkSync(temporary); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    changed();
  }

  function updateTask(id, patch) {
    const data = read();
    const task = data.tasks.find(row => row.id === id);
    Object.assign(task, patch);
    write(data);
    return task;
  }

  function onTurn(method, {threadId, turn}) {
    if (!turn?.id) return;
    recordChildren(threadId, [turn]);
    if (method === 'turn/completed') running.delete(turn.id);
    const task = read().tasks.find(row => row.threadId === threadId &&
      (row.turnId === turn.id || (!row.turnId && starting.has(row.id))));
    if (!task || terminalStatuses.has(task.status)) return;
    if (method === 'turn/started') {
      running.add(turn.id);
      updateTask(task.id, {turnId: turn.id, status: 'running'});
    } else {
      updateTask(task.id, {turnId: turn.id, status: terminalStatuses.has(turn.status) ? turn.status : 'unknown'});
    }
  }

  function list() {
    const data = read();
    const pending = approvals();
    return {...data, tasks: data.tasks.map(task => {
      if (terminalStatuses.has(task.status)) return task;
      const approval = task.threadId && approvalFor(task, pending);
      if (approval) return {...task, status: 'waitingApproval', stoppable: running.has(task.turnId),
        approval: {id: approval.id, token: approval.approvalToken, threadId: approval.params.threadId}};
      if (starting.has(task.id) || running.has(task.turnId)) return task;
      return {...task, status: 'unknown'};
    })};
  }

  function matchingTurn(task, thread) {
    const turns = thread.turns ?? [];
    if (task.turnId) return turns.find(turn => turn.id === task.turnId);
    // When the start reply was lost, verify the first turn belongs to this task.
    const first = turns[0];
    const input = first?.items?.find(item => item.type === 'userMessage')?.content;
    return Array.isArray(input) && input.filter(entry => entry.type === 'text').map(entry => entry.text).join('\n') === task.prompt
      ? first : undefined;
  }

  async function reconcile() {
    const generation = connection;
    const tasks = read().tasks.filter(task => task.threadId && !terminalStatuses.has(task.status) &&
      !starting.has(task.id) && !running.has(task.turnId));
    async function readTask(task) {
      try {
        const {thread} = await request('thread/read', {threadId: task.threadId, includeTurns: true});
        if (generation !== connection || thread?.id !== task.threadId) return;
        const current = read().tasks.find(row => row.id === task.id);
        if (!current || terminalStatuses.has(current.status) || starting.has(task.id) ||
            running.has(current.turnId) || current.turnId !== task.turnId) return;
        recordChildren(task.threadId, thread.turns);
        const turn = matchingTurn(current, thread);
        if (!turn) return;
        if (terminalStatuses.has(turn.status)) {
          updateTask(task.id, {turnId: turn.id, status: turn.status});
        } else if (turn.status === 'inProgress' && thread.status?.type === 'active' && thread.turns?.at(-1)?.id === turn.id) {
          running.add(turn.id);
          updateTask(task.id, {turnId: turn.id, status: 'running'});
        }
      } catch {
        // A missing history or a disconnected app-server leaves the status unknown.
      }
    }
    for (let index = 0; index < tasks.length && generation === connection; index += 4) {
      await Promise.all(tasks.slice(index, index + 4).map(readTask));
    }
  }

  function saveProfile(params) {
    const data = read();
    const previous = data.profiles.find(row => row.id === params.id);
    if (params.id && !previous) throw new Error('Agent profile is unavailable');
    const profile = {
      id: previous?.id || randomUUID(),
      name: field(params.name, 100, 'profile name'),
      model: field(params.model ?? '', 200, 'model', true),
      instructions: field(params.instructions ?? '', 16000, 'instructions', true),
    };
    data.profiles = [...data.profiles.filter(row => row !== previous), profile];
    write(data);
    return profile;
  }

  async function start(params) {
    if (!taskIdPattern.test(params.id || '')) throw new Error('Invalid task identifier');
    const data = read();
    const existing = data.tasks.find(row => row.id === params.id);
    if (existing) return existing;
    const profile = data.profiles.find(row => row.id === params.profileId);
    if (params.profileId && !profile) throw new Error('Agent profile is unavailable');
    const cwd = projectDirectory(params.cwd);
    const prompt = field(params.prompt, 32000, 'task');
    const model = profile?.model || field(params.model ?? '', 200, 'model', true);
    const effort = field(params.effort ?? '', 32, 'reasoning effort', true);
    const task = {id: params.id, prompt, cwd, model, profile: profile?.name || '', createdAt: Date.now(), status: 'starting'};
    data.tasks.unshift(task);
    write(data);
    starting.add(task.id);
    let threadId;
    try {
      const threadPolicy = params.threadPolicy ?? {};
      const {thread} = await request('thread/start', {
        permissions: threadPolicy.permissions,
        approvalPolicy: threadPolicy.approvalPolicy,
        approvalsReviewer: threadPolicy.approvalsReviewer,
        sandbox: threadPolicy.sandbox,
        cwd, model: model || undefined,
        developerInstructions: profile?.instructions || undefined,
      });
      threadId = thread.id;
      updateTask(task.id, {threadId});
      const turnPolicy = params.turnPolicy ?? {};
      const {turn} = await request('turn/start', {
        permissions: turnPolicy.permissions,
        approvalPolicy: turnPolicy.approvalPolicy,
        approvalsReviewer: turnPolicy.approvalsReviewer,
        sandboxPolicy: turnPolicy.sandboxPolicy,
        threadId, effort: effort || undefined, input: [{type: 'text', text: prompt, text_elements: []}],
      });
      const current = read().tasks.find(row => row.id === task.id);
      if (terminalStatuses.has(current.status)) return current;
      if (terminalStatuses.has(turn.status)) {
        running.delete(turn.id);
        return updateTask(task.id, {turnId: turn.id, status: turn.status});
      }
      running.add(turn.id);
      return updateTask(task.id, {turnId: turn.id, status: 'running'});
    } catch (error) {
      const current = read().tasks.find(row => row.id === task.id);
      if (!current.turnId) updateTask(task.id, {status: threadId ? 'unknown' : 'failed'});
      throw error;
    } finally {
      starting.delete(task.id);
    }
  }

  async function stop(task) {
    if (!running.has(task.turnId) || stopping.has(task.id)) return;
    stopping.add(task.id);
    try {
      await request('turn/interrupt', {threadId: task.threadId, turnId: task.turnId});
    } finally {
      stopping.delete(task.id);
    }
  }

  async function history(task, pathToAgent) {
    if (!task.threadId) throw new Error('Task chat is unavailable');
    if (!Array.isArray(pathToAgent) || pathToAgent.length > 12) throw new Error('Invalid delegation path');
    let threadId = task.threadId;
    for (const childId of [...pathToAgent, null]) {
      const {thread} = await request('thread/read', {threadId, includeTurns: true});
      const turns = thread.turns ?? [];
      recordChildren(threadId, turns);
      if (threadId === task.threadId) {
        const current = read().tasks.find(row => row.id === task.id);
        const turn = current && matchingTurn(current, thread);
        if (terminalStatuses.has(turn?.status) && !terminalStatuses.has(current.status) && !running.has(current.turnId)) {
          updateTask(task.id, {turnId: turn.id, status: turn.status});
        }
      }
      const children = childrenOf(turns).filter(child => child.id !== threadId);
      if (childId === null) return {threadId, children};
      if (!children.some(child => child.id === childId)) throw new Error('Agent is outside this task');
      threadId = childId;
    }
  }

  async function manage(params) {
    if (params.action === 'list') return list();
    if (params.action === 'profile') return saveProfile(params);
    if (params.action === 'file') return editFile(params);
    if (params.action === 'start') return start(params);
    const task = read().tasks.find(row => row.id === params.id);
    if (!task) throw new Error('Task is unavailable');
    if (params.action === 'stop') return stop(task);
    if (params.action === 'history') return history(task, params.path ?? []);
    throw new Error('Unknown agent task action');
  }

  return {manage, onTurn, reconcile,
    onItem: ({threadId, item}) => {
      if (item?.type === 'collabAgentToolCall' || item?.type === 'subAgentActivity') {
        const before = delegatedBy.size;
        recordChildren(threadId, [{items: [item]}]);
        if (delegatedBy.size !== before && approvals().length) changed();
      }
    },
    disconnected: () => {
      connection++;
      running.clear();
      delegatedBy.clear();
    },
  };
}
