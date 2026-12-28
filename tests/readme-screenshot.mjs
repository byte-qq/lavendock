import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { launchOptions, root } from './browser-runtime.mjs';

const assets = resolve(root, 'docs/assets');
const demo = {
  en: {
    file: 'overview.png',
    title: 'Handle empty CSV exports',
    chats: ['Add a date filter', 'Improve keyboard navigation', 'Draft the release notes'],
    prompt: 'The activity report downloads a blank CSV when the selected dates have no results. Keep the column headers in the export and add a regression test.',
    progress: 'The exporter gets its headers from the first row. I’ll use the report’s column definitions so the same headers are available even when there are no rows.',
    answer: [
      'The activity report now exports **column headers even when the date range is empty**. Exports with rows keep the same column order.',
      '',
      '- Added a regression test for an empty export.',
      '- Ran `bun test src/reports/export.test.ts` — all 6 tests passed.',
    ].join('\n'),
    dotMessages: ['Can you summarize the CSV change?', 'Empty exports now keep their column headers. The regression test covers the empty date range.'],
  },
  ru: {
    file: 'overview.ru.png',
    title: 'Заголовки в пустом CSV',
    chats: ['Фильтр по датам', 'Навигация с клавиатуры', 'Заметки к выпуску'],
    prompt: 'Если за выбранные даты нет событий, отчёт скачивается пустым CSV. Сохрани заголовки столбцов в выгрузке и добавь тест на этот случай.',
    progress: 'Экспорт берёт заголовки из первой строки. Возьму их из описания столбцов отчёта, чтобы они были доступны и без строк.',
    answer: [
      'Выгрузка отчёта теперь **сохраняет заголовки столбцов**, даже если за выбранные даты нет событий. Порядок столбцов остался прежним.',
      '',
      '- Добавил тест для выгрузки без строк.',
      '- Запустил `bun test src/reports/export.test.ts` — все 6 тестов прошли.',
    ].join('\n'),
    dotMessages: ['Что поменялось в выгрузке CSV?', 'В пустой выгрузке теперь остаются заголовки столбцов. Добавлен тест на случай, когда за выбранные даты нет событий.'],
  },
};

const home = '/home/demo';
const cwd = home + '/projects/field-notes';
const path = 'src/reports/export.ts';
const testPath = 'src/reports/export.test.ts';
const command = 'bun test ' + testPath;
const review = [
  'diff --git a/' + path + ' b/' + path,
  '--- a/' + path,
  '+++ b/' + path,
  '@@ -4,4 +4,4 @@',
  ' export function reportCsv(rows: ActivityRow[]) {',
  '-  const columns = Object.keys(rows[0] ?? {});',
  '+  const columns = ACTIVITY_COLUMNS;',
  '   return formatCsv(columns, rows);',
  ' }',
  'diff --git a/' + testPath + ' b/' + testPath,
  '--- a/' + testPath,
  '+++ b/' + testPath,
  '@@ -12,2 +12,6 @@',
  '   expect(reportCsv(rows)).toBe(expected);',
  ' });',
  '+',
  '+test("keeps the header when no rows match", () => {',
  '+  expect(reportCsv([])).toBe("date,event,duration\\n");',
  '+});',
  '',
].join('\n');

