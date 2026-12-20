package co.timx.catania.localserver

import android.content.Context
import android.net.ConnectivityManager
import android.util.Base64
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.EOFException
import java.io.InputStream
import java.io.OutputStream
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.ServerSocket
import java.net.Socket
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Collections
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

private const val MAXIMUM_WEBSOCKET_CLIENTS = 24
private const val MAXIMUM_HTTP_HEADER_BYTES = 8192
private const val MAXIMUM_CLIENT_MESSAGE_BYTES = 16384
private const val MAXIMUM_SERVER_MESSAGE_BYTES = 65536
private const val MINIMUM_LOCAL_PORT = 1024
private const val MAXIMUM_LOCAL_PORT = 65535
private const val HANDSHAKE_TIMEOUT_MILLISECONDS = 5000
private const val CLIENT_CONNECT_TIMEOUT_MILLISECONDS = 10000
private const val WEBSOCKET_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

private fun isPrivateIpv4(host: String): Boolean {
  val parts = host.split('.')
  if (parts.size != 4) return false
  val octets = IntArray(4)
  for (index in 0 until 4) {
    val part = parts[index]
    if (part.isEmpty() || part.length > 3) return false
    if (part.length > 1 && part[0] == '0') return false
    if (!part.all { it in '0'..'9' }) return false
    val value = part.toIntOrNull() ?: return false
    if (value < 0 || value > 255) return false
    octets[index] = value
  }
  val first = octets[0]
  val second = octets[1]
  val third = octets[2]
  val fourth = octets[3]
  return first == 10 ||
    (first == 172 && second in 16..31) ||
    (first == 192 && second == 168) ||
    (first == 169 && second == 254) ||
    (first == 127 && second == 0 && third == 0 && fourth == 1)
}

private fun isValidLocalPort(port: Int): Boolean {
  return port in MINIMUM_LOCAL_PORT..MAXIMUM_LOCAL_PORT
}

private fun classifyInterface(name: String): Pair<String, Int>? {
  val lowercased = name.lowercase()
  val excludedPrefixes = listOf("rmnet", "ccmni", "wwan", "tun", "ppp", "dummy", "lo", "v4-rmnet")
  if (excludedPrefixes.any { lowercased.startsWith(it) }) return null
  if (
    lowercased.startsWith("ap") ||
    lowercased.startsWith("swlan") ||
    lowercased.startsWith("softap") ||
    lowercased == "wlan1" ||
    lowercased.startsWith("rndis") ||
    lowercased.startsWith("tether")
  ) {
    return Pair("hotspot", 0)
  }
  if (lowercased.startsWith("wlan")) {
    return Pair("wifi", 1)
  }
  return Pair("lan", 2)
}

private fun computeWebSocketAcceptKey(clientKey: String): String {
  val digest = MessageDigest.getInstance("SHA-1")
    .digest((clientKey + WEBSOCKET_GUID).toByteArray(Charsets.UTF_8))
  return Base64.encodeToString(digest, Base64.NO_WRAP)
}

private fun readHttpHeaders(input: InputStream, maximumBytes: Int): String? {
  val buffer = ByteArrayOutputStream()
  var matched = 0
  val target = byteArrayOf('\r'.code.toByte(), '\n'.code.toByte(), '\r'.code.toByte(), '\n'.code.toByte())
  while (buffer.size() < maximumBytes) {
    val value = input.read()
    if (value == -1) return null
    buffer.write(value)
    if (value.toByte() == target[matched]) {
      matched++
      if (matched == target.size) {
        val bytes = buffer.toByteArray()
        return String(bytes, 0, bytes.size - 4, Charsets.UTF_8)
      }
    } else {
      matched = if (value.toByte() == target[0]) 1 else 0
    }
  }
  return null
}

private fun readExactBytes(input: InputStream, length: Int): ByteArray {
  val output = ByteArray(length)
  var offset = 0
  while (offset < length) {
    val count = input.read(output, offset, length - offset)
    if (count == -1) throw EOFException("Unexpected end of stream")
    offset += count
  }
  return output
}

