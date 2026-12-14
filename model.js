// Cloud documents use the desktop domain types. Local revisions and checkpoints
// belong to each Rust process and must never become remote edits.
export const clone = (value) => JSON.parse(JSON.stringify(value));
export function empty() {
  return {
    tracking: {
      version: 2,
      sessionVersion: 1,
      revision: 0,
      checkpointAt: null,
      activities: [],
      trash: [],
    },
    todos: { revision: 0, todos: [], archive: [] },
    growth: { version: 1, revision: 0, goalMinutes: 60, preferredPlant: 'sprout', days: {} },
    recurrences: { version: 1, revision: 0, templates: [] },
  };
}
export function domain(snapshot) {
  const doc = empty();
  for (const key of Object.keys(doc)) doc[key] = { ...snapshot[key], revision: 0 };
  doc.tracking.checkpointAt = null;
  return clone(doc);
}
function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((k) => [k, sorted(value[k])]),
    );
  return value;
}
export const equal = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
export function localDay(date = new Date()) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
}
const iso = (time) => new Date(time).toISOString();
export function focusRow(id, name, created, state, parts) {
  const segments = parts.map((s) => ({
    start: iso(s.start),
    end: s.end == null ? null : iso(s.end),
  }));
  const sessions = segments.map((s, i) => ({
    id: id + ':' + i,
    startTime: s.start,
    endTime: s.end,
    progress: '',
    segments: [s],
  }));
  const started = iso(created),
    end = segments.at(-1)?.end;
  return {
    id,
    name: name.slice(0, 200),
    color: '#2679e8',
    status: state,
    startTime: started,
    endTime: state === 'completed' ? end || started : null,
    createdAt: started,
    updatedAt: end || segments.at(-1)?.start || started,
    todoId: null,
    pauseReason: state === 'paused' ? 'manual' : null,
    segments,
    sessions,
    nextSessionIndex: sessions.length,
  };
}
export function fromLegacy(rows) {
  const doc = empty();
  for (const { id, kind, data: d } of Object.values(rows || {})) {
    if (kind === 'todo') {
      doc.todos.todos.push({
        id,
        text: d.text,
        notes: '',
        urgent: false,
        deadline: null,
        done: !!d.done,
        completedAt: d.done ? localDay(new Date(d.created)) : null,
        ...(d.deleted ? { deletedAt: iso(d.created) } : {}),
      });
    } else if (kind === 'focus' && !d.deleted) {
      doc.tracking.activities.push(focusRow(id, d.name, d.created, d.state, d.segments));
    }
  }
  return doc;
}
export function overlap(activities) {
  const spans = activities
    .flatMap((a) =>
      a.segments.map((s) => [Date.parse(s.start), s.end == null ? Infinity : Date.parse(s.end)]),
    )
    .filter(([a, b]) => b > a)
    .sort((a, b) => a[0] - b[0]);
  return (
    activities.filter((a) => a.status === 'running').length > 1 ||
    spans.some(([a], i) => i > 0 && a < spans[i - 1][1])
  );
}
// Offline devices can start independently. The next start closes an overlapping
// earlier interval. Both matter identities, notes and original backups survive.
export function resolveOverlaps(input) {
  const activities = clone(input);
  const spans = activities.flatMap((activity) =>
    activity.sessions.flatMap((session) =>
      session.segments.map((part) => ({ activity, session, part })),
    ),
  );
  spans.sort(
    (a, b) =>
      Date.parse(a.part.start) - Date.parse(b.part.start) ||
      a.activity.id.localeCompare(b.activity.id),
  );
  for (let i = 1; i < spans.length; i++) {
    const prev = spans[i - 1],
      cut = spans[i].part.start;
    if ((prev.part.end ? Date.parse(prev.part.end) : Infinity) <= Date.parse(cut)) continue;
    prev.part.end = cut;
    if (prev.session.segments.at(-1) === prev.part) prev.session.endTime = cut;
    if (
      prev.activity.status === 'running' &&
      prev.activity.sessions.every((s) => s.endTime !== null)
    ) {
      prev.activity.status = 'paused';
      prev.activity.pauseReason = 'sync';
      prev.activity.updatedAt = cut;
    }
  }
  for (const activity of activities)
    activity.segments = activity.sessions
      .flatMap((s) => s.segments)
      .sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  return activities;
}
// Related activity sessions/segments form one record. Conflict copies are
// persisted by the adapter before selecting the already-committed cloud value.
export function merge(base, local, remote) {
  let conflict = false;
  function pick(b, l, r) {
    if (equal(l, b) || equal(l, r)) return r;
    if (equal(r, b)) return l;
    conflict = true;
    return r;
  }
  function mergeTodo(b, l, r) {
    if (!b || !l || !r) return pick(b, l, r);
    const fields = new Set([...Object.keys(b), ...Object.keys(l), ...Object.keys(r)]);
    const completion = (t) => [t.done, t.completedAt];
    const [done, completedAt] = pick(completion(b), completion(l), completion(r));
    fields.delete('done');
    fields.delete('completedAt');
    const entries = [...fields].map((field) => [field, pick(b[field], l[field], r[field])]);
    return {
      ...Object.fromEntries(entries.filter(([, value]) => value !== undefined)),
      done,
      completedAt,
    };
  }
  function list(b, l, r, mergeRow = pick) {
    const maps = [b, l, r].map((arr) => new Map(arr.map((v) => [v.id, v])));
    const ids = new Set([...r, ...l].map((v) => v.id));
    return [...ids]
      .map((id) => mergeRow(...maps.map((m) => m.get(id))))
      .filter((v) => v !== undefined);
  }
  const d = clone(remote);
  for (const [k, f] of [
    ['tracking', 'activities'],
    ['tracking', 'trash'],
    ['todos', 'todos'],
    ['todos', 'archive'],
    ['recurrences', 'templates'],
  ])
    d[k][f] = list(base[k][f], local[k][f], remote[k][f], k === 'todos' ? mergeTodo : pick);
  if (overlap(d.tracking.activities)) {
    conflict = true;
    d.tracking.activities = resolveOverlaps(d.tracking.activities);
  }
  for (const key of ['preferredPlant', 'goalMinutes'])
    d.growth[key] = pick(base.growth[key], local.growth[key], remote.growth[key]);
  d.growth.days = Object.fromEntries(
    [...new Set([...Object.keys(local.growth.days), ...Object.keys(remote.growth.days)])]
      .map((day) => [
        day,
        pick(base.growth.days[day], local.growth.days[day], remote.growth.days[day]),
      ])
      .filter(([, v]) => v !== undefined),
  );
  return { doc: d, conflict };
}
export function overnightFocus(doc, now = Date.now()) {
  const activity = doc.tracking.activities.find((a) => a.status === "running");
  if (!activity) return null;
  const dayEnd = new Date(activity.segments.at(-1).start);
  dayEnd.setHours(24, 0, 0, 0);
  return +dayEnd <= now ? { activity, dayEnd: +dayEnd } : null;
}

export function stopFocus(activity, at, finish, reason = "manual") {
  const time = new Date(at).toISOString();
  for (const session of activity.sessions) {
    if (session.endTime) continue;
    session.endTime = time;
    for (const part of session.segments) part.end ??= time;
  }
  activity.segments = activity.sessions.flatMap((session) => session.segments);
  activity.status = finish ? "completed" : "paused";
  activity.updatedAt = time;
  activity.endTime = finish ? time : null;
  activity.pauseReason = finish ? null : reason;
}

export function pauseOvernight(doc, now = Date.now()) {
  const expired = overnightFocus(doc, now);
  if (!expired) return false;
  stopFocus(expired.activity, expired.dayEnd, false, "day-rollover");
  return true;
}

export function investment(doc, from, to, now = Date.now()) {
  return doc.tracking.activities.reduce(
    (sum, a) =>
      sum +
      a.segments.reduce(
        (n, s) =>
          n +
          Math.max(
            0,
            Math.min(s.end ? Date.parse(s.end) : now, to) - Math.max(from, Date.parse(s.start)),
          ),
        0,
      ),
    0,
  );
}

export function randomId() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-');
}
