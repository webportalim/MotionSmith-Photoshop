// What the panel remembers between Photoshop sessions, in the plugin's localStorage.
const config = require("./config.js");

const KEY = "motionsmith";

function load() {
  try {
    return JSON.parse(localStorage.getItem(KEY)) || {};
  } catch (_) {
    return {}; // unreadable: start with the defaults
  }
}

const save = (state) => localStorage.setItem(KEY, JSON.stringify(state));

// Checks the settings fields and puts them into the config. Throws without changing anything.
function apply({ serverUrl, feather, context }) {
  const url = String(serverUrl).trim().replace(/\/+$/, "");
  if (!/^https?:\/\/[^/\s]+$/.test(url)) throw new Error("The server address must look like http://127.0.0.1:8188.");
  if (!Number.isInteger(feather) || feather < 0 || feather > 256) throw new Error("Feather must be a whole number from 0 to 256.");
  if (!(context >= 0 && context <= 200)) throw new Error("Context must be from 0 to 200.");
  config.serverUrl = url;
  config.feather = feather;
  config.crop.padRatio = context / 100;
}

module.exports = { apply, load, save };
