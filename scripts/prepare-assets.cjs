const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');
const toIco = require('png-to-ico');

(async () => {
  const root = path.resolve(__dirname, '..');
  const assets = path.join(root, 'assets');
  const musicMark = path.join(assets, 'icon.svg');
  const sourceOurMark = path.join(assets, 'our-icon.svg');
  const androidIcon = path.join(assets, 'icon.png');
  const windowsIcon = path.join(assets, 'icon.ico');
  const splash = path.join(assets, 'splash.png');

  // Use the repository's checked-in official JS creator mark; do not depend on a mutable external URL.
  await sharp(sourceOurMark).resize(1024, 1024, { fit: 'contain', background: '#101126' }).png().toFile(androidIcon);
  await sharp(sourceOurMark).resize(512, 512, { fit: 'contain', background: '#101126' }).png().toFile(path.join(assets, 'our-icon.png'));

  // Windows executable/window icon must represent Easy Music, not the creator mark.
  await sharp(musicMark).resize(1024, 1024, { fit: 'contain', background: '#101126' }).png().toFile(path.join(assets, 'app-icon.png'));
  fs.writeFileSync(windowsIcon, await toIco(path.join(assets, 'app-icon.png')));

  await sharp(musicMark).resize(2732, 2732, { fit: 'contain', background: '#101126' }).png().toFile(splash);
  console.log('Prepared JS creator/Android icon and Easy Music Windows executable icon.');
})().catch(error => { console.error(error); process.exit(1); });
