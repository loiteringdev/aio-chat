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
  document.querySelector('#issued').textContent = '';
  document.querySelector('#login').reset();
  document.querySelector('#make-key').disabled = true;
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

// Demo sign-in lives entirely on the host. Do not pass these keys to mount().
const notice = document.querySelector('#notice');
const issued = document.querySelector('#issued');
document.querySelector('#make-key').onclick = async () => {
  issued.textContent = notice.textContent = '';
  try {
    const response = await fetch('/demo/key', { method: 'POST' });
    if (!response.ok) throw new Error();
    issued.textContent = (await response.json()).key;
  } catch {
    notice.textContent = 'Could not issue a key. Reload and try again.';
  }
};
document.querySelector('#login').onsubmit = async (event) => {
  event.preventDefault();
  const input = document.querySelector('#login input');
  const key = input.value.trim();
  input.value = '';
  try {
    const response = await fetch('/demo/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ key }),
    });
    if (!response.ok) throw new Error();
    signedOut();
    account?.postMessage('signed-out');
    location.reload();
  } catch {
    notice.textContent = 'Could not switch accounts. Check your key and portal.';
  }
};

// A frozen tab can miss the account broadcast. Don't restore an old frame from history.
window.addEventListener('pageshow', (event) => {
  if (event.persisted) {
    signedOut();
    location.reload();
  }
});
