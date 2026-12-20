import { useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type ComponentRef } from "react";
import { AppState, Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { CameraView, useCameraPermissions, type BarcodeScanningResult } from "expo-camera";
import * as Haptics from "expo-haptics";
import * as Linking from "expo-linking";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import type { ShouldStartLoadRequest } from "react-native-webview/lib/WebViewTypes";
import { CATANIA_WEB_BUNDLE_HTML } from "./generated/webBundle";
import { CataniaLocalServer, type LocalNetworkAddress } from "./modules/catania-local-server";

const WEB_ORIGIN = "https://catania.timx.co";
const DEFAULT_URL = `${WEB_ORIGIN}/`;
const PAPER_BACKGROUND = "#f6f3eb";
const BARCODE_SCANNER_SETTINGS: ComponentProps<typeof CameraView>["barcodeScannerSettings"] = {
  barcodeTypes: ["qr"],
};
const INVALID_NOTICE_THROTTLE_MILLISECONDS = 1000;
const MINIMUM_LOCAL_PORT = 1024;
const MAXIMUM_LOCAL_PORT = 65535;
const LOCAL_SERVER_AVAILABLE = CataniaLocalServer !== null;

type ScannerLanguage = "en" | "ja";
type ScannerNoticeKind = "scanning" | "invalid";

const SCANNER_COPY: Record<ScannerLanguage, {
  title: string;
  close: string;
  permissionPrompt: string;
  allowCamera: string;
  scanning: string;
  invalid: string;
}> = {
  en: {
    title: "Scan to join a board",
    close: "Close",
    permissionPrompt: "Allow camera access to scan the host's invitation QR code.",
    allowCamera: "Allow camera",
    scanning: "Point your camera at the invitation code on the host's screen.",
    invalid: "This code is not a Catania invitation.",
  },
  ja: {
    title: "読み取ってボードに参加",
    close: "閉じる",
    permissionPrompt: "ホストの招待QRコードを読み取るにはカメラの使用を許可してください。",
    allowCamera: "カメラを許可",
    scanning: "ホストの画面にある招待コードにカメラを向けてください。",
    invalid: "このコードはCataniaの招待ではありません。",
  },
};

type WebToNativeMessage =
  | { type: "haptic"; pattern: "turnStart" | "incomingTrade" }
  | { type: "scanQr"; language?: ScannerLanguage }
  | { type: "localServerStart"; preferredPort: number }
  | { type: "localServerStop" }
  | { type: "localServerRefreshAddresses" }
  | { type: "localServerSend"; connectionId: string; payload: string }
  | { type: "localServerCloseClient"; connectionId: string }
  | { type: "localClientConnect"; clientId: string; host: string; port: number }
  | { type: "localClientSend"; clientId: string; payload: string }
  | { type: "localClientDisconnect"; clientId: string };

type NativeToWebEvent =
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

function parsePrivateIpv4Endpoint(value: string): string | null {
  const separatorIndex = value.lastIndexOf(":");
  if (separatorIndex <= 0 || separatorIndex === value.length - 1) return null;
  const host = value.slice(0, separatorIndex);
  const portText = value.slice(separatorIndex + 1);
  if (!/^[0-9]+$/.test(portText)) return null;
  if (portText.length > 1 && portText.startsWith("0")) return null;
  const port = Number(portText);
  if (!Number.isSafeInteger(port) || port < MINIMUM_LOCAL_PORT || port > MAXIMUM_LOCAL_PORT) return null;

  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^[0-9]+$/.test(part) || part.length > 3) return null;
    if (part.length > 1 && part.startsWith("0")) return null;
    const valueNumber = Number(part);
    if (valueNumber < 0 || valueNumber > 255) return null;
    octets.push(valueNumber);
  }
  const first = octets[0]!;
  const second = octets[1]!;
  const third = octets[2]!;
  const fourth = octets[3]!;
  const isPrivate =
    first === 10 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 169 && second === 254) ||
    (first === 127 && second === 0 && third === 0 && fourth === 1);
  return isPrivate ? `${host}:${port}` : null;
}

