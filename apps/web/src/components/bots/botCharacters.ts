import type { BOT_CHARACTER_HUES } from "@stego-dev/contracts";
import { msg } from "gt-react";

import blue from "~/assets/bots/blue.webp";
import blueThumb from "~/assets/bots/blue-thumb.webp";
import orange from "~/assets/bots/orange.webp";
import orangeThumb from "~/assets/bots/orange-thumb.webp";
import green from "~/assets/bots/green.webp";
import greenThumb from "~/assets/bots/green-thumb.webp";
import purple from "~/assets/bots/purple.webp";
import purpleThumb from "~/assets/bots/purple-thumb.webp";
import pink from "~/assets/bots/pink.webp";
import pinkThumb from "~/assets/bots/pink-thumb.webp";
import yellow from "~/assets/bots/yellow.webp";
import yellowThumb from "~/assets/bots/yellow-thumb.webp";
import bean from "~/assets/bots/bean.webp";
import beanThumb from "~/assets/bots/bean-thumb.webp";
import mochi from "~/assets/bots/mochi.webp";
import mochiThumb from "~/assets/bots/mochi-thumb.webp";
import tall from "~/assets/bots/tall.webp";
import tallThumb from "~/assets/bots/tall-thumb.webp";
import toast from "~/assets/bots/toast.webp";
import toastThumb from "~/assets/bots/toast-thumb.webp";
import rice from "~/assets/bots/rice.webp";
import riceThumb from "~/assets/bots/rice-thumb.webp";
import cloud from "~/assets/bots/cloud.webp";
import cloudThumb from "~/assets/bots/cloud-thumb.webp";
import soft from "~/assets/bots/soft.webp";
import softThumb from "~/assets/bots/soft-thumb.webp";
import long from "~/assets/bots/long.webp";
import longThumb from "~/assets/bots/long-thumb.webp";
import flat from "~/assets/bots/flat.webp";
import flatThumb from "~/assets/bots/flat-thumb.webp";
import dino from "~/assets/bots/dino.webp";
import dinoThumb from "~/assets/bots/dino-thumb.webp";
import squareWalk from "~/assets/bots/square-walk.webp";
import squareWalkThumb from "~/assets/bots/square-walk-thumb.webp";
import roundWalk from "~/assets/bots/round-walk.webp";
import roundWalkThumb from "~/assets/bots/round-walk-thumb.webp";
import nap from "~/assets/bots/nap.webp";
import napThumb from "~/assets/bots/nap-thumb.webp";
import tallWalk from "~/assets/bots/tall-walk.webp";
import tallWalkThumb from "~/assets/bots/tall-walk-thumb.webp";
import beanWalk from "~/assets/bots/bean-walk.webp";
import beanWalkThumb from "~/assets/bots/bean-walk-thumb.webp";

