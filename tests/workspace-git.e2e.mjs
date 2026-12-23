import assert from 'node:assert/strict';
import {mkdtemp, mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {launchOptions, root} from './browser-runtime.mjs';

const fixture = await mkdtemp(join(tmpdir(), 'lezi-git-test-'));
const project = join(fixture, 'project');
const profile = join(fixture, 'profile');
const remote = join(fixture, 'remote.git');
const peer = join(fixture, 'peer');
const selected = 'track me.txt';
const other = 'остальное.txt';
let browser, server;

function git(cwd, ...args) {
  const result = Bun.spawnSync(['git', ...args], {cwd});
  assert.equal(result.exitCode, 0, result.stderr.toString());
  return result.stdout.toString().trimEnd();
}

async function unusedPort() {
  const probe = createServer();
  await new Promise((resolve, reject) => probe.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise((resolve, reject) => probe.close(error => error ? reject(error) : resolve()));
  return port;
}

try {
  await mkdir(project);
  await mkdir(profile);
  git(project, 'init', '-b', 'main');
  git(project, 'config', 'user.name', 'Lezi test');
  git(project, 'config', 'user.email', 'test@example.invalid');
  await writeFile(join(project, selected), 'initial\n');
  git(project, 'add', '--', selected);
  git(project, 'commit', '-m', 'Initial commit');
  git(fixture, 'init', '--bare', '-b', 'main', remote);
  git(project, 'remote', 'add', 'origin', remote);
  git(project, 'push', '-u', 'origin', 'main');
  await writeFile(join(project, selected), 'selected edit\n');
  await writeFile(join(project, other), 'keep untracked\n');

  const port = await unusedPort();
  const base = 'http://127.0.0.1:' + port;
  server = Bun.spawn(['bun', 'run', 'server.ts'], {
    cwd: root,
    env: {...process.env, HOST: '127.0.0.1', PORT: String(port), CODEX_HOME: profile,
      CODEX_WEBUI_CWD: project, CODEX_WEBUI_REVIEW_ROOT: fixture},
    stdout: 'ignore', stderr: 'ignore',
  });
  const deadline = Date.now() + 15_000;
  while (!await fetch(base + '/api/health').then(res => res.ok, () => false)) {
    if (Date.now() >= deadline) throw new Error('Lezi did not start');
    await Bun.sleep(50);
  }

  const endpoint = cwd => base + '/api/workspace/git?' + new URLSearchParams({cwd});
  const readStatus = async cwd => (await (await fetch(endpoint(cwd))).json()).repository;
  const readDiff = async (path, diff, cwd = project) => {
    const response = await fetch(endpoint(cwd) + '&' + new URLSearchParams({path, diff}));
    assert.equal(response.status, 200);
    return (await response.json()).diff;
  };
  const change = async payload => fetch(endpoint(project), {
    method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(payload),
  });
  assert.equal(await readStatus(profile), null);
  const old = await readStatus(project);
  assert.equal((await change({action: 'push', revision: old.revision})).status, 400);
  git(project, 'add', '--', selected);
  assert.equal((await change({action: 'stage', path: other, revision: old.revision})).status, 409);
  git(project, 'restore', '--staged', '--', selected);

  const unborn = join(fixture, 'unborn');
  await mkdir(unborn);
  git(unborn, 'init', '-b', 'main');
  await writeFile(join(unborn, 'first.txt'), 'first commit\n');
  git(unborn, 'add', '--', 'first.txt');
  assert.match((await readDiff('first.txt', 'index', unborn)).patch, /\+first commit/);

  await rm(join(project, selected));
  assert.match((await readDiff(selected, 'worktree')).patch, /deleted file mode[\s\S]*-initial/);
  git(project, 'add', '--', selected);
  assert.match((await readDiff(selected, 'index')).patch, /deleted file mode[\s\S]*-initial/);
  git(project, 'restore', '--staged', '--', selected);
  await writeFile(join(project, selected), 'selected edit\n');
  assert.match((await readDiff(other, 'worktree')).patch, /new file mode[\s\S]*\+keep untracked/);

  const binaryPath = join(project, 'binary.bin');
  await writeFile(binaryPath, Buffer.from([0, 1, 2]));
  const binary = await readDiff('binary.bin', 'worktree');
  assert.equal(binary.binary, true);
  await writeFile(binaryPath, Buffer.from([0, 1, 3]));
  assert.notEqual((await readDiff('binary.bin', 'worktree')).token, binary.token);
  await rm(binaryPath);

  const largePath = join(project, 'large.txt');
  const prefix = 'long content\n'.repeat(30_000);
  await writeFile(largePath, prefix + 'previous tail\n');
  const large = await readDiff('large.txt', 'worktree');
  assert.equal(large.truncated, true);
  await writeFile(largePath, prefix + 'current tail\n');
  const larger = await readDiff('large.txt', 'worktree');
  assert.notEqual(larger.token, large.token);
  await rm(largePath);

  browser = await chromium.launch(launchOptions());
  const page = await browser.newPage({viewport: {width: 1440, height: 900}});
  await page.addInitScript(() => localStorage.setItem('codex-webui-locale', 'en'));
  await page.goto(base);
  await page.waitForFunction(() => window.__codexWebuiDebug?.state.workspaceContext?.cwd);
  await page.locator('#toggleSidePanel').click();
  await page.locator('[data-side-panel-action="git"]').click();
  const working = page.locator('#gitWorking');
  const staged = page.locator('#gitStaged');

  const openFile = list => list.getByRole('button', {name: selected, exact: true}).click();
  const patch = page.locator('#gitDiffPatch');
  const diffSource = page.locator('#gitDiffSource');
  const diffAction = page.locator('#gitDiffAction');
  const commit = page.locator('#gitCommit');
  await openFile(working);
  await patch.getByText('+selected edit', {exact: true}).waitFor();
  assert.equal(await diffSource.textContent(), 'Index → working tree');

  const beforeEdit = await readStatus(project);
  await writeFile(join(project, selected), 'newer edit\n');
  assert.equal((await readStatus(project)).revision, beforeEdit.revision);
  await diffAction.click();
  await page.locator('#gitDiffStatus').getByText(/Git diff changed/).waitFor();
  await patch.getByText('+newer edit', {exact: true}).waitFor();
  assert.equal(git(project, 'diff', '--cached', '--name-only'), '');
  await diffAction.click();
  await staged.getByText(selected, {exact: true}).waitFor();

  await writeFile(join(project, selected), 'separate worktree edit\n');
  await page.locator('#gitRefresh').click();
  await openFile(staged);
  await patch.getByText('+newer edit', {exact: true}).waitFor();
  assert.equal(await diffSource.textContent(), 'HEAD → index');
  await openFile(working);
  await patch.getByText('+separate worktree edit', {exact: true}).waitFor();
  await patch.getByText('-newer edit', {exact: true}).waitFor();
  assert.equal(await diffSource.textContent(), 'Index → working tree');
  await openFile(staged);
  await patch.getByText('+newer edit', {exact: true}).waitFor();
  await diffAction.click();
  await staged.waitFor({state: 'hidden'});
  await working.getByRole('button', {name: 'Stage file · ' + selected, exact: true}).click();
  await openFile(staged);
  await patch.getByText('+separate worktree edit', {exact: true}).waitFor();

  const initialHead = git(project, 'rev-parse', 'HEAD');
  await writeFile(join(project, selected), 'updated index\n');
  git(project, 'add', '--', selected);
  await page.locator('#gitCommitMessage').fill('Commit selected file');
  await commit.click();
  await page.locator('#gitDiffStatus').getByText(/Git state changed/).waitFor();
  await patch.getByText('+updated index', {exact: true}).waitFor();
  assert.equal(git(project, 'rev-parse', 'HEAD'), initialHead);
  assert.equal(await page.locator('#gitCommitMessage').inputValue(), 'Commit selected file');
  await commit.click();
  await staged.waitFor({state: 'hidden'});
  assert.equal(git(project, 'log', '-1', '--format=%s'), 'Commit selected file');
  assert.equal(git(project, 'show', 'HEAD:' + selected), 'updated index');
  assert.equal(git(project, 'diff-tree', '--no-commit-id', '--name-only', 'HEAD', '-r'), selected);
  assert.equal(await readFile(join(project, other), 'utf8'), 'keep untracked\n');
  await working.getByText(other, {exact: true}).waitFor();

  page.once('dialog', dialog => dialog.accept('feature/test'));
  await page.locator('#gitCreate').click();
  await page.waitForFunction(() => document.querySelector('#gitBranch').value === 'feature/test');
  await page.locator('#gitBranch').selectOption('main');
  await page.locator('#gitSwitch').click();
  await page.waitForFunction(() => document.querySelector('#gitBranch').value === 'main' &&
    document.querySelector('#gitSwitch').disabled && !document.querySelector('#gitCreate').disabled);
  assert.equal(git(project, 'branch', '--show-current'), 'main');
  await page.locator('#gitBranch').selectOption('feature/test');
  await page.locator('#gitSwitch').click();
  await page.waitForFunction(() => document.querySelector('#gitBranch').value === 'feature/test' &&
    document.querySelector('#gitSwitch').disabled && !document.querySelector('#gitCreate').disabled);

  page.once('dialog', dialog => dialog.dismiss());
  await page.locator('#gitPush').click();
  assert.equal(git(remote, 'for-each-ref', '--format=%(refname)', 'refs/heads/feature/test'), '');
  page.once('dialog', dialog => {
    assert.match(dialog.message(), /origin\/feature\/test/);
    return dialog.accept();
  });
  await page.locator('#gitPush').click();
  await page.locator('#gitUpstream').getByText(/origin\/feature\/test/).waitFor();
  assert.equal(git(remote, 'rev-parse', 'refs/heads/feature/test'), git(project, 'rev-parse', 'HEAD'));

  git(fixture, 'clone', '--branch', 'feature/test', remote, peer);
  git(peer, 'config', 'user.name', 'Peer test');
  git(peer, 'config', 'user.email', 'peer@example.invalid');
  await writeFile(join(peer, selected), 'remote update\n');
  git(peer, 'commit', '-am', 'Peer commit');
  git(peer, 'push', 'origin', 'feature/test');

  page.once('dialog', dialog => dialog.accept());
  await page.locator('#gitPull').click();
  await page.locator('#gitStatus').getByText(/Pull complete|Pull выполнен/).waitFor();
  assert.equal(await readFile(join(project, selected), 'utf8'), 'remote update\n');
  assert.equal(await readFile(join(project, other), 'utf8'), 'keep untracked\n');

  await writeFile(join(peer, selected), 'remote diverged\n');
  git(peer, 'commit', '-am', 'Diverged on peer');
  git(peer, 'push', 'origin', 'feature/test');
  await writeFile(join(project, selected), 'local diverged\n');
  git(project, 'commit', '-am', 'Diverged locally');
  const localHead = git(project, 'rev-parse', 'HEAD');
  await page.locator('#gitRefresh').click();
  page.once('dialog', dialog => dialog.accept());
  await page.locator('#gitPull').click();
  await page.locator('#gitStatus').getByText(/branches have diverged|Ветки разошлись/).waitFor();
  assert.equal(git(project, 'rev-parse', 'HEAD'), localHead);
  assert.equal(await readFile(join(project, selected), 'utf8'), 'local diverged\n');

  console.log('Git panel: index and working-tree patches, stale review protection, staging, commit, branches, push and pull passed');
} finally {
  await browser?.close();
  if (server) { server.kill(); await server.exited; }
  await rm(fixture, {recursive: true, force: true});
}
