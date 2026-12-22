const el = (id) => document.getElementById(id);
const panel = document.querySelector('dialog');
const status = document.querySelector('[role=status]');
const account = new BroadcastChannel('waypoint-login');
let chat;
panel.onclose = () => chat?.destroy();
el('close').onclick = () => panel.close();
account.onmessage = () => {
  chat?.destroy();
  location.reload();
};
window.onpageshow = (e) => {
  if (e.persisted) location.reload();
};
const response = await fetch('/me');
if (response.ok) {
  el('member').textContent = (await response.json()).name;
  el('signin').hidden = true;
  el('launch').hidden = el('logout').hidden = false;
}
el('logout').onclick = async () => {
  panel.close();
  const r = await fetch('/logout', { method: 'POST' });
  if (!r.ok && r.status !== 401) {
    status.textContent = 'Sign-out not confirmed. Try again.';
    return;
  }
  account.postMessage('signed-out');
  location.reload();
};
el('launch').onclick = async () => {
  try {
    const frameOrigin = 'http://localhost:4181';
    const { mount } = await import(frameOrigin + '/embed.js');
    panel.showModal();
    chat = mount('#chat', {
      placement: 'devices-sandbox',
      frameOrigin,
      bootstrap: async () => {
        const r = await fetch('/chat/session', { method: 'POST' });
        if (!r.ok) throw new Error();
        return r.json();
      },
      onClose: () => panel.close(),
    });
  } catch {
    status.textContent = 'Chat unavailable. Contact IT support.';
  }
};
