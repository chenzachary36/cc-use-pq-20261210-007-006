import { board } from './board.js';
import { read } from './client.js';
import { notice } from './ui.js';

const loaders = {
  plan: () => import('./planning.js'),
  journey: () => import('./progress.js'),
  atlas: () => import('./atlas.js'),
};

const workspace = document.querySelector('#workspace');
let cachedLayout;
let active;

function locationRoute() {
  const [view, id] = location.hash.slice(1).split('/');
  const valid = Object.hasOwn(loaders, view) && (view !== 'journey' || /^[a-f0-9-]{36}$/.test(id));
  return valid ? { view, id } : { view: 'board' };
}

async function navigate({ focus = false } = {}) {
  active?.abort();
  active = new AbortController();
  const { signal } = active;
  const { view, id } = locationRoute();
  workspace.setAttribute('aria-busy', 'true');
  workspace.replaceChildren(notice('正在加载工作区…'));
  for (const item of document.querySelectorAll('[data-nav]')) {
    if (item.dataset.nav === (view === 'journey' ? 'board' : view)) item.setAttribute('aria-current', 'page');
    else item.removeAttribute('aria-current');
  }
  try {
    const [layout, page] = await Promise.all([
      cachedLayout ?? read('layout', { signal }),
      view === 'board' ? { show: board } : loaders[view](),
    ]);
    if (signal.aborted) return;
    cachedLayout = layout;
    const content = await page.show({ layout, id, signal, refresh: navigate });
    if (signal.aborted) return;
    workspace.replaceChildren(...content);
    if (focus) workspace.focus();
  } catch (error) {
    if (!signal.aborted) workspace.replaceChildren(notice(error.message, true));
  } finally {
    if (!signal.aborted) workspace.setAttribute('aria-busy', 'false');
  }
}

window.addEventListener('hashchange', () => navigate({ focus: true }));
navigate();
