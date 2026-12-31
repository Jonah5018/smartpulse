import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, "..", "..", "..");
const webDir = path.join(repoRoot, "apps", "web");
const androidResDir = path.join(
  repoRoot,
  "apps",
  "mobile",
  "android",
  "app",
  "src",
  "main",
  "res",
);

const require = createRequire(path.join(webDir, "package.json"));
const sharp = require("sharp");

// Full square emblem SVG (deep navy #0B1220, electric cyan #00D4FF, emerald #10B981)
const FULL_ICON_SVG = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" fill="none">
  <defs>
    <linearGradient id="bg" x1="48" y1="32" x2="464" y2="480" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#111F38" />
      <stop offset="100%" stop-color="#0B1220" />
    </linearGradient>
    <linearGradient id="pulse" x1="88" y1="320" x2="416" y2="120" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#00D4FF" />
      <stop offset="68%" stop-color="#00D4FF" />
      <stop offset="100%" stop-color="#10B981" />
    </linearGradient>
  </defs>
  <rect x="0" y="0" width="512" height="512" rx="112" fill="url(#bg)" />
  <rect x="12" y="12" width="488" height="488" rx="102" stroke="#1E3A5F" stroke-width="10" />
  <line x1="144" y1="208" x2="144" y2="392" stroke="#1E4B75" stroke-width="16" stroke-linecap="round" />
  <rect x="124" y="248" width="40" height="88" rx="11" fill="#1E4B75" fill-opacity="0.72" />
  <line x1="248" y1="176" x2="248" y2="376" stroke="#1A3B5C" stroke-width="16" stroke-linecap="round" />
  <rect x="228" y="224" width="40" height="80" rx="11" fill="#1A3B5C" fill-opacity="0.78" />
  <line x1="360" y1="120" x2="360" y2="360" stroke="#10B981" stroke-opacity="0.42" stroke-width="16" stroke-linecap="round" />
  <rect x="340" y="168" width="40" height="120" rx="11" fill="#10B981" fill-opacity="0.30" />
  <path d="M88 316H156L204 220L260 352L328 196L408 128" stroke="url(#pulse)" stroke-width="34" stroke-linecap="round" stroke-linejoin="round" />
  <path d="M348 124L412 120L406 184" stroke="#10B981" stroke-width="30" stroke-linecap="round" stroke-linejoin="round" />
  <circle cx="328" cy="196" r="18" fill="#00D4FF" />
</svg>`);

// Round emblem SVG
const ROUND_ICON_SVG = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" fill="none">
  <defs>
    <linearGradient id="bg" x1="48" y1="32" x2="464" y2="480" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#111F38" />
      <stop offset="100%" stop-color="#0B1220" />
    </linearGradient>
    <linearGradient id="pulse" x1="104" y1="320" x2="408" y2="128" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#00D4FF" />
      <stop offset="68%" stop-color="#00D4FF" />
      <stop offset="100%" stop-color="#10B981" />
    </linearGradient>
  </defs>
  <circle cx="256" cy="256" r="256" fill="url(#bg)" />
  <circle cx="256" cy="256" r="244" stroke="#1E3A5F" stroke-width="10" />
  <line x1="154" y1="212" x2="154" y2="380" stroke="#1E4B75" stroke-width="14" stroke-linecap="round" />
  <rect x="136" y="250" width="36" height="80" rx="10" fill="#1E4B75" fill-opacity="0.72" />
  <line x1="250" y1="184" x2="250" y2="366" stroke="#1A3B5C" stroke-width="14" stroke-linecap="round" />
  <rect x="232" y="228" width="36" height="74" rx="10" fill="#1A3B5C" fill-opacity="0.78" />
  <line x1="352" y1="136" x2="352" y2="354" stroke="#10B981" stroke-opacity="0.42" stroke-width="14" stroke-linecap="round" />
  <rect x="334" y="180" width="36" height="108" rx="10" fill="#10B981" fill-opacity="0.30" />
  <path d="M106 312H166L210 224L262 344L324 202L396 140" stroke="url(#pulse)" stroke-width="32" stroke-linecap="round" stroke-linejoin="round" />
  <path d="M340 138L400 134L394 194" stroke="#10B981" stroke-width="28" stroke-linecap="round" stroke-linejoin="round" />
  <circle cx="324" cy="202" r="16" fill="#00D4FF" />
</svg>`);

