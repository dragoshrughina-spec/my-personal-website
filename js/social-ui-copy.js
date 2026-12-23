// Bind authored interface copy to a particular control. Never inspect user content.
const labels = new WeakMap();
export function uiLabel(node, render) {
  if (!node) return;
  if (typeof render !== 'function') {
    labels.delete(node);
    node.textContent = render;
    return;
  }
  const text = render();
  labels.set(node, { render, text });
  node.textContent = text;
}
export function refreshUiLabel(node) {
  const label = node && labels.get(node);
  // Another state might have replaced the label while a request was running.
  if (label && node.textContent === label.text) uiLabel(node, label.render);
}
