# Agrega al proyecto de Xcode que genera Capacitor el motor de voz (VozMotor + VozPlugin)
# y el permiso de audio en segundo plano, para que siga leyendo con la pantalla bloqueada.
# Corre después de "npx cap sync ios", porque ese paso reescribe capacitor.config.json.
require 'xcodeproj'
require 'json'
require 'fileutils'

aqui = File.expand_path(__dir__)
dir = File.join(aqui, '..', 'ios', 'App')

# Capacitor registra solo las clases que aparecen en esta lista.
cfg = File.join(dir, 'App', 'capacitor.config.json')
j = JSON.parse(File.read(cfg))
j['packageClassList'] = ((j['packageClassList'] || []) + ['VozPlugin']).uniq
File.write(cfg, JSON.pretty_generate(j))

plist = File.join(dir, 'App', 'Info.plist')
x = File.read(plist)
unless x.include?('UIBackgroundModes')
  fin = x.rindex('</dict>')
  x = x[0...fin] + "\t<key>UIBackgroundModes</key>\n\t<array>\n\t\t<string>audio</string>\n\t</array>\n" + x[fin..]
end
File.write(plist, x)

proj = Xcodeproj::Project.open(File.join(dir, 'App.xcodeproj'))
app = proj.targets.find { |t| t.name == 'App' }
abort 'No encontré el destino App' unless app
grupo = proj.main_group['App']
nuevos = %w[VozMotor.swift VozPlugin.swift VozIA.swift].reject { |f| grupo.files.any? { |r| r.path == f } }
refs = nuevos.map do |f|
  FileUtils.cp(File.join(aqui, f), File.join(dir, 'App', f))
  grupo.new_file(f)
end
app.add_file_references(refs) unless refs.empty?

# Voz de IA: sherpa-onnx (Supertonic) y onnxruntime, como librerías estáticas.
# El workflow las baja a native/vendor antes de este paso.
vendor_src = File.join(aqui, 'vendor')
vendor_dst = File.join(dir, 'Vendor')
FileUtils.mkdir_p(vendor_dst)
grupo_v = proj.main_group['Vendor'] || proj.main_group.new_group('Vendor', 'Vendor', 'SOURCE_ROOT')
%w[sherpa-onnx.xcframework onnxruntime.xcframework].each do |n|
  abort "Falta #{n} en native/vendor" unless File.directory?(File.join(vendor_src, n))
  FileUtils.rm_rf(File.join(vendor_dst, n))
  FileUtils.cp_r(File.join(vendor_src, n), vendor_dst)
  ref = grupo_v.files.find { |f| f.path == n } || grupo_v.new_reference(n)
  app.frameworks_build_phase.add_file_reference(ref, true)
end
app.add_system_framework(%w[Accelerate CoreML])
app.build_configurations.each do |c|
  flags = c.build_settings['OTHER_LDFLAGS'] || ['$(inherited)']
  flags = flags.split(' ') if flags.is_a?(String)
  c.build_settings['OTHER_LDFLAGS'] = (flags + ['-lc++']).uniq
end
proj.save
puts "Motor de voz agregado (#{nuevos.join(', ')})"