// Adaptive icon foreground (transparent background, artwork strictly within 66/108 center safe zone)
const FOREGROUND_ICON_SVG = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 432 432" fill="none">
  <defs>
    <linearGradient id="pulse" x1="108" y1="246" x2="298" y2="136" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#00D4FF" />
      <stop offset="68%" stop-color="#00D4FF" />
      <stop offset="100%" stop-color="#10B981" />
    </linearGradient>
  </defs>
  <line x1="142" y1="182" x2="142" y2="290" stroke="#1E4B75" stroke-width="10" stroke-linecap="round" />
  <rect x="130" y="206" width="24" height="52" rx="6" fill="#1E4B75" fill-opacity="0.72" />
  <line x1="204" y1="164" x2="204" y2="280" stroke="#1A3B5C" stroke-width="10" stroke-linecap="round" />
  <rect x="192" y="192" width="24" height="48" rx="6" fill="#1A3B5C" fill-opacity="0.78" />
  <line x1="270" y1="130" x2="270" y2="272" stroke="#10B981" stroke-opacity="0.42" stroke-width="10" stroke-linecap="round" />
  <rect x="258" y="158" width="24" height="72" rx="6" fill="#10B981" fill-opacity="0.30" />
  <path d="M108 246H148L176 190L210 268L250 176L298 136" stroke="url(#pulse)" stroke-width="20" stroke-linecap="round" stroke-linejoin="round" />
  <path d="M262 134L300 132L297 170" stroke="#10B981" stroke-width="18" stroke-linecap="round" stroke-linejoin="round" />
  <circle cx="250" cy="176" r="10.5" fill="#00D4FF" />
</svg>`);

const ANDROID_DENSITIES = [
  { name: "mipmap-mdpi", launcher: 48, foreground: 108 },
  { name: "mipmap-hdpi", launcher: 72, foreground: 162 },
  { name: "mipmap-xhdpi", launcher: 96, foreground: 216 },
  { name: "mipmap-xxhdpi", launcher: 144, foreground: 324 },
  { name: "mipmap-xxxhdpi", launcher: 192, foreground: 432 },
];

/**
 * Packs PNG images (16, 32, 48 px) into a standard multi-resolution ICO file.
 */
function packPngIco(frames) {
  const headerSize = 6;
  const dirEntrySize = 16;
  const dataOffsetStart = headerSize + dirEntrySize * frames.length;
  const totalSize =
    dataOffsetStart + frames.reduce((sum, f) => sum + f.png.length, 0);

  const out = Buffer.alloc(totalSize);
  out.writeUInt16LE(0, 0); // Reserved
  out.writeUInt16LE(1, 2); // Type = 1 (ICO)
  out.writeUInt16LE(frames.length, 4);

  let offset = dataOffsetStart;
  frames.forEach((frame, index) => {
    const entryOffset = headerSize + index * dirEntrySize;
    out.writeUInt8(frame.size >= 256 ? 0 : frame.size, entryOffset);
    out.writeUInt8(frame.size >= 256 ? 0 : frame.size, entryOffset + 1);
    out.writeUInt8(0, entryOffset + 2); // Color palette
    out.writeUInt8(0, entryOffset + 3); // Reserved
    out.writeUInt16LE(1, entryOffset + 4); // Color planes
    out.writeUInt16LE(32, entryOffset + 6); // Bits per pixel
    out.writeUInt32LE(frame.png.length, entryOffset + 8);
    out.writeUInt32LE(offset, entryOffset + 12);
    frame.png.copy(out, offset);
    offset += frame.png.length;
  });

  return out;
}

async function main() {
  // 1. Android launcher + round + adaptive foreground icons across all densities
  for (const density of ANDROID_DENSITIES) {
    const dir = path.join(androidResDir, density.name);
    fs.mkdirSync(dir, { recursive: true });

    await sharp(FULL_ICON_SVG)
      .resize(density.launcher, density.launcher)
      .png({ compressionLevel: 9 })
      .toFile(path.join(dir, "ic_launcher.png"));

    await sharp(ROUND_ICON_SVG)
      .resize(density.launcher, density.launcher)
      .png({ compressionLevel: 9 })
      .toFile(path.join(dir, "ic_launcher_round.png"));

    await sharp(FOREGROUND_ICON_SVG)
      .resize(density.foreground, density.foreground)
      .png({ compressionLevel: 9 })
      .toFile(path.join(dir, "ic_launcher_foreground.png"));
  }

  // 2. Web apple-icon.png (180x180)
  await sharp(FULL_ICON_SVG)
    .resize(180, 180)
    .png({ compressionLevel: 9 })
    .toFile(path.join(webDir, "app", "apple-icon.png"));

  // 3. Web multi-resolution favicon.ico (16, 32, 48)
  const icoSizes = [16, 32, 48];
  const frames = await Promise.all(
    icoSizes.map(async (size) => ({
      size,
      png: await sharp(FULL_ICON_SVG)
        .resize(size, size)
        .png({ compressionLevel: 9 })
        .toBuffer(),
    })),
  );

  fs.writeFileSync(path.join(webDir, "app", "favicon.ico"), packPngIco(frames));

  console.log("Generated SmartPulse Android mipmaps, apple-icon.png, and favicon.ico.");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
