import CryptoKit
import Darwin
import ExpoModulesCore
import Foundation
import Network

private let maximumWebSocketClients = 24
private let maximumHttpHeaderBytes = 8192
private let maximumClientMessageBytes = 16384
private let maximumServerMessageBytes = 65536
private let minimumLocalPort = 1024
private let maximumLocalPort = 65535
private let handshakeTimeoutSeconds: TimeInterval = 5.0
private let webSocketGuid = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

private func parsePrivateIpv4(_ host: String) -> Bool {
  let parts = host.split(separator: ".", omittingEmptySubsequences: false)
  guard parts.count == 4 else { return false }
  var octets: [Int] = []
  octets.reserveCapacity(4)
  for part in parts {
    guard !part.isEmpty, part.count <= 3 else { return false }
    if part.count > 1 && part.first == "0" { return false }
    guard part.allSatisfy({ $0.isASCII && $0.isNumber }), let value = Int(part), value >= 0, value <= 255 else {
      return false
    }
    octets.append(value)
  }
  let first = octets[0]
  let second = octets[1]
  let third = octets[2]
  let fourth = octets[3]
  if first == 10 { return true }
  if first == 172 && second >= 16 && second <= 31 { return true }
  if first == 192 && second == 168 { return true }
  if first == 169 && second == 254 { return true }
  if first == 127 && second == 0 && third == 0 && fourth == 1 { return true }
  return false
}

private func isValidLocalPort(_ port: Int) -> Bool {
  return port >= minimumLocalPort && port <= maximumLocalPort
}

private func classifyInterface(_ name: String) -> (kind: String, priority: Int)? {
  let lowercased = name.lowercased()
  let excludedPrefixes = ["pdp_ip", "utun", "ipsec", "ppp", "awdl", "llw", "anpi", "lo"]
  if excludedPrefixes.contains(where: { lowercased.hasPrefix($0) }) {
    return nil
  }
  if lowercased.hasPrefix("bridge") {
    return ("hotspot", 0)
  }
  if lowercased == "en0" {
    return ("wifi", 1)
  }
  return ("lan", 2)
}

private func discoverLocalAddresses() -> [[String: Any]] {
  var interfaceList: UnsafeMutablePointer<ifaddrs>?
  guard getifaddrs(&interfaceList) == 0, let firstInterface = interfaceList else {
    return []
  }
  defer { freeifaddrs(interfaceList) }

  var discovered: [(priority: Int, interfaceName: String, address: String, kind: String)] = []
  var seenAddresses = Set<String>()

  for pointer in sequence(first: firstInterface, next: { $0.pointee.ifa_next }) {
    let entry = pointer.pointee
    let flags = Int32(entry.ifa_flags)
    guard (flags & IFF_UP) != 0, (flags & IFF_LOOPBACK) == 0 else { continue }
    guard let addressPointer = entry.ifa_addr, addressPointer.pointee.sa_family == UInt8(AF_INET) else {
      continue
    }
    let interfaceName = String(cString: entry.ifa_name)
    guard let classification = classifyInterface(interfaceName) else { continue }

    var hostBuffer = [CChar](repeating: 0, count: Int(NI_MAXHOST))
    let status = getnameinfo(
      addressPointer,
      socklen_t(addressPointer.pointee.sa_len),
      &hostBuffer,
      socklen_t(hostBuffer.count),
      nil,
      0,
      NI_NUMERICHOST
    )
    guard status == 0 else { continue }
    let address = String(cString: hostBuffer)
    guard address != "127.0.0.1", parsePrivateIpv4(address), !seenAddresses.contains(address) else {
      continue
    }
    seenAddresses.insert(address)
    discovered.append((classification.priority, interfaceName, address, classification.kind))
  }

  discovered.sort { left, right in
    if left.priority != right.priority { return left.priority < right.priority }
    return left.address < right.address
  }

  return discovered.map { item in
    [
      "interfaceName": item.interfaceName,
      "address": item.address,
      "kind": item.kind,
    ]
  }
}

