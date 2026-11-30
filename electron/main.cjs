const { app, BrowserWindow } = require('electron');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

app.setName('Easy Music');

const appRoot = path.resolve(__dirname, '..');
// YouTube requires desktop WebView clients to identify themselves with an HTTPS app ID.
const youtubeAppReferer = 'https://com.ryoo.easymusic/';
const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json'
};
let localServer;
let appUrl;

function startLocalServer() {
  return new Promise((resolve, reject) => {
    localServer = http.createServer((req, res) => {
      let pathname;
      try {
        pathname = decodeURIComponent(new URL(req.url, 'http://127.0.0.1').pathname);
      } catch {
        res.writeHead(400).end('Bad request');
        return;
      }
      if (pathname === '/') pathname = '/index.html';
      const filePath = path.resolve(appRoot, '.' + pathname);
      const relative = path.relative(appRoot, filePath);
      if (relative.startsWith('..') || path.isAbsolute(relative)) {
        res.writeHead(403).end('Forbidden');
        return;
      }
      fs.readFile(filePath, (error, data) => {
        if (error) {
          res.writeHead(error.code === 'ENOENT' ? 404 : 500).end('Not found');
          return;
        }
        res.writeHead(200, {
          'Content-Type': mimeTypes[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff'
        });
        res.end(data);
      });
    });
    localServer.once('error', reject);
    localServer.listen(0, '127.0.0.1', () => {
      const address = localServer.address();
      appUrl = `http://127.0.0.1:${address.port}/`;
      resolve();
    });
  });
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 360,
    minHeight: 600,
    title: 'Easy Music',
    autoHideMenuBar: true,
    backgroundColor: '#101126',
    icon: path.join(__dirname, '..', 'assets', 'app-icon.png'),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      autoplayPolicy: 'no-user-gesture-required'
    }
  });
  // Explicitly forward the app origin as Referer for YouTube's embedded player.
  win.webContents.session.webRequest.onBeforeSendHeaders({
    urls: [
      'https://www.youtube.com/*',
      'https://youtube.com/*',
      'https://*.youtube.com/*',
      'https://*.youtube-nocookie.com/*',
      'https://*.ytimg.com/*',
      'https://*.googlevideo.com/*'
    ]
  }, (details, callback) => {
    const requestHeaders = { ...details.requestHeaders, Referer: youtubeAppReferer };
    callback({ requestHeaders });
  });

  win.loadURL(appUrl);
}

app.whenReady().then(async () => {
  await startLocalServer();
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}).catch(error => {
  console.error('Easy Music local server failed:', error);
  app.quit();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  if (localServer) {
    // Release pending HTTP keep-alive connections before quitting so the
    // packaged app does not retain handles to its installation folder.
    localServer.closeAllConnections();
    localServer.close();
    localServer = null;
  }
});
