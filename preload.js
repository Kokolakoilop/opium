const { contextBridge, ipcRenderer } = require('electron');
const call = name => (...args) => ipcRenderer.invoke(name, ...args);

contextBridge.exposeInMainWorld('opium', {
  load: call('state:load'),
  save: s => ipcRenderer.send('state:save', s),
  capture: call('page:capture'),
  frame: call('history:frame'),
  times: call('history:times'),
  frameAt: call('history:frameAt'),
  search: call('history:search'),
  forget: call('history:forget'),
  host: call('relay:host'),
  invite: call('relay:invite'),
  copy: call('clipboard:copy'),
  on: fn => ipcRenderer.on('event', (_e, name, data) => fn(name, data)),
});
