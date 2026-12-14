export function available(onHand, reserved) {
  return Math.max(0, onHand - reserved);
}
