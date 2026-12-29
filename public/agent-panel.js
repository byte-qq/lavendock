import {fillTaskEfforts} from './task-effort.js';

export function createAgentPanel({
  rpc, state, currentCwd, threadPolicy, turnPolicy, availablePermissions, currentPermission,
  currentEffort, openThread, openApproval, t,
}) {
  const $ = id => document.getElementById(id);
  const dialog = $('agentDialog');
  const profileChoice = $('agentTaskProfile');
  const effortChoice = $('agentTaskEffort');
  const permissionChoice = $('agentTaskPermissions');
  const profilesField = $('agentProfileChoice');
  const taskList = $('agentTasks');
  const fileForm = $('agentFileForm');
  let profiles = [];
  let tasks = [];
  let refreshRevision = 0;
  let timer;
  let loadedFile;
  let fileRevision = 0;

  const statusLabels = {
    starting: 'Starting', running: 'Running', completed: 'Completed', failed: 'Failed',
    interrupted: 'Interrupted', unknown: 'Unknown', errored: 'Failed',
    pendingInit: 'Starting', shutdown: 'Closed',
  };

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function button(label, handler) {
    const node = element('button', t(label));
    node.type = 'button';
    node.addEventListener('click', () => void run(node, handler));
    return node;
  }

  async function run(control, operation) {
    if (control.disabled) return;
    control.disabled = true;
    $('agentMessage').textContent = '';
    try { await operation(); }
    catch (error) { $('agentMessage').textContent = error?.message || t('Agent action failed'); }
    finally { control.disabled = false; }
  }

  function setOptions(select, options, initial) {
    const selected = select.value;
    const rows = options.map(([value, name]) => {
      const row = new Option(name, value);
      row.setAttribute('data-i18n-ignore', '');
      return row;
    });
    select.replaceChildren(new Option(t(initial), ''), ...rows);
    if (options.some(([value]) => value === selected)) select.value = selected;
  }

  function fillProfile() {
    const profile = profiles.find(row => row.id === profilesField.value);
    $('agentProfileName').value = profile?.name || '';
    $('agentInstructions').value = profile?.instructions || '';
    const options = state.models.map(model => [model.model, model.displayName || model.model]);
    if (profile?.model && !options.some(([value]) => value === profile.model)) {
      options.push([profile.model, profile.model]);
    }
    setOptions($('agentProfileModel'), options, 'Use current model');
    $('agentProfileModel').value = profile?.model || '';
  }

  function taskModel() {
    return profiles.find(row => row.id === profileChoice.value)?.model || state.selectedModel;
  }

  function fillEfforts(preferred) {
    fillTaskEfforts(effortChoice, state.models.find(model => model.model === taskModel()), preferred);
  }

  function fillPermissions() {
    permissionChoice.replaceChildren(...availablePermissions().map(permission => {
      const option = new Option(permission.label, permission.mode);
      if (permission.kind === 'profile') option.dataset.i18nIgnore = '';
      return option;
    }));
    permissionChoice.value = currentPermission().mode;
  }

  function treeNode(task, child, path) {
    const row = element('li');
    const details = element('details');
    const summary = element('summary', child.label || child.id);
    summary.setAttribute('data-i18n-ignore', '');
    const status = element('small', t(statusLabels[child.status] || 'Status unavailable'));
    details.append(summary, status, ' ', button('Open chat', () => openChat(child.id)));
    const children = element('ul', '', 'agent-tree');
    details.append(children);
    details.addEventListener('toggle', async () => {
      if (!details.open || children.childElementCount) return;
      children.append(element('li', t('Loading…')));
      try {
        const result = await rpc('host/agents', {action: 'history', id: task.id, path});
        children.replaceChildren(...result.children.filter(entry => !path.includes(entry.id))
          .map(entry => treeNode(task, entry, [...path, entry.id])));
      } catch {
        children.replaceChildren(element('li', t('History unavailable')));
        details.addEventListener('toggle', () => { if (!details.open) children.replaceChildren(); }, {once: true});
      }
    });
    row.append(details);
    return row;
  }

  async function openChat(id) {
    if (!canDiscardFile()) return;
    if (await openThread(id)) dialog.close();
  }

  async function showHistory(task, details) {
    const result = await rpc('host/agents', {action: 'history', id: task.id});
    const tree = element('ul', '', 'agent-tree');
    tree.append(...result.children.map(child => treeNode(task, child, [child.id])));
    details.replaceChildren(tree.childElementCount ? tree : element('p', t('No delegated tasks')));
    details.hidden = false;
  }

  function taskRow(task, existingDetails) {
    const row = element('li', '', 'agent-task');
    const heading = element('strong', task.prompt, 'agent-task-prompt');
    heading.setAttribute('data-i18n-ignore', '');
    const status = task.approval ? button('Waiting for approval', async () => {
      if (!canDiscardFile()) return;
      const card = await openApproval(task.approval);
      if (!card) return;
      dialog.close();
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (!card.isConnected) return;
        card.scrollIntoView({block: 'center'});
        card.querySelector('.approval-primary')?.focus({preventScroll: true});
      }));
    }) : element('span', t(statusLabels[task.status] || 'Status unavailable'));
    status.classList.add('agent-task-status');
    const date = new Date(task.createdAt).toLocaleString();
    const meta = element('small', [task.profile, task.model, date].filter(Boolean).join(' · '));
    const actions = element('div', '', 'agent-panel-actions');
    const details = existingDetails || element('div', '', 'agent-task-history');
    if (!existingDetails) details.hidden = true;
    row.append(heading, status, meta, actions, details);
    if (task.threadId) {
      actions.append(button('Open chat', () => openChat(task.threadId)),
        button('Delegation history', () => details.hidden ? showHistory(task, details) : (details.hidden = true)));
    }
    if (task.status === 'running' || task.stoppable) {
      actions.append(button('Stop task', async () => {
        await rpc('host/agents', {action: 'stop', id: task.id});
      }));
    }
    return row;
  }

  function renderTasks() {
    const next = new Map(tasks.map(task => [task.id, task]));
    for (const [id, row] of taskRows) {
      if (!next.has(id)) { row.element.remove(); taskRows.delete(id); }
    }
    let anchor = null;
    for (const task of [...tasks].reverse()) {
      const row = taskRows.get(task.id);
      if (row && row.task.status === task.status && row.task.threadId === task.threadId &&
          row.task.approval?.token === task.approval?.token && row.task.stoppable === task.stoppable) {
        anchor = row.element;
        continue;
      }
      const node = taskRow(task, row?.element.querySelector('.agent-task-history'));
      if (row) row.element.replaceWith(node);
      else taskList.insertBefore(node, anchor);
      taskRows.set(task.id, {task, element: node});
      anchor = node;
    }
    $('agentNoTasks').hidden = tasks.length > 0;
  }
  const taskRows = new Map();

  async function refresh() {
    const revision = ++refreshRevision;
    const result = await rpc('host/agents', {action: 'list'});
    if (revision !== refreshRevision || !dialog.open) return;
    profiles = result.profiles;
    tasks = result.tasks;
    const options = profiles.map(profile => [profile.id, profile.name]);
    setOptions(profileChoice, options, 'Use current settings');
    fillEfforts(effortChoice.value);
    setOptions(profilesField, options, 'New profile');
    renderTasks();
  }

  function changed() {
    if (!dialog.open) return;
    clearTimeout(timer);
    timer = setTimeout(() => refresh().catch(() => {
      if (dialog.open) $('agentMessage').textContent = t('Task list unavailable');
    }), 120);
  }

  function canDiscardFile() {
    return !loadedFile || loadedFile.text === $('agentFileText').value || confirm(t('Discard unsaved file changes?'));
  }

  async function loadFile(file) {
    if (!canDiscardFile()) return;
    const cwd = currentCwd();
    if (file === 'instructions' && !cwd) throw new Error(t('Choose a project first'));
    const revision = ++fileRevision;
    const content = await rpc('host/agents', {action: 'file', file, cwd});
    if (revision !== fileRevision || !dialog.open) return;
    loadedFile = {...content, file, cwd};
    $('agentFileName').textContent = file === 'config' ? 'config.toml' : 'AGENTS.md';
    $('agentFileText').value = content.text;
    fileForm.hidden = false;
    $('agentFileText').focus();
  }

  $('openAgentPanel').addEventListener('click', async event => {
    await run(event.currentTarget, async () => {
      $('agentProject').textContent = currentCwd() || t('Choose a project first');
      fillEfforts(taskModel() === state.selectedModel ? currentEffort() : '');
      fillPermissions();
      dialog.showModal();
      await refresh();
      fillProfile();
    });
  });
  $('closeAgentPanel').addEventListener('click', () => { if (canDiscardFile()) dialog.close(); });
  dialog.addEventListener('cancel', event => { if (!canDiscardFile()) event.preventDefault(); });
  dialog.addEventListener('close', () => {
    loadedFile = null;
    fileRevision++;
    fileForm.hidden = true;
    $('agentFileText').value = '';
    clearTimeout(timer);
  });

  profileChoice.addEventListener('change', () => fillEfforts(effortChoice.value));
  $('agentTaskForm').addEventListener('submit', event => {
    event.preventDefault();
    void run(event.submitter || $('startAgentTask'), async () => {
      const cwd = currentCwd();
      if (!cwd) throw new Error(t('Choose a project first'));
      const permission = availablePermissions().find(mode => mode.mode === permissionChoice.value);
      if (!permission) throw new Error(t('Selected permissions are unavailable'));
      if (permission.mode === 'full-access' && !confirm(t('Start this task with unrestricted access to files and the internet?'))) return;
      const input = $('agentPrompt');
      const prompt = input.value;
      const id = typeof crypto.randomUUID === 'function' ? crypto.randomUUID()
        : Array.from(crypto.getRandomValues(new Uint8Array(18)), byte => byte.toString(16).padStart(2, '0')).join('');
      await rpc('host/agents', {
        action: 'start', id, prompt, cwd, profileId: profileChoice.value,
        model: state.selectedModel || '', effort: effortChoice.value || undefined,
        threadPolicy: threadPolicy(permission), turnPolicy: turnPolicy(cwd, permission),
      });
      if (input.value === prompt) input.value = '';
      await refresh();
    });
  });

  profilesField.addEventListener('change', fillProfile);
  $('agentProfileForm').addEventListener('submit', event => {
    event.preventDefault();
    void run(event.submitter || $('saveAgentProfile'), async () => {
      const profile = await rpc('host/agents', {
        action: 'profile', id: profilesField.value, name: $('agentProfileName').value,
        model: $('agentProfileModel').value, instructions: $('agentInstructions').value,
      });
      await refresh();
      profilesField.value = profile.id;
      fillProfile();
      $('agentMessage').textContent = t('Agent profile saved');
    });
  });

  $('editAgentInstructions').onclick = event => void run(event.currentTarget, () => loadFile('instructions'));
  $('editAgentConfig').onclick = event => void run(event.currentTarget, () => loadFile('config'));
  $('cancelAgentFile').onclick = () => {
    if (!canDiscardFile()) return;
    loadedFile = null;
    fileRevision++;
    fileForm.hidden = true;
    $('agentFileText').value = '';
  };
  fileForm.addEventListener('submit', event => {
    event.preventDefault();
    void run(event.submitter || $('saveAgentFile'), async () => {
      if (!loadedFile) return;
      const file = loadedFile;
      const text = $('agentFileText').value;
      const result = await rpc('host/agents', {
        action: 'file', file: file.file, cwd: file.cwd, update: {revision: file.revision, text},
      });
      if (result.conflict) throw new Error(t('File changed elsewhere. Copy your edits before reloading.'));
      if (loadedFile === file) {
        loadedFile = {...file, ...result};
        if ($('agentFileText').value === text) $('agentFileText').value = result.text;
      }
      $('agentMessage').textContent = t('File saved');
    });
  });

  return {changed};
}
