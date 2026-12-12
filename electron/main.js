// ============================================================
//  SMS Attendance Management System - Electron shell for the
//  desktop (.exe) app. It starts the local backend server,
//  then opens the app in a normal desktop window.
//  Build the installer on Windows with:  npm run dist
// ============================================================
// node:sqlite is built into newer Node; Electron versions with an older
// Node may need this flag, so ask for it just in case (harmless otherwise).
try { require('electron').app.commandLine.appendSwitch('js-flags', '--experimental-sqlite'); } catch {}

const path = require('path');
const { app, BrowserWindow } = require('electron');

// Keep the database in the user's app-data folder, not inside the
// install folder, so updating the app never deletes school data.
process.env.SMS_DATA_DIR = path.join(app.getPath('userData'), 'data');

const PORT = 5050;
let server = null;

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    title: 'SMS Attendance Management System',
    webPreferences: { contextIsolation: true },
  });
  win.loadURL(`http://localhost:${PORT}`);
}

app.whenReady().then(() => {
  // Start the same backend used in development, inside this process.
  const { start } = require('../backend/server');
  server = start(PORT);
  server.on('listening', createWindow);
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (server) server.close();
  if (process.platform !== 'darwin') app.quit();
});
