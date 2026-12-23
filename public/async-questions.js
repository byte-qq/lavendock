export function renderAsyncQuestions(message, item, t, sendAnswer) {
  if (item.delivery !== 'async' || !Array.isArray(item.questions) || !item.questions.length) return false;
  if (message.querySelector('.async-questions')) return true;

  const questions = item.questions.filter(question => typeof question?.title === 'string');
  if (!questions.length) return false;
  const selectable = questions.filter(question => Array.isArray(question.options) && question.options.length);
  const card = document.createElement('section');
  card.className = 'async-questions';
  const choices = new Map();
  const confirm = document.createElement('button');
  confirm.type = 'button';
  confirm.className = 'async-question-confirm';
  confirm.textContent = t('Send answers');
  confirm.disabled = true;

  async function submit(answer) {
    if (card.hasAttribute('aria-busy') || !card.hasAttribute('data-pending')) return;
    card.setAttribute('aria-busy', 'true');
    const buttons = [...card.querySelectorAll('button:not(:disabled)')];
    for (const button of buttons) button.disabled = true;
    try {
      await sendAnswer(answer, card);
    } finally {
      card.removeAttribute('aria-busy');
      for (const button of buttons) button.disabled = false;
    }
  }

  for (const question of questions) {
    const title = document.createElement('p');
    title.className = 'async-question-title';
    title.dataset.i18nIgnore = '';
    title.textContent = question.title;
    card.append(title);
    if (!Array.isArray(question.options) || !question.options.length) continue;

    const options = document.createElement('div');
    options.className = 'async-question-options';
    options.dataset.i18nIgnore = '';
    options.setAttribute('role', 'group');
    options.setAttribute('aria-label', question.title);
    for (const option of question.options) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = option;
      if (selectable.length > 1) button.setAttribute('aria-pressed', 'false');
      button.onclick = () => {
        if (selectable.length === 1) {
          void submit(option);
          return;
        }
        choices.set(question, option);
        for (const choice of options.children) choice.setAttribute('aria-pressed', String(choice === button));
        confirm.disabled = choices.size !== selectable.length;
      };
      options.append(button);
    }
    card.append(options);
  }
  if (selectable.length > 1) {
    confirm.onclick = () => void submit(selectable.map(question => `${question.title}\n${choices.get(question)}`).join('\n\n'));
    card.append(confirm);
  }
  message.append(card);
  return true;
}

export function syncAsyncQuestions(root) {
  if (!root) return;
  const hadPending = Boolean(root.querySelector('.async-questions[data-pending]'));
  const nodes = root.querySelectorAll('.async-questions, .user-turn:not([data-optimistic-user])');
  let answered = false;
  for (const node of [...nodes].reverse()) {
    if (node.matches('.user-turn')) answered = true;
    else node.toggleAttribute('data-pending', !answered && !node.hasAttribute('data-sent'));
  }
  return hadPending !== Boolean(root.querySelector('.async-questions[data-pending]'));
}
