const { app, BrowserWindow, ipcMain } = require('electron')
const path = require('node:path')
const { registerFeishuMatterActivity } = require('./handler.cjs')
app.setPath('userData', process.env.PROOF_PROFILE)
if (process.platform === 'darwin') app.setActivationPolicy('prohibited')
app.whenReady().then(() => {
  registerFeishuMatterActivity(ipcMain)
  const win = new BrowserWindow({
    show: false,
    width: 480,
    height: 760,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      backgroundThrottling: false
    }
  })
  win.loadURL(process.env.ELECTRON_RENDERER_URL + '/fixtures.html?worker=1')
})
