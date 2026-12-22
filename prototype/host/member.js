import { mount } from './embed.js';
const panel = document.querySelector('dialog');
const launch = document.querySelector('#launch');
let chat;
launch.onclick = () => {
  panel.showModal();
  chat = mount('#assistant', {
    placement: launch.dataset.placement,
    frameOrigin: launch.dataset.frame,
    bootstrap: async (placement) => {
      const response = await fetch('/chat/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ placement }),
      });
      if (!response.ok) throw new Error();
      return response.json();
    },
    onClose: () => panel.close(),
  });
};
panel.onclose = () => {
  chat?.destroy();
  launch.focus();
};
panel.onclick = (e) => {
  if (e.target === panel) panel.close();
};
document.querySelector('#close').onclick = () => panel.close();
document.querySelector('#logout').onclick = async () => {
  const response = await fetch('/logout', { method: 'POST' });
  if (response.ok) {
    launch.disabled = true;
    document.querySelector('#logout').replaceWith('Signed out · reload for a new demo account');
  }
};
