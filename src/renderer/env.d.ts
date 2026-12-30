/// <reference types="vite/client" />
import type { BridgeApi } from "../preload/index";
declare global {
  interface Window {
    bot: BridgeApi;
  }
}
export {};
