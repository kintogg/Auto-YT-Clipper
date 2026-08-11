function stableFraction(value) {
  let hash = 2166136261;
  for (const character of String(value)) {
    hash ^= character.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) / 0x1_0000_0000;
}

export function selectRandomThirtyMinuteWindow(seed, durationSeconds) {
  const duration = Math.floor(Number(durationSeconds));
  const windowSeconds = 30 * 60;
  if (!Number.isFinite(duration) || duration <= windowSeconds) return null;
  const availableStart = duration - windowSeconds;
  const edgeMargin = Math.min(5 * 60, Math.floor(availableStart / 4));
  const firstStart = edgeMargin;
  const lastStart = Math.max(firstStart, availableStart - edgeMargin);
  const startSeconds = Math.floor(
    firstStart + stableFraction(seed) * (lastStart - firstStart + 1),
  );
  return {
    startSeconds,
    endSeconds: startSeconds + windowSeconds,
    liveFromStart: false,
  };
}
