// When the person was in a window of this profile last. It decides where a script starts that names no profile. Only kept
// in memory: tabctl writes down nothing of what the person does.
import type { Channel } from './channel.ts';

export function whenLastHere(channel: Channel): () => Promise<number> {
  let last = 0;
  channel.onEvent((event) => {
    if (event.on === 'front') last = Date.now();
  });
  return async () => {
    // Vivaldi says nothing when the person comes back to the window of this profile that they had left.
    if ((await channel.ask('hello', {})).front) last = Date.now();
    return last;
  };
}