private fun encodeFrame(opcode: Int, payload: ByteArray, mask: ByteArray?): ByteArray {
  val output = ByteArrayOutputStream(payload.size + 14)
  output.write(0x80 or (opcode and 0x0f))
  val maskBit = if (mask != null) 0x80 else 0
  val length = payload.size
  when {
    length < 126 -> output.write(maskBit or length)
    length <= 65535 -> {
      output.write(maskBit or 126)
      output.write((length ushr 8) and 0xff)
      output.write(length and 0xff)
    }
    else -> {
      output.write(maskBit or 127)
      val wideLength = length.toLong()
      for (shift in 56 downTo 0 step 8) {
        output.write(((wideLength ushr shift) and 0xffL).toInt())
      }
    }
  }
  if (mask != null) {
    output.write(mask)
    for (index in payload.indices) {
      output.write((payload[index].toInt() xor mask[index % 4].toInt()) and 0xff)
    }
  } else {
    output.write(payload)
  }
  return output.toByteArray()
}

private class ServerClientConnection(
  val connectionId: String,
  val socket: Socket,
  val outputStream: OutputStream
) {
  val writeLock = Any()
  val closed = AtomicBoolean(false)
}

private class OutboundClientConnection(
  val clientId: String,
  var socket: Socket? = null,
  var outputStream: OutputStream? = null
) {
  val writeLock = Any()
  val closed = AtomicBoolean(false)
}

class CataniaLocalServerModule : Module() {
  private val serverLock = Any()
  private val executor: ExecutorService = Executors.newCachedThreadPool { runnable ->
    Thread(runnable, "CataniaLocalServer").apply { isDaemon = true }
  }
  private val secureRandom = SecureRandom()
  private val generation = AtomicInteger(0)
  private var serverSocket: ServerSocket? = null
  private var serverHtmlBytes: ByteArray = ByteArray(0)
  private val serverClients = ConcurrentHashMap<String, ServerClientConnection>()
  private val outboundClients = ConcurrentHashMap<String, OutboundClientConnection>()

  override fun definition() = ModuleDefinition {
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

    AsyncFunction("startServer") { htmlContent: String, preferredPort: Int, promise: Promise ->
      executor.execute {
        startServerInternal(htmlContent, preferredPort, promise)
      }
    }

    AsyncFunction("stopServer") { promise: Promise ->
      executor.execute {
        stopServerInternal()
        promise.resolve(null)
      }
    }

    AsyncFunction("sendToClient") { connectionId: String, payload: String, promise: Promise ->
      executor.execute {
        val client = serverClients[connectionId]
        if (client != null && !client.closed.get()) {
          val frame = encodeFrame(0x1, payload.toByteArray(Charsets.UTF_8), null)
          try {
            synchronized(client.writeLock) {
              client.outputStream.write(frame)
              client.outputStream.flush()
            }
          } catch (_: Exception) {
            closeServerClient(client)
          }
        }
        promise.resolve(null)
      }
    }

    AsyncFunction("closeClient") { connectionId: String, promise: Promise ->
      executor.execute {
        serverClients[connectionId]?.let { client ->
          sendServerCloseAndTerminate(client, 1000)
        }
        promise.resolve(null)
      }
    }

    AsyncFunction("getLocalAddresses") {
      discoverLocalAddresses()
    }

    AsyncFunction("connectClient") { clientId: String, host: String, port: Int, promise: Promise ->
      if (!isPrivateIpv4(host) || !isValidLocalPort(port)) {
        promise.reject("INVALID_ENDPOINT", "Only private local network IPv4 addresses on ports 1024-65535 are allowed.", null)
        return@AsyncFunction
      }
      outboundClients.remove(clientId)?.let { existing ->
        closeOutboundClient(existing, emitClose = false)
      }
      val client = OutboundClientConnection(clientId)
      outboundClients[clientId] = client
      executor.execute {
        connectClientInternal(client, host, port)
      }
      promise.resolve(null)
    }

    AsyncFunction("sendFromClient") { clientId: String, payload: String, promise: Promise ->
      executor.execute {
        val client = outboundClients[clientId]
        if (client != null && !client.closed.get()) {
          val mask = ByteArray(4)
          secureRandom.nextBytes(mask)
          val frame = encodeFrame(0x1, payload.toByteArray(Charsets.UTF_8), mask)
          try {
            synchronized(client.writeLock) {
              val stream = client.outputStream ?: return@synchronized
              stream.write(frame)
              stream.flush()
            }
          } catch (error: Exception) {
            failOutboundClient(client, error.message ?: "Failed to send message.")
          }
        }
        promise.resolve(null)
      }
    }

    AsyncFunction("disconnectClient") { clientId: String, promise: Promise ->
      executor.execute {
        outboundClients.remove(clientId)?.let { client ->
          closeOutboundClient(client, emitClose = true)
        }
        promise.resolve(null)
      }
    }

    OnDestroy {
      stopServerInternal()
      val clients = outboundClients.values.toList()
      outboundClients.clear()
      for (client in clients) {
        client.closed.set(true)
        try {
          client.socket?.close()
        } catch (_: Exception) {
        }
      }
      executor.shutdownNow()
    }
  }

