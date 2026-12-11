import { domain, empty, focusRow, investment, localDay } from "./model.js";
import { exchange, login, refresh, request } from "./cloud.js";
import { get, set, frame, edit, apply, backups } from "./storage.js";
const $ = (id) => document.getElementById(id),
  uid = () => crypto.randomUUID();
let session,
  scope,
  doc = empty(),
  syncing = false;
const status = (s) => ($("status").textContent = s);
async function reloadScope() {
  session = await get("session");
  scope = session?.user.id || "local";
  await reload();
}
async function reload() {
  const owner = scope,
    state = await frame(owner);
  if (scope === owner) {
    doc = state.doc;
    render();
  }
}
function fail(e) {
  status(String(e).slice(0, 200));
}
const changes = new BroadcastChannel("catch-v2");
changes.onmessage = () => reloadScope().catch(fail);
async function change(fn) {
  const owner = scope;
  await edit(owner, fn);
  changes.postMessage("data");
  await reload();
  void sync();
}
async function sync() {
  if (syncing || !session) return;
  if (!navigator.onLine) {
    status("离线，更改已保存在此设备");
    return;
  }
  syncing = true;
  try {
    await navigator.locks.request("catch-mobile-account", async () => {
      const saved = await get("session");
      if (!saved || saved.user.id !== scope) return;
      const s = await refresh(saved);
      if (s !== saved) await set("session", s);
      let device = await get("v2-device");
      if (!device) {
        device = uid();
        await set("v2-device", device);
      }
      const owner = s.user.id;
      const result = await exchange({
        owner,
        device,
        read: () => frame(owner),
        apply: async (expected, doc, mark, backup) => {
          await apply(owner, expected, doc, mark, backup);
          changes.postMessage("data");
        },
        rpc: (name, args) =>
          request("/rest/v1/rpc/" + name, args, s.access_token),
      });
      status(result + " · " + new Date().toLocaleTimeString());
    });
  } catch (e) {
    status("同步待重试 · " + e.message.slice(0, 160));
  } finally {
    syncing = false;
    await reload();
  }
}
const fmt = (ms) => {
  const s = Math.floor(Math.max(0, ms) / 1000);
  return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60]
    .map((v) => String(v).padStart(2, "0"))
    .join(":");
};
const remaining = (d) =>
  d.tracking.activities.filter((a) => a.status !== "completed");
const active = (d) =>
  remaining(d).find((a) => a.status === "running") ||
  remaining(d).find((a) => a.id === $("activity").value) ||
  remaining(d)[0];
function render() {
  $("account").textContent = session?.user.email || "账户";
  const list = $("list");
  list.replaceChildren();
  for (const row of doc.todos.todos.filter((r) => !r.deletedAt)) {
    const div = document.createElement("div"),
      check = document.createElement("input"),
      text = document.createElement("span"),
      rename = document.createElement("button"),
      del = document.createElement("button");
    div.className = "item";
    check.type = "checkbox";
    check.checked = row.done;
    text.textContent = row.text;
    text.className = row.done ? "done" : "";
    rename.textContent = "修改";
    rename.onclick = () => {
      editingTodo = { id: row.id, owner: scope };
      $("todoTitle").value = row.text;
      $("todoEditor").showModal();
    };
    del.textContent = "删除";
    check.onchange = () =>
      change((d) => {
        const t = d.todos.todos.find((t) => t.id === row.id);
        t.done = check.checked;
        t.completedAt = t.done ? localDay() : null;
      }).catch(fail);
    del.onclick = () =>
      change((d) => {
        d.todos.todos.find((t) => t.id === row.id).deletedAt =
          new Date().toISOString();
      }).catch(fail);
    div.append(check, text, rename, del);
    list.append(div);
  }
  const picker = $("activity"),
    old = picker.value;
  picker.replaceChildren(
    ...remaining(doc).map(
      (a) =>
        new Option(
          a.name + (a.status === "running" ? " · 进行中" : " · 暂停"),
          a.id,
        ),
    ),
  );
  if (remaining(doc).some((a) => a.id === old)) picker.value = old;
  const a = active(doc);
  if (a) picker.value = a.id;
  picker.hidden = !a;
  const date = $("timelineDay").value || localDay(),
    from = +new Date(date + "T00:00:00"),
    next = new Date(from);
  next.setDate(next.getDate() + 1);
  const listHistory = $("records");
  listHistory.replaceChildren();
  const items = doc.tracking.activities
    .flatMap((a) =>
      a.sessions.flatMap((s) =>
        s.segments.map((part) => ({
          name: a.name,
          progress: s.progress,
          part,
        })),
      ),
    )
    .filter(
      ({ part }) =>
        Date.parse(part.start) < +next &&
        (part.end ? Date.parse(part.end) : Date.now()) >= from,
    )
    .sort((a, b) => Date.parse(b.part.start) - Date.parse(a.part.start));
  const time = (v) =>
    new Date(v).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  for (const { name, progress, part } of items) {
    const p = document.createElement("p");
    p.textContent =
      time(Math.max(from, Date.parse(part.start))) +
      " – " +
      (part.end ? time(Math.min(+next, Date.parse(part.end))) : "计时中") +
      " · " +
      name +
      (progress ? " · " + progress : "");
    listHistory.append(p);
  }
  if (!items.length) listHistory.textContent = "这一天还没有投入记录";
  const history = $("completed");
  history.replaceChildren();
  for (const a of doc.tracking.activities
    .filter((a) => a.status === "completed")
    .sort((a, b) => Date.parse(b.endTime) - Date.parse(a.endTime))) {
    const p = document.createElement("p");
    p.textContent =
      localDay(new Date(a.endTime)) + " · " + a.name + " · " + fmt(elapsed(a));
    history.append(p);
  }
  const day = doc.growth.days[localDay()];
  $("choose").disabled = !!day;
  $("species").disabled = !!day;
  $("species").value = day?.plant || doc.growth.preferredPlant;
  if (document.activeElement !== $("goal"))
    $("goal").value = doc.growth.goalMinutes ?? "";
  tick();
}
const elapsed = (a) =>
  a.segments.reduce(
    (n, s) =>
      n +
      Math.max(
        0,
        (s.end ? Date.parse(s.end) : Date.now()) - Date.parse(s.start),
      ),
    0,
  );