function parseInvitationToAppUrl(rawText: string): string | null {
  try {
    const parsedUrl = new URL(rawText);
    if (!parsedUrl.searchParams.has("multiplayer")) return null;
    const hashParameters = new URLSearchParams(parsedUrl.hash.slice(1));
    const hostId = hashParameters.get("host");
    const secret = hashParameters.get("secret");
    if (!hostId || !secret) return null;

    const rawLocal = hashParameters.get("local");
    let localEndpoint: string | null = null;
    if (rawLocal !== null) {
      localEndpoint = parsePrivateIpv4Endpoint(rawLocal);
      if (!localEndpoint) return null;
      if (parsedUrl.protocol === "http:") {
        const originEndpoint = parsePrivateIpv4Endpoint(parsedUrl.host);
        if (!originEndpoint || originEndpoint !== localEndpoint) return null;
      }
    }

    const baseHash = `host=${encodeURIComponent(hostId)}&secret=${encodeURIComponent(secret)}`;
    const hash = localEndpoint ? `${baseHash}&local=${encodeURIComponent(localEndpoint)}` : baseHash;
    return `${WEB_ORIGIN}/?multiplayer=1#${hash}`;
  } catch {
    return null;
  }
}

function normalizeDeepLinkUrl(incomingUrl: string): string | null {
  const invitationUrl = parseInvitationToAppUrl(incomingUrl);
  if (invitationUrl) return invitationUrl;

  try {
    const parsedUrl = new URL(incomingUrl);
    if (parsedUrl.origin === WEB_ORIGIN) {
      return `${WEB_ORIGIN}${parsedUrl.pathname}${parsedUrl.search}${parsedUrl.hash}`;
    }
    if (parsedUrl.protocol === "catania:") {
      const normalizedPath = parsedUrl.pathname.startsWith("/") ? parsedUrl.pathname : `/${parsedUrl.pathname}`;
      return `${WEB_ORIGIN}${normalizedPath}${parsedUrl.search}${parsedUrl.hash}`;
    }
  } catch {
    return null;
  }
  return null;
}

