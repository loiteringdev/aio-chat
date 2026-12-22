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
// This host's login is shared by tabs. Remove the iframe (and its active
// stream) elsewhere too. This does not revoke the provider's join token.
const signOut = document.querySelector('#logout');
const account = 'BroadcastChannel' in window ? new BroadcastChannel('demo-account') : null;
function signedOut() {
  launch.disabled = true;
  chat?.destroy();
  panel.close();
  signOut.replaceWith('Signed out · reload for a new demo account');
}
account?.addEventListener('message', ({ data }) => {
  if (data === 'signed-out') signedOut();
});
signOut.onclick = async () => {
  const response = await fetch('/logout', { method: 'POST' });
  if (response.ok) {
    signedOut();
    account?.postMessage('signed-out');
  }
};
