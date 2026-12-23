export function createGitPanel(panel, {activeRoot, t, onChange}) {
  const find = id => panel.querySelector('#' + id);
  const controls = find('gitControls');
  const status = find('gitStatus');
  const branch = find('gitBranch');
  const remote = find('gitRemote');
  const message = find('gitCommitMessage');
  const drafts = new Map();
  const busy = new Set();
  const diffPanel = find('gitDiff');
  const diffOutput = find('gitDiffPatch');
  let workspace, repository, version = 0, loading = false;
  let selection, diff, renderedDiff, diffError = '', reviewNotice = '', diffVersion = 0;

  function setStatus(text = '') {
    status.textContent = t(text);
    status.hidden = !text;
  }

  function options(select, values, selected) {
    select.replaceChildren(...values.map(([value, label]) => new Option(label, value, false, value === selected)));
  }

  function renderFiles(container, files, action, field) {
    container.replaceChildren(...files.map(file => {
      const row = document.createElement('li');
      const code = document.createElement('span');
      code.className = 'git-file-status';
      code.textContent = file.conflict ? '!' : file[field];
      const source = field === 'index' ? 'index' : 'worktree';
      const path = document.createElement('button');
      path.type = 'button';
      path.className = 'git-file-path';
      path.dataset.gitDiffSource = source;
      path.textContent = file.path;
      path.disabled = loading || busy.has(workspace);
      path.setAttribute('aria-controls', diffPanel.id);
      path.onclick = () => { void openDiff(file.path, source, {focus: true}); };
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'pill';
      button.textContent = action === 'stage' ? '+' : '−';
      button.setAttribute('aria-label', t(action === 'stage' ? 'Stage file' : 'Unstage file') + ' · ' + file.path);
      button.disabled = loading || busy.has(workspace);
      button.onclick = () => { void update({action, path: file.path}); };
      row.append(code, path, button);
      return row;
    }));
    container.parentElement.hidden = !files.length;
  }

  function renderDiff() {
    diffPanel.hidden = !selection;
    for (const button of panel.querySelectorAll('[data-git-diff-source]')) {
      button.setAttribute('aria-expanded', String(button.textContent === selection?.path &&
        button.dataset.gitDiffSource === selection?.source));
    }
    if (!selection) return;
    find('gitDiffPath').textContent = selection.path;
    find('gitDiffSource').textContent = t(selection.source === 'index' ? 'HEAD → index' : 'Index → working tree');
    const notice = diffError || (!diff ? 'Loading Git diff…' : diff.binary ? 'Binary file' :
      !diff.patch ? 'No textual changes' : '');
    const statusText = [reviewNotice, notice].filter(Boolean).map(text => t(text)).join(' ');
    find('gitDiffStatus').hidden = !statusText;
    find('gitDiffStatus').textContent = statusText;
    find('gitDiffTruncated').hidden = !diff?.truncated;
    diffOutput.hidden = !diff?.patch || diff.binary;
    if (!diffOutput.hidden && diff !== renderedDiff) {
      const lines = diff.patch.split(/(?<=\n)/);
      diffOutput.replaceChildren(...lines.map(line => {
        const node = document.createElement('span');
        node.textContent = line;
        if (line.startsWith('+') && !line.startsWith('+++ ')) node.className = 'git-diff-added';
        if (line.startsWith('-') && !line.startsWith('--- ')) node.className = 'git-diff-removed';
        if (line.startsWith('@@')) node.className = 'git-diff-hunk';
        return node;
      }));
      diffOutput.scrollTo(0, 0);
    } else if (diffOutput.hidden) {
      diffOutput.replaceChildren();
    }
    renderedDiff = diff;
    const action = find('gitDiffAction');
    action.textContent = t(selection.source === 'index' ? 'Unstage file' : 'Stage file');
    action.disabled = !diff || !repository || loading || busy.has(workspace);
  }

  function clearDiff() {
    ++diffVersion;
    selection = diff = undefined;
    diffError = reviewNotice = '';
    renderDiff();
    syncControls();
  }

  async function openDiff(path, source, {focus = false, notice = ''} = {}) {
    const root = workspace;
    if (!root || root !== activeRoot()) return;
    selection = {path, source};
    diff = undefined;
    diffError = '';
    reviewNotice = notice;
    const token = ++diffVersion;
    renderDiff();
    syncControls();
    if (focus) find('gitDiffClose').focus();
    try {
      const data = await request(root, null, {path, diff: source});
      if (token === diffVersion) diff = data.diff;
    } catch (error) {
      if (token === diffVersion) diffError = error.message;
    } finally {
      if (token === diffVersion) {
        renderDiff();
        syncControls();
      }
    }
  }

  function syncControls() {
    const locked = !repository || loading || busy.has(workspace);
    find('gitRefresh').disabled = !workspace || loading || busy.has(workspace);
    branch.disabled = locked;
    remote.disabled = locked;
    message.disabled = locked;
    find('gitSwitch').disabled = locked || !branch.value || branch.value === repository?.branch;
    find('gitCreate').disabled = locked;
    find('gitPull').disabled = locked || !repository?.upstream;
    find('gitPush').disabled = locked || !repository?.branch || !repository?.head ||
      !remote.value || (!repository?.upstream && !repository?.remotes.includes(remote.value));
    find('gitCommit').disabled = locked || (selection?.source === 'index' && !diff) ||
      !repository?.staged || !repository?.branch ||
      repository.conflicts || !message.value.trim();
  }

  function render() {
    controls.hidden = !repository;
    if (repository) {
      find('gitRepoPath').textContent = repository.root;
      const branches = repository.branches.map(name => [name, name]);
      if (!repository.branch) branches.unshift(['', t('Detached HEAD')]);
      else if (!repository.branches.includes(repository.branch)) branches.unshift([repository.branch, repository.branch]);
      options(branch, branches, repository.branch);
      const currentRemote = repository.upstream?.remote || remote.value || repository.remotes[0];
      options(remote, repository.remotes.map(name => [name, name]), currentRemote);
      const {upstream, ahead, behind} = repository;
      remote.hidden = !!upstream || !repository.remotes.length;
      find('gitUpstream').textContent = upstream ? upstream.remote + '/' + upstream.branch + ' · ↑' + ahead + ' ↓' + behind
        : t('No upstream branch');
      find('gitClean').hidden = !!repository.files.length;
      find('gitTruncated').hidden = !repository.truncated;
      find('gitStagedHeading').textContent = t('Staged changes') + ' (' + repository.staged + ')';
      renderFiles(find('gitStaged'), repository.files.filter(file => file.index !== '.' && !file.conflict), 'unstage', 'index');
      renderFiles(find('gitWorking'), repository.files.filter(file => file.worktree !== '.' || file.conflict), 'stage', 'worktree');
    }
    renderDiff();
    syncControls();
  }

  async function request(root, change, params = {}) {
    const response = await fetch('/api/workspace/git?' + new URLSearchParams({cwd: root, ...params}), change ? {
      method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(change),
    } : {cache: 'no-store'});
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || 'Git operation failed. Check the repository in the terminal.');
      error.status = response.status;
      throw error;
    }
    return data;
  }

  async function refresh(force = false) {
    if (panel.hidden || panel.closest('#sidePanel')?.hidden) return;
    const root = activeRoot();
    if (!force && workspace === root) return;
    if (workspace !== root) {
      workspace = root;
      repository = null;
      clearDiff();
      message.value = drafts.get(root) || '';
    }
    const token = ++version;
    loading = !!root;
    setStatus(root ? 'Loading Git status…' : 'Select a project first');
    render();
    if (!root) return;
    try {
      const {repository: result} = await request(root);
      if (token !== version) return;
      repository = result;
      setStatus(result ? '' : 'This project is not a Git repository');
    } catch (error) {
      if (token !== version) return;
      repository = null;
      setStatus(error.message);
    } finally {
      if (token === version) {
        loading = false;
        render();
        if (repository && selection) void openDiff(selection.path, selection.source);
      }
    }
  }

  async function update(change) {
    const root = workspace;
    if (!repository || loading || busy.has(root) || root !== activeRoot()) return;
    const reviewedSource = {stage: 'worktree', unstage: 'index', commit: 'index'}[change.action];
    const reviewing = selection && selection.source === reviewedSource &&
      (change.action === 'commit' || change.path === selection.path);
    if (reviewing && !diff) return;
    const review = reviewing ? {path: diff.path, source: diff.source, token: diff.token} : undefined;
    const token = ++version;
    const revision = review ? diff.revision : repository.revision;
    busy.add(root);
    setStatus('Running Git operation…');
    render();
    try {
      const {repository: result} = await request(root, {...change, revision, review});
      if (change.action === 'commit') drafts.delete(root);
      onChange(root);
      if (token !== version) return;
      repository = result;
      if (reviewing || change.action === 'switch' || change.action === 'pull') clearDiff();
      if (change.action === 'commit') message.value = '';
      setStatus({commit: 'Committed staged changes', pull: 'Pull complete', push: 'Push complete'}[change.action]);
    } catch (error) {
      if (token !== version) return;
      const latest = await request(root).catch(() => null);
      if (token === version) {
        repository = latest?.repository ?? null;
        setStatus(error.message);
        if (repository && selection) {
          void openDiff(selection.path, selection.source, {notice: error.status === 409 ? error.message : ''});
        }
      }
    } finally {
      busy.delete(root);
      if (token === version) render();
      else if (root === workspace) void refresh(true);
    }
  }

  find('gitDiffClose').onclick = () => {
    const opener = [...panel.querySelectorAll('[data-git-diff-source]')].find(button =>
      button.dataset.gitDiffSource === selection?.source && button.textContent === selection?.path);
    clearDiff();
    (opener ?? find('gitRefresh')).focus();
  };
  find('gitDiffAction').onclick = () => {
    if (diff) void update({action: diff.source === 'index' ? 'unstage' : 'stage', path: diff.path});
  };
  find('gitRefresh').onclick = () => { void refresh(true); };
  branch.onchange = remote.onchange = syncControls;
  message.oninput = () => { drafts.set(workspace, message.value); syncControls(); };
  find('gitCreate').onclick = () => {
    const name = window.prompt(t('New Git branch'));
    if (name) void update({action: 'create', name});
  };
  find('gitSwitch').onclick = () => { void update({action: 'switch', name: branch.value}); };
  find('gitCommit').onclick = () => { void update({action: 'commit', message: message.value}); };
  find('gitPull').onclick = () => {
    const upstream = repository?.upstream;
    if (upstream && window.confirm(t('Pull updates with fast-forward only?') + '\n' + upstream.remote + '/' + upstream.branch)) {
      void update({action: 'pull', confirmed: true});
    }
  };
  find('gitPush').onclick = () => {
    if (!repository) return;
    const target = repository.upstream || {remote: remote.value, branch: repository.branch};
    if (window.confirm(t('Push commits to this branch?') + '\n' + target.remote + '/' + target.branch)) {
      void update({action: 'push', confirmed: true, remote: target.remote});
    }
  };
  return {refresh};
}
