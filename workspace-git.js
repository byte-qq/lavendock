import {execFile, spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {realpathSync} from 'node:fs';
import {lstat} from 'node:fs/promises';
import {dirname, isAbsolute, resolve} from 'node:path';
import {promisify} from 'node:util';
import {resolveBrowsePath} from './folder-service.js';
import {workspaceTrashName, workspaceUploadPrefix} from './public/workspace-entries.js';

const execute = promisify(execFile);
const running = new Set();

export class WorkspaceGitError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const gitOptions = ['--literal-pathspecs', '-c', 'core.fsmonitor=false'];
const diffLimit = 256 * 1024;
const staleReview = 'Git diff changed. Review the refreshed diff and try again.';

function gitEnvironment(write = false) {
  const env = {
    ...process.env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0',
    GIT_ALLOW_PROTOCOL: 'file:git:http:https:ssh',
    GIT_OPTIONAL_LOCKS: write ? '1' : '0',
  };
  // Commands always refer to the selected working tree and its normal index.
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete env[key];
  return env;
}

async function git(cwd, args, {network = false, write = false} = {}) {
  const result = await execute('git', [...gitOptions, ...args], {
    cwd, env: gitEnvironment(write), encoding: 'utf8', timeout: network ? 60_000 : 12_000, maxBuffer: 2 * 1024 * 1024,
  });
  return result.stdout;
}

async function repositoryRoot(input, allowedRoots) {
  if (typeof input !== 'string' || !isAbsolute(input)) throw new WorkspaceGitError(400, 'Select a project first');
  const cwd = realpathSync(resolveBrowsePath(input, allowedRoots));
  let root;
  try {
    root = (await git(cwd, ['rev-parse', '--show-toplevel'])).replace(/\r?\n$/, '');
  } catch (error) {
    if (error.stderr?.includes('not a git repository')) return null;
    throw error;
  }
  return realpathSync(resolveBrowsePath(root, allowedRoots));
}

function parseStatus(raw) {
  let branch = '', head = '', ahead = 0, behind = 0;
  const files = [];
  for (const record of raw.split('\0')) {
    if (record.startsWith('# branch.head ')) branch = record.slice(14);
    else if (record.startsWith('# branch.oid ')) head = record.slice(13);
    else if (record.startsWith('# branch.ab ')) {
      const match = /\+(\d+) -(\d+)/.exec(record);
      if (match) { ahead = Number(match[1]); behind = Number(match[2]); }
    } else if (record.startsWith('? ')) {
      const path = record.slice(2);
      if (!path.split('/').some(part => part === workspaceTrashName || part.startsWith(workspaceUploadPrefix))) {
        files.push({path, index: '.', worktree: '?'});
      }
    } else if (record.startsWith('1 ') || record.startsWith('u ')) {
      const fields = record[0] === 'u' ? 10 : 8;
      const end = [...record.matchAll(/ /g)][fields - 1]?.index;
      if (end != null) files.push({
        path: record.slice(end + 1), index: record[2], worktree: record[3], conflict: record[0] === 'u',
      });
    }
  }
  return {branch: branch === '(detached)' ? '' : branch, head: head === '(initial)' ? '' : head, ahead, behind, files};
}

async function snapshot(root) {
  const [status, refs, remoteOutput, remoteConfig] = await Promise.all([
    git(root, ['status', '--porcelain=v2', '--branch', '--no-renames', '--untracked-files=all', '-z']),
    git(root, ['for-each-ref', '--format=%(refname:lstrip=2)%09%(upstream:remotename)%09%(upstream:remoteref)', 'refs/heads/']),
    git(root, ['remote']),
    git(root, ['config', '--get-regexp', '^remote\\..*\\.(url|pushurl|fetch|push|mirror)$'])
      .catch(error => { if (error.code === 1) return ''; throw error; }),
  ]);
  const result = parseStatus(status);
  const local = refs.trimEnd().split('\n').filter(Boolean).map(line => line.split('\t'));
  const remotes = remoteOutput.trimEnd().split('\n').filter(Boolean);
  const [, remote, ref] = local.find(([name]) => name === result.branch) ?? [];
  const upstream = remotes.includes(remote) && ref?.startsWith('refs/heads/')
    ? {remote, branch: ref.slice(11)} : null;
  const revision = createHash('sha256').update(status).update('\0').update(refs).update('\0').update(remoteOutput).update('\0').update(remoteConfig).digest('hex');
  return {...result, root, revision, upstream, remotes, branches: local.map(([name]) => name)};
}

async function fileDiff(status, path, source) {
  const file = status.files.find(file => file.path === path);
  if (!file || (source === 'index' ? file.index === '.' || file.conflict :
      source !== 'worktree' || (file.worktree === '.' && !file.conflict))) {
    throw new WorkspaceGitError(404, 'This Git change is no longer available');
  }

  const untracked = source === 'worktree' && file.worktree === '?';
  if (untracked) {
    const absolute = resolve(status.root, path);
    const entry = await lstat(absolute).catch(() => null);
    if ((!entry?.isFile() && !entry?.isSymbolicLink()) ||
        realpathSync(dirname(absolute)) !== dirname(absolute)) {
      throw new WorkspaceGitError(404, 'This Git change is no longer available');
    }
  }

  const args = ['diff', '--patch', '--no-color', '--no-ext-diff', '--no-textconv', '--full-index',
    '--no-renames', '--ignore-submodules=none', '--submodule=short'];
  if (source === 'index') args.push('--cached', ...(status.head ? [status.head] : []));
  if (untracked) args.push('--no-index');
  args.push('--', ...(untracked ? ['/dev/null', './' + path] : [path]));

  const child = spawn('git', [...gitOptions, ...args], {
    cwd: status.root, env: gitEnvironment(), stdio: ['ignore', 'pipe', 'ignore'],
  });
  const hash = createHash('sha256').update(JSON.stringify([source, path]));
  const preview = Buffer.alloc(diffLimit);
  let length = 0, timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    child.kill('SIGKILL');
  }, 12_000);
  try {
    await new Promise((resolve, reject) => {
      child.stdout.on('data', chunk => {
        hash.update(chunk);
        if (length < diffLimit) chunk.copy(preview, length, 0, diffLimit - length);
        length += chunk.length;
      });
      child.once('error', reject);
      child.once('close', code => {
        if (timedOut) reject(new WorkspaceGitError(504, 'Git operation timed out'));
        else if (code === 0 || (code === 1 && untracked)) resolve();
        else reject(new WorkspaceGitError(400, 'Could not load Git diff'));
      });
    });
  } finally {
    clearTimeout(timeout);
  }

  const text = preview.subarray(0, length).toString('utf8');
  const lines = text.split('\n', 3001);
  const patch = lines.slice(0, 3000).join('\n');
  return {path, source, patch, token: hash.digest('hex'), revision: status.revision,
    binary: /^(?:Binary files .* differ|GIT binary patch)$/m.test(patch),
    truncated: length > diffLimit || lines.length > 3000};
}

