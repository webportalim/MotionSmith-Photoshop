const config = require("../config.js");
const { unpackPreview } = require("./protocol.js");

const RETRY_MS = 3000;

// Keeps one /ws connection open for the panel's lifetime. The same clientId is used after a
// reconnect, so ComfyUI keeps sending this panel's messages. Returns a function that connects
// again, for a changed server address.
function connect(clientId, { onOpen, onClose, onMessage, onPreview }) {
  let socket;

  function open() {
    socket = new WebSocket(config.serverUrl.replace("http", "ws") + "/ws?clientId=" + clientId);
    socket.binaryType = "arraybuffer";
    let ended = false;
    const end = () => {
      if (ended) return;
      ended = true;
      onClose();
      setTimeout(open, RETRY_MS);
    };
    socket.onopen = onOpen;
    socket.onmessage = (event) => {
      if (typeof event.data === "string") {
        onMessage(JSON.parse(event.data));
      } else {
        const preview = unpackPreview(event.data);
        if (preview) onPreview(preview);
      }
    };
    socket.onerror = end;
    socket.onclose = end;
  }

  open();
  return () => socket.close();
}

module.exports = { connect };