let celebrating = false;
function tick() {
  const a = active(doc);
  $("clock").textContent = fmt(a ? elapsed(a) : 0);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const ms = investment(doc, +today, Date.now());
  const goal = doc.growth.goalMinutes,
    ratio = ms / ((goal || 60) * 60000),
    stage = [0.1, 0.3, 0.6, 1].filter((x) => ratio >= x).length;
  $("total").textContent = Math.floor(ms / 60000) + " 分钟";
  $("goalLabel").textContent = goal
    ? "每日目标 " + goal + " 分钟"
    : "每日目标已关闭";
  $("progress").max = goal || 60;
  $("progress").value = ms / 60000;
  const day = doc.growth.days[localDay()],
    plant = day?.plant || doc.growth.preferredPlant,
    style = $("plant").style;
  const sprout = plant === "sprout",
    col = sprout
      ? [0, 8, 17, 26, 35][stage]
      : (["corn", "strawberry"].includes(plant)
          ? [5, 4, 3, 2, 1]
          : [11, 10, 9, 8, 7])[stage];
  style.backgroundImage =
    "url(./assets/" +
    (sprout
      ? "sprout/growing-plant-sprite.png"
      : "plants/Crop_Spritesheet.png") +
    ")";
  style.backgroundSize = sprout ? "4880px 80px" : "960px 800px";
  style.backgroundPosition =
    -80 * col +
    "px " +
    -80 * ({ tulip: 1, sunflower: 9, corn: 9, strawberry: 6 }[plant] || 0) +
    "px";
  if (day && !day.celebratedAt && goal && ratio >= 1 && !celebrating) {
    celebrating = true;
    change((d) => {
      const row = d.growth.days[localDay()];
      if (row && !row.celebratedAt && d.growth.goalMinutes === goal) {
        row.celebratedAt = new Date().toISOString();
        row.goalOnCelebration = goal;
      }
    })
      .catch(fail)
      .finally(() => {
        celebrating = false;
      });
  }
}
let editingTodo;
$("cancelTodoEdit").onclick = () => $("todoEditor").close();
$("saveTodoEdit").onsubmit = (event) => {
  event.preventDefault();
  const title = $("todoTitle").value.trim();
  if (!title) return $("todoTitle").focus();
  if (editingTodo?.owner !== scope) return $("todoEditor").close();
  const { id } = editingTodo;
  change((d) => {
    const todo = d.todos.todos.find((row) => row.id === id && !row.deletedAt);
    if (!todo) throw Error("待办已移除");
    todo.text = title;
  }).then(() => $("todoEditor").close()).catch((error) => {
    $("todoEditor").close();
    fail(error);
  });
};
$("add").onsubmit = (e) => {
  e.preventDefault();
  const text = $("task").value.trim();
  if (text)
    change((d) =>
      d.todos.todos.unshift({
        id: uid(),
        text,
        done: false,
        urgent: false,
        deadline: null,
        completedAt: null,
        notes: "",
      }),
    )
      .then(() => ($("task").value = ""))
      .catch(fail);
};
$("start").onclick = () =>
  change((d) => {
    const name = $("focusName").value.trim(),
      a = active(d),
      now = Date.now(),
      stamp = new Date(now).toISOString();
    if (a?.status === "running") throw Error("请先暂停当前事项");
    if (name) {
      d.tracking.activities.unshift(
        focusRow(uid(), name, now, "running", [{ start: now, end: null }]),
      );
      return;
    }
    if (!a) throw Error("请输入事项名称");
    if (a.segments.at(-1)?.end && Date.parse(a.segments.at(-1).end) > now)
      throw Error("请检查设备时间");
    const segment = { start: stamp, end: null };
    a.segments.push(segment);
    a.sessions.push({
      id: a.id + ":" + a.nextSessionIndex++,
      startTime: stamp,
      endTime: null,
      segments: [segment],
      progress: "",
    });
    a.status = "running";
    a.updatedAt = stamp;
    a.pauseReason = null;
  })
    .then(() => ($("focusName").value = ""))
    .catch(fail);
