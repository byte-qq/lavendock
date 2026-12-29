const labels = {
  none: 'None', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High',
  xhigh: 'Extra High', max: 'Max', ultra: 'Ultra', persistent: 'Persistent',
};

export function effortLabel(value) {
  return value ? (Object.hasOwn(labels, value) ? labels[value] : value) : 'Model default';
}

export function fillTaskEfforts(select, model, preferred = '') {
  const efforts = ['', ...(model?.supportedReasoningEfforts || []).map(item => item.reasoningEffort).filter(Boolean)];
  if (select.options.length !== efforts.length || efforts.some((value, index) => select.options[index].value !== value)) {
    select.replaceChildren(...efforts.map(value => new Option(effortLabel(value), value)));
  }
  select.value = efforts.includes(preferred) ? preferred : '';
}