private func computeWebSocketAcceptKey(_ clientKey: String) -> String {
  let combined = Data((clientKey + webSocketGuid).utf8)
  let digest = Insecure.SHA1.hash(data: combined)
  return Data(digest).base64EncodedString()
}

private func encodeServerFrame(opcode: UInt8, payload: Data) -> Data {
  var frame = Data()
  frame.append(0x80 | (opcode & 0x0f))
  let length = payload.count
  if length < 126 {
    frame.append(UInt8(length))
  } else if length <= 65535 {
    frame.append(126)
    frame.append(UInt8((length >> 8) & 0xff))
    frame.append(UInt8(length & 0xff))
  } else {
    frame.append(127)
    let wideLength = UInt64(length)
    for shift in stride(from: 56, through: 0, by: -8) {
      frame.append(UInt8((wideLength >> shift) & 0xff))
    }
  }
  frame.append(payload)
  return frame
}

private final class LocalServerClient {
  let connectionId: String
  let connection: NWConnection
  var upgraded = false
  var closed = false
  var receiveBuffer = Data()
  var fragmentedOpcode: UInt8?
  var fragmentedPayload = Data()
  var handshakeTimer: DispatchWorkItem?

  init(connectionId: String, connection: NWConnection) {
    self.connectionId = connectionId
    self.connection = connection
  }
}

private final class LocalClientConnection {
  let clientId: String
  let connection: NWConnection
  var openEmitted = false
  var closedEmitted = false

  init(clientId: String, connection: NWConnection) {
    self.clientId = clientId
    self.connection = connection
  }
}

public final class CataniaLocalServerModule: Module {
  private let queue = DispatchQueue(label: "co.timx.catania.localserver")
  private var listener: NWListener?
  private var serverHtmlData = Data()
  private var serverPort: Int = 0
  private var startGeneration: Int = 0
  private var serverClients: [String: LocalServerClient] = [:]
  private var pendingClients: [String: LocalServerClient] = [:]
  private var outboundClients: [String: LocalClientConnection] = [:]

  public func definition() -> ModuleDefinition {
    Name("CataniaLocalServer")

    Events(
      "onServerClientOpen",
      "onServerClientMessage",
      "onServerClientClose",
      "onServerError",
      "onClientOpen",
      "onClientMessage",
      "onClientClose",
      "onClientError"
    )

    AsyncFunction("startServer") { (htmlContent: String, preferredPort: Int, promise: Promise) in
      self.queue.async {
        self.startServerOnQueue(htmlContent: htmlContent, preferredPort: preferredPort, promise: promise)
      }
    }

    AsyncFunction("stopServer") { (promise: Promise) in
      self.queue.async {
        self.stopServerOnQueue()
        promise.resolve(nil)
      }
    }

    AsyncFunction("sendToClient") { (connectionId: String, payload: String, promise: Promise) in
      self.queue.async {
        guard let client = self.serverClients[connectionId], client.upgraded, !client.closed else {
          promise.resolve(nil)
          return
        }
        let frame = encodeServerFrame(opcode: 0x1, payload: Data(payload.utf8))
        client.connection.send(content: frame, completion: .contentProcessed { error in
          if error != nil {
            self.queue.async {
              self.closeServerClientOnQueue(client, emitClose: true)
            }
          }
        })
        promise.resolve(nil)
      }
    }

    AsyncFunction("closeClient") { (connectionId: String, promise: Promise) in
      self.queue.async {
        if let client = self.serverClients[connectionId] ?? self.pendingClients[connectionId] {
          self.sendCloseAndCancelOnQueue(client, statusCode: 1000)
        }
        promise.resolve(nil)
      }
    }

    AsyncFunction("getLocalAddresses") { () -> [[String: Any]] in
      return discoverLocalAddresses()
    }

    AsyncFunction("connectClient") { (clientId: String, host: String, port: Int, promise: Promise) in
      guard parsePrivateIpv4(host), isValidLocalPort(port) else {
        promise.reject("INVALID_ENDPOINT", "Only private local network IPv4 addresses on ports 1024-65535 are allowed.")
        return
      }
      self.queue.async {
        self.connectClientOnQueue(clientId: clientId, host: host, port: port)
        promise.resolve(nil)
      }
    }

    AsyncFunction("sendFromClient") { (clientId: String, payload: String, promise: Promise) in
      self.queue.async {
        guard let client = self.outboundClients[clientId], !client.closedEmitted else {
          promise.resolve(nil)
          return
        }
        let metadata = NWProtocolWebSocket.Metadata(opcode: .text)
        let context = NWConnection.ContentContext(identifier: "CataniaText", metadata: [metadata])
        client.connection.send(content: Data(payload.utf8), contentContext: context, isComplete: true, completion: .contentProcessed { error in
          if let error = error {
            self.queue.async {
              self.failOutboundClientOnQueue(client, message: error.localizedDescription)
            }
          }
        })
        promise.resolve(nil)
      }
    }

    AsyncFunction("disconnectClient") { (clientId: String, promise: Promise) in
      self.queue.async {
        if let client = self.outboundClients.removeValue(forKey: clientId) {
          self.closeOutboundClientOnQueue(client, emitClose: true)
        }
        promise.resolve(nil)
      }
    }

    OnDestroy {
      self.queue.sync {
        self.stopServerOnQueue()
        for (_, client) in self.outboundClients {
          client.closedEmitted = true
          client.connection.cancel()
        }
        self.outboundClients.removeAll()
      }
    }
  }