  private fun discoverLocalAddresses(): List<Map<String, Any>> {
    data class Entry(val priority: Int, val interfaceName: String, val address: String, val kind: String)
    val discovered = mutableListOf<Entry>()
    val seen = mutableSetOf<String>()

    fun record(interfaceName: String, hostAddress: String?) {
      if (hostAddress.isNullOrEmpty() || hostAddress == "127.0.0.1") return
      if (!isPrivateIpv4(hostAddress) || !seen.add(hostAddress)) return
      val classification = classifyInterface(interfaceName) ?: return
      discovered.add(Entry(classification.second, interfaceName, hostAddress, classification.first))
    }

    try {
      val interfaces = Collections.list(NetworkInterface.getNetworkInterfaces() ?: Collections.emptyEnumeration())
      for (networkInterface in interfaces) {
        if (!networkInterface.isUp || networkInterface.isLoopback) continue
        val interfaceName = networkInterface.name ?: continue
        for (address in Collections.list(networkInterface.inetAddresses)) {
          if (address is Inet4Address && !address.isLoopbackAddress) {
            record(interfaceName, address.hostAddress)
          }
        }
      }
    } catch (_: Exception) {
    }

    if (discovered.isEmpty()) {
      try {
        val context = appContext.reactContext
        val connectivityManager = context?.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
        if (connectivityManager != null) {
          for (network in connectivityManager.allNetworks) {
            val properties = connectivityManager.getLinkProperties(network) ?: continue
            val interfaceName = properties.interfaceName ?: continue
            for (linkAddress in properties.linkAddresses) {
              val address = linkAddress.address
              if (address is Inet4Address && !address.isLoopbackAddress) {
                record(interfaceName, address.hostAddress)
              }
            }
          }
        }
      } catch (_: Exception) {
      }
    }

    discovered.sortWith(compareBy<Entry>({ it.priority }, { it.address }))
    return discovered.map { entry ->
      mapOf(
        "interfaceName" to entry.interfaceName,
        "address" to entry.address,
        "kind" to entry.kind
      )
    }
  }

  private fun startServerInternal(htmlContent: String, preferredPort: Int, promise: Promise) {
    stopServerInternal()
    val currentGeneration = generation.incrementAndGet()
    val htmlBytes = htmlContent.toByteArray(Charsets.UTF_8)
    val socket = try {
      createBoundServerSocket(preferredPort)
    } catch (error: Exception) {
      promise.reject("SERVER_START_FAILED", error.message ?: "Could not start local server.", error)
      return
    }

    synchronized(serverLock) {
      if (currentGeneration != generation.get()) {
        try {
          socket.close()
        } catch (_: Exception) {
        }
        promise.reject("SERVER_CANCELLED", "Server startup was cancelled.", null)
        return
      }
      serverHtmlBytes = htmlBytes
      serverSocket = socket
    }

    promise.resolve(
      mapOf(
        "port" to socket.localPort,
        "addresses" to discoverLocalAddresses()
      )
    )

    executor.execute {
      acceptLoop(socket, currentGeneration)
    }
  }

  private fun createBoundServerSocket(preferredPort: Int): ServerSocket {
    val wildcard = InetAddress.getByName("0.0.0.0")
    if (isValidLocalPort(preferredPort)) {
      try {
        return ServerSocket().apply {
          reuseAddress = true
          bind(InetSocketAddress(wildcard, preferredPort), 32)
        }
      } catch (_: Exception) {
      }
    }
    return ServerSocket().apply {
      reuseAddress = true
      bind(InetSocketAddress(wildcard, 0), 32)
    }
  }

