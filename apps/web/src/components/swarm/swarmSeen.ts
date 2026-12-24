// How far the owner has read each swarm's board, on this device.
const seenKey = (swarmId: string) => `t3code:bots:swarm-seen:${swarmId}`;

/** The number of the newest post read, or 0 for a board never opened. */
export function readSeenPost(swarmId: string): number {
  try {
    return Number(localStorage.getItem(seenKey(swarmId))) || 0;
  } catch {
    return 0;
  }
}

export function rememberSeenPost(swarmId: string, seq: number) {
  if (seq <= readSeenPost(swarmId)) return;
  try {
    localStorage.setItem(seenKey(swarmId), String(seq));
  } catch {}
}

export function forgetSeenPosts(swarmId: string) {
  try {
    localStorage.removeItem(seenKey(swarmId));
  } catch {}
}