  private func startServerOnQueue(htmlContent: String, preferredPort: Int, promise: Promise) {
    stopServerOnQueue()
    serverHtmlData = Data(htmlContent.utf8)
    startGeneration += 1
    let currentGeneration = startGeneration
    let chosenPort = isValidLocalPort(preferredPort) ? preferredPort : 0
    beginListenerOnQueue(
      port: chosenPort,
      allowFallback: chosenPort != 0,
      generation: currentGeneration,
      promise: promise
    )
  }

  private func beginListenerOnQueue(port: Int, allowFallback: Bool, generation: Int, promise: Promise) {
    guard generation == startGeneration else {
      promise.reject("SERVER_CANCELLED", "Server startup was cancelled.")
      return
    }
    let parameters = NWParameters.tcp
    parameters.allowLocalEndpointReuse = true
    parameters.includePeerToPeer = true

    let listenerPort: NWEndpoint.Port = port == 0 ? .any : (NWEndpoint.Port(rawValue: UInt16(port)) ?? .any)
    let createdListener: NWListener
    do {
      createdListener = try NWListener(using: parameters, on: listenerPort)
    } catch {
      if allowFallback {
        beginListenerOnQueue(port: 0, allowFallback: false, generation: generation, promise: promise)
      } else {
        promise.reject("SERVER_START_FAILED", error.localizedDescription)
      }
      return
    }

    self.listener = createdListener
    var settled = false

    createdListener.stateUpdateHandler = { [weak self] state in
      guard let self = self, generation == self.startGeneration else { return }
      switch state {
      case .ready:
        let boundPort = Int(createdListener.port?.rawValue ?? 0)
        self.serverPort = boundPort
        if !settled {
          settled = true
          promise.resolve([
            "port": boundPort,
            "addresses": discoverLocalAddresses(),
          ])
        }
      case .failed(let error):
        if !settled {
          createdListener.cancel()
          if self.listener === createdListener {
            self.listener = nil
          }
          if allowFallback {
            self.beginListenerOnQueue(port: 0, allowFallback: false, generation: generation, promise: promise)
          } else {
            settled = true
            promise.reject("SERVER_START_FAILED", error.localizedDescription)
          }
        } else {
          self.sendEvent("onServerError", ["message": error.localizedDescription])
          self.stopServerOnQueue()
        }
      case .cancelled:
        if !settled {
          settled = true
          promise.reject("SERVER_CANCELLED", "Server startup was cancelled.")
        }
      default:
        break
      }
    }

    createdListener.newConnectionHandler = { [weak self] connection in
      self?.acceptConnectionOnQueue(connection)
    }

    createdListener.start(queue: queue)
  }

