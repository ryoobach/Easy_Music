const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');
const toIco = require('png-to-ico');

(async () => {
  const root = path.resolve(__dirname, '..');
  const musicMark = path.join(root, 'assets', 'icon.svg');
  const ourMark = path.join(root, 'assets', 'our-icon.svg');
  const png = path.join(root, 'assets', 'icon.png');
  const ico = path.join(root, 'assets', 'icon.ico');
  const iconOnly = path.join(root, 'assets', 'icon-only.png');

  // Native launcher/executable identity: our ChatGPT-knot + JS mark.
  await sharp(ourMark).resize(1024, 1024).png().toFile(png);
  await sharp(ourMark).resize(1024, 1024).png().toFile(iconOnly);
  fs.writeFileSync(ico, await toIco(png));

  // Easy Music's music-orbit mark remains the in-app brand and launch artwork.
  await sharp(musicMark).resize(2732, 2732, { fit: 'contain', background: '#101126' })
    .png().toFile(path.join(root, 'assets', 'splash.png'));
  console.log('Prepared native app icons from ChatGPT-knot + JS artwork and Easy Music splash artwork.');
})().catch(error => { console.error(error); process.exit(1); });