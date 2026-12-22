const test = require("node:test");
const assert = require("node:assert/strict");
const config = require("../../uxp-plugin/src/config.js");
const settings = require("../../uxp-plugin/src/settings.js");

test("settings are checked before they change the config", () => {
  const good = { serverUrl: " http://192.168.1.5:8188/ ", feather: 0, context: 50 };
  settings.apply(good);
  assert.deepEqual([config.serverUrl, config.feather, config.crop.padRatio], ["http://192.168.1.5:8188", 0, 0.5]);
  for (const bad of [{ serverUrl: "127.0.0.1:8188" }, { serverUrl: "" }, { feather: 1.5 }, { feather: NaN }, { context: -1 }, { context: NaN }]) {
    assert.throws(() => settings.apply({ ...good, feather: 9, ...bad }), JSON.stringify(bad));
  }
  assert.equal(config.feather, 0);
});

test("unreadable storage gives the defaults", () => {
  globalThis.localStorage = { getItem: () => "{broken" };
  assert.deepEqual(settings.load(), {});
});
