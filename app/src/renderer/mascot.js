// Puts the mascot on the page and moves it between moods. brand/mascot.ts draws it; mascot.css animates each mood.
import { mascotArt } from './mascot-art.js';

const calm = matchMedia('(prefers-reduced-motion: reduce)');
const JOINTS = '.m-figure, .m-crown, .m-hand, .m-face';

// detail: 'medium' from about 64 px tall, 'small' for avatars, 'tiny' beside a line of small text.
// settled: hold the mood's pose without playing it, for a figure that records something already over.
export function mascot(state, { detail = 'small', settled = false } = {}) {
  if (!document.querySelector('.mascot-defs')) document.body.insertAdjacentHTML('afterbegin', mascotArt.defs);
  const host = document.createElement('span');
  host.className = 'mascot';
  host.dataset.detail = detail;
  host.setAttribute('aria-hidden', 'true');
  host.innerHTML = mascotArt.rig[detail];
  host.style.setProperty('--m-sync', `${-Math.round(performance.now())}ms`);
  if (state) host.dataset.state = state;
  if (settled) host.dataset.settled = '';
  return host;
}

// Change mood. Each joint eases from wherever it is into the new motion, so the figure never snaps.
export function mood(host, state) {
  if (host.dataset.state === state) return;
  const joints = calm.matches ? [] : [...host.querySelectorAll(JOINTS)];
  const from = joints.map((joint) => getComputedStyle(joint).transform);
  host.dataset.state = state;
  for (const [i, joint] of joints.entries()) {
    // Reading the style starts the new mood's own motion first. Without it, one frame is painted at the new pose.
    void getComputedStyle(joint).transform;
    joint.animate([{ transform: from[i], offset: 0 }], { duration: 260, easing: 'ease-out' });
  }
}

// Open the mouth once. Call it as words arrive and the figure talks in time with them.
export function speak(host) {
  const voice = host.querySelector('.m-voice');
  if (!voice || calm.matches || performance.now() - (host.spoke || 0) < 170) return;
  host.spoke = performance.now();
  const open = `scale(${0.8 + Math.random() * 0.3}, ${0.7 + Math.random() * 0.4})`;
  const timing = { duration: 180, easing: 'ease-in-out' };
  voice.animate([{ opacity: 1, transform: 'scale(0.6, 0.15)' }, { opacity: 1, transform: open }, { opacity: 1, transform: 'scale(0.6, 0.15)' }], timing);
  host.querySelector('.m-smile').animate([{ opacity: 0 }, { opacity: 0 }], timing);
}