function stop(finish) {
  return change((d) => {
    const a = active(d);
    if (!a || (!finish && a.status === "paused")) return;
    const t = new Date(
      Math.max(
        Date.now(),
        Date.parse(
          a.segments.at(-1)?.end || a.segments.at(-1)?.start || a.startTime,
        ),
      ),
    ).toISOString();
    for (const s of a.sessions)
      if (!s.endTime) {
        s.endTime = t;
        for (const part of s.segments) part.end ??= t;
      }
    a.segments = a.sessions.flatMap((s) => s.segments);
    a.status = finish ? "completed" : "paused";
    a.updatedAt = t;
    a.endTime = finish ? t : null;
    a.pauseReason = finish ? null : "manual";
  });
}
$("pause").onclick = () => stop(false).catch(fail);
$("finish").onclick = () => stop(true).catch(fail);
$("activity").onchange = tick;
$("timelineDay").value = localDay();
$("timelineDay").onchange = render;
$("choose").onclick = () =>
  change((d) => {
    const key = localDay();
    if (d.growth.days[key]) throw Error("今天已经选定植物");
    const plant = $("species").value;
    d.growth.preferredPlant = plant;
    d.growth.days[key] = {
      plant,
      chosenAt: new Date().toISOString(),
      celebratedAt: null,
      goalOnCelebration: null,
    };
  }).catch(fail);
$("saveGoal").onclick = () => {
  if (!$("goal").reportValidity()) return;
  const minutes = $("goal").value ? Number($("goal").value) : null;
  change((d) => (d.growth.goalMinutes = minutes)).catch(fail);
};
for (const b of document.querySelectorAll("nav button"))
  b.onclick = () => {
    for (const x of document.querySelectorAll("nav button")) {
      x.classList.toggle("active", x === b);
      $(x.dataset.page).hidden = x !== b;
    }
  };
document.querySelector("nav button").click();
async function auth(signup) {
  await navigator.locks.request("catch-mobile-account", async () => {
    const s = await login($("email").value.trim(), $("password").value, signup);
    if (!s.access_token) {
      status("请检查邮箱并确认账户");
      return;
    }
    await set("session", s);
    await reloadScope();
    changes.postMessage("account");
  });
  $("password").value = "";
  $("login").close();
  void sync();
}
$("account").onclick = () => $("login").showModal();
$("close").onclick = () => $("login").close();
$("auth").onsubmit = (e) => {
  e.preventDefault();
  auth(false).catch((e) => {
    $("login").close();
    fail(e);
  });
};
$("signup").onclick = () => {
  if ($("auth").reportValidity())
    auth(true).catch((e) => {
      $("login").close();
      fail(e);
    });
};
$("logout").onclick = () =>
  navigator.locks
    .request("catch-mobile-account", async () => {
      await set("session", null);
      await reloadScope();
      changes.postMessage("account");
      $("login").close();
      status("本地模式");
    })
    .catch(fail);
$("export").onclick = async () => {
  const data = {
    account: scope,
    current: domain(doc),
    backups: await backups(scope),
  };
  const url = URL.createObjectURL(
      new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
    ),
    a = document.createElement("a");
  a.href = url;
  a.download = "Catch-" + localDay() + ".json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
};
await reloadScope();
window.addEventListener("online", sync);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    void reloadScope().then(sync);
  }
});
setInterval(sync, 15000);
setInterval(tick, 1000);
void sync();
if ("serviceWorker" in navigator)
  navigator.serviceWorker.register("./sw.js").catch(fail);
