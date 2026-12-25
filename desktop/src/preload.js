'use strict';

const { contextBridge, ipcRenderer } = require('electron');

/**
 * Мост между веб-клиентом и десктоп-оболочкой.
 * Доступен на страницах приложения как window.desktop (в обычном браузере — undefined).
 */
contextBridge.exposeInMainWorld('desktop', {
  isDesktop: true,
  platform: process.platform,

  getConfig: () => ipcRenderer.invoke('desktop:get-config'),
  testServer: (url) => ipcRenderer.invoke('desktop:test-server', url),
  connect: (url) => ipcRenderer.invoke('desktop:connect', url),

  notify: (payload) => ipcRenderer.send('desktop:notify', payload),
  setUnread: (count) => ipcRenderer.send('desktop:set-unread', count),

  onOpenChat: (callback) => {
    const listener = (_event, chatId) => callback(chatId);
    ipcRenderer.on('desktop:open-chat', listener);
    return () => ipcRenderer.removeListener('desktop:open-chat', listener);
  },

  onOpenSection: (callback) => {
    const listener = (_event, section) => callback(section);
    ipcRenderer.on('desktop:open-section', listener);
    return () => ipcRenderer.removeListener('desktop:open-section', listener);
  },
});
