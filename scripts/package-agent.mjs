// Completes dist-agent so it runs on the tablet on its own: module type, version, tablet files.
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

const { version } = JSON.parse(readFileSync("package.json", "utf8"));
writeFileSync(
  "dist-agent/package.json",
  `${JSON.stringify({ type: "module", version }, null, 2)}\n`,
);

if (existsSync("agent/tablet")) {
  cpSync("agent/tablet", "dist-agent/tablet", { recursive: true });
}

// Invisible mouse pointers. Many tablets report a mouse even with none attached, and Cage then
// draws a pointer in the middle of the page. kiosk-agent.service points Cage and Chromium here.
// The file is an Xcursor image of one transparent pixel (see `man Xcursor`), in 32-bit words.
const IMAGE = 0xfffd0002;
const SIZE = 24;
const words = [
  ...[0x72756358, 16, 0x10000, 1], // "Xcur", header size, version, number of images
  ...[IMAGE, SIZE, 28], // what is where: one image, at byte 28
  ...[36, IMAGE, SIZE, 1, 1, 1, 0, 0, 0], // its header: 1 by 1 pixel, hot spot 0,0, no delay
  0, // the pixel
];
const blank = Buffer.alloc(words.length * 4);
for (const [i, word] of words.entries()) blank.writeUInt32LE(word, i * 4);

// Every pointer a web page can ask for, and the older names that Cage and Chromium look for.
const NAMES = `default left_ptr context-menu help question_arrow pointer hand hand1 hand2 progress
  left_ptr_watch wait watch cell plus crosshair cross text xterm vertical-text alias dnd-link copy
  dnd-copy move dnd-move all-scroll fleur no-drop dnd-no-drop not-allowed crossed_circle grab
  openhand grabbing closedhand col-resize sb_h_double_arrow row-resize sb_v_double_arrow n-resize
  top_side e-resize right_side s-resize bottom_side w-resize left_side ne-resize top_right_corner
  nw-resize top_left_corner se-resize bottom_right_corner sw-resize bottom_left_corner ew-resize
  ns-resize nesw-resize nwse-resize zoom-in zoom-out`.split(/\s+/);
// Cage asks for the theme "default", Chromium for the desktop's, which is Adwaita on Debian.
for (const theme of ["default", "Adwaita"]) {
  const dir = `dist-agent/tablet/pointers/${theme}/cursors`;
  mkdirSync(dir, { recursive: true });
  for (const name of NAMES) writeFileSync(`${dir}/${name}`, blank);
}