  private func stopServerOnQueue() {
    startGeneration += 1
    listener?.cancel()
    listener = nil
    serverPort = 0

    let activeClients = Array(serverClients.values)
    let waitingClients = Array(pendingClients.values)
    serverClients.removeAll()
    pendingClients.removeAll()

    for client in waitingClients {
      client.handshakeTimer?.cancel()
      client.handshakeTimer = nil
      client.closed = true
      client.connection.cancel()
    }
    for client in activeClients {
      client.handshakeTimer?.cancel()
      client.handshakeTimer = nil
      client.closed = true
      client.connection.cancel()
      sendEvent("onServerClientClose", ["connectionId": client.connectionId])
    }
  }

  private func acceptConnectionOnQueue(_ connection: NWConnection) {
    let connectionId = UUID().uuidString
    let client = LocalServerClient(connectionId: connectionId, connection: connection)
    pendingClients[connectionId] = client

    let timeoutItem = DispatchWorkItem { [weak self] in
      guard let self = self, !client.upgraded, !client.closed else { return }
      self.closeServerClientOnQueue(client, emitClose: false)
    }
    client.handshakeTimer = timeoutItem
    queue.asyncAfter(deadline: .now() + handshakeTimeoutSeconds, execute: timeoutItem)

    connection.stateUpdateHandler = { [weak self] state in
      guard let self = self else { return }
      switch state {
      case .failed, .cancelled:
        self.closeServerClientOnQueue(client, emitClose: client.upgraded)
      default:
        break
      }
    }

    connection.start(queue: queue)
    receiveServerDataOnQueue(client)
  }

  private func receiveServerDataOnQueue(_ client: LocalServerClient) {
    guard !client.closed else { return }
    client.connection.receive(minimumIncompleteLength: 1, maximumLength: 65536) { [weak self] data, _, isComplete, error in
      guard let self = self, !client.closed else { return }
      if let data = data, !data.isEmpty {
        client.receiveBuffer.append(data)
        if !client.upgraded {
          self.processHttpRequestOnQueue(client)
        } else {
          self.processWebSocketFramesOnQueue(client)
        }
      }
      if client.closed { return }
      if error != nil || isComplete {
        self.closeServerClientOnQueue(client, emitClose: client.upgraded)
        return
      }
      if client.upgraded || client.handshakeTimer != nil {
        self.receiveServerDataOnQueue(client)
      }
    }
  }

  private func processHttpRequestOnQueue(_ client: LocalServerClient) {
    let delimiter = Data("\r\n\r\n".utf8)
    guard let range = client.receiveBuffer.range(of: delimiter) else {
      if client.receiveBuffer.count > maximumHttpHeaderBytes {
        sendHttpResponseAndCloseOnQueue(client, status: "431 Request Header Fields Too Large", contentType: "text/plain; charset=utf-8", body: Data())
      }
      return
    }
    let headerEndIndex = range.lowerBound
    if headerEndIndex > maximumHttpHeaderBytes {
      sendHttpResponseAndCloseOnQueue(client, status: "431 Request Header Fields Too Large", contentType: "text/plain; charset=utf-8", body: Data())
      return
    }
    let headerData = client.receiveBuffer.subdata(in: 0..<headerEndIndex)
    let remainingData = client.receiveBuffer.subdata(in: range.upperBound..<client.receiveBuffer.count)
    client.receiveBuffer = remainingData
    client.handshakeTimer?.cancel()
    client.handshakeTimer = nil

    guard let headerText = String(data: headerData, encoding: .utf8) else {
      sendHttpResponseAndCloseOnQueue(client, status: "400 Bad Request", contentType: "text/plain; charset=utf-8", body: Data())
      return
    }

    let lines = headerText.components(separatedBy: "\r\n")
    guard let requestLine = lines.first else {
      sendHttpResponseAndCloseOnQueue(client, status: "400 Bad Request", contentType: "text/plain; charset=utf-8", body: Data())
      return
    }
    let requestParts = requestLine.split(separator: " ")
    guard requestParts.count >= 2 else {
      sendHttpResponseAndCloseOnQueue(client, status: "400 Bad Request", contentType: "text/plain; charset=utf-8", body: Data())
      return
    }
    let method = String(requestParts[0]).uppercased()
    let target = String(requestParts[1])
    let path = target.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false).first.map(String.init) ?? "/"

