import type { Language } from "./i18n";

type NativeWebViewBridge = {
  postMessage: (message: string) => void;
};

export type LocalNetworkInterfaceKind = "hotspot" | "wifi" | "lan";

export type LocalNetworkAddress = {
  interfaceName: string;
  address: string;
  kind: LocalNetworkInterfaceKind;
};

export type NativeBridgeEvent =
  | { type: "localServerStarted"; port: number; addresses: LocalNetworkAddress[] }
  | { type: "localServerAddresses"; addresses: LocalNetworkAddress[] }
  | { type: "localServerError"; message: string }
  | { type: "localServerStopped" }
  | { type: "localServerClientOpen"; connectionId: string }
  | { type: "localServerClientMessage"; connectionId: string; payload: string }
  | { type: "localServerClientClose"; connectionId: string }
  | { type: "localClientOpen"; clientId: string }
  | { type: "localClientMessage"; clientId: string; payload: string }
  | { type: "localClientClose"; clientId: string }
  | { type: "localClientError"; clientId: string; message: string };

type NativeWindow = Window & {
  ReactNativeWebView?: NativeWebViewBridge;
  __CATANIA_NATIVE_APP__?: boolean;
  __CATANIA_LOCAL_SERVER__?: boolean;
  __cataniaNativeReceive?: (event: NativeBridgeEvent) => void;
};

export type NativeHapticPattern = "turnStart" | "incomingTrade";

type NativeBridgeMessage =
  | { type: "haptic"; pattern: NativeHapticPattern }
  | { type: "scanQr"; language: Language }
  | { type: "localServerStart"; preferredPort: number }
  | { type: "localServerStop" }
  | { type: "localServerRefreshAddresses" }
  | { type: "localServerSend"; connectionId: string; payload: string }
  | { type: "localServerCloseClient"; connectionId: string }
  | { type: "localClientConnect"; clientId: string; host: string; port: number }
  | { type: "localClientSend"; clientId: string; payload: string }
  | { type: "localClientDisconnect"; clientId: string };

export const NATIVE_SCAN_CLOSED_EVENT = "catania-native-scan-closed";

const nativeEventListeners = new Set<(event: NativeBridgeEvent) => void>();

function ensureNativeReceiverInstalled(): void {
  if (typeof window === "undefined") return;
  const nativeWindow = window as NativeWindow;
  if (nativeWindow.__cataniaNativeReceive) return;
  nativeWindow.__cataniaNativeReceive = (event: NativeBridgeEvent) => {
    for (const listener of [...nativeEventListeners]) {
      listener(event);
    }
  };
}

function getNativeWebView(): NativeWebViewBridge | null {
  if (typeof window === "undefined") return null;
  const nativeWindow = window as NativeWindow;
  return nativeWindow.__CATANIA_NATIVE_APP__ && nativeWindow.ReactNativeWebView
    ? nativeWindow.ReactNativeWebView
    : null;
}

/** Returns true when running inside the Catania iOS/Android Expo WebView shell. */
export function isNativeMobileApp(): boolean {
  return getNativeWebView() !== null;
}

/** Returns true when the native shell exposes the local hotspot server and WebSocket client module. */
export function supportsNativeLocalServer(): boolean {
  if (typeof window === "undefined") return false;
  const nativeWindow = window as NativeWindow;
  return Boolean(nativeWindow.__CATANIA_LOCAL_SERVER__ && getNativeWebView());
}

function postNativeMessage(message: NativeBridgeMessage): boolean {
  const nativeWebView = getNativeWebView();
  if (!nativeWebView) return false;
  nativeWebView.postMessage(JSON.stringify(message));
  return true;
}

/** Subscribes to native bridge events emitted by the mobile shell. */
export function subscribeNativeEvents(listener: (event: NativeBridgeEvent) => void): () => void {
  ensureNativeReceiverInstalled();
  nativeEventListeners.add(listener);
  return () => {
    nativeEventListeners.delete(listener);
  };
}

/** Triggers a native iOS/Android haptic feedback pattern when running in the mobile app. */
export function triggerNativeHaptic(pattern: NativeHapticPattern): boolean {
  return postNativeMessage({ type: "haptic", pattern });
}

/** Opens the native Expo Camera QR scanner when running in the mobile app. */
export function requestNativeQrScan(language: Language = "en"): boolean {
  return postNativeMessage({ type: "scanQr", language });
}

/** Starts the embedded native local HTTP/WebSocket host server. */
export function startNativeLocalServer(preferredPort: number): boolean {
  return postNativeMessage({ type: "localServerStart", preferredPort });
}

/** Stops the embedded native local HTTP/WebSocket host server. */
export function stopNativeLocalServer(): boolean {
  return postNativeMessage({ type: "localServerStop" });
}

/** Asks the native shell to re-enumerate hotspot and LAN IPv4 addresses. */
export function refreshNativeLocalAddresses(): boolean {
  return postNativeMessage({ type: "localServerRefreshAddresses" });
}

/** Sends a UTF-8 JSON message to a connected local WebSocket guest. */
export function sendNativeLocalServerMessage(connectionId: string, payload: string): boolean {
  return postNativeMessage({ type: "localServerSend", connectionId, payload });
}

/** Closes a connected local WebSocket guest on the embedded server. */
export function closeNativeLocalServerClient(connectionId: string): boolean {
  return postNativeMessage({ type: "localServerCloseClient", connectionId });
}

/** Opens a native WebSocket client connection to a private local IPv4 host. */
export function connectNativeLocalClient(clientId: string, host: string, port: number): boolean {
  return postNativeMessage({ type: "localClientConnect", clientId, host, port });
}

/** Sends a UTF-8 JSON message from a native WebSocket guest connection. */
export function sendNativeLocalClientMessage(clientId: string, payload: string): boolean {
  return postNativeMessage({ type: "localClientSend", clientId, payload });
}

/** Disconnects a native WebSocket guest connection. */
export function disconnectNativeLocalClient(clientId: string): boolean {
  return postNativeMessage({ type: "localClientDisconnect", clientId });
}
