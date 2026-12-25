'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('setup', {
  call: async (name, ...args) => {
    const answer = await ipcRenderer.invoke('setup', name, args);
    if (answer.error) throw new Error(answer.error);
    return answer.value;
  },
  on: (fn) => ipcRenderer.on('progress', (_, value) => fn(value))
});
