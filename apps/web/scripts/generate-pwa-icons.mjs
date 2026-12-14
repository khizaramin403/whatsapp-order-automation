import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const webRoot = path.resolve(__dirname, "..");
const brandFile = path.join(webRoot, "src", "config", "brand.ts");
const outDir = path.join(webRoot, "public", "icons");

function readBrandLetter() {
  const source = fs.readFileSync(brandFile, "utf-8");
  const match = source.match(/BRAND_NAME\s*=\s*["']([^"']+)["']/);
  const brandName = match ? match[1].trim() : "Your Brand";
  return (brandName[0] || "Y").toUpperCase();
}

function findBrowserExecutable() {
  const candidates = [
    process.env.PWA_ICON_BROWSER_PATH,
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error("No Chromium/Edge binary found to render PWA icons");
}

function buildIconHtml(size, letter, maskable) {
  const radius = maskable ? 0 : Math.round(size * 0.22);
  const borderWidth = maskable ? 0 : Math.max(2, Math.round(size * 0.02));
  const innerInset = maskable ? Math.round(size * 0.14) : 0;
  const innerSize = size - innerInset * 2;
  const innerRadius = Math.round(innerSize * 0.2);
  const fontSize = Math.round(innerSize * 0.54);

  return `<!doctype html>
<html>
  <body style="margin:0;padding:0;background:transparent;width:${size}px;height:${size}px;display:flex;align-items:center;justify-content:center;">
    <div style="
      width:${size}px;
      height:${size}px;
      border-radius:${radius}px;
      background:#10202D;
      display:flex;
      align-items:center;
      justify-content:center;
      box-sizing:border-box;
      border:${borderWidth}px solid #22394B;
    ">
      <div style="
        width:${innerSize}px;
        height:${innerSize}px;
        border-radius:${innerRadius}px;
        background:#1B2D3B;
        border:${Math.max(2, Math.round(size * 0.015))}px solid #C7A667;
        display:flex;
        align-items:center;
        justify-content:center;
        color:#C7A667;
        font-family: Georgia, 'Playfair Display', serif;
        font-weight: 600;
        font-size: ${fontSize}px;
        line-height: 1;
      ">${letter}</div>
    </div>
  </body>
</html>`;
}

async function main() {
  fs.mkdirSync(outDir, { recursive: true });
  const letter = readBrandLetter();
  const executablePath = findBrowserExecutable();

  const browser = await puppeteer.launch({
    executablePath,
    headless: true,
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-gpu"],
  });

  try {
    const specs = [
      { file: "icon-192.png", size: 192, maskable: false },
      { file: "icon-512.png", size: 512, maskable: false },
      { file: "icon-maskable-512.png", size: 512, maskable: true },
    ];

    for (const spec of specs) {
      const page = await browser.newPage();
      await page.setViewport({ width: spec.size, height: spec.size, deviceScaleFactor: 1 });
      await page.setContent(buildIconHtml(spec.size, letter, spec.maskable));
      await page.screenshot({
        path: path.join(outDir, spec.file),
        omitBackground: !spec.maskable,
      });
      await page.close();
      console.log(`Generated public/icons/${spec.file} (${spec.size}x${spec.size}, letter="${letter}")`);
    }
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error("Failed to generate PWA icons:", err);
  process.exit(1);
});
