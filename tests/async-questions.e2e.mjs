import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { launchOptions } from './browser-runtime.mjs';

const browser = await chromium.launch(launchOptions());
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.addInitScript(() => {
    if (window === window.top) localStorage.setItem('codex-webui-locale', 'en');
  });
  const errors = [];
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(process.env.CODEX_WEBUI_TEST_URL || 'http://127.0.0.1:8899');
  await page.waitForFunction(() => window.__codexWebuiDebug?.state.connected);

  await page.evaluate(() => {
    const { state, notify, syncTurnSnapshot } = window.__codexWebuiDebug;
    const threadId = 'async-question-thread';
    const turnId = 'async-question-turn';
    const user = (id, text) => ({ id, type: 'userMessage', content: [{ type: 'text', text }] });
    const assistant = (id, text) => ({ id, type: 'agentMessage', phase: 'final_answer', text });
    const question = {
      ...assistant('question', 'What now?\n- Stop\n- Continue'),
      delivery: 'async',
      questions: [{ title: 'What now?', options: ['Stop', 'Continue'] }],
    };
    const previous = assistant('prior', 'Previous response');
    const opening = user('opening', 'Opening prompt');
    const started = { id: turnId, status: 'inProgress', items: [opening, previous] };
    const calls = [];
    const publish = (method, params) => notify(method, { threadId, turnId, ...params });
    let rejectNext = true;
    const originalFetch = window.fetch;
    state.active = { id: threadId, cwd: state.config.defaultCwd, canAcceptDirectInput: true, turns: [] };
    state.transport = 'sse';
    window.fetch = async (resource, options) => {
      if (new URL(resource, location.href).pathname !== '/api/rpc') return originalFetch(resource, options);
      const request = JSON.parse(options.body);
      const { id, method, params } = request;
      const reply = result => Response.json({ type: 'rpc/result', id, result });
      if (method === 'turn/steer') {
        calls.push(params.input[0].text);
        if (rejectNext) {
          rejectNext = false;
          return Response.json({ type: 'rpc/error', id, error: 'Test failure' });
        }
        publish('item/completed', { item: user('user-' + calls.length, params.input[0].text) });
        publish('item/completed', { item: assistant('result-' + calls.length, 'Result ' + calls.length) });
      }
      return reply(method === 'host/thread/live' ? { active: false } : { data: [] });
    };
    window.fixture = {
      calls,
      addQuestion: () => publish('item/completed', { item: question }),
      addTextQuestion: () => publish('item/completed', { item: { ...question, id: 'text-question' } }),
      addPartial: () => publish('item/agentMessage/delta', { itemId: 'partial', delta: 'Partial response' }),
      completePartial: () => publish('item/completed', { item: assistant('partial', 'Partial response') }),
      replay: () => syncTurnSnapshot({
        ...started,
        items: [...started.items, question, user('user-2', 'Stop'), assistant('result-2', 'Result 2')],
      }),
      tokens: () => publish('thread/tokenUsage/updated', {
        tokenUsage: { modelContextWindow: 200000, total: { totalTokens: 98200 }, last: { totalTokens: 40000 } },
      }),
    };
    syncTurnSnapshot(started);
    window.fixture.addQuestion();
  });

  const chat = page.locator('#conversation');
  const stop = chat.getByRole('button', { name: 'Stop', exact: true });
  const prompt = page.locator('#prompt');
  assert.equal(await stop.count(), 1, await chat.innerText());
  await prompt.fill('Keep this draft');
  await stop.click();
  await page.getByText('Test failure', { exact: true }).waitFor();
  await stop.click();
  await chat.getByText('Result 2', { exact: true }).waitFor();
  assert.equal(await prompt.inputValue(), 'Keep this draft');
  assert.equal(await stop.count(), 0);
  assert.deepEqual(await page.evaluate(() => window.fixture.calls), ['Stop', 'Stop']);

  async function assertOrder(expected) {
    const actual = await chat.locator('.user-message, .assistant-response > .message-text:not([hidden]), .async-question-title')
      .evaluateAll(nodes => nodes.map(node => node.textContent.trim()));
    assert.deepEqual(actual, expected);
  }

  const firstAnswer = ['Opening prompt', 'Previous response', 'What now?', 'Stop', 'Result 2'];
  await assertOrder(firstAnswer);
  await page.evaluate(() => window.fixture.replay());
  await assertOrder(firstAnswer);
  assert.equal(await stop.count(), 0);

  await page.evaluate(() => window.fixture.addTextQuestion());
  await prompt.fill('Stop it, please');
  await prompt.press('Enter');
  await chat.getByText('Result 3', { exact: true }).waitFor();
  assert.equal(await stop.count(), 0);

  await page.evaluate(() => {
    window.fixture.addPartial();
    window.fixture.tokens();
  });
  await prompt.fill('One more thing');
  await page.locator('#sendNowButton').waitFor();
  const alignment = await page.evaluate(() => {
    const rect = selector => document.querySelector(selector).getBoundingClientRect();
    const center = selector => { const box = rect(selector); return box.y + box.height / 2; };
    return {
      centers: ['#lxCount', '#contextUsage svg', '#sendNowButton', '#sendButton'].map(center),
      menuGap: rect('#projectButton').top - rect('[data-lx-schedule]').bottom,
    };
  });
  assert.ok(Math.max(...alignment.centers) - Math.min(...alignment.centers) <= 1, JSON.stringify(alignment));
  assert.ok(alignment.menuGap <= 8, JSON.stringify(alignment));
  await page.locator('#sendNowButton').click();
  await chat.getByText('Result 4', { exact: true }).waitFor();
  await page.evaluate(() => window.fixture.completePartial());
  const last = await chat.locator('.user-message, .assistant-response > .message-text:not([hidden])')
    .evaluateAll(nodes => nodes.slice(-3).map(node => node.textContent.trim()));
  assert.deepEqual(last, ['Partial response', 'One more thing', 'Result 4']);
  await page.setViewportSize({ width: 390, height: 760 });
  await prompt.fill('Mobile draft');
  const mobile = await page.evaluate(() => {
    const composer = document.querySelector('#composer').getBoundingClientRect();
    const send = document.querySelector('#sendButton').getBoundingClientRect();
    const immediate = document.querySelector('#sendNowButton').getBoundingClientRect();
    return {
      insideComposer: immediate.left >= composer.left && send.right <= composer.right,
      sameRow: immediate.top === send.top,
    };
  });
  assert.deepEqual(mobile, { insideComposer: true, sameRow: true });
  assert.deepEqual(errors, []);
  console.log('Async questions, steering order and composer alignment passed');
} finally {
  await browser.close();
}
