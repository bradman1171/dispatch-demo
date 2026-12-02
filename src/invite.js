// Invitation page: /invite/<token>. Reachable before sign-in. Opening or previewing the link changes
// nothing; access is granted only by Confirm Access, signed in with the invited Microsoft account.
(() => {
  const out = document.getElementById('out');
  const token = (location.pathname.match(/^\/invite\/([\w-]{30,80})\/?$/) || [])[1] || '';
  const here = `/invite/${token}`;
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const signIn = `/.auth/login/aad?post_login_redirect_uri=${encodeURIComponent(here)}`;
  const signOut = `/.auth/logout?post_logout_redirect_uri=${encodeURIComponent(here)}`;
  const show = (html) => { out.innerHTML = html; };
  const when = (iso) => new Date(iso).toLocaleString([], { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });

  async function json(url, opts) {
    const r = await fetch(url, { cache: 'no-store', redirect: 'manual', ...opts });
    if (r.type === 'opaqueredirect' || r.status === 401) return { status: 401, body: {} };
    return { status: r.status, body: await r.json().catch(() => ({})) };
  }

  async function start() {
    if (!token) { show('<h1>Invitation Link Not Recognized</h1><p>Check that you opened the whole link from your invitation email.</p>'); return; }
    let me = null;
    try { me = (await (await fetch('/.auth/me', { cache: 'no-store' })).json()).clientPrincipal; } catch { /* treat as signed out */ }
    if (!me) {
      show(`<h1>You’re Invited to Acme Dispatch</h1><p>Sign in with the Acme Microsoft account this invitation was sent to. You’ll confirm access on the next screen.</p>
        <div class="row"><a class="btn" href="${signIn}">Sign In with Microsoft</a></div>`);
      return;
    }
    const p = await json(`/api/invite/${token}`);
    if (p.status === 401) { location.href = signIn; return; }
    if (p.status !== 200) { show(`<h1>Couldn’t Check This Invitation</h1><p class="err">${esc(p.body.error || 'Something went wrong.')}</p><div class="row"><button class="btn" id="again">Try Again</button><a class="btn ghost" href="${signOut}">Switch Account</a></div>`); document.getElementById('again').onclick = start; return; }
    const v = p.body;
    if (v.state === 'invalid') { show('<h1>This Link No Longer Works</h1><p>It may have been used already, replaced by a newer link, or revoked. Ask a Dispatch admin to send a new one.</p><div class="row"><a class="btn ghost" href="/">Open Dispatch</a></div>'); return; }
    if (v.state === 'expired') { show(`<h1>This Invitation Has Expired</h1><p>It expired ${esc(when(v.expiresAt))}. Ask a Dispatch admin to send a new one.</p>`); return; }
    if (!v.matches) {
      show(`<h1>Wrong Microsoft Account</h1><p>This invitation is for <b>${esc(v.email)}</b>, but you’re signed in as <b>${esc(v.signedInAs)}</b>.</p>
        <p>Switch accounts, then sign in as ${esc(v.email)}.</p><div class="row"><a class="btn" href="${signOut}">Switch Account</a></div>`);
      return;
    }
    show(`<h1>Confirm Access</h1><p>Signed in as <b>${esc(v.email)}</b>. Confirm to finish setting up your Acme Dispatch access.</p><p>This link expires ${esc(when(v.expiresAt))}.</p>
      <div class="row"><button class="btn" id="confirm">Confirm Access</button><a class="btn ghost" href="${signOut}">Switch Account</a></div><p id="msg"></p>`);
    const btn = document.getElementById('confirm');
    btn.onclick = async () => {
      btn.disabled = true; btn.textContent = 'Confirming…';
      const c = await json(`/api/invite/${token}/confirm`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      if (c.status === 200) { show('<h1>You’re All Set</h1><p>Your access is confirmed.</p><div class="row"><a class="btn" href="/">Open Dispatch</a></div>'); return; }
      document.getElementById('msg').innerHTML = `<span class="err">${esc(c.body.error || 'Couldn’t confirm. Try again.')}</span>`;
      btn.disabled = false; btn.textContent = 'Confirm Access';
    };
  }
  start();
})();
