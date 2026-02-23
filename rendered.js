// renderer.js
const el = document.getElementById("logs");

function add(line) {
  const ts = new Date().toLocaleTimeString();
  el.textContent += `[${ts}] ${line}\n`;
  el.scrollTop = el.scrollHeight;
}

if (window.alphaPrint?.onLog) {
  window.alphaPrint.onLog(add);
} else {
  add("preload not available");
}