export const botCharacters = [
  {
    hue: 223,
    src: blue,
    thumb: blueThumb,
    x: 65.53,
    y: 46.5,
    width: 52.08,
    markX: 77.8,
    markY: 13.8,
    ink: false,
    rest: 1,
    label: msg({ context: "bot character" })`Square`,
  },
  {
    hue: 21,
    src: orange,
    thumb: orangeThumb,
    x: 61.41,
    y: 42.86,
    width: 52.98,
    markX: 73.89,
    markY: 9.6,
    ink: false,
    rest: 3,
    label: msg({ context: "bot character" })`Round`,
  },
  {
    hue: 142,
    src: green,
    thumb: greenThumb,
    x: 61.55,
    y: 47.44,
    width: 51.55,
    markX: 73.7,
    markY: 15.08,
    ink: false,
    rest: 2,
    label: msg({ context: "bot character" })`Capsule`,
  },
  {
    hue: 258,
    src: purple,
    thumb: purpleThumb,
    x: 64.16,
    y: 44.94,
    width: 52.49,
    markX: 76.52,
    markY: 11.98,
    ink: false,
    rest: 4,
    label: msg({ context: "bot character" })`Gummy bear`,
  },
  {
    hue: 331,
    src: pink,
    thumb: pinkThumb,
    x: 59.54,
    y: 44.03,
    width: 48.6,
    markX: 70.99,
    markY: 13.51,
    ink: false,
    rest: 1,
    label: msg({ context: "bot character" })`Egg`,
  },
  {
    hue: 37,
    src: yellow,
    thumb: yellowThumb,
    x: 61.8,
    y: 39.84,
    width: 59.7,
    markX: 75.87,
    markY: 2.35,
    ink: true,
    rest: 3,
    label: msg({ context: "bot character" })`Flower`,
  },
  {
    hue: 201,
    src: bean,
    thumb: beanThumb,
    x: 60.66,
    y: 47.11,
    width: 52.22,
    markX: 72.96,
    markY: 14.33,
    ink: true,
    rest: 2,
    label: msg({ context: "bot character" })`Bean`,
  },
  {
    hue: 47,
    src: mochi,
    thumb: mochiThumb,
    x: 61.07,
    y: 48.81,
    width: 53.33,
    markX: 73.64,
    markY: 16.93,
    ink: true,
    rest: 14,
    label: msg({ context: "bot character" })`Mochi`,
  },
  {
    hue: 4,
    src: tall,
    thumb: tallThumb,
    x: 57.5,
    y: 39.22,
    width: 46.3,
    markX: 74.54,
    markY: 14.35,
    ink: false,
    rest: 8,
    label: msg({ context: "bot character" })`Tall`,
  },
  {
    hue: 26,
    src: toast,
    thumb: toastThumb,
    x: 62.11,
    y: 48.92,
    width: 51.09,
    markX: 74.15,
    markY: 17.36,
    ink: false,
    rest: 11,
    label: msg({ context: "bot character" })`Toast`,
  },
  {
    hue: 173,
    src: rice,
    thumb: riceThumb,
    x: 54.51,
    y: 54.42,
    width: 53.48,
    markX: 67.11,
    markY: 20.85,
    ink: false,
    rest: 5,
    label: msg({ context: "bot character" })`Rice ball`,
  },
  {
    hue: 273,
    src: cloud,
    thumb: cloudThumb,
    x: 60.15,
    y: 53.57,
    width: 54.5,
    markX: 82.29,
    markY: 20.03,
    ink: true,
    rest: 15,
    label: msg({ context: "bot character" })`Cloud`,
  },
  {
    hue: 216,
    src: soft,
    thumb: softThumb,
    x: 61.48,
    y: 46.03,
    width: 51.88,
    markX: 73.7,
    markY: 13.46,
    ink: false,
    rest: 22,
    label: msg({ context: "bot character" })`Softie`,
  },
  {
    hue: 230,
    src: long,
    thumb: longThumb,
    x: 70.15,
    y: 49.32,
    width: 46.67,
    markX: 81.15,
    markY: 20.02,
    ink: false,
    rest: 1,
    label: msg({ context: "bot character" })`Long`,
  },
  {
    hue: 31,
    src: flat,
    thumb: flatThumb,
    x: 62.18,
    y: 48.35,
    width: 48.96,
    markX: 73.71,
    markY: 17.62,
    ink: true,
    rest: 21,
    label: msg({ context: "bot character" })`Flat`,
  },
  {
    hue: 224,
    src: dino,
    thumb: dinoThumb,
    x: 71.88,
    y: 47.75,
    width: 43.71,
    markX: 82.18,
    markY: 20.31,
    ink: false,
    rest: 1,
    label: msg({ context: "bot character" })`Walking dinosaur`,
  },
  {
    hue: 222,
    src: squareWalk,
    thumb: squareWalkThumb,
    x: 67.14,
    y: 44.82,
    width: 50.07,
    markX: 78.94,
    markY: 13.38,
    ink: false,
    rest: 3,
    label: msg({ context: "bot character" })`Walking square`,
  },
  {
    hue: 20,
    src: roundWalk,
    thumb: roundWalkThumb,
    x: 64.19,
    y: 41.44,
    width: 50.79,
    markX: 76.15,
    markY: 9.55,
    ink: false,
    rest: 4,
    label: msg({ context: "bot character" })`Walking round`,
  },
  {
    hue: 42,
    src: nap,
    thumb: napThumb,
    x: 64.99,
    y: 51.04,
    width: 47.62,
    markX: 79.97,
    markY: 23.41,
    ink: true,
    rest: 15,
    label: msg({ context: "bot character" })`Napping mochi`,
  },
  {
    hue: 5,
    src: tallWalk,
    thumb: tallWalkThumb,
    x: 60.36,
    y: 37.97,
    width: 44.62,
    markX: 76.79,
    markY: 14.01,
    ink: false,
    rest: 8,
    label: msg({ context: "bot character" })`Walking tall`,
  },
  {
    hue: 200,
    src: beanWalk,
    thumb: beanWalkThumb,
    x: 63.95,
    y: 45.77,
    width: 47.5,
    markX: 75.14,
    markY: 15.95,
    ink: true,
    rest: 2,
    label: msg({ context: "bot character" })`Walking bean`,
  },
] as const satisfies ReadonlyArray<{
  readonly hue: (typeof BOT_CHARACTER_HUES)[number];
  readonly [key: string]: unknown;
}>;

const legacyCharacters = botCharacters.slice(0, 6);

/** Hues wrap, so the closest of the original six answers for any legacy stored value. */
export function botCharacter(hue: number): (typeof botCharacters)[number] {
  const exact = botCharacters.find((character) => character.hue === hue);
  if (exact) return exact;
  const distance = (angle: number) => Math.abs(((angle - hue + 540) % 360) - 180);
  return legacyCharacters.reduce((best, character) =>
    distance(character.hue) < distance(best.hue) ? character : best,
  );
}