  private fun acceptLoop(socket: ServerSocket, currentGeneration: Int) {
    while (!socket.isClosed && currentGeneration == generation.get()) {
      val accepted = try {
        socket.accept()
      } catch (error: Exception) {
        if (!socket.isClosed && currentGeneration == generation.get()) {
          sendEvent("onServerError", mapOf("message" to (error.message ?: "Local server stopped unexpectedly.")))
        }
        break
      }
      executor.execute {
        handleIncomingConnection(accepted)
      }
    }
  }

  private fun stopServerInternal() {
    generation.incrementAndGet()
    val socketToClose: ServerSocket?
    synchronized(serverLock) {
      socketToClose = serverSocket
      serverSocket = null
    }
    try {
      socketToClose?.close()
    } catch (_: Exception) {
    }
    val activeClients = serverClients.values.toList()
    serverClients.clear()
    for (client in activeClients) {
      if (client.closed.compareAndSet(false, true)) {
        try {
          client.socket.close()
        } catch (_: Exception) {
        }
        sendEvent("onServerClientClose", mapOf("connectionId" to client.connectionId))
      }
    }
  }

  private fun handleIncomingConnection(socket: Socket) {
    var upgradedClient: ServerClientConnection? = null
    try {
      socket.soTimeout = HANDSHAKE_TIMEOUT_MILLISECONDS
      socket.tcpNoDelay = true
      val input = BufferedInputStream(socket.getInputStream())
      val output = socket.getOutputStream()

      val rawHeaders = readHttpHeaders(input, MAXIMUM_HTTP_HEADER_BYTES)
      if (rawHeaders == null) {
        writeHttpResponse(output, "400 Bad Request", "text/plain; charset=utf-8", ByteArray(0))
        return
      }

      val lines = rawHeaders.split("\r\n")
      val requestParts = lines.firstOrNull()?.split(" ") ?: emptyList()
      if (requestParts.size < 2) {
        writeHttpResponse(output, "400 Bad Request", "text/plain; charset=utf-8", ByteArray(0))
        return
      }
      val method = requestParts[0].uppercase()
      val target = requestParts[1]
      val path = target.substringBefore('?')

      val headers = mutableMapOf<String, String>()
      for (line in lines.drop(1)) {
        val separator = line.indexOf(':')
        if (separator <= 0) continue
        val key = line.substring(0, separator).trim().lowercase()
        val value = line.substring(separator + 1).trim()
        headers[key] = value
      }

      if (method != "GET") {
        writeHttpResponse(output, "405 Method Not Allowed", "text/plain; charset=utf-8", "Method Not Allowed".toByteArray(Charsets.UTF_8))
        return
      }

      when (path) {
        "/ws" -> {
          val upgrade = headers["upgrade"]?.lowercase()
          val connectionTokens = headers["connection"]?.lowercase()?.split(',')?.map { it.trim() } ?: emptyList()
          val clientKey = headers["sec-websocket-key"]
          if (upgrade != "websocket" || !connectionTokens.contains("upgrade") || clientKey.isNullOrEmpty()) {
            writeHttpResponse(output, "400 Bad Request", "text/plain; charset=utf-8", "Expected WebSocket upgrade".toByteArray(Charsets.UTF_8))
            return
          }
          if (serverClients.size >= MAXIMUM_WEBSOCKET_CLIENTS) {
            writeHttpResponse(output, "503 Service Unavailable", "text/plain; charset=utf-8", "Room is full".toByteArray(Charsets.UTF_8))
            return
          }
          val acceptKey = computeWebSocketAcceptKey(clientKey)
          val response =
            "HTTP/1.1 101 Switching Protocols\r\n" +
              "Upgrade: websocket\r\n" +
              "Connection: Upgrade\r\n" +
              "Sec-WebSocket-Accept: $acceptKey\r\n\r\n"
          output.write(response.toByteArray(Charsets.UTF_8))
          output.flush()
          socket.soTimeout = 0

          val connectionId = UUID.randomUUID().toString()
          val client = ServerClientConnection(connectionId, socket, output)
          serverClients[connectionId] = client
          upgradedClient = client
          sendEvent("onServerClientOpen", mapOf("connectionId" to connectionId))
          readServerWebSocketFrames(client, input)
        }
        "/", "/index.html" -> {
          val htmlBytes = synchronized(serverLock) { serverHtmlBytes }
          writeHttpResponse(output, "200 OK", "text/html; charset=utf-8", htmlBytes)
        }
        "/favicon.ico" -> {
          writeHttpResponse(output, "204 No Content", "text/plain", ByteArray(0))
        }
        else -> {
          writeHttpResponse(output, "404 Not Found", "text/plain; charset=utf-8", "Not Found".toByteArray(Charsets.UTF_8))
        }
      }
    } catch (_: Exception) {
    } finally {
      if (upgradedClient != null) {
        closeServerClient(upgradedClient)
      } else {
        try {
          socket.close()
        } catch (_: Exception) {
        }
      }
    }
  }

