const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const { compileFunction } = require("node:vm");
const { EventEmitter } = require("node:events");
const { translate } = require("../app/i18n");

const tr = (text, values) => translate("en", text, values);
const noop = () => {};

test("review panel handles non-function listen and main omits listen without voice", async (t) => {
  const ipcMain = Object.assign(new EventEmitter(), { handle: noop });
  const panels = [];
  const area = { x: 0, y: 0, width: 1000, height: 800 };
  const electron = {
    ipcMain,
    app: { requestSingleInstanceLock: () => false, quit: noop, on: noop },
    globalShortcut: { register: () => true, unregister: noop },
    screen: { getPrimaryDisplay: () => ({ bounds: area, workArea: area }) },
    BrowserWindow: function () {
      const sent = [];
      const webContents = Object.assign(new EventEmitter(), {
        mainFrame: {},
        setWindowOpenHandler: noop,
        send: (ch, data) => sent.push([ch, data]),
      });
      const panel = Object.assign(new EventEmitter(), {
        sent,
        webContents,
        isDestroyed: () => !!panel.destroyed,
        getBounds: () => ({ x: 0, y: 0, width: 352, height: 200 }),
        setBounds: noop,
        setContentProtection: noop,
        setAlwaysOnTop: noop,
        setVisibleOnAllWorkspaces: noop,
        showInactive: () => (panel.shown = true),
        loadFile: () => Promise.resolve(),
        destroy: () => (panel.destroyed = true),
      });
      return (panels.push(panel), panel);
    },
  };
  const stub = (id, exports) => {
    const prev = require.cache[id];
    require.cache[id] = { loaded: true, exports };
    t.after(() =>
      prev ? (require.cache[id] = prev) : delete require.cache[id],
    );
  };
  const reviewId = require.resolve("../app/controls/review");
  stub(require.resolve("electron"), electron);
  delete require.cache[reviewId];
  t.after(() => delete require.cache[reviewId]);
  const review = require("../app/controls/review");
  const seen = [];
  const driver = { active: () => "editor" };
  const mocks = {
    electron,
    "./native": driver,
    "./linux": { linux: () => driver },
    "./updates": { Updates: class {} },
    "./controls/platform": { platformAccess: () => ({ close: noop }) },
    "./controls/front": { frontApp: () => null },
    "./controls/review": {
      ...review,
      approve: (p, fn, o) => (seen.push(o), review.approve(p, fn, o)),
    },
  };
  const mainId = require.resolve("../app/main");
  const { guard } = compileFunction(
    readFileSync(mainId, "utf8") +
      `\nconfig={reviewMode:"all"};bar={isDestroyed:()=>false,isFocused:()=>false,webContents:{send(){}}};visibility={review(){}};return{guard};`,
    ["require", "process"],
    { filename: mainId },
  )((n) => mocks[n] ?? createRequire(mainId)(n), {
    platform: "linux",
    env: {},
    argv: [],
  });
  const step = { action: "press", text: "enter" };
  const ev = (p) => ({
    sender: p.webContents,
    senderFrame: p.webContents.mainFrame,
  });
  for (const [label, start] of [
    [
      "main",
      (s) => guard.approve({ step, frame: "f", kind: "send", signal: s }),
    ],
    [
      "false",
      (s) =>
        review.approve({ step, frame: "f", kind: "send", signal: s }, tr, {
          listen: false,
          globalKeys: false,
        }),
    ],
    [
      "true",
      (s) =>
        review.approve({ step, frame: "f", kind: "send", signal: s }, tr, {
          listen: true,
          globalKeys: false,
        }),
    ],
  ]) {
    const c = new AbortController();
    const pending = start(c.signal);
    await new Promise(setImmediate);
    try {
      const panel = panels.at(-1);
      if (label === "main") assert.equal(seen[0].listen, undefined);
      ipcMain.emit("opensky:painted", ev(panel), 180);
      assert.equal(panel.shown, true);
      assert.equal(
        panel.sent.find(([ch]) => ch === "proposal")[1].spoken,
        false,
      );
    } finally {
      c.abort();
    }
    assert.equal(await pending, false);
  }
  let closed = false,
    heard;
  const ok = review.approve(
    { step, frame: "f", kind: "send", signal: new AbortController().signal },
    tr,
    {
      globalKeys: false,
      listen: (opts) => ((heard = opts), { close: () => (closed = true) }),
    },
  );
  await Promise.resolve();
  ipcMain.emit("opensky:painted", ev(panels.at(-1)), 180);
  ipcMain.emit("opensky:read", ev(panels.at(-1)));
  heard.answer(true);
  assert.equal(await ok, true);
  assert.equal(closed, true);
});
