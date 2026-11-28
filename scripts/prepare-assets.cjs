const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');
const toIco = require('png-to-ico');

(async () => {
  const root = path.resolve(__dirname, '..');
  const assets = path.join(root, 'assets');
  const musicMark = path.join(assets, 'icon.svg');
  const sourceOurMark = path.join(assets, 'our-icon.png');
  const androidIcon = path.join(assets, 'icon.png');
  const windowsIcon = path.join(assets, 'icon.ico');
  const splash = path.join(assets, 'splash.png');

  // Keep the official JS mark for the creator credit and Android launcher.
  const response = await fetch('https://raw.githubusercontent.com/ryoobach/build_standard/main/js_logo.png');
  if (!response.ok) throw new Error('build_standard/js_logo.png 다운로드 실패: HTTP ' + response.status);
  fs.writeFileSync(sourceOurMark, Buffer.from(await response.arrayBuffer()));
  await sharp(sourceOurMark).resize(1024, 1024, { fit: 'contain', background: '#101126' }).png().toFile(androidIcon);

  // Windows executable/window icon must represent Easy Music, not the creator mark.
  await sharp(musicMark).resize(1024, 1024, { fit: 'contain', background: '#101126' }).png().toFile(path.join(assets, 'app-icon.png'));
  fs.writeFileSync(windowsIcon, await toIco(path.join(assets, 'app-icon.png')));

  await sharp(musicMark).resize(2732, 2732, { fit: 'contain', background: '#101126' }).png().toFile(splash);
  console.log('Prepared JS creator/Android icon and Easy Music Windows executable icon.');
})().catch(error => { console.error(error); process.exit(1); });