  private fun writeHttpResponse(output: OutputStream, status: String, contentType: String, body: ByteArray) {
    val headers =
      "HTTP/1.1 $status\r\n" +
        "Content-Type: $contentType\r\n" +
        "Content-Length: ${body.size}\r\n" +
        "Cache-Control: no-store\r\n" +
        "Connection: close\r\n\r\n"
    output.write(headers.toByteArray(Charsets.UTF_8))
    if (body.isNotEmpty()) {
      output.write(body)
    }
    output.flush()
  }

  private fun readServerWebSocketFrames(client: ServerClientConnection, input: InputStream) {
    var fragmented = false
    val fragmentBuffer = ByteArrayOutputStream()
    while (!client.closed.get()) {
      val firstByte = input.read()
      if (firstByte == -1) return
      val secondByte = input.read()
      if (secondByte == -1) return

      val fin = (firstByte and 0x80) != 0
      val rsv = firstByte and 0x70
      val opcode = firstByte and 0x0f
      val masked = (secondByte and 0x80) != 0
      if (rsv != 0 || !masked) {
        sendServerCloseAndTerminate(client, 1002)
        return
      }

      val payloadLength = readPayloadLength(input, secondByte and 0x7f)
      if (payloadLength == null) {
        sendServerCloseAndTerminate(client, 1002)
        return
      }
      val isControlFrame = opcode >= 0x8
      if (isControlFrame && (!fin || payloadLength > 125)) {
        sendServerCloseAndTerminate(client, 1002)
        return
      }
      if (payloadLength > MAXIMUM_CLIENT_MESSAGE_BYTES) {
        sendServerCloseAndTerminate(client, 1009)
        return
      }

      val mask = readExactBytes(input, 4)
      val payload = readExactBytes(input, payloadLength.toInt())
      for (index in payload.indices) {
        payload[index] = (payload[index].toInt() xor mask[index % 4].toInt()).toByte()
      }

      when (opcode) {
        0x8 -> {
          sendServerCloseAndTerminate(client, 1000)
          return
        }
        0x9 -> {
          val pong = encodeFrame(0xA, payload, null)
          synchronized(client.writeLock) {
            client.outputStream.write(pong)
            client.outputStream.flush()
          }
        }
        0xA -> {
        }
        0x1, 0x2 -> {
          if (fragmented) {
            sendServerCloseAndTerminate(client, 1002)
            return
          }
          if (fin) {
            emitDecodedTextMessage(client, payload)
          } else {
            fragmented = true
            fragmentBuffer.reset()
            fragmentBuffer.write(payload)
          }
        }
        0x0 -> {
          if (!fragmented) {
            sendServerCloseAndTerminate(client, 1002)
            return
          }
          if (fragmentBuffer.size() + payload.size > MAXIMUM_CLIENT_MESSAGE_BYTES) {
            sendServerCloseAndTerminate(client, 1009)
            return
          }
          fragmentBuffer.write(payload)
          if (fin) {
            fragmented = false
            emitDecodedTextMessage(client, fragmentBuffer.toByteArray())
            fragmentBuffer.reset()
          }
        }
        else -> {
          sendServerCloseAndTerminate(client, 1002)
          return
        }
      }
    }
  }