    var headers: [String: String] = [:]
    for line in lines.dropFirst() {
      guard let colonIndex = line.firstIndex(of: ":") else { continue }
      let key = line[..<colonIndex].trimmingCharacters(in: .whitespaces).lowercased()
      let value = line[line.index(after: colonIndex)...].trimmingCharacters(in: .whitespaces)
      headers[key] = value
    }

    guard method == "GET" else {
      sendHttpResponseAndCloseOnQueue(client, status: "405 Method Not Allowed", contentType: "text/plain; charset=utf-8", body: Data("Method Not Allowed".utf8))
      return
    }

    if path == "/ws" {
      let upgradeHeader = headers["upgrade"]?.lowercased() ?? ""
      let connectionTokens = (headers["connection"]?.lowercased() ?? "")
        .split(separator: ",")
        .map { $0.trimmingCharacters(in: .whitespaces) }
      guard upgradeHeader == "websocket",
            connectionTokens.contains("upgrade"),
            let clientKey = headers["sec-websocket-key"],
            !clientKey.isEmpty else {
        sendHttpResponseAndCloseOnQueue(client, status: "400 Bad Request", contentType: "text/plain; charset=utf-8", body: Data("Expected WebSocket upgrade".utf8))
        return
      }
      guard serverClients.count < maximumWebSocketClients else {
        sendHttpResponseAndCloseOnQueue(client, status: "503 Service Unavailable", contentType: "text/plain; charset=utf-8", body: Data("Room is full".utf8))
        return
      }
      let acceptKey = computeWebSocketAcceptKey(clientKey)
      let response = [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        "Sec-WebSocket-Accept: \(acceptKey)",
        "",
        "",
      ].joined(separator: "\r\n")
      pendingClients.removeValue(forKey: client.connectionId)
      client.upgraded = true
      serverClients[client.connectionId] = client
      client.connection.send(content: Data(response.utf8), completion: .contentProcessed { [weak self] error in
        guard let self = self else { return }
        if error != nil {
          self.queue.async {
            self.closeServerClientOnQueue(client, emitClose: true)
          }
        }
      })
      sendEvent("onServerClientOpen", ["connectionId": client.connectionId])
      if !client.receiveBuffer.isEmpty {
        processWebSocketFramesOnQueue(client)
      }
      return
    }

    if path == "/" || path == "/index.html" {
      sendHttpResponseAndCloseOnQueue(client, status: "200 OK", contentType: "text/html; charset=utf-8", body: serverHtmlData)
      return
    }

    if path == "/favicon.ico" {
      sendHttpResponseAndCloseOnQueue(client, status: "204 No Content", contentType: "text/plain", body: Data())
      return
    }

