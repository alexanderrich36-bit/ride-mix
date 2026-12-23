/*
 * HANDOFF NOTES (for the next person or LLM)
 * WHY: the pure maths behind the touch controls (the length dial and the spring motion), kept out of the
 *   DOM so it can be tested. app.js draws; this file decides where things are.
 * DIAL: a 270 degree gauge that starts at the bottom left and ends at the bottom right, like a car
 *   gauge. Angles are in degrees, measured the way screens do (0 = right, 90 = down, clockwise).
 * SPRING: a critically damped spring, so values settle with a small overshoot instead of stopping dead.
 *   That overshoot is what makes the controls feel physical.
 * CHANGE: widen the length range or the snap step in DIAL.
 */

export const DIAL = { min: 10, max: 180, step: 5, startDeg: 135, sweepDeg: 270 };

// The dial's drawing: a w x h box (the svg viewBox), the gauge centred at (c, c) with radius r. The gauge
// centre is NOT the middle of the box: the bottom of a 270 degree gauge is empty, so the box is cut short
// (h is less than w). app.js draws from these numbers, and dialPointerAngle uses them to find the centre.
export const DIAL_VIEW = { w: 280, h: 236, c: 140, r: 100 };

// The invisible touch area. It MUST stay inside the drawing box. The svg is allowed to paint outside its
// box (overflow: visible, so the knob and numbers are not clipped), and an earlier hit circle with
// radius 140 spilled 44 units below the box and covered the 30/45/60/90 quick-length buttons, so taps
// on them landed on the dial instead. If you change DIAL_VIEW, a test checks this still holds.
export function dialHitBox(v = DIAL_VIEW) {
  return { x: 0, y: 0, width: v.w, height: v.h };
}

// Angle (degrees, 0 = right, 90 = down) from the gauge centre to a pointer position. `rect` is the svg's
// on-screen box. The centre sits at c/w across and c/h down that box, not at its middle, so using the
// middle made the value jump when a finger first touched the dial.
export function dialPointerAngle(rect, clientX, clientY, v = DIAL_VIEW) {
  const cx = rect.left + (rect.width * v.c) / v.w;
  const cy = rect.top + (rect.height * v.c) / v.h;
  return (Math.atan2(clientY - cy, clientX - cx) * 180) / Math.PI;
}

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

export function valueToAngle(v, d = DIAL) {
  const t = (v - d.min) / (d.max - d.min);
  return d.startDeg + d.sweepDeg * clamp(t, 0, 1);
}

// Pointer angle to a snapped value. `prev` stops the value from jumping from one end to the other
// when the finger crosses the gap at the bottom of the dial.
export function angleToValue(angleDeg, prev = null, d = DIAL) {
  const a = ((angleDeg % 360) + 360) % 360;
  let a2 = a >= d.startDeg ? a : a + 360;
  const end = d.startDeg + d.sweepDeg;
  if (a2 > end) {
    // The finger is in the gap at the bottom. Stay on whichever end it came from, so sliding through
    // the gap never wraps from the longest length to the shortest. With no history, take the nearer end.
    if (prev != null) return prev >= (d.min + d.max) / 2 ? d.max : d.min;
    const mid = (end + d.startDeg + 360) / 2;
    return a2 < mid ? d.max : d.min;
  }
  const v = d.min + ((a2 - d.startDeg) / d.sweepDeg) * (d.max - d.min);
  return clamp(Math.round(v / d.step) * d.step, d.min, d.max);
}

export function polar(cx, cy, r, deg) {
  const t = (deg * Math.PI) / 180;
  return [cx + r * Math.cos(t), cy + r * Math.sin(t)];
}

export function arcPath(cx, cy, r, fromDeg, toDeg) {
  const [x0, y0] = polar(cx, cy, r, fromDeg);
  const [x1, y1] = polar(cx, cy, r, toDeg);
  const large = toDeg - fromDeg > 180 ? 1 : 0;
  return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${r} ${r} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

// One step of a spring toward `target`. Returns the new { x, v }.
export function springStep({ x, v }, target, dt, { k = 170, c = 21 } = {}) {
  const a = -k * (x - target) - c * v;
  const nv = v + a * dt;
  return { x: x + nv * dt, v: nv };
}

// True once the spring is close enough to rest.
export const springDone = ({ x, v }, target, eps = 0.04) => Math.abs(x - target) < eps && Math.abs(v) < eps;
