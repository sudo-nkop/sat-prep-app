import { SELF } from 'cloudflare:test';

let ipCounter = 0;
/** A fresh client IP, so rate limits from one test don't leak into another. */
export const freshIp = () => `10.${Math.floor(Math.random() * 256)}.${Math.floor(++ipCounter / 250) % 256}.${ipCounter % 250}`;

let emailCounter = 0;
export const freshEmail = () => `student${++emailCounter}-${Date.now()}@example.com`;

export async function request(method, path, { body, token, headers = {}, raw, ip } = {}) {
  const h = { 'CF-Connecting-IP': ip || freshIp(), ...headers };
  let data = raw;
  if (body !== undefined) {
    data = JSON.stringify(body);
    h['Content-Type'] = 'application/json';
  }
  if (token) h.Authorization = `Bearer ${token}`;
  const res = await SELF.fetch(`https://daybreak.test${path}`, { method, headers: h, body: data });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: res.status, body: json, headers: res.headers };
}

export async function signup(email = freshEmail(), password = 'correct horse', ip) {
  const r = await request('POST', '/api/signup', { body: { email, password, birth: '2008-05' }, ip });
  if (r.status !== 201) throw new Error(`signup failed: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.token;
}