function serializeForInjectedJavaScript(value: NativeToWebEvent): string {
  return JSON.stringify(value)
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function CataniaMobileShell() {
  const webViewReference = useRef<ComponentRef<typeof WebView>>(null);
  const [currentUrl, setCurrentUrl] = useState<string>(DEFAULT_URL);
  const currentUrlReference = useRef<string>(DEFAULT_URL);
  const [initialUrlReady, setInitialUrlReady] = useState<boolean>(false);
  const [reloadKey, setReloadKey] = useState<number>(0);
  const [scannerVisible, setScannerVisible] = useState<boolean>(false);
  const [scannerLanguage, setScannerLanguage] = useState<ScannerLanguage>("en");
  const [scannerNoticeKind, setScannerNoticeKind] = useState<ScannerNoticeKind>("scanning");
  const [cameraPermission, requestCameraPermission] = useCameraPermissions();
  const hasScannedReference = useRef<boolean>(false);
  const lastInvalidScanTimestampReference = useRef<number>(0);
  const localServerRunningReference = useRef<boolean>(false);
  const activeClientIdentifiersReference = useRef<Set<string>>(new Set());
  const scannerCopy = SCANNER_COPY[scannerLanguage];

  const emitToWebView = useCallback((event: NativeToWebEvent) => {
    const serialized = serializeForInjectedJavaScript(event);
    webViewReference.current?.injectJavaScript(
      `window.__cataniaNativeReceive && window.__cataniaNativeReceive(${serialized}); true;`,
    );
  }, []);

  const cleanupNativeConnections = useCallback(() => {
    if (!CataniaLocalServer) return;
    if (localServerRunningReference.current) {
      localServerRunningReference.current = false;
      void CataniaLocalServer.stopServer().catch(() => {});
    }
    const clientIdentifiers = [...activeClientIdentifiersReference.current];
    activeClientIdentifiersReference.current.clear();
    for (const clientId of clientIdentifiers) {
      void CataniaLocalServer.disconnectClient(clientId).catch(() => {});
    }
  }, []);

  const navigateOffline = useCallback((targetUrl: string, forceReload = false) => {
    if (!forceReload && targetUrl === currentUrlReference.current) return;
    cleanupNativeConnections();
    currentUrlReference.current = targetUrl;
    setCurrentUrl(targetUrl);
    setReloadKey((previousKey) => previousKey + 1);
  }, [cleanupNativeConnections]);

  useEffect(() => {
    if (!CataniaLocalServer) return;
    const subscriptions = [
      CataniaLocalServer.addListener("onServerClientOpen", (event) => {
        emitToWebView({ type: "localServerClientOpen", connectionId: event.connectionId });
      }),
      CataniaLocalServer.addListener("onServerClientMessage", (event) => {
        emitToWebView({
          type: "localServerClientMessage",
          connectionId: event.connectionId,
          payload: event.payload,
        });
      }),
      CataniaLocalServer.addListener("onServerClientClose", (event) => {
        emitToWebView({ type: "localServerClientClose", connectionId: event.connectionId });
      }),
      CataniaLocalServer.addListener("onServerError", (event) => {
        emitToWebView({ type: "localServerError", message: event.message });
      }),
      CataniaLocalServer.addListener("onClientOpen", (event) => {
        emitToWebView({ type: "localClientOpen", clientId: event.clientId });
      }),
      CataniaLocalServer.addListener("onClientMessage", (event) => {
        emitToWebView({
          type: "localClientMessage",
          clientId: event.clientId,
          payload: event.payload,
        });
      }),
      CataniaLocalServer.addListener("onClientClose", (event) => {
        activeClientIdentifiersReference.current.delete(event.clientId);
        emitToWebView({ type: "localClientClose", clientId: event.clientId });
      }),
      CataniaLocalServer.addListener("onClientError", (event) => {
        emitToWebView({
          type: "localClientError",
          clientId: event.clientId,
          message: event.message,
        });
      }),
    ];

    const appStateSubscription = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active" && localServerRunningReference.current) {
        void CataniaLocalServer?.getLocalAddresses()
          .then((addresses) => emitToWebView({ type: "localServerAddresses", addresses }))
          .catch(() => {});
      }
    });

    return () => {
      appStateSubscription.remove();
      for (const subscription of subscriptions) {
        subscription.remove();
      }
      cleanupNativeConnections();
    };
  }, [cleanupNativeConnections, emitToWebView]);

  useEffect(() => {
    let active = true;
    void Linking.getInitialURL()
      .then((initialUrl) => {
        if (!active || !initialUrl) return;
        const normalized = normalizeDeepLinkUrl(initialUrl);
        if (normalized && normalized !== currentUrlReference.current) {
          navigateOffline(normalized);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) setInitialUrlReady(true);
      });

    const subscription = Linking.addEventListener("url", ({ url }) => {
      const normalized = normalizeDeepLinkUrl(url);
      if (normalized) {
        navigateOffline(normalized, true);
      }
    });

    return () => {
      active = false;
      subscription.remove();
    };
  }, [navigateOffline]);

  const closeScanner = useCallback(() => {
    setScannerVisible(false);
    hasScannedReference.current = false;
    webViewReference.current?.injectJavaScript(
      'window.dispatchEvent(new Event("catania-native-scan-closed")); true;',
    );
  }, []);

  const openScanner = useCallback(async (language: ScannerLanguage = "en") => {
    hasScannedReference.current = false;
    lastInvalidScanTimestampReference.current = 0;
    setScannerLanguage(language);
    setScannerNoticeKind("scanning");
    if (!cameraPermission?.granted) {
      await requestCameraPermission();
    }
    setScannerVisible(true);
  }, [cameraPermission?.granted, requestCameraPermission]);

  const handleBarcodeScanned = useCallback(
    (result: BarcodeScanningResult) => {
      if (hasScannedReference.current) return;
      const invitationUrl = parseInvitationToAppUrl(result.data);
      if (!invitationUrl) {
        const now = Date.now();
        if (now - lastInvalidScanTimestampReference.current >= INVALID_NOTICE_THROTTLE_MILLISECONDS) {
          lastInvalidScanTimestampReference.current = now;
          setScannerNoticeKind((previous) => (previous === "invalid" ? previous : "invalid"));
        }
        return;
      }
      hasScannedReference.current = true;
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setScannerVisible(false);
      navigateOffline(invitationUrl, true);
    },
    [navigateOffline],
  );

  const handleWebViewMessage = useCallback(
    (event: WebViewMessageEvent) => {
      let message: WebToNativeMessage;
      try {
        message = JSON.parse(event.nativeEvent.data) as WebToNativeMessage;
      } catch {
        return;
      }

      if (message.type === "haptic") {
        if (message.pattern === "turnStart") {
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        } else {
          void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
        }
        return;
      }

      if (message.type === "scanQr") {
        void openScanner(message.language === "ja" ? "ja" : "en");
        return;
      }

      if (!CataniaLocalServer) return;

      switch (message.type) {
        case "localServerStart":
          localServerRunningReference.current = true;
          void CataniaLocalServer.startServer(CATANIA_WEB_BUNDLE_HTML, message.preferredPort)
            .then((info) => {
              if (!localServerRunningReference.current) return;
              emitToWebView({
                type: "localServerStarted",
                port: info.port,
                addresses: info.addresses,
              });
            })
            .catch((error: unknown) => {
              localServerRunningReference.current = false;
              const errorMessage = error instanceof Error ? error.message : "Could not start the local hotspot server.";
              emitToWebView({ type: "localServerError", message: errorMessage });
            });
          break;
        case "localServerStop":
          localServerRunningReference.current = false;
          void CataniaLocalServer.stopServer()
            .then(() => {
              emitToWebView({ type: "localServerStopped" });
            })
            .catch(() => {
              emitToWebView({ type: "localServerStopped" });
            });
          break;
        case "localServerRefreshAddresses":
          void CataniaLocalServer.getLocalAddresses()
            .then((addresses) => {
              emitToWebView({ type: "localServerAddresses", addresses });
            })
            .catch(() => {});
          break;
        case "localServerSend":
          void CataniaLocalServer.sendToClient(message.connectionId, message.payload).catch(() => {});
          break;
        case "localServerCloseClient":
          void CataniaLocalServer.closeClient(message.connectionId).catch(() => {});
          break;
        case "localClientConnect":
          activeClientIdentifiersReference.current.add(message.clientId);
          void CataniaLocalServer.connectClient(message.clientId, message.host, message.port).catch((error: unknown) => {
            activeClientIdentifiersReference.current.delete(message.clientId);
            const errorMessage = error instanceof Error ? error.message : "Could not connect to the local host.";
            emitToWebView({ type: "localClientError", clientId: message.clientId, message: errorMessage });
            emitToWebView({ type: "localClientClose", clientId: message.clientId });
          });
          break;
        case "localClientSend":
          void CataniaLocalServer.sendFromClient(message.clientId, message.payload).catch(() => {});
          break;
        case "localClientDisconnect":
          activeClientIdentifiersReference.current.delete(message.clientId);
          void CataniaLocalServer.disconnectClient(message.clientId).catch(() => {});
          break;
      }
    },
    [emitToWebView, openScanner],
  );

  const handleShouldStartLoadWithRequest = useCallback(
    (request: ShouldStartLoadRequest): boolean => {
      const requestUrl = request.url;
      if (requestUrl === "about:blank" || requestUrl === currentUrl) {
        return true;
      }
      const invitationUrl = parseInvitationToAppUrl(requestUrl);
      if (invitationUrl) {
        navigateOffline(invitationUrl);
        return false;
      }
      if (requestUrl.startsWith(WEB_ORIGIN)) {
        navigateOffline(requestUrl);
        return false;
      }
      if (requestUrl.startsWith("http://") || requestUrl.startsWith("https://")) {
        void Linking.openURL(requestUrl);
        return false;
      }
      return true;
    },
    [currentUrl, navigateOffline],
  );

  const nativeWebBundleHtml = useMemo(
    () =>
      CATANIA_WEB_BUNDLE_HTML.replace(
        "<head>",
        `<head><script>window.__CATANIA_NATIVE_APP__=true;window.__CATANIA_LOCAL_SERVER__=${LOCAL_SERVER_AVAILABLE};</script>`,
      ),
    [],
  );

  const webViewSource = useMemo(
    () => ({ html: nativeWebBundleHtml, baseUrl: currentUrl }),
    [nativeWebBundleHtml, currentUrl],
  );

  return (
    <SafeAreaView style={styles.container} edges={["top", "left", "right", "bottom"]}>
      <StatusBar style="dark" />
      {initialUrlReady ? (
        <WebView
          ref={webViewReference}
          key={reloadKey}
          source={webViewSource}
          style={styles.webView}
          originWhitelist={["*"]}
          javaScriptEnabled
          domStorageEnabled
          allowsInlineMediaPlayback
          mediaPlaybackRequiresUserAction={false}
          bounces={false}
          overScrollMode="never"
          onMessage={handleWebViewMessage}
          onShouldStartLoadWithRequest={handleShouldStartLoadWithRequest}
        />
      ) : (
        <View style={styles.webView} />
      )}

      <Modal visible={scannerVisible} animationType="slide" onRequestClose={closeScanner}>
        <SafeAreaView style={styles.scannerContainer} edges={["top", "left", "right", "bottom"]}>
          <View style={styles.scannerHeader}>
            <Text style={styles.scannerTitle}>{scannerCopy.title}</Text>
            <Pressable onPress={closeScanner} style={styles.closeButton} accessibilityRole="button">
              <Text style={styles.closeButtonText}>{scannerCopy.close}</Text>
            </Pressable>
          </View>

          {cameraPermission?.granted ? (
            <View style={styles.cameraFrame}>
              {scannerVisible && (
                <CameraView
                  style={StyleSheet.absoluteFill}
                  facing="back"
                  barcodeScannerSettings={BARCODE_SCANNER_SETTINGS}
                  onBarcodeScanned={handleBarcodeScanned}
                />
              )}
            </View>
          ) : (
            <View style={styles.permissionBox}>
              <Text style={styles.permissionText}>
                {scannerCopy.permissionPrompt}
              </Text>
              <Pressable onPress={() => void requestCameraPermission()} style={styles.primaryButton} accessibilityRole="button">
                <Text style={styles.primaryButtonText}>{scannerCopy.allowCamera}</Text>
              </Pressable>
            </View>
          )}

          <Text style={styles.scannerNotice}>{scannerCopy[scannerNoticeKind]}</Text>
        </SafeAreaView>
      </Modal>
    </SafeAreaView>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <CataniaMobileShell />
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: PAPER_BACKGROUND,
  },
  webView: {
    flex: 1,
    backgroundColor: PAPER_BACKGROUND,
  },
  scannerContainer: {
    flex: 1,
    backgroundColor: "#1c2f2b",
    paddingHorizontal: 20,
    paddingBottom: 24,
  },
  scannerHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: 16,
  },
  scannerTitle: {
    color: "#f6f3eb",
    fontSize: 20,
    fontWeight: "600",
  },
  closeButton: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: "rgba(246, 243, 235, 0.16)",
  },
  closeButtonText: {
    color: "#f6f3eb",
    fontSize: 15,
    fontWeight: "600",
  },
  cameraFrame: {
    flex: 1,
    borderRadius: 20,
    overflow: "hidden",
    backgroundColor: "#0e1917",
  },
  permissionBox: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 16,
    paddingHorizontal: 24,
  },
  permissionText: {
    color: "#f6f3eb",
    fontSize: 16,
    textAlign: "center",
    lineHeight: 24,
  },
  primaryButton: {
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderRadius: 999,
    backgroundColor: "#b0cdc1",
  },
  primaryButtonText: {
    color: "#1c2f2b",
    fontSize: 16,
    fontWeight: "700",
  },
  scannerNotice: {
    marginTop: 16,
    color: "#d9e3df",
    fontSize: 14,
    textAlign: "center",
    lineHeight: 20,
  },
});