  private fun readPayloadLength(input: InputStream, indicator: Int): Long? {
    return when {
      indicator < 126 -> indicator.toLong()
      indicator == 126 -> {
        val bytes = readExactBytes(input, 2)
        (((bytes[0].toInt() and 0xff) shl 8) or (bytes[1].toInt() and 0xff)).toLong()
      }
      else -> {
        val bytes = readExactBytes(input, 8)
        if ((bytes[0].toInt() and 0x80) != 0) return null
        var result = 0L
        for (byte in bytes) {
          result = (result shl 8) or (byte.toLong() and 0xffL)
        }
        result
      }
    }
  }

  private fun emitDecodedTextMessage(client: ServerClientConnection, payload: ByteArray) {
    val text = try {
      Charsets.UTF_8.newDecoder().decode(java.nio.ByteBuffer.wrap(payload)).toString()
    } catch (_: Exception) {
      sendServerCloseAndTerminate(client, 1007)
      return
    }
    sendEvent(
      "onServerClientMessage",
      mapOf(
        "connectionId" to client.connectionId,
        "payload" to text
      )
    )
  }

  private fun sendServerCloseAndTerminate(client: ServerClientConnection, statusCode: Int) {
    if (client.closed.compareAndSet(false, true)) {
      serverClients.remove(client.connectionId)
      val payload = byteArrayOf(((statusCode ushr 8) and 0xff).toByte(), (statusCode and 0xff).toByte())
      try {
        val frame = encodeFrame(0x8, payload, null)
        synchronized(client.writeLock) {
          client.outputStream.write(frame)
          client.outputStream.flush()
        }
      } catch (_: Exception) {
      }
      try {
        client.socket.close()
      } catch (_: Exception) {
      }
      sendEvent("onServerClientClose", mapOf("connectionId" to client.connectionId))
    }
  }

  private fun closeServerClient(client: ServerClientConnection) {
    if (client.closed.compareAndSet(false, true)) {
      serverClients.remove(client.connectionId)
      try {
        client.socket.close()
      } catch (_: Exception) {
      }
      sendEvent("onServerClientClose", mapOf("connectionId" to client.connectionId))
    }
  }

  private fun connectClientInternal(client: OutboundClientConnection, host: String, port: Int) {
    val clientId = client.clientId
    if (client.closed.get()) return
    val socket = Socket()
    try {
      socket.tcpNoDelay = true
      socket.connect(InetSocketAddress(host, port), CLIENT_CONNECT_TIMEOUT_MILLISECONDS)
      socket.soTimeout = CLIENT_CONNECT_TIMEOUT_MILLISECONDS
      synchronized(client.writeLock) {
        if (client.closed.get()) {
          socket.close()
          return
        }
        client.socket = socket
        client.outputStream = socket.getOutputStream()
      }

      val keyBytes = ByteArray(16)
      secureRandom.nextBytes(keyBytes)
      val clientKey = Base64.encodeToString(keyBytes, Base64.NO_WRAP)
      val request =
        "GET /ws HTTP/1.1\r\n" +
          "Host: $host:$port\r\n" +
          "Upgrade: websocket\r\n" +
          "Connection: Upgrade\r\n" +
          "Sec-WebSocket-Key: $clientKey\r\n" +
          "Sec-WebSocket-Version: 13\r\n\r\n"
      synchronized(client.writeLock) {
        client.outputStream?.write(request.toByteArray(Charsets.UTF_8))
        client.outputStream?.flush()
      }

      val input = BufferedInputStream(socket.getInputStream())
      val rawResponse = readHttpHeaders(input, MAXIMUM_HTTP_HEADER_BYTES)
        ?: throw IllegalStateException("Invalid handshake response from local host.")
      val lines = rawResponse.split("\r\n")
      val statusLine = lines.firstOrNull() ?: throw IllegalStateException("Missing handshake status line.")
      if (!statusLine.startsWith("HTTP/1.1 101") && !statusLine.startsWith("HTTP/1.0 101")) {
        throw IllegalStateException("Local host rejected WebSocket connection.")
      }
      val headers = mutableMapOf<String, String>()
      for (line in lines.drop(1)) {
        val separator = line.indexOf(':')
        if (separator <= 0) continue
        headers[line.substring(0, separator).trim().lowercase()] = line.substring(separator + 1).trim()
      }
      val expectedAccept = computeWebSocketAcceptKey(clientKey)
      if (headers["sec-websocket-accept"] != expectedAccept) {
        throw IllegalStateException("Local host failed WebSocket handshake verification.")
      }

      socket.soTimeout = 0
      if (client.closed.get()) {
        socket.close()
        return
      }
      sendEvent("onClientOpen", mapOf("clientId" to clientId))
      readOutboundWebSocketFrames(client, input)
    } catch (error: Exception) {
      failOutboundClient(client, error.message ?: "Unable to connect to local host.")
    } finally {
      closeOutboundClient(client, emitClose = true)
    }
  }