async function capture(browser, locale, copy) {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 750 },
    locale: locale === 'ru' ? 'ru-RU' : 'en-US',
    reducedMotion: 'reduce',
  });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.addInitScript(language => {
      if (window !== window.top) return;
      localStorage.setItem('codex-webui-locale', language);
      localStorage.setItem('lezi:preferences-migrated', 'true');
    }, locale);

    const now = Math.floor(Date.now() / 1000);
    const threads = [copy.title, ...copy.chats].map((name, index) => ({
      id: 'readme-' + index,
      name,
      cwd: index === 3 ? home + '/projects/design-notes' : cwd,
      source: 'local',
      updatedAt: now - [120, 2940, 90000, 104400][index],
      status: { type: 'idle' },
    }));
    const thread = threads[0];
    const turn = {
      id: 'readme-turn',
      status: 'completed',
      durationMs: 50820,
      items: [
        { id: 'prompt', type: 'userMessage', content: [{ type: 'text', text: copy.prompt }] },
        { id: 'progress', type: 'agentMessage', phase: 'commentary', text: copy.progress },
        { id: 'tests', type: 'commandExecution', status: 'completed', command, cwd, exitCode: 0, aggregatedOutput: '6 pass\n0 fail' },
        { id: 'answer', type: 'agentMessage', phase: 'final_answer', text: copy.answer },
      ],
    };

    const results = {
      'account/rateLimits/read': { rateLimits: {
        primary: { windowDurationMins: 300, usedPercent: 28 },
        secondary: { windowDurationMins: 10080, usedPercent: 14 },
      } },
      'host/messageTimes': Object.fromEntries(threads.map(thread=>[thread.id,thread.updatedAt*1000])),
      'host/inspect': { agents: [] },
      'host/preferences': { revision: 1, entries: [] },
      'host/queue': [],
      'host/thread/live': { active: false },
      'model/list': { data: [{
        model: 'gpt-5.5', displayName: 'GPT-5.5', isDefault: true,
        defaultReasoningEffort: 'medium', supportedReasoningEfforts: [{ reasoningEffort: 'medium' }],
      }] },
      'thread/list': { data: threads },
      'thread/read': { thread },
      'thread/resume': { thread },
      'thread/turns/list': { data: [turn], nextCursor: null },
    };
    let notify;
    await page.routeWebSocket('**/ws', socket => {
      notify = (method, params) => socket.send(JSON.stringify({
        type: 'codex/notification', payload: { method, params },
      }));
      socket.onMessage(message => {
        const { id, method } = JSON.parse(message);
        socket.send(JSON.stringify({ type: 'rpc/result', id, result: results[method] ?? { data: [] } }));
      });
      socket.send(JSON.stringify({ type: 'bridge/status', status: 'connected' }));
    });
    await page.route('**/api/account', route => route.fulfill({
      json: { type: 'chatgpt', planType: 'plus' },
    }));
    await page.route('**/api/workspace/context?*', route => route.fulfill({
      json: { cwd, project: 'field-notes', branch: 'main', environment: 'Local' },
    }));
    await page.route('**/api/dots', route => {
      const { action } = route.request().postDataJSON();
      const responses = {
        list: { owner: 'demo', dots: [{ id: 'orion', name: 'Orion', primary: true }] },
        open: { key: 'demo-orion', personal: true },
        history: { activity: 'idle', messages: copy.dotMessages.map((text, index) => ({
          id: 'demo-message-' + index,
          text,
          mine: index === 0,
          createdAt: new Date((now - (2 - index) * 60) * 1000).toISOString(),
        })) },
        read: { ok: true },
      };
      return route.fulfill({ json: responses[action] ?? {}, status: action in responses ? 200 : 400 });
    });
    await page.goto(process.env.CODEX_WEBUI_TEST_URL || 'http://127.0.0.1:8899');

    const project = page.locator('.sidebar-project-row').filter({ hasText: /^field-notes$/ });
    await project.waitFor();
    if (await project.getAttribute('aria-expanded') === 'false') await project.click();
    await page.locator('.thread-item').filter({ hasText: copy.title }).click();
    await page.locator('#conversation').getByText(copy.prompt, { exact: true }).waitFor();
    await page.locator('[data-local-conversation-final-assistant]').waitFor();

    notify('turn/diff/updated', { threadId: thread.id, turnId: turn.id, diff: review });
    notify('thread/tokenUsage/updated', {
      threadId: thread.id,
      tokenUsage: { modelContextWindow: 200000, total: { totalTokens: 18400 }, last: { totalTokens: 15600 } },
    });
    await page.locator('#openDots').click();
    const dot = page.locator('#dotsDialog');
    await dot.getByText('Orion', { exact: true }).click();
    await dot.getByText(copy.dotMessages[1], { exact: true }).waitFor();
    await dot.locator('.dots-dock').click();
    await page.locator('#dotsDialog.dots-docked').waitFor();
    await page.locator('#contextUsage').waitFor();
    await page.locator('.lx-limit').first().waitFor();
    await page.mouse.move(1438, 748);
    if (errors.length) throw new Error(errors.join('\n'));

    const output = resolve(assets, copy.file);
    await page.screenshot({ path: output, animations: 'disabled' });
    console.log(output);
  } finally {
    await page.close();
  }
}

mkdirSync(assets, { recursive: true });
const browser = await chromium.launch(launchOptions());
try {
  for (const [locale, copy] of Object.entries(demo)) await capture(browser, locale, copy);
} finally {
  await browser.close();
}
