import { contextBridge, ipcRenderer } from "electron";
import type { ConfirmDecision, MainEvents } from "../shared/types";

const api = {
  on<K extends keyof MainEvents>(channel: K, cb: (payload: MainEvents[K]) => void): () => void {
    const listener = (_e: unknown, payload: MainEvents[K]) => cb(payload);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },
  sendAudio: (buf: ArrayBuffer) => ipcRenderer.send("audio:frame", buf),
  micStatus: (msg: string) => ipcRenderer.send("mic:status", msg),
  send: (text: string) => ipcRenderer.invoke("chat:send", text),
  decide: (id: string, d: ConfirmDecision) => ipcRenderer.invoke("confirm:decide", id, d),
  hide: () => ipcRenderer.invoke("ui:hide"),
  copyText: (text: string) => ipcRenderer.invoke("ui:copy", text),
  activity: () => ipcRenderer.send("ui:activity"),
  listConversations: () => ipcRenderer.invoke("conversations:list"),
  getConversation: (id: string) => ipcRenderer.invoke("conversations:get", id),
  resumeConversation: (id: string) => ipcRenderer.invoke("conversations:resume", id),
  deleteConversation: (id: string) => ipcRenderer.invoke("conversations:delete", id),
  listen: () => ipcRenderer.invoke("voice:listen"),
  stop: () => ipcRenderer.invoke("voice:stop"),
  finishListening: () => ipcRenderer.invoke("voice:finish"),
  pause: (p: boolean) => ipcRenderer.invoke("voice:pause", p),
  teachVoice: (): Promise<string> => ipcRenderer.invoke("voiceprint:teach"),
  cancelTeaching: () => ipcRenderer.invoke("voiceprint:cancel"),
  allowScreenshots: (on: boolean) => ipcRenderer.invoke("screenshots:allow", on),
  removeVoice: () => ipcRenderer.invoke("voiceprint:remove"),
  reset: () => ipcRenderer.invoke("chat:reset"),
  cancelJob: (id: string) => ipcRenderer.invoke("jobs:cancel", id),
  financeSummary: (month: string) => ipcRenderer.invoke("finance:summary", month),
  financeDelete: (id: string) => ipcRenderer.invoke("finance:delete", id),
  financeCsv: (month: string) => ipcRenderer.invoke("finance:csv", month),
  getSettings: () => ipcRenderer.invoke("settings:get"),
  setSecret: (key: string, value: string) => ipcRenderer.invoke("settings:setSecret", key, value),
  getStatus: () => ipcRenderer.invoke("status:get"),
  connectGoogle: (): Promise<string> => ipcRenderer.invoke("google:connect"),
};

export type BridgeApi = typeof api;
contextBridge.exposeInMainWorld("bot", api);
