const { core } = require("photoshop");
const config = require("../config.js");

class Busy extends Error {}

// timeOut: seconds to keep trying while another modal is open.
async function runModal(commandName, task, timeOut = config.modalTimeOut) {
  try {
    return await core.executeAsModal(task, { commandName, timeOut });
  } catch (error) {
    if (error && error.number === 9) {
      throw new Busy("Photoshop is busy: finish the open dialog or command and try again.");
    }
    throw error;
  }
}

module.exports = { Busy, runModal };
