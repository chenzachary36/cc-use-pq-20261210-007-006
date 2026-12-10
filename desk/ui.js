export const statuses = {
  booked: '待交接', in_transit: '在途', needs_replan: '待续派',
  needs_verification: '待现场再核',
  delivered: '已送达', cancelled: '已撤回',
};

export function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) {
    if (value !== false && value != null) node.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat()) {
    if (child != null) node.append(child);
  }
  return node;
}

export function status(state) {
  return el('span', { class: 'status', 'data-state': state }, statuses[state] ?? state);
}

export function heading(title, side, description) {
  return el('div', { class: 'heading' },
    el('div', {}, el('h1', {}, title), description && el('p', { class: 'subtle' }, description)), side);
}

export function panel(...children) {
  return el('section', { class: 'panel' }, children);
}

export function button(text, attrs) {
  return el('button', { type: 'button', ...attrs }, text);
}

export function link(text, href, className) {
  return el('a', { href, class: className }, text);
}

export function notice(text, error = false) {
  return el('p', { class: error ? 'alert' : 'notice', role: error ? 'alert' : 'status' }, text);
}

export function field(label, input) {
  return el('label', {}, label, input);
}

export function select(name, options, current, emptyLabel) {
  const input = el('select', { name });
  if (emptyLabel) input.append(el('option', { value: '' }, emptyLabel));
  for (const [key, text] of options) input.append(el('option', { value: key }, text));
  input.value = current;
  return input;
}

export function table(title, columns, rows) {
  return el('div', { class: 'scroll', tabindex: '0', role: 'region', 'aria-label': title },
    el('table', {}, el('caption', {}, title),
      el('thead', {}, el('tr', {}, columns.map(column => el('th', { scope: 'col' }, column)))),
      el('tbody', {}, rows.map(row => el('tr', {}, row.map(value => el('td', {}, value ?? '—')))))));
}

export function withPending(control, operation) {
  control.disabled = true;
  return Promise.resolve().then(operation).finally(() => { control.disabled = false; });
}

export function byPlace(layout) {
  const names = new Map(layout.facilities.map(({ id, label }) => [id, label]));
  return id => names.get(id) ?? '—';
}
