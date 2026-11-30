'use strict';

const { app, BrowserWindow, ipcMain } = require('electron');
const path = require('path');
const os = require('os');
const pty = require('node-pty');
const { resolveShell } = require('./shell');

/** @type {Map<string, import('node-pty').IPty>} */
const sessions = new Map();
let mainWindow = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1120,
    height: 720,
    minWidth: 640,
    minHeight: 420,
    backgroundColor: '#0f1218',
    title: 'iShell',
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function send(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function killSession(id) {
  const proc = sessions.get(id);
  if (!proc) return;
  sessions.delete(id);
  try {
    proc.kill();
  } catch {
    // 进程可能已经退出
  }
}

app.setName('iShell');

app.whenReady().then(() => {
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  for (const id of [...sessions.keys()]) killSession(id);
});

ipcMain.handle('pty:create', (_event, { id, cols, rows }) => {
  if (sessions.has(id)) killSession(id);

  const shell = resolveShell();
  const env = {
    ...process.env,
    ...shell.env,
    TERM: 'xterm-256color',
    COLORTERM: 'truecolor',
    ISHELL_SESSION: '1'
  };

  try {
    const proc = pty.spawn(shell.file, shell.args, {
      name: 'xterm-256color',
      cols: Math.max(2, cols || 80),
      rows: Math.max(2, rows || 24),
      cwd: os.homedir(),
      env
    });

    proc.onData((data) => send('pty:data', { id, data }));
    proc.onExit(({ exitCode }) => {
      sessions.delete(id);
      send('pty:exit', { id, exitCode });
    });

    sessions.set(id, proc);
    return { shell: shell.name, integration: shell.integration };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
});

ipcMain.on('pty:input', (_event, { id, data }) => {
  const proc = sessions.get(id);
  if (!proc) return;
  try {
    proc.write(data);
  } catch {
    // 会话已结束
  }
});

ipcMain.on('pty:resize', (_event, { id, cols, rows }) => {
  const proc = sessions.get(id);
  if (!proc) return;
  try {
    proc.resize(Math.max(2, cols), Math.max(2, rows));
  } catch {
    // 会话已结束
  }
});

ipcMain.on('pty:kill', (_event, { id }) => {
  killSession(id);
});
