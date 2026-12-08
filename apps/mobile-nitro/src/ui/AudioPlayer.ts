import { AudioPlayer, type AudioPlayerStatus } from "app-stegouikit";

export type { AudioPlayerStatus };

export function createAudioPlayer(): AudioPlayer {
  return new AudioPlayer();
}