    sendHttpResponseAndCloseOnQueue(client, status: "404 Not Found", contentType: "text/plain; charset=utf-8", body: Data("Not Found".utf8))
  }

  private func sendHttpResponseAndCloseOnQueue(_ client: LocalServerClient, status: String, contentType: String, body: Data) {
    pendingClients.removeValue(forKey: client.connectionId)
    client.closed = true
    let header = [
      "HTTP/1.1 \(status)",
      "Content-Type: \(contentType)",
      "Content-Length: \(body.count)",
      "Cache-Control: no-store",
      "Connection: close",
      "",
      "",
    ].joined(separator: "\r\n")
    var response = Data(header.utf8)
    response.append(body)
    client.connection.send(content: response, completion: .contentProcessed { _ in
      client.connection.cancel()
    })
  }

  private func processWebSocketFramesOnQueue(_ client: LocalServerClient) {
    while !client.closed {
      let bytes = [UInt8](client.receiveBuffer)
      guard bytes.count >= 2 else { return }
      let firstByte = bytes[0]
      let secondByte = bytes[1]
      let fin = (firstByte & 0x80) != 0
      let rsv = firstByte & 0x70
      let opcode = firstByte & 0x0f
      let masked = (secondByte & 0x80) != 0
      if rsv != 0 || !masked {
        sendCloseAndCancelOnQueue(client, statusCode: 1002)
        return
      }

      var offset = 2
      var payloadLength = Int64(secondByte & 0x7f)
      if payloadLength == 126 {
        guard bytes.count >= offset + 2 else { return }
        payloadLength = (Int64(bytes[offset]) << 8) | Int64(bytes[offset + 1])
        offset += 2
      } else if payloadLength == 127 {
        guard bytes.count >= offset + 8 else { return }
        if (bytes[offset] & 0x80) != 0 {
          sendCloseAndCancelOnQueue(client, statusCode: 1002)
          return
        }
        payloadLength = 0
        for index in 0..<8 {
          payloadLength = (payloadLength << 8) | Int64(bytes[offset + index])
        }
        offset += 8
      }

      let isControlFrame = opcode >= 0x8
      if isControlFrame && (!fin || payloadLength > 125) {
        sendCloseAndCancelOnQueue(client, statusCode: 1002)
        return
      }
      if payloadLength < 0 || payloadLength > Int64(maximumClientMessageBytes) {
        sendCloseAndCancelOnQueue(client, statusCode: 1009)
        return
      }
      let framePayloadCount = Int(payloadLength)
      let totalFrameBytes = offset + 4 + framePayloadCount
      guard bytes.count >= totalFrameBytes else { return }

      let maskBytes = Array(bytes[offset..<(offset + 4)])
      offset += 4
      var payload = Data(count: framePayloadCount)
      for index in 0..<framePayloadCount {
        payload[index] = bytes[offset + index] ^ maskBytes[index % 4]
      }
      client.receiveBuffer.removeFirst(totalFrameBytes)

      switch opcode {
      case 0x8:
        sendCloseAndCancelOnQueue(client, statusCode: 1000)
        return
      case 0x9:
        let pong = encodeServerFrame(opcode: 0xA, payload: payload)
        client.connection.send(content: pong, completion: .contentProcessed { _ in })
      case 0xA:
        break
      case 0x1, 0x2:
        if client.fragmentedOpcode != nil {
          sendCloseAndCancelOnQueue(client, statusCode: 1002)
          return
        }
        if fin {
          emitClientTextMessageOnQueue(client, payload: payload)
        } else {
          client.fragmentedOpcode = opcode
          client.fragmentedPayload = payload
        }
      case 0x0:
        guard client.fragmentedOpcode != nil else {
          sendCloseAndCancelOnQueue(client, statusCode: 1002)
          return
        }
        if client.fragmentedPayload.count + payload.count > maximumClientMessageBytes {
          sendCloseAndCancelOnQueue(client, statusCode: 1009)
          return
        }
        client.fragmentedPayload.append(payload)
        if fin {
          let completePayload = client.fragmentedPayload
          client.fragmentedOpcode = nil
          client.fragmentedPayload = Data()
          emitClientTextMessageOnQueue(client, payload: completePayload)
        }
      default:
        sendCloseAndCancelOnQueue(client, statusCode: 1002)
        return
      }
    }
  }

  private func emitClientTextMessageOnQueue(_ client: LocalServerClient, payload: Data) {
    guard let text = String(data: payload, encoding: .utf8) else {
      sendCloseAndCancelOnQueue(client, statusCode: 1007)
      return
    }
    sendEvent("onServerClientMessage", [
      "connectionId": client.connectionId,
      "payload": text,
    ])
  }

  private func sendCloseAndCancelOnQueue(_ client: LocalServerClient, statusCode: UInt16) {
    guard !client.closed else { return }
    let emitClose = client.upgraded
    client.closed = true
    client.handshakeTimer?.cancel()
    client.handshakeTimer = nil
    pendingClients.removeValue(forKey: client.connectionId)
    serverClients.removeValue(forKey: client.connectionId)
    if emitClose {
      var payload = Data()
      payload.append(UInt8((statusCode >> 8) & 0xff))
      payload.append(UInt8(statusCode & 0xff))
      let closeFrame = encodeServerFrame(opcode: 0x8, payload: payload)
      client.connection.send(content: closeFrame, completion: .contentProcessed { _ in
        client.connection.cancel()
      })
      sendEvent("onServerClientClose", ["connectionId": client.connectionId])
    } else {
      client.connection.cancel()
    }
  }

  private func closeServerClientOnQueue(_ client: LocalServerClient, emitClose: Bool) {
    guard !client.closed else { return }
    client.closed = true
    client.handshakeTimer?.cancel()
    client.handshakeTimer = nil
    pendingClients.removeValue(forKey: client.connectionId)
    serverClients.removeValue(forKey: client.connectionId)
    client.connection.cancel()
    if emitClose {
      sendEvent("onServerClientClose", ["connectionId": client.connectionId])
    }
  }

  private func connectClientOnQueue(clientId: String, host: String, port: Int) {
    if let existing = outboundClients.removeValue(forKey: clientId) {
      closeOutboundClientOnQueue(existing, emitClose: false)
    }
    guard let url = URL(string: "ws://\(host):\(port)/ws") else {
      sendEvent("onClientError", ["clientId": clientId, "message": "Invalid local server address."])
      sendEvent("onClientClose", ["clientId": clientId])
      return
    }
    let parameters = NWParameters.tcp
    parameters.includePeerToPeer = true
    let webSocketOptions = NWProtocolWebSocket.Options()
    webSocketOptions.autoReplyPing = true
    webSocketOptions.maximumMessageSize = maximumServerMessageBytes
    parameters.defaultProtocolStack.applicationProtocols.insert(webSocketOptions, at: 0)

    let connection = NWConnection(to: .url(url), using: parameters)
    let client = LocalClientConnection(clientId: clientId, connection: connection)
    outboundClients[clientId] = client

    connection.stateUpdateHandler = { [weak self] state in
      guard let self = self, self.outboundClients[clientId] === client else { return }
      switch state {
      case .ready:
        if !client.openEmitted && !client.closedEmitted {
          client.openEmitted = true
          self.sendEvent("onClientOpen", ["clientId": clientId])
          self.receiveOutboundMessageOnQueue(client)
        }
      case .failed(let error):
        self.failOutboundClientOnQueue(client, message: error.localizedDescription)
      case .cancelled:
        self.closeOutboundClientOnQueue(client, emitClose: true)
      default:
        break
      }
    }

    connection.start(queue: queue)
  }

  private func receiveOutboundMessageOnQueue(_ client: LocalClientConnection) {
    guard !client.closedEmitted else { return }
    client.connection.receiveMessage { [weak self] data, context, _, error in
      guard let self = self, !client.closedEmitted else { return }
      if let error = error {
        self.failOutboundClientOnQueue(client, message: error.localizedDescription)
        return
      }
      if let metadata = context?.protocolMetadata(definition: NWProtocolWebSocket.definition) as? NWProtocolWebSocket.Metadata {
        switch metadata.opcode {
        case .text, .binary:
          if let data = data {
            guard data.count <= maximumServerMessageBytes, let text = String(data: data, encoding: .utf8) else {
              self.failOutboundClientOnQueue(client, message: "Invalid message from local host.")
              return
            }
            self.sendEvent("onClientMessage", [
              "clientId": client.clientId,
              "payload": text,
            ])
          }
        case .close:
          self.closeOutboundClientOnQueue(client, emitClose: true)
          return
        default:
          break
        }
      }
      if !client.closedEmitted {
        self.receiveOutboundMessageOnQueue(client)
      }
    }
  }

  private func failOutboundClientOnQueue(_ client: LocalClientConnection, message: String) {
    guard !client.closedEmitted else { return }
    sendEvent("onClientError", ["clientId": client.clientId, "message": message])
    closeOutboundClientOnQueue(client, emitClose: true)
  }

  private func closeOutboundClientOnQueue(_ client: LocalClientConnection, emitClose: Bool) {
    guard !client.closedEmitted else { return }
    client.closedEmitted = true
    if outboundClients[client.clientId] === client {
      outboundClients.removeValue(forKey: client.clientId)
    }
    client.connection.cancel()
    if emitClose {
      sendEvent("onClientClose", ["clientId": client.clientId])
    }
  }
}
