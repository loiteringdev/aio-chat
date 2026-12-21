const frameOrigin = 'http://localhost:4174';

// The host integrates only this module. No application access to the transcript.
export function mount(selector, { placement, bootstrap, onClose }) {
  const container = document.querySelector(selector);
  const frame = document.createElement('iframe');
  frame.title = 'Pharmacy chat';
  frame.src = frameOrigin;
  let started = false;
  let disposed = false;
  const timer = setTimeout(unavailable, 10000);
  function destroy() {
    disposed = true;
    clearTimeout(timer);
    window.removeEventListener('message', receive);
    container.replaceChildren();
  }
  function unavailable() {
    if (disposed) return;
    destroy();
    container.textContent = 'Chat unavailable. Close this panel and try again, or contact support.';
  }
  async function receive({ source, origin, data }) {
    if (origin !== frameOrigin || source !== frame.contentWindow) return;
    if (data === 'ready' && !started) {
      started = true;
      try {
        const { code } = await bootstrap(placement);
        frame.contentWindow?.postMessage({ code }, frameOrigin);
      } catch {
        unavailable();
      }
    } else if (data === 'open') {
      clearTimeout(timer);
      frame.focus();
    } else if (data === 'close') onClose();
  }
  window.addEventListener('message', receive);
  container.replaceChildren(frame);
  return { destroy };
}
