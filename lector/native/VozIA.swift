// Voces de IA (Supertonic 3) dentro del iPhone, sin internet, con sherpa-onnx.
// Los archivos de la voz (~145 MB) se bajan una sola vez de GitHub a "Application Support".
import Foundation
import AVFoundation
import SherpaOnnxC

final class VozIA: NSObject, URLSessionDownloadDelegate {
    static let shared = VozIA()

    static let base = "https://github.com/Marii0/mi-gym/releases/download/voces-supertonic3/"
    static let archivos: [(nombre: String, tam: Int64)] = [
        ("duration_predictor.int8.onnx", 3_700_147),
        ("text_encoder.int8.onnx", 36_416_150),
        ("vector_estimator.int8.onnx", 78_400_833),
        ("vocoder.int8.onnx", 25_991_073),
        ("tts.json", 8_253),
        ("unicode_indexer.bin", 262_144),
        ("voice.bin", 517_168),
    ]
    static var totalBytes: Int64 { archivos.reduce(0) { $0 + $1.tam } }

    static var carpeta: URL {
        let soporte = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return soporte.appendingPathComponent("voces/supertonic3", isDirectory: true)
    }

    static func instalado() -> Bool {
        archivos.allSatisfy { a in
            let ruta = carpeta.appendingPathComponent(a.nombre).path
            guard let attr = try? FileManager.default.attributesOfItem(atPath: ruta),
                  let tam = attr[.size] as? NSNumber else { return false }
            return tam.int64Value == a.tam
        }
    }

    // MARK: - Motor

    let cola = DispatchQueue(label: "milector.voz-ia", qos: .userInitiated)
    private var tts: OpaquePointer?
    private(set) var frecuencia: Double = 44100

    /// Carga el modelo (tarda unos segundos la primera vez). Llamar dentro de `cola`.
    @discardableResult
    func cargarSiHaceFalta() -> Bool {
        if tts != nil { return true }
        guard VozIA.instalado() else { return false }
        let c = VozIA.carpeta
        func ruta(_ n: String) -> UnsafePointer<CChar> { UnsafePointer(strdup(c.appendingPathComponent(n).path)!) }
        var cfg = SherpaOnnxOfflineTtsConfig()
        cfg.model.supertonic.duration_predictor = ruta("duration_predictor.int8.onnx")
        cfg.model.supertonic.text_encoder = ruta("text_encoder.int8.onnx")
        cfg.model.supertonic.vector_estimator = ruta("vector_estimator.int8.onnx")
        cfg.model.supertonic.vocoder = ruta("vocoder.int8.onnx")
        cfg.model.supertonic.tts_json = ruta("tts.json")
        cfg.model.supertonic.unicode_indexer = ruta("unicode_indexer.bin")
        cfg.model.supertonic.voice_style = ruta("voice.bin")
        cfg.model.num_threads = 2
        cfg.model.debug = 0
        cfg.model.provider = UnsafePointer(strdup("cpu")!)
        cfg.max_num_sentences = 1
        tts = SherpaOnnxCreateOfflineTts(&cfg)
        if let t = tts { frecuencia = Double(SherpaOnnxOfflineTtsSampleRate(t)) }
        return tts != nil
    }

    /// Genera la voz de un texto. Llamar dentro de `cola`.
    func generar(_ texto: String, idioma: String, voz: Int, vel: Float) -> [Float] {
        guard cargarSiHaceFalta(), let t = tts else { return [] }
        let limpio = texto.trimmingCharacters(in: .whitespacesAndNewlines)
        if limpio.isEmpty { return [] }
        var g = SherpaOnnxGenerationConfig()
        g.sid = Int32(max(0, min(voz, 9)))
        g.speed = max(0.5, min(vel, 2.5))
        g.num_steps = 8
        g.silence_scale = 0.2
        let extra = "{\"lang\":\"\(VozIA.idiomaSoportado(idioma))\"}"
        let audio: UnsafePointer<SherpaOnnxGeneratedAudio>? = extra.withCString { ex in
            g.extra = ex
            return limpio.withCString { tx in SherpaOnnxOfflineTtsGenerateWithConfig(t, tx, &g, nil, nil) }
        }
        guard let a = audio else { return [] }
        defer { SherpaOnnxDestroyOfflineTtsGeneratedAudio(a) }
        let n = Int(a.pointee.n)
        guard n > 0, let muestras = a.pointee.samples else { return [] }
        return Array(UnsafeBufferPointer(start: muestras, count: n))
    }

