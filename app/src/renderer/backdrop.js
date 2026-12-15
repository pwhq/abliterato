// The colour wash behind the first-run screens: the app icon's four colours as large soft lights that drift slowly.
// Drawn in CSS (backdrop.css), with no image or video file. The drift stops with the system's reduced-motion setting
// and while the window is hidden.
export function initBackdrop() {
  const host = document.getElementById('setupBackdrop');
  for (const tone of ['rose', 'violet', 'sky', 'mint']) host.append(Object.assign(document.createElement('i'), { className: `bd-blob bd-${tone}` }));
  host.append(Object.assign(document.createElement('i'), { className: 'bd-grain' }), Object.assign(document.createElement('i'), { className: 'bd-halo' }));
  const apply = () => {
    host.dataset.still = String(document.hidden);
  };
  document.addEventListener('visibilitychange', apply);
  apply();
}
