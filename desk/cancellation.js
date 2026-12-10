import { button, el, field, panel, withPending } from './ui.js';

// 撤回面板，仅在尚未发生任何签收的待交接任务上出现。
export function cancellation(apply, messages) {
  const input = el('input', { name: 'reason', required: true, maxlength: '120' });
  const submit = button('释放待装舱位', { type: 'submit', class: 'secondary' });
  const form = el('form', {}, field('撤回说明', input), el('div', { class: 'form-actions' }, submit));
  form.addEventListener('submit', event => {
    event.preventDefault();
    withPending(submit, () => apply('cancel', { reason: input.value }, messages));
  });
  return panel(el('details', {}, el('summary', {}, '撤回此派运'), form), messages);
}
