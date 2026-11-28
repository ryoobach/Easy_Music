const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');
const toIco = require('png-to-ico');

(async () => {
  const root = path.resolve(__dirname, '..');
  const assets = path.join(root, 'assets');
  const musicMark = path.join(assets, 'icon.svg');
  const sourceOurMark = path.join(assets, 'our-icon.png');
  const png = path.join(assets, 'icon.png');
  const ico = path.join(assets, 'icon.ico');
  const iconOnly = path.join(assets, 'icon-only.png');

  // The user's approved JS logo is maintained in the build_standard repository.
  const response = await fetch('https://raw.githubusercontent.com/ryoobach/build_standard/main/js_logo.png');
  if (!response.ok) throw new Error('build_standard/js_logo.png 다운로드 실패: HTTP ' + response.status);
  fs.writeFileSync(sourceOurMark, Buffer.from(await response.arrayBuffer()));

  // Use the exact same approved JS artwork for Android and Windows native icons.
  await sharp(sourceOurMark).resize(1024, 1024, { fit: 'contain', background: '#101126' }).png().toFile(png);
  await sharp(sourceOurMark).resize(1024, 1024, { fit: 'contain', background: '#101126' }).png().toFile(iconOnly);
  fs.writeFileSync(ico, await toIco(png));

  // Keep Easy Music's music-orbit mark for the app's own brand and splash artwork.
  await sharp(musicMark).resize(2732, 2732, { fit: 'contain', background: '#101126' })
    .png().toFile(path.join(assets, 'splash.png'));
  console.log('Prepared native icons from build_standard/js_logo.png and Easy Music splash artwork.');
})().catch(error => { console.error(error); process.exit(1); });
