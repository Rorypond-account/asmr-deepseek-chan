// 预加载脚本：只给页面暴露窗口操作的最小接口
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("petWin", {
  dragStart: () => ipcRenderer.send("win:drag-start"),
  resizeStart: (dir) => ipcRenderer.send("win:resize-start", String(dir || "")),
  opEnd: () => ipcRenderer.send("win:op-end"),
  menu: () => ipcRenderer.send("win:menu"),
});
