import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { chromium } from 'playwright';
import { launchOptions, root } from './browser-runtime.mjs';

const port = await new Promise((resolve, reject) => {
  const probe = createServer().once('error', reject);
  probe.listen(0, '127.0.0.1', () => {
    const { port } = probe.address();
    probe.close(error => error ? reject(error) : resolve(port));
  });
});
const base = 'http://127.0.0.1:' + port;
const server = Bun.spawn(['bun', 'run', 'server.ts'], {
  cwd: root,
  env: { ...process.env, HOST: '127.0.0.1', PORT: String(port) },
  stdout: 'ignore',
  stderr: 'inherit',
});

let browser;
try {
  const deadline = Date.now() + 15_000;
  while (true) {
    if (await fetch(base + '/api/health').then(response => response.ok, () => false)) break;
    if (Date.now() >= deadline) throw new Error('Lezi did not start');
    await Bun.sleep(50);
  }
  browser = await chromium.launch(launchOptions());
  const page = await browser.newPage();
  await page.route('**/api/rpc', async route => {
    const call = route.request().postDataJSON();
    let result = {};
    if (call.method === 'thread/start') {
      result = { thread: { id: 'image-thread', cwd: call.params.cwd, turns: [] } };
    } else if (call.method === 'host/queue') {
      result = [];
    }
    await route.fulfill({ json: { type: 'rpc/result', id: call.id, result } });
  });

  async function connect() {
    await page.waitForFunction(() => globalThis.__codexWebuiDebug?.syncTurnSnapshot);
    await page.evaluate(() => { globalThis.__codexWebuiDebug.state.transport = 'sse'; });
  }
  const chip = page.locator('#composerContextTray .composer-context-chip');
  const prompt = page.locator('#prompt');
  async function uploadImage() {
    await page.locator('#composerFileInput').setInputFiles({
      name: 'shot.png',
      mimeType: 'image/png',
      buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC', 'base64'),
    });
    await chip.waitFor({ state: 'visible' });
    assert.equal(await chip.textContent(), 'shot.png');
    assert.equal(await prompt.inputValue(), '');
    return { type: 'localImage', path: await chip.getAttribute('data-context-id') };
  }
  async function send(method, key) {
    const pending = page.waitForRequest(request =>
      request.url().endsWith('/api/rpc') && request.postDataJSON()?.method === method);
    await prompt.press(key);
    const call = (await pending).postDataJSON();
    await chip.waitFor({ state: 'hidden' });
    return method === 'host/queue' ? call.params.params.input : call.params.input;
  }

  await page.goto(base);
  await connect();
  const first = await uploadImage();
  await page.reload();
  await connect();
  await chip.waitFor({ state: 'visible' });
  assert.equal(await chip.getAttribute('data-context-id'), first.path);
  assert.deepEqual(await send('turn/start', 'Enter'), [first]);
  await page.waitForFunction(() => {
    const img = document.querySelector('.user-turn .user-message-images img');
    return img?.complete && img.naturalWidth > 0;
  });

  await page.evaluate(() => {
    const api = globalThis.__codexWebuiDebug;
    api.state.active.canAcceptDirectInput = true;
    api.syncTurnSnapshot({ id: 'image-turn', status: 'inProgress', items: [] });
  });
  const queued = await uploadImage();
  assert.deepEqual(await send('host/queue', 'Enter'), [queued]);

  const steered = await uploadImage();
  await prompt.fill('Use this screenshot.');
  assert.deepEqual(await send('turn/steer', 'Control+Enter'), [
    { type: 'text', text: 'Use this screenshot.', text_elements: [] },
    steered,
  ]);

  await uploadImage();
  await chip.locator('button').click();
  await chip.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('#sendButton').getAttribute('data-submit-mode'), 'stop');
  console.log('Image draft reload, image-only start, preview, queue, steer and removal passed.');
} finally {
  await browser?.close();
  server.kill();
  await server.exited;
}
