import { read } from './client.js';
import { byPlace, el, heading, link, notice, panel, status, table } from './ui.js';

export async function board(context) {
  const { jobs } = await read('board', { signal: context.signal });
  const display = byPlace(context.layout);
  return [
    heading('交接记录', link('新建派运', '#plan', 'button'), context.layout.day + ' · 联运模拟工作日'),
    jobs.length
      ? panel(table('当前派运', ['货件', '状态', '最后办理站', '接续班次', '办理'], jobs.map(job => [
        job.cargo.label, status(job.state), display(job.at),
        job.dispute ? job.next + '（再核 ' + job.dispute + '）' : job.next,
        link('查看派运', '#journey/' + job.id),
      ])))
      : notice('当前没有派运记录。经办人可先核对班次并为备件预订舱位。'),
  ];
}
