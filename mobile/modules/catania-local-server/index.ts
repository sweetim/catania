import { requireOptionalNativeModule, type NativeModule } from "expo-modules-core";

export type LocalNetworkInterfaceKind = "hotspot" | "wifi" | "lan";

export type LocalNetworkAddress = {
  interfaceName: string;
  address: string;
  kind: LocalNetworkInterfaceKind;
};

export type LocalServerInfo = {
  port: number;
  addresses: LocalNetworkAddress[];
};

export type ServerClientEvent = {
  connectionId: string;
};

export type ServerClientMessageEvent = {
  connectionId: string;
  payload: string;
};

export type ServerErrorEvent = {
  message: string;
};

export type ClientEvent = {
  clientId: string;
};

export type ClientMessageEvent = {
  clientId: string;
  payload: string;
};

export type ClientErrorEvent = {
  clientId: string;
  message: string;
};

export type CataniaLocalServerEvents = {
  onServerClientOpen: (event: ServerClientEvent) => void;
  onServerClientMessage: (event: ServerClientMessageEvent) => void;
  onServerClientClose: (event: ServerClientEvent) => void;
  onServerError: (event: ServerErrorEvent) => void;
  onClientOpen: (event: ClientEvent) => void;
  onClientMessage: (event: ClientMessageEvent) => void;
  onClientClose: (event: ClientEvent) => void;
  onClientError: (event: ClientErrorEvent) => void;
};

export declare class CataniaLocalServerNativeModule extends NativeModule<CataniaLocalServerEvents> {
  startServer(htmlContent: string, preferredPort: number): Promise<LocalServerInfo>;
  stopServer(): Promise<void>;
  sendToClient(connectionId: string, payload: string): Promise<void>;
  closeClient(connectionId: string): Promise<void>;
  getLocalAddresses(): Promise<LocalNetworkAddress[]>;
  connectClient(clientId: string, host: string, port: number): Promise<void>;
  sendFromClient(clientId: string, payload: string): Promise<void>;
  disconnectClient(clientId: string): Promise<void>;
}

export const CataniaLocalServer =
  requireOptionalNativeModule<CataniaLocalServerNativeModule>("CataniaLocalServer");
