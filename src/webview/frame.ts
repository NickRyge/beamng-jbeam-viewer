// Render on demand. The animation loop draws only when something may have changed: an input event,
// a host message, a resize, a texture arriving, a skin change, a moving camera or blinking markers.
// An idle view draws nothing, so the GPU can rest (drawing every frame made it whine in a 1 s on/off pulse).

let frames = 2;

/** Draw the next frames. Two, so a change made while the first one is drawn still shows. */
export function invalidate(): void {
  frames = 2;
}

/** For the loop: whether this frame should draw (counts down). */
export function takeFrame(): boolean {
  if (frames <= 0) return false;
  frames--;
  return true;
}
