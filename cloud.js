import { config } from './config.js';
import {
  randomId,
  domain,
  empty,
  equal,
  fromLegacy,
  merge,
  overlap,
  resolveOverlaps,
} from './model.js';

export async function request(path, body, token) {
  const res = await fetch(config.url + path, {
    method: 'POST',
    cache: 'no-store',
    signal: AbortSignal.timeout(20000),
    headers: {
      apikey: config.anonKey,
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    body: JSON.stringify(body),
  });
  const value = await res.json();
  if (!res.ok)
    throw Error(value.message || value.error_description || value.msg || '请求失败 ' + res.status);
  return value;
}
export const login = (email, password, signup = false) =>
  request(signup ? '/auth/v1/signup' : '/auth/v1/token?grant_type=password', { email, password });
export async function refresh(s) {
  if (s.expires_at * 1000 > Date.now() + 60000) return s;
  const next = await request('/auth/v1/token?grant_type=refresh_token', {
    refresh_token: s.refresh_token,
  });
  if (next.user?.id !== s.user.id) throw Error('登录账户已变更');
  return next;
}
export async function exchange({ owner, device, read, apply, rpc }) {
  const remote = await rpc('catch_sync_read', { p_device: device });
  const frame = await read();
  const local = domain(frame.doc),
    mark = frame.mark;
  const cloud = remote.revision === 0 ? fromLegacy(remote.legacy) : remote.doc;
  if (!remote.revision && overlap(cloud.tracking.activities))
    cloud.tracking.activities = resolveOverlaps(cloud.tracking.activities);
  const acknowledged = mark?.pending && remote.ack === mark.pending.id;
  const base = acknowledged ? mark.pending.doc : mark?.base || empty();
  // v1 retained the server version of an offline edit. Use its exact ancestor
  // when the server still has that version, including locally deleted records.
  if (!mark && !remote.revision && frame.legacy) {
    const matching = remote.legacy.filter((r) => frame.legacy[r.id]?.version === r.version);
    const old = fromLegacy(matching);
    base.todos.todos = old.todos.todos;
    base.tracking.activities = old.tracking.activities;
  }
  const { doc, conflict } = merge(base, local, cloud);
  const push = !remote.revision || !equal(doc, cloud);
  const pending = push ? { id: randomId(), doc } : null;
  const next = { owner, base: cloud, revision: remote.revision, pending };
  if (!equal(local, doc) || !equal(mark, next)) await apply(frame, doc, next, !mark || conflict);
  if (push) {
    await rpc('catch_sync_commit', {
      p_revision: remote.revision,
      p_stamp: remote.stamp || null,
      p_device: device,
      p_mutation: pending.id,
      p_doc: doc,
    });
  }
  return conflict ? '已同步，有冲突的本地版本已备份' : '已同步';
}