export async function readWorkspaceGitDiff(input, allowedRoots, path, source) {
  try {
    const root = await repositoryRoot(input, allowedRoots);
    if (!root) throw new WorkspaceGitError(404, 'This project is not a Git repository');
    return await fileDiff(await snapshot(root), path, source);
  } catch (error) {
    throw failure('diff', error);
  }
}

function publicStatus(status) {
  if (!status) return null;
  const files = status.files.slice(0, 1000);
  return {...status, files, truncated: files.length < status.files.length,
    staged: status.files.filter(file => file.index !== '.' && !file.conflict).length,
    conflicts: status.files.some(file => file.conflict)};
}

function failure(action, error) {
  if (error instanceof WorkspaceGitError) return error;
  const diagnostic = error.stderr || '';
  if (error.killed) return new WorkspaceGitError(504, 'Git operation timed out');
  if (/not possible to fast-forward|non-fast-forward|fetch first/i.test(diagnostic)) {
    return new WorkspaceGitError(409, 'Git branches have diverged. Reconcile them before retrying.');
  }
  if (/would be overwritten|local changes|already checked out|already used by worktree/i.test(diagnostic)) {
    return new WorkspaceGitError(409, 'Git would overwrite local changes or the branch is in use');
  }
  if (/Author identity unknown|unable to auto-detect email address/.test(diagnostic)) {
    return new WorkspaceGitError(400, 'Configure Git user.name and user.email before committing');
  }
  if (/Authentication failed|could not read Username|Permission denied \(publickey\)/.test(diagnostic)) {
    return new WorkspaceGitError(400, 'Git authentication failed on the server');
  }
  if (action === 'commit') return new WorkspaceGitError(400, 'Git commit failed. Check identity, signing and hooks in the terminal.');
  return new WorkspaceGitError(400, 'Git operation failed. Check the repository in the terminal.');
}

