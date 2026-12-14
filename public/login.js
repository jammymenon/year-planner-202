// Sign in with Google, then go to the dashboard.
const msg = document.getElementById('login-msg');

async function onCredential(resp) {
  msg.textContent = '';
  try {
    const r = await fetch('/auth/google', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ credential: resp.credential }),
    });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error);
    location.href = '/';
  } catch (e) {
    msg.textContent = e.message || 'Sign-in failed.';
  }
}

(async () => {
  const { clientId } = await fetch('/api/public-config').then((r) => r.json());
  if (!clientId) {
    msg.textContent = 'Google sign-in is not set up yet (GOOGLE_CLIENT_ID is missing).';
    return;
  }
  const init = () => {
    google.accounts.id.initialize({ client_id: clientId, callback: onCredential, auto_select: true });
    google.accounts.id.renderButton(document.getElementById('gbtn'), { theme: 'filled_blue', size: 'large', shape: 'pill' });
    google.accounts.id.prompt();
  };
  if (window.google?.accounts?.id) init();
  else window.addEventListener('load', init, { once: true });
})();