    static let soportados: Set<String> = ["en", "ko", "ja", "es", "fr", "de", "it", "pt", "nl", "pl", "ru", "tr", "uk", "cs", "sk", "sl", "ro", "hu", "sv", "da", "fi", "el", "bg", "hr", "et", "lv", "lt", "vi", "id", "zh", "ar"]
    static func idiomaSoportado(_ l: String) -> String {
        let c = String(l.prefix(2)).lowercased()
        return soportados.contains(c) ? c : "es"
    }

    /// Junta pedazos (cada uno en su idioma) en un solo buffer de audio, con una pausita entre ellos.
    func buffer(pedazos: [(texto: String, idioma: String)], voz: Int, vel: Float) -> AVAudioPCMBuffer? {
        var todo: [Float] = []
        let pausa = [Float](repeating: 0, count: Int(frecuencia * 0.06))
        for (k, p) in pedazos.enumerated() {
            let m = generar(p.texto, idioma: p.idioma, voz: voz, vel: vel)
            if m.isEmpty { continue }
            if k > 0 && !todo.isEmpty { todo.append(contentsOf: pausa) }
            todo.append(contentsOf: m)
        }
        if todo.isEmpty { return nil }
        guard let fmt = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: frecuencia, channels: 1, interleaved: false),
              let b = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: AVAudioFrameCount(todo.count)) else { return nil }
        b.frameLength = AVAudioFrameCount(todo.count)
        todo.withUnsafeBufferPointer { src in
            if let dst = b.floatChannelData?[0], let s = src.baseAddress { dst.update(from: s, count: todo.count) }
        }
        return b
    }

    // MARK: - Descarga

    var avisoDescarga: (([String: Any]) -> Void)?
    private(set) var descargando = false
    private var indice = 0
    private var bytesPrevios: Int64 = 0
    private var sesion: URLSession?

    func descargar() {
        guard !descargando else { return }
        if VozIA.instalado() { avisoDescarga?(["listo": true, "hecho": VozIA.totalBytes, "total": VozIA.totalBytes]); return }
        descargando = true
        try? FileManager.default.createDirectory(at: VozIA.carpeta, withIntermediateDirectories: true)
        var u = VozIA.carpeta.deletingLastPathComponent()
        var valores = URLResourceValues(); valores.isExcludedFromBackup = true
        try? u.setResourceValues(valores)
        indice = 0; bytesPrevios = 0
        sesion = URLSession(configuration: .default, delegate: self, delegateQueue: OperationQueue.main)
        siguiente()
    }

    private func siguiente() {
        while indice < VozIA.archivos.count {
            let a = VozIA.archivos[indice]
            let destino = VozIA.carpeta.appendingPathComponent(a.nombre)
            if let attr = try? FileManager.default.attributesOfItem(atPath: destino.path), (attr[.size] as? NSNumber)?.int64Value == a.tam {
                bytesPrevios += a.tam; indice += 1; continue
            }
            sesion?.downloadTask(with: URL(string: VozIA.base + a.nombre)!).resume()
            return
        }
        descargando = false
        sesion?.finishTasksAndInvalidate(); sesion = nil
        avisoDescarga?(["listo": true, "hecho": VozIA.totalBytes, "total": VozIA.totalBytes])
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64, totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        avisoDescarga?(["hecho": bytesPrevios + totalBytesWritten, "total": VozIA.totalBytes])
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        let a = VozIA.archivos[indice]
        let destino = VozIA.carpeta.appendingPathComponent(a.nombre)
        let codigo = (downloadTask.response as? HTTPURLResponse)?.statusCode ?? 0
        if codigo == 200 {
            try? FileManager.default.removeItem(at: destino)
            try? FileManager.default.moveItem(at: location, to: destino)
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        let a = VozIA.archivos[indice]
        let destino = VozIA.carpeta.appendingPathComponent(a.nombre)
        let tam = ((try? FileManager.default.attributesOfItem(atPath: destino.path))?[.size] as? NSNumber)?.int64Value ?? 0
        if error != nil || tam != a.tam {
            descargando = false
            sesion?.invalidateAndCancel(); sesion = nil
            avisoDescarga?(["error": error?.localizedDescription ?? "No se pudo bajar \(a.nombre)"])
            return
        }
        bytesPrevios += a.tam
        indice += 1
        siguiente()
    }
}
