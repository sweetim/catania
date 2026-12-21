Pod::Spec.new do |s|
  s.name           = 'CataniaLocalServer'
  s.version        = '1.0.0'
  s.summary        = 'Local HTTP and WebSocket server/client for offline hotspot multiplayer.'
  s.description    = 'Embedded Network.framework HTTP/WebSocket server and client for Catania.'
  s.license        = 'MIT'
  s.author         = 'Catania'
  s.homepage       = 'https://catania.timx.co'
  s.platforms      = {
    :ios => '16.4'
  }
  s.swift_version  = '5.9'
  s.source         = { :path => '.' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks = 'Network'

  s.source_files = "**/*.{h,m,swift}"
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