  private fun readOutboundWebSocketFrames(client: OutboundClientConnection, input: InputStream) {
    var fragmented = false
    val fragmentBuffer = ByteArrayOutputStream()
    while (!client.closed.get()) {
      val firstByte = input.read()
      if (firstByte == -1) return
      val secondByte = input.read()
      if (secondByte == -1) return

      val fin = (firstByte and 0x80) != 0
      val rsv = firstByte and 0x70
      val opcode = firstByte and 0x0f
      val masked = (secondByte and 0x80) != 0
      if (rsv != 0 || masked) {
        failOutboundClient(client, "Protocol error from local host.")
        return
      }

      val payloadLength = readPayloadLength(input, secondByte and 0x7f)
      if (payloadLength == null) {
        failOutboundClient(client, "Invalid frame length from local host.")
        return
      }
      val isControlFrame = opcode >= 0x8
      if (isControlFrame && (!fin || payloadLength > 125)) {
        failOutboundClient(client, "Invalid control frame from local host.")
        return
      }
      if (payloadLength > MAXIMUM_SERVER_MESSAGE_BYTES) {
        failOutboundClient(client, "Message from local host is too large.")
        return
      }

      val payload = readExactBytes(input, payloadLength.toInt())
      when (opcode) {
        0x8 -> return
        0x9 -> {
          val mask = ByteArray(4)
          secureRandom.nextBytes(mask)
          val pong = encodeFrame(0xA, payload, mask)
          synchronized(client.writeLock) {
            client.outputStream?.write(pong)
            client.outputStream?.flush()
          }
        }
        0xA -> {
        }
        0x1, 0x2 -> {
          if (fragmented) {
            failOutboundClient(client, "Unexpected fragmented frame from local host.")
            return
          }
          if (fin) {
            emitOutboundMessage(client, payload)
          } else {
            fragmented = true
            fragmentBuffer.reset()
            fragmentBuffer.write(payload)
          }
        }
        0x0 -> {
          if (!fragmented) {
            failOutboundClient(client, "Unexpected continuation frame from local host.")
            return
          }
          if (fragmentBuffer.size() + payload.size > MAXIMUM_SERVER_MESSAGE_BYTES) {
            failOutboundClient(client, "Message from local host is too large.")
            return
          }
          fragmentBuffer.write(payload)
          if (fin) {
            fragmented = false
            emitOutboundMessage(client, fragmentBuffer.toByteArray())
            fragmentBuffer.reset()
          }
        }
        else -> {
          failOutboundClient(client, "Unsupported frame from local host.")
          return
        }
      }
    }
  }

  private fun emitOutboundMessage(client: OutboundClientConnection, payload: ByteArray) {
    val text = try {
      Charsets.UTF_8.newDecoder().decode(java.nio.ByteBuffer.wrap(payload)).toString()
    } catch (_: Exception) {
      failOutboundClient(client, "Invalid message encoding from local host.")
      return
    }
    sendEvent(
      "onClientMessage",
      mapOf(
        "clientId" to client.clientId,
        "payload" to text
      )
    )
  }

  private fun failOutboundClient(client: OutboundClientConnection, message: String) {
    if (!client.closed.get()) {
      sendEvent("onClientError", mapOf("clientId" to client.clientId, "message" to message))
    }
    closeOutboundClient(client, emitClose = true)
  }

  private fun closeOutboundClient(client: OutboundClientConnection, emitClose: Boolean) {
    if (client.closed.compareAndSet(false, true)) {
      if (outboundClients[client.clientId] === client) {
        outboundClients.remove(client.clientId)
      }
      try {
        client.socket?.close()
      } catch (_: Exception) {
      }
      if (emitClose) {
        sendEvent("onClientClose", mapOf("clientId" to client.clientId))
      }
    }
  }
}
