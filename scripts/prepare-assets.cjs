const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');
const toIco = require('png-to-ico');

(async () => {
  const root = path.resolve(__dirname, '..');
  const svg = path.join(root, 'assets', 'icon.svg');
  const png = path.join(root, 'assets', 'icon.png');
  const ico = path.join(root, 'assets', 'icon.ico');
  const iconOnly = path.join(root, 'assets', 'icon-only.png');
  await sharp(svg).resize(1024, 1024).png().toFile(png);
  await sharp(svg).resize(1024, 1024).png().toFile(iconOnly);
  const icoBuffer = await toIco(png);
  fs.writeFileSync(ico, icoBuffer);
  fs.mkdirSync(path.join(root, 'assets'), { recursive: true });
  await sharp(svg).resize(2732, 2732, { fit: 'contain', background: '#101126' })
    .png().toFile(path.join(root, 'assets', 'splash.png'));
  console.log('Prepared platform icons from the selected music-orbit SVG.');
})().catch(error => { console.error(error); process.exit(1); });