export async function readWorkspaceGit(input, allowedRoots) {
  try {
    const root = await repositoryRoot(input, allowedRoots);
    return root ? publicStatus(await snapshot(root)) : null;
  } catch (error) {
    throw failure('status', error);
  }
}

export async function updateWorkspaceGit(input, allowedRoots, change) {
  const {action, revision, name, path, message, confirmed, review} = change ?? {};
  let root;
  try { root = await repositoryRoot(input, allowedRoots); }
  catch (error) { throw failure(action, error); }
  if (!root) throw new WorkspaceGitError(404, 'This project is not a Git repository');
  if (running.has(root)) throw new WorkspaceGitError(409, 'A Git operation is already running');
  running.add(root);
  try {
    const before = await snapshot(root);
    if (revision !== before.revision) throw new WorkspaceGitError(409, 'Git state changed. Review the refreshed state and try again.');
    const {branch, head, upstream, remotes, files} = before;
    let args;
    switch (action) {
      case 'stage':
      case 'unstage': {
        const file = files.find(file => file.path === path);
        if (!file || (action === 'stage' ? file.worktree === '.' : file.index === '.' || file.conflict)) {
          throw new WorkspaceGitError(400, 'Select an available Git change');
        }
        args = action === 'stage' ? ['add', '--', path] :
          head ? ['restore', '--staged', '--', path] : ['rm', '--cached', '-f', '--', path];
        break;
      }
      case 'switch':
        if (!before.branches.includes(name)) throw new WorkspaceGitError(400, 'Select a local branch');
        args = ['switch', '--no-guess', '--no-recurse-submodules', '--', name];
        break;
      case 'create': {
        if (typeof name !== 'string' || name.length > 255 || name.startsWith('-') || name.startsWith('@{')) {
          throw new WorkspaceGitError(400, 'Invalid Git branch name');
        }
        const checked = await git(root, ['check-ref-format', '--branch', name]).catch(() => '');
        if (!checked || checked.trimEnd() !== name) throw new WorkspaceGitError(400, 'Invalid Git branch name');
        args = ['switch', '--no-recurse-submodules', '-c', name];
        break;
      }
      case 'commit':
        if (!branch || !files.some(file => file.index !== '.' && !file.conflict) || files.some(file => file.conflict) ||
            typeof message !== 'string' || !message.trim() || message.length > 4000) {
          throw new WorkspaceGitError(400, 'A branch, staged changes and a commit message are required');
        }
        args = ['commit', '-m', message];
        break;
      case 'pull':
        if (confirmed !== true) throw new WorkspaceGitError(400, 'Confirm the Git transfer');
        if (!branch || !upstream) throw new WorkspaceGitError(400, 'Set an upstream branch first');
        args = ['pull', '--ff-only', '--no-rebase', '--no-autostash', '--no-recurse-submodules', '--no-tags',
          '--', upstream.remote, 'refs/heads/' + upstream.branch];
        break;
      case 'push': {
        if (confirmed !== true) throw new WorkspaceGitError(400, 'Confirm the Git transfer');
        const remote = upstream?.remote ?? change.remote;
        if (!branch || !head || !remotes.includes(remote) || remote.startsWith('-')) {
          throw new WorkspaceGitError(400, 'Select a Git remote and commit at least once');
        }
        const ref = 'refs/heads/' + (upstream?.branch ?? branch);
        const source = upstream ? head : 'refs/heads/' + branch;
        args = ['-c', 'remote.' + remote + '.mirror=false', 'push', '--no-follow-tags', '--recurse-submodules=no',
          ...(!upstream ? ['--set-upstream'] : []), '--', remote, source + ':' + ref];
        break;
      }
      default:
        throw new WorkspaceGitError(400, 'Unknown Git operation');
    }
    if (review != null) {
      const expectedSource = {stage: 'worktree', unstage: 'index', commit: 'index'}[action];
      if (!expectedSource || review.source !== expectedSource ||
          (action !== 'commit' && review.path !== path) || typeof review.token !== 'string') {
        throw new WorkspaceGitError(400, 'Select an available Git change');
      }
      const latest = await fileDiff(before, review.path, expectedSource);
      if (latest.token !== review.token || (await snapshot(root)).revision !== revision) {
        throw new WorkspaceGitError(409, staleReview);
      }
    }
    await git(root, args, {network: action === 'push' || action === 'pull', write: true});
    return publicStatus(await snapshot(root));
  } catch (error) {
    throw failure(action, error);
  } finally {
    running.delete(root);
  }
}
