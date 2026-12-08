const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('proofFeishu', {
  listMatterActivity: (hosts, ids) => ipcRenderer.invoke('feishu:matterActivity', hosts, ids)
})
