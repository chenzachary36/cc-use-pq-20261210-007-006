import { minuteLabel } from '../network/schedule.js';
import { read } from './client.js';
import { routeList } from './route-cards.js';
import { button, el, notice, panel, withPending } from './ui.js';

// 续派核对面板，从进度页动态加载，避免冷开核对时携带方案脚本。
export function replanning(row, context, apply) {
  const region = el('div', { class: 'stack' });
  const feedback = el('div', { 'aria-live': 'polite' });
  const setup = button('检查可接续班次', { class: 'secondary' });
  setup.addEventListener('click', () => withPending(setup, async () => {
    region.replaceChildren(notice('正在核对可接续班次…'));
    feedback.replaceChildren();
    try {
      const preview = await read('preview', { signal: context.signal, payload: { id: row.id } });
      if (context.signal.aborted) return;
      if (preview.version !== row.version) {
        feedback.replaceChildren(notice('办理记录已经更新，请刷新后继续。', true));
        region.replaceChildren();
        return;
      }
      region.replaceChildren(...routeList(preview, context.layout, async (route) => {
        await apply('rebook', { route: route.key }, feedback);
        region.replaceChildren();
      }, '确认接续'));
    } catch (error) {
      if (!context.signal.aborted) feedback.replaceChildren(notice(error.message, true));
      region.replaceChildren();
    }
  }));
  const missed = row.connections.at(-1);
  const explanatory = row.state === 'needs_replan'
    ? '本站换装完成时间为 ' + minuteLabel(missed.ready) + '，已超过原接货截止 ' + minuteLabel(missed.cutoff) + '。原后续舱位已释放。'
    : '调整方案时，原待装载舱位会在新方案锁定后释放。';
  return panel(el('h2', {}, '调整联运'), notice(explanatory), setup, feedback, region);
}
