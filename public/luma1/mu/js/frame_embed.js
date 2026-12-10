// For pages the Luma Tools page (luma1/index.html) shows in a tab's iframe in Luma-Mu mode:
// the Advanced page and the MIDI Editor. Marks the page as embedded (<html class="embedded">) and
// reports its content's height as it changes, so the frame shows all of it and the app's page
// scrolls as one. postMessage, as file:// pages are separate origins:  {lumaFrame:'height', height}
(function () {
  if (window.parent === window) return;
  document.documentElement.classList.add('embedded');
  const target = location.protocol === 'file:' ? '*' : location.origin;
  // The bottom of the lowest element in the body (not the body's own height: luma.css gives the
  // body a minimum height of the window, which here is the frame)
  const contentHeight = () => {
    let bottom = 0;
    for (const el of document.body.children) {
      if (el.tagName === 'SCRIPT' || el.tagName === 'TEMPLATE' || el.tagName === 'DIALOG') continue;
      const rect = el.getBoundingClientRect();
      if (rect.height) bottom = Math.max(bottom, rect.bottom + parseFloat(getComputedStyle(el).marginBottom || 0));
    }
    return Math.ceil(bottom + window.scrollY + 16);
  };
  let last = 0;
  const send = () => {
    const height = contentHeight();
    if (height === last) return;
    last = height;
    window.parent.postMessage({ lumaFrame: 'height', height }, target);
  };
  window.addEventListener('load', () => {
    const observer = new ResizeObserver(send);
    for (const el of document.body.children) observer.observe(el);
    send();
  });
})();
