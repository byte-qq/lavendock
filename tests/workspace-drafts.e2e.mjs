import assert from 'node:assert/strict';
import {mkdtemp, mkdir, readdir, readFile, rm, stat, symlink, writeFile} from 'node:fs/promises';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {launchOptions, root} from './browser-runtime.mjs';

async function enterText(locator, text) {
  await locator.evaluate((element, value) => {
    element.value = value;
    element.dispatchEvent(new Event('input', {bubbles: true}));
  }, text);
}

const fixture = await mkdtemp(join(tmpdir(), 'lezi-workspace-test-'));
const project = join(fixture, 'project');
const profile = join(fixture, 'profile');
await mkdir(project);
await mkdir(profile);
const file = join(project, 'example.js');
await writeFile(file, 'const original = true;\n');
const port = await new Promise((resolve, reject) => {
  const probe = createServer().once('error', reject);
  probe.listen(0, '127.0.0.1', () => {
    const {port} = probe.address();
    probe.close(error => error ? reject(error) : resolve(port));
  });
});
const base = 'http://127.0.0.1:' + port;
const server = Bun.spawn(['bun', 'run', 'server.ts'], {
  cwd: root,
  env: {
    ...process.env, HOST: '127.0.0.1', PORT: String(port), CODEX_HOME: profile,
    CODEX_WEBUI_CWD: project, CODEX_WEBUI_REVIEW_ROOT: project,
  },
  stdout: 'ignore',
  stderr: 'ignore',
});
let browser;
try {
  const deadline = Date.now() + 15_000;
  while (!await fetch(base + '/api/health').then(res => res.ok, () => false)) {
    if (Date.now() >= deadline) throw new Error('Lezi did not start');
    await Bun.sleep(50);
  }
  browser = await chromium.launch(launchOptions());
  const first = await browser.newPage({viewport: {width: 1440, height: 900}});
  const second = await browser.newPage({viewport: {width: 390, height: 844}, hasTouch: true, isMobile: true});
  const editorRequests = [];
  first.on('request', request => {
    if (new URL(request.url()).pathname.startsWith('/workspace-editor/')) editorRequests.push(request.url());
  });
  await Promise.all([first.goto(base), second.goto(base)]);
  for (const page of [first, second]) {
    await page.waitForFunction(() => window.__codexWebuiDebug?.state.workspaceContext?.cwd);
  }
  await enterText(first.locator('#prompt'), 'черновик с ПК');
  await second.bringToFront();
  await second.waitForFunction(() => document.querySelector('#prompt').value === 'черновик с ПК');
  await enterText(second.locator('#prompt'), 'правка с телефона');
  await first.bringToFront();
  await first.waitForFunction(() => document.querySelector('#prompt').value === 'правка с телефона');
  await first.reload();
  await first.waitForFunction(() => document.querySelector('#prompt').value === 'правка с телефона');

  await first.context().setOffline(true);
  await enterText(first.locator('#prompt'), 'офлайн на ПК');
  await enterText(second.locator('#prompt'), 'одновременно на телефоне');
  await second.waitForFunction(async () => {
    const res = await fetch('/api/drafts?threadId=new');
    return (await res.json()).text === 'одновременно на телефоне';
  });
  await first.context().setOffline(false);
  await second.bringToFront();
  await second.waitForFunction(() => {
    const {value} = document.querySelector('#prompt');
    return value.includes('офлайн на ПК') && value.includes('одновременно на телефоне');
  });

  assert.deepEqual(editorRequests, [], 'Monaco should load when a file opens');
  await first.locator('#toggleSidePanel').click();
  await first.locator('[data-side-panel-action="files"]').click();
  await first.locator('#filesTree').getByRole('button', {name: 'example.js'}).click();
  const editor = first.locator('#workspaceMonaco');
  const content = editor.locator('.view-lines');
  await editor.waitFor({state: 'visible'});
  assert.match(await content.innerText(), /original/);
  assert.notEqual(await editor.locator('.view-line span > span').first().getAttribute('class'), null);
  await content.click();
  await first.keyboard.press('Control+KeyA');
  await first.keyboard.insertText('saved from the panel\n');
  await first.locator('#workspaceFileCompare').click();
  await editor.locator('.line-delete').first().waitFor({state: 'visible'});
  await editor.locator('.line-insert').first().waitFor({state: 'visible'});
  assert.ok(editorRequests.some(url => url.endsWith('/editor.worker.js')), 'Diff should use the local worker');
  await first.locator('#workspaceFileCompare').click();
  await first.keyboard.press('Control+KeyS');
  await first.waitForFunction(() => document.querySelector('#workspaceFileSave').disabled &&
    !document.querySelector('#workspaceFileStatus').hidden);
  assert.equal(await readFile(file, 'utf8'), 'saved from the panel\n');

  await writeFile(file, 'updated by agent\n');
  await content.click();
  await first.keyboard.press('Control+KeyA');
  await first.keyboard.insertText('stale browser edit\n');
  const staleSave = first.waitForResponse(response => response.request().method() === 'PUT' &&
    response.url().includes('/api/workspace/file'));
  await first.locator('#workspaceFileSave').click();
  assert.equal((await staleSave).status(), 409);
  assert.equal(await readFile(file, 'utf8'), 'updated by agent\n');
  assert.match((await content.innerText()).replaceAll('\u00a0', ' '), /stale browser edit/);

  first.once('dialog', dialog => dialog.accept());
  await first.locator('#workspaceFileBack').click();
  await first.locator('#newTab').click();
  await first.evaluate(() => window.__codexWebuiDebug.notify('turn/diff/updated', {
    turnId: 'updated-file',
    diff: 'diff --git a/example.js b/example.js\n--- a/example.js\n+++ b/example.js\n' +
      '@@ -1 +1 @@\n-saved from the panel\n+updated by agent\n',
  }));
  await first.locator('[data-side-panel-action="review"]').click();
  await first.locator('#changeList .review-open-file').click();
  await editor.waitFor({state: 'visible'});
  assert.match((await content.innerText()).replaceAll('\u00a0', ' '), /updated by agent/);

  await second.locator('#toggleSidePanel').click();
  await second.locator('[data-side-panel-action="files"]').click();
  await second.locator('#filesTree').getByRole('button', {name: 'example.js'}).click();
  const mobileEditor = second.locator('#workspaceFileContent');
  await mobileEditor.waitFor({state: 'visible'});
  assert.equal(await mobileEditor.inputValue(), 'updated by agent\n');
  await mobileEditor.fill('saved from the phone\n');
  const mobileSave = second.waitForResponse(response => response.request().method() === 'PUT' &&
    response.url().includes('/api/workspace/file'));
  await second.locator('#workspaceFileSave').click();
  assert.equal((await mobileSave).status(), 200);
  assert.equal(await readFile(file, 'utf8'), 'saved from the phone\n');

  await first.bringToFront();
  await first.locator('#workspaceFileBack').click();
  const projectMenu = first.locator('#filesRootActions');
  await projectMenu.locator('summary').click();
  first.once('dialog', dialog => dialog.accept('assets'));
  await projectMenu.getByRole('button', {name: /New folder|Новая папка/}).click();
  const assets = first.locator('.workspace-tree-directory').filter({hasText: 'assets'});
  await assets.locator(':scope > summary').click();
  const assetsMenu = assets.locator('..').locator(':scope > .workspace-entry-menu');

  await assetsMenu.locator('summary').click();
  first.once('dialog', dialog => dialog.accept('empty.txt'));
  await assetsMenu.getByRole('button', {name: /New file|Новый файл/}).click();
  const emptyFile = assets.getByRole('button', {name: 'empty.txt', exact: true});
  await emptyFile.waitFor();
  assert.equal(await readFile(join(project, 'assets', 'empty.txt'), 'utf8'), '');
  const fileMenu = emptyFile.locator('..').locator('.workspace-entry-menu');
  await fileMenu.locator('summary').click();
  first.once('dialog', dialog => dialog.accept('moved.txt'));
  await fileMenu.getByRole('button', {name: /Rename or move|Переименовать или переместить/}).click();
  const moved = first.locator('#filesTree').getByRole('button', {name: 'moved.txt', exact: true});
  await moved.waitFor();
  assert.equal(await readFile(join(project, 'moved.txt'), 'utf8'), '');

  const upload = join(fixture, 'upload');
  await mkdir(join(upload, 'nested'), {recursive: true});
  await writeFile(join(upload, 'nested', 'example.bin'), Uint8Array.of(0, 1, 200));
  await assetsMenu.locator('summary').click();
  await first.evaluate(() => { window.showDirectoryPicker = undefined; });
  const chooser = first.waitForEvent('filechooser');
  await assetsMenu.getByRole('button', {name: /Upload folder|Загрузить папку/}).click();
  await (await chooser).setFiles(upload);
  const uploadDirectory = assets.getByText('upload', {exact: true});
  await uploadDirectory.waitFor();
  const installed = join(project, 'assets', 'upload');
  assert.deepEqual(await readFile(join(installed, 'nested', 'example.bin')), Buffer.from([0, 1, 200]));
  await first.evaluate(() => {
    window.showDirectoryPicker = async () => ({
      kind: 'directory', name: 'empty-upload',
      async *values() {
        yield {kind: 'directory', name: 'nested-empty', async *values() {}};
      },
    });
  });
  await assetsMenu.locator('summary').click();
  await assetsMenu.getByRole('button', {name: /Upload folder|Загрузить папку/}).click();
  await assets.getByText('empty-upload', {exact: true}).waitFor();
  assert.ok((await stat(join(project, 'assets', 'empty-upload', 'nested-empty'))).isDirectory());
  await symlink(file, join(installed, 'file-link'));
  await mkdir(join(installed, '.git'));
  await writeFile(join(installed, '.git', 'config'), 'private');

  await assetsMenu.locator('summary').click();
  const download = first.waitForEvent('download');
  await assetsMenu.getByRole('link', {name: /Download folder|Скачать папку/}).click();
  const archive = await download;
  assert.equal(archive.suggestedFilename(), 'assets.tar.gz');
  const archivePath = await archive.path();
  const uncompressedFiles = await new Bun.Archive(await readFile(archivePath)).files();
  assert.deepEqual([...uncompressedFiles.keys()], ['assets/upload/nested/example.bin']);
  const list = Bun.spawnSync(['tar', '-tzf', archivePath]);
  assert.equal(list.exitCode, 0);
  assert.match(list.stdout.toString(), /assets\/empty-upload\/nested-empty\//);
  assert.doesNotMatch(list.stdout.toString(), /file-link|\.git/);

  const movedMenu = moved.locator('..').locator('.workspace-entry-menu');
  await movedMenu.locator('summary').click();
  first.once('dialog', dialog => dialog.accept());
  await movedMenu.getByRole('button', {name: /Move to trash|Переместить в корзину/}).click();
  await moved.waitFor({state: 'detached'});
  const [slot] = await readdir(join(project, '.lezi-trash'));
  assert.equal(await readFile(join(project, '.lezi-trash', slot, 'moved.txt'), 'utf8'), '');
  await assert.rejects(stat(join(project, 'moved.txt')), {code: 'ENOENT'});

  async function fileOperation(payload) {
    return fetch(base + '/api/workspace/tree?' + new URLSearchParams({cwd: project}), {
      method: 'POST', headers: {'content-type': 'application/json'}, body: JSON.stringify(payload),
    });
  }
  assert.equal((await fileOperation({action: 'create-file', path: project, name: 'example.js'})).status, 409);
  assert.equal((await fileOperation({action: 'move', path: file, destination: '../profile/example.js'})).status, 400);
  assert.equal((await fileOperation({action: 'trash', path: project})).status, 400);
  assert.equal(await readFile(file, 'utf8'), 'saved from the phone\n');

  console.log('Draft sync, Monaco, conflicting saves and project file operations passed');
} finally {
  await browser?.close();
  server.kill();
  await server.exited;
  await rm(fixture, {recursive: true, force: true});
}
