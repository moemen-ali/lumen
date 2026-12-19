// phone/js/auth.js: Google sign-in for the phone app (redirect + PKCE; the Worker holds the secret).
// The refresh token stays in IndexedDB; access tokens in memory. Errors carry `kind`: 'offline' | 'auth'.
import { kv } from './db.js';

const CLIENT_ID = '927106703463-6qfod1agpji7j9n1ov2joh8b9h415509.apps.googleusercontent.com';
const WORKER = 'https://lumen-auth.moemenelsayeh.workers.dev';
const SCOPES = 'openid email https://www.googleapis.com/auth/drive.file';
export const REDIRECT = 'https://moemen-ali.github.io/lumen/';

let access = null; // { token, exp }

const b64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const randomText = n => b64url(crypto.getRandomValues(new Uint8Array(n)));
const fail = (kind, message) => Object.assign(new Error(message), { kind });

/** Leaves the page for Google's sign-in. */
export async function signIn() {
  const verifier = randomText(48);
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const state = randomText(16);
  await kv.set('pkce', { verifier, state, at: Date.now() });
  const q = new URLSearchParams({
    client_id: CLIENT_ID, redirect_uri: REDIRECT, response_type: 'code', scope: SCOPES,
    access_type: 'offline', prompt: 'consent', code_challenge: challenge, code_challenge_method: 'S256', state,
  });
  location.href = 'https://accounts.google.com/o/oauth2/v2/auth?' + q;
}

async function worker(path, body) {
  let res;
  try {
    res = await fetch(WORKER + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  } catch (e) { throw fail('offline', 'No connection'); }
  const json = await res.json().catch(() => ({}));
  if (res.ok) return json;
  if (res.status >= 500) throw fail('offline', 'The sign-in service is not available');
  throw fail('auth', json.error === 'invalid_grant' ? 'The sign-in has expired' : `Sign-in failed (${json.error || res.status})`);
}

function emailFrom(idToken) {
  try {
    const p = idToken.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(decodeURIComponent(escape(atob(p)))).email;
  } catch (e) { return 'your Google account'; }
}

/**
 * After Google sends the user back: finishes the sign-in.
 * Returns null (nothing to do), {email}, or {error}.
 */
export async function handleRedirect() {
  const q = new URLSearchParams(location.search);
  if (!q.has('code') && !q.has('error')) return null;
  history.replaceState(null, '', location.pathname);
  if (q.has('error')) return { error: q.get('error') === 'access_denied' ? 'Sign-in was cancelled.' : `Google said: ${q.get('error')}` };
  const saved = await kv.get('pkce');
  if (!saved || saved.state !== q.get('state')) {
    return { error: 'The sign-in came back in a different browser window, so Lumen could not finish it. Open Lumen from your home screen and tap Continue with Google again.' };
  }
  await kv.del('pkce');
  try {
    const t = await worker('/token', { code: q.get('code'), redirect_uri: REDIRECT, code_verifier: saved.verifier });
    if (!t.refresh_token) return { error: "Google didn't grant lasting access. Try again." };
    const email = emailFrom(t.id_token || '');
    await kv.set('auth', { refresh: t.refresh_token, email });
    access = { token: t.access_token, exp: Date.now() + (t.expires_in - 60) * 1000 };
    return { email };
  } catch (e) {
    return { error: e.kind === 'offline' ? 'No connection. Try again when you are online.' : e.message };
  }
}

/** {email} when signed in on this phone, else null. */
export async function account() {
  const a = await kv.get('auth');
  return a ? { email: a.email } : null;
}

export async function getToken() {
  if (access && access.exp > Date.now()) return access.token;
  const a = await kv.get('auth');
  if (!a) throw fail('auth', 'Not signed in');
  const t = await worker('/refresh', { refresh_token: a.refresh });
  access = { token: t.access_token, exp: Date.now() + (t.expires_in - 60) * 1000 };
  return access.token;
}

export function forgetAccessToken() { access = null; }

export async function signOut() {
  access = null;
  await kv.del('auth');
}
