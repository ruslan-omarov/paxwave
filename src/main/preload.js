'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const CALLS = ['state', 'i18n', 'address', 'tab:new', 'tab:open', 'tab:select', 'tab:close', 'nav', 'find', 'panel', 'bookmark',
  'memory:search', 'memory:forget', 'memory:forgetAll', 'memory:export', 'agents:list', 'agents:create', 'agents:run',
  'agents:delete', 'settings:get', 'settings:set', 'settings:key', 'ai:models', 'ai:ask', 'ai:preview', 'skills', 'audit', 'audit:verify', 'memory:proof', 'vault:list', 'vault:add', 'vault:capture', 'vault:fill', 'vault:copy', 'vault:remove', 'downloads:list', 'downloads:show', 'permissions:reset'];
const EVENTS = ['state', 'i18n', 'focus-address', 'open-panel', 'open-find', 'found', 'agents-changed', 'memory-query', 'downloads-changed'];
contextBridge.exposeInMainWorld('erkin', {
  call: (name, ...args) => CALLS.includes(name) ? ipcRenderer.invoke(name, ...args) : Promise.reject(new Error('unknown')),
  on: (name, fn) => { if (EVENTS.includes(name)) ipcRenderer.on(name, (_e, data) => fn(data)); },
});
