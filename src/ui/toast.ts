let timer = 0;

export function toast(msg: string, ms = 2600): void {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.hidden = false;
  window.clearTimeout(timer);
  timer = window.setTimeout(() => { el.hidden = true; }, ms);
}

export function $<T extends HTMLElement = HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing #${id}`);
  return el as T;
}
