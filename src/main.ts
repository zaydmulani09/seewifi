import { App, STORAGE_KEY } from './app';
import { decodeState } from './plan/encode';
import { benchmark } from './sim/engine';

async function boot(): Promise<void> {
  const fallback = document.getElementById('fallback')!;
  try {
    let shared = await decodeState(location.hash);
    if (location.hash && !shared) history.replaceState(null, '', location.pathname);
    if (!shared) {
      try { shared = await decodeState(localStorage.getItem(STORAGE_KEY) ?? ''); } catch { shared = null; }
    }
    const app = new App(shared, !!location.hash);
    (window as unknown as { seewifi: App; seewifiBench: typeof benchmark }).seewifi = app;
    (window as unknown as { seewifiBench: typeof benchmark }).seewifiBench = benchmark;
  } catch (e) {
    console.error(e);
    fallback.hidden = false;
    fallback.innerHTML = `<div><strong>This browser can't run the simulation.</strong><br>${escapeHtml((e as Error).message)}<br><br>seewifi needs WebGL2 with floating-point render targets — any recent Chrome, Edge, Firefox or Safari on a device with a GPU.</div>`;
  }
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));
}

// a new link pasted into the same tab is a new plan
window.addEventListener('hashchange', () => { if (location.hash.length > 3) location.reload(); });

void boot();
