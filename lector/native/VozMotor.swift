// Motor de lectura en voz alta. Vive del lado del iPhone para que el libro se siga leyendo
// con la pantalla bloqueada: guarda todas las oraciones del libro y las va diciendo una por una
// con las voces del iPhone (funcionan sin internet).
import Foundation
import AVFoundation
import MediaPlayer
import UIKit

final class VozMotor: NSObject, AVSpeechSynthesizerDelegate {
    static let shared = VozMotor()
    static let letrasPorSegundo: Double = 14.5   // para estimar tiempos a velocidad 1×

    var aviso: ((String, [String: Any]) -> Void)?

    private let sint = AVSpeechSynthesizer()
    private let muestra = AVSpeechSynthesizer()
    private(set) var libro = ""
    private var oraciones: [String] = []
    private var acumulado: [Int] = []
    private var total = 0
    private var capitulos: [(titulo: String, inicio: Int)] = []
    private var titulo = ""
    private var autor = ""
    private var portada: MPMediaItemArtwork?
    private(set) var i = 0
    private(set) var sonando = false
    private var actual: AVSpeechUtterance?
    private var voz: AVSpeechSynthesisVoice?
    // Pedazos de oraciones en otro idioma: índice de la oración → (inicio, largo, idioma)
    private var partes: [Int: [(o: Int, n: Int, l: String, s: Bool)]] = [:]
    private var otras: [String: AVSpeechSynthesisVoice] = [:]
    // Cómo se dice la oración cuando trae palabras en otro idioma reescritas para la voz del libro
    private var dichos: [Int: String] = [:]
    private var segmentos: [(texto: String, o: Int, voz: AVSpeechSynthesisVoice?, susurro: Bool)] = []
    private var seg = 0
    private var desfase = 0
    private var vel: Float = 1
    private var tono: Float = 1
    // Voz de IA (Supertonic): genera el audio de cada oración y lo toca con AVAudioEngine
    private(set) var motor = "iphone"
    private var vozIA = 0
    private var idiomaBase = "es"
    private var piezasIA: [Int: [(texto: String, idioma: String, susurro: Bool)]] = [:]
    private let motorAudio = AVAudioEngine()
    private let nodo = AVAudioPlayerNode()
    private let nodoMuestra = AVAudioPlayerNode()
    private var audioListo = false
    private var enIA = false
    private var tokenIA = 0
    private var siguienteIA = 0
    /// Oración con la que se empezó a leer: se parte en dos para que el primer pedazo suene más rápido.
    private var inicioIA = -1
    private var pendientesIA = 0
    private var pausadoIA = false
    private var reloj: Timer?
    private(set) var finTemporizador: Date?
    private(set) var pararEn: Int?
    private var comandosListos = false
    private var ultimoGuardado = Date.distantPast

    override init() {
        super.init()
        sint.delegate = self
        let nc = NotificationCenter.default
        nc.addObserver(self, selector: #selector(interrupcion(_:)), name: AVAudioSession.interruptionNotification, object: nil)
        nc.addObserver(self, selector: #selector(cambioRuta(_:)), name: AVAudioSession.routeChangeNotification, object: nil)
        nc.addObserver(self, selector: #selector(cambioMotorAudio(_:)), name: .AVAudioEngineConfigurationChange, object: motorAudio)
    }

    // MARK: - Voces

    static func voces() -> [[String: Any]] {
        var lista: [[String: Any]] = []
        for v in AVSpeechSynthesisVoice.speechVoices() {
            if #available(iOS 17.0, *) {
                if v.voiceTraits.contains(.isNoveltyVoice) || v.voiceTraits.contains(.isPersonalVoice) { continue }
            }
            var genero = "?"
            switch v.gender {
            case .female: genero = "f"
            case .male: genero = "m"
            default: genero = "?"
            }
            var calidad = 1
            if v.quality == .enhanced { calidad = 2 }
            if #available(iOS 16.0, *) { if v.quality == .premium { calidad = 3 } }
            let clasica = v.identifier.lowercased().contains("eloquence")
            lista.append(["id": v.identifier, "nombre": v.name, "idioma": v.language, "genero": genero,
                          "calidad": clasica ? 0 : calidad])
        }
        return lista
    }

    // MARK: - Libro

    func cargar(libro: String, oraciones: [String], titulo: String, autor: String, portada: String, capitulos: [(String, Int)],
                partes: [Int: [(o: Int, n: Int, l: String, s: Bool)]], dichos: [Int: String],
                piezasIA: [Int: [(texto: String, idioma: String, susurro: Bool)]], idioma: String) {
        detenerHabla()
        detenerIA()
        self.piezasIA = piezasIA
        self.idiomaBase = idioma
        sonando = false
        actual = nil
        self.libro = libro
        self.oraciones = oraciones
        self.partes = partes
        self.dichos = dichos
        self.titulo = titulo
        self.autor = autor
        self.capitulos = capitulos.map { (titulo: $0.0, inicio: $0.1) }
        var a = 0
        acumulado = oraciones.map { o in let x = a; a += o.count; return x }
        total = max(a, 1)
        self.portada = nil
        if let img = VozMotor.imagen(portada) {
            self.portada = MPMediaItemArtwork(boundsSize: img.size) { _ in img }
        }
        let guardada = VozMotor.posicionGuardada(libro)
        i = min(max(guardada?.i ?? 0, 0), max(oraciones.count - 1, 0))
        pararEn = nil
        actualizarPantallaBloqueo()
    }

    func config(voz id: String?, vel: Float?, tono: Float?, otras ids: [String: String]?, motor m: String?, vozIA v: Int?, idioma: String?) {
        if let m = m { motor = m }
        if let v = v { vozIA = v }
        if let l = idioma { idiomaBase = l }
        if let id = id { voz = id.isEmpty ? nil : AVSpeechSynthesisVoice(identifier: id) }
        if let ids = ids {
            var r: [String: AVSpeechSynthesisVoice] = [:]
            for (l, vid) in ids { if let v = AVSpeechSynthesisVoice(identifier: vid) { r[l] = v } }
            otras = r
        }
        if let v = vel { self.vel = max(0.4, min(v, 3.5)) }
        if let t = tono { self.tono = max(0.5, min(t, 2.0)) }
        if sonando { arrancar() } else { actual = nil; detenerHabla(); detenerIA() }
        actualizarPantallaBloqueo()
    }

    /// Empieza a leer en la oración i con el motor que toca (IA si está escogida y bajada).
    private func arrancar() {
        enIA = motor == "ia" && VozIA.instalado()
        if enIA { detenerHabla(); actual = nil; iniciarIA() } else { detenerIA(); hablarActual() }
    }

    // MARK: - Reproducción

    func reproducir(desde: Int?) {
        guard !oraciones.isEmpty else { return }
        if let d = desde { i = limitar(d) }
        activarAudio()
        configurarComandos()
        sonando = true
        arrancar()
        avisarEstado()
    }

    func pausar() {
        guard sonando else { return }
        sonando = false
        if enIA { nodo.pause(); pausadoIA = true }
        else if sint.isSpeaking { sint.pauseSpeaking(at: .word) }
        guardar(forzar: true)
        avisarEstado()
        actualizarPantallaBloqueo()
    }

    func continuar() {
        guard !oraciones.isEmpty else { return }
        if enIA && pausadoIA {
            // Si iOS detuvo el motor de audio durante la pausa, lo que estaba listo se perdió: se vuelve a empezar.
            if !motorAudio.isRunning { pausadoIA = false; reproducir(desde: nil); return }
            activarAudio()
            configurarComandos()
            prepararAudio()
            sonando = true
            pausadoIA = false
            nodo.play()
            alimentar(tokenIA)
            avisarEstado()
            actualizarPantallaBloqueo()
        } else if !enIA, sint.isPaused, actual != nil {
            activarAudio()
            configurarComandos()
            sonando = true
            sint.continueSpeaking()
            avisarEstado()
            actualizarPantallaBloqueo()
        } else {
            reproducir(desde: nil)
        }
    }

    func detener() {
        sonando = false
        detenerHabla()
        detenerIA()
        actual = nil
        guardar(forzar: true)
        avisarEstado()
    }

    func saltar(a destino: Int) {
        guard !oraciones.isEmpty else { return }
        i = limitar(destino)
        guardar(forzar: true)
        if sonando { arrancar() } else {
            actual = nil
            detenerHabla()
            detenerIA()
            aviso?("oracion", ["i": i])
            actualizarPantallaBloqueo()
        }
    }

    func temporizador(minutos: Double, finIndice: Int?) {
        reloj?.invalidate()
        reloj = nil
        finTemporizador = nil
        pararEn = finIndice
        if minutos > 0 {
            finTemporizador = Date().addingTimeInterval(minutos * 60)
            reloj = Timer.scheduledTimer(withTimeInterval: minutos * 60, repeats: false) { [weak self] _ in
                guard let s = self else { return }
                s.finTemporizador = nil
                s.pausar()
                s.aviso?("temporizador", ["fin": 0])
            }
        }
    }

    func probar(voz id: String, texto: String, vel v: Float) {
        activarAudio()
        if muestra.isSpeaking { muestra.stopSpeaking(at: .immediate) }
        let u = AVSpeechUtterance(string: texto)
        u.voice = AVSpeechSynthesisVoice(identifier: id)
        u.rate = VozMotor.tasa(v)
        muestra.speak(u)
    }

    func probarIA(voz: Int, texto: String, idioma: String, vel v: Float) {
        activarAudio()
        VozIA.shared.cola.async { [weak self] in
            guard let b = VozIA.shared.buffer(pedazos: [(texto: texto, idioma: idioma, susurro: false)], voz: voz, vel: v) else { return }
            DispatchQueue.main.async {
                guard let s = self else { return }
                s.prepararAudio()
                s.nodoMuestra.stop()
                s.nodoMuestra.scheduleBuffer(b, completionHandler: nil)
                s.nodoMuestra.play()
            }
        }
    }

    // MARK: - Voz de IA

    private func prepararAudio() {
        if !audioListo {
            motorAudio.attach(nodo)
            motorAudio.attach(nodoMuestra)
            let fmt = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: VozIA.shared.frecuencia, channels: 1, interleaved: false)
            motorAudio.connect(nodo, to: motorAudio.mainMixerNode, format: fmt)
            motorAudio.connect(nodoMuestra, to: motorAudio.mainMixerNode, format: fmt)
            audioListo = true
        }
        if !motorAudio.isRunning {
            motorAudio.prepare()
            try? motorAudio.start()
        }
    }

    private func detenerIA() {
        tokenIA += 1
        pausadoIA = false
        pendientesIA = 0
        if audioListo { nodo.stop() }
    }

    private func iniciarIA() {
        detenerIA()
        prepararAudio()
        siguienteIA = i
        inicioIA = i
        nodo.play()
        aviso?("oracion", ["i": i])
        actualizarPantallaBloqueo()
        alimentar(tokenIA)
    }

    /// Pedazos de la oración k: cada uno con su idioma (la misma voz lo dice con ese acento) y si va susurrado.
    /// Los arma la app (JS), que ya pega los signos sueltos y pone comas entre pedazos.
    private func pedazosIA(_ k: Int) -> [(texto: String, idioma: String, susurro: Bool)] {
        if let ps = piezasIA[k], !ps.isEmpty { return ps }
        return [(texto: oraciones[k], idioma: idiomaBase, susurro: false)]
    }

    /// Mantiene hasta 2 oraciones listas por delante para que no haya silencios.
    private func alimentar(_ t: Int) {
        guard t == tokenIA, sonando, pendientesIA < 2, siguienteIA < oraciones.count else { return }
        let k = siguienteIA
        siguienteIA += 1
        pendientesIA += 1
        let pedazos = pedazosIA(k), voz = vozIA, v = vel
        // La primera oración al darle play se genera en dos partes: la primera (corta) empieza a sonar mientras se hace el resto.
        let partes = k == inicioIA ? VozMotor.partirInicio(pedazos) : nil
        VozIA.shared.cola.async { [weak self] in
            func entregar(_ b: AVAudioPCMBuffer?, ultimo: Bool) {
                DispatchQueue.main.async {
                    guard let s = self, t == s.tokenIA else { return }
                    if let b = b {
                        if ultimo {
                            s.nodo.scheduleBuffer(b, completionCallbackType: .dataPlayedBack) { _ in
                                DispatchQueue.main.async { self?.terminoIA(k, t) }
                            }
                        } else {
                            s.nodo.scheduleBuffer(b, completionHandler: nil)
                        }
                        if s.sonando && !s.pausadoIA && !s.nodo.isPlaying { s.nodo.play() }
                    } else if ultimo {
                        s.terminoIA(k, t)
                    }
                    if ultimo { s.alimentar(t) }
                }
            }
            if let pp = partes {
                entregar(VozIA.shared.buffer(pedazos: pp.0, voz: voz, vel: v), ultimo: false)
                entregar(VozIA.shared.buffer(pedazos: pp.1, voz: voz, vel: v), ultimo: true)
            } else {
                entregar(VozIA.shared.buffer(pedazos: pedazos, voz: voz, vel: v), ultimo: true)
            }
        }
    }

    typealias Pedazo = (texto: String, idioma: String, susurro: Bool)
    /// Corta lo primero de la oración en una coma (o en el primer pedazo de otro idioma) si es larga.
    static func partirInicio(_ ps: [Pedazo]) -> ([Pedazo], [Pedazo])? {
        if ps.count > 1 { return ([ps[0]], Array(ps[1...])) }
        guard let p = ps.first else { return nil }
        let t = p.texto as NSString
        if t.length < 90 { return nil }
        guard let re = try? NSRegularExpression(pattern: "[,;:—–](?=\\s)") else { return nil }
        let fin = min(t.length, 160)
        guard fin > 20 else { return nil }
        for m in re.matches(in: p.texto, range: NSRange(location: 20, length: fin - 20)) {
            let corte = m.range.location + 1
            let a = t.substring(to: corte).trimmingCharacters(in: .whitespaces)
            let b = t.substring(from: corte).trimmingCharacters(in: .whitespaces)
            if a.isEmpty || b.isEmpty { return nil }
            return ([(texto: a, idioma: p.idioma, susurro: p.susurro)], [(texto: b, idioma: p.idioma, susurro: p.susurro)])
        }
        return nil
    }

    private func terminoIA(_ k: Int, _ t: Int) {
        guard t == tokenIA else { return }
        pendientesIA = max(0, pendientesIA - 1)
        if let p = pararEn, k >= p {
            pararEn = nil
            i = limitar(k + 1)
            detenerIA()
            sonando = false
            guardar(forzar: true)
            avisarEstado()
            aviso?("oracion", ["i": i])
            aviso?("temporizador", ["fin": 0])
            actualizarPantallaBloqueo()
            return
        }
        i = k + 1
        guardar(forzar: false)
        if i >= oraciones.count { detenerIA(); terminar(); return }
        aviso?("oracion", ["i": i])
        actualizarPantallaBloqueo()
        alimentar(t)
    }

    @objc private func cambioMotorAudio(_ n: Notification) {
        DispatchQueue.main.async {
            if self.enIA && self.sonando { self.iniciarIA() }
        }
    }

    // MARK: - Interno

    private func limitar(_ x: Int) -> Int { min(max(x, 0), max(oraciones.count - 1, 0)) }

    static func tasa(_ vel: Float) -> Float {
        let base = AVSpeechUtteranceDefaultSpeechRate   // 0.5
        let r = vel <= 1 ? base * vel : base + (vel - 1) * 0.3
        return min(max(r, AVSpeechUtteranceMinimumSpeechRate), AVSpeechUtteranceMaximumSpeechRate)
    }

    private func detenerHabla() {
        if sint.isSpeaking || sint.isPaused { sint.stopSpeaking(at: .immediate) }
    }

    // Parte la oración: lo que está en otro idioma lo dice la voz de ese idioma.
    private func armarSegmentos() {
        let texto = dichos[i] ?? oraciones[i]
        let t = texto as NSString
        var r: [(texto: String, o: Int, voz: AVSpeechSynthesisVoice?, susurro: Bool)] = []
        func agregar(_ a: Int, _ b: Int, _ v: AVSpeechSynthesisVoice?, _ s: Bool) {
            guard b > a else { return }
            let pedazo = t.substring(with: NSRange(location: a, length: b - a))
            if pedazo.rangeOfCharacter(from: .alphanumerics) == nil {
                // Signos sueltos ("?", "!"): se pegan al pedazo anterior para no perder la entonación.
                if var u = r.popLast() { u.texto += pedazo; r.append(u) }
                return
            }
            r.append((texto: pedazo, o: a, voz: v, susurro: s))
        }
        if let ps = partes[i], !ps.isEmpty {
            var pos = 0
            for p in ps.sorted(by: { $0.o < $1.o }) {
                let a = max(p.o, pos), b = min(p.o + p.n, t.length)
                if a >= b { continue }
                agregar(pos, a, voz, false)
                agregar(a, b, p.l.isEmpty ? voz : (otras[p.l] ?? voz), p.s)
                pos = b
            }
            agregar(pos, t.length, voz, false)
        }
        segmentos = r.isEmpty ? [(texto: texto, o: 0, voz: voz, susurro: false)] : r
        seg = 0
    }

    private func hablarActual() {
        guard i < oraciones.count else { terminar(); return }
        armarSegmentos()
        decirSegmento(detener: true)
        aviso?("oracion", ["i": i])
        actualizarPantallaBloqueo()
    }

    private func decirSegmento(detener: Bool) {
        let s = segmentos[seg]
        let u = AVSpeechUtterance(string: s.texto)
        if let v = s.voz { u.voice = v }
        // Las voces del iPhone no saben susurrar: se acerca bajando volumen y un poco la velocidad.
        u.rate = VozMotor.tasa(s.susurro ? vel * 0.92 : vel)
        u.pitchMultiplier = tono
        if s.susurro { u.volume = 0.45 }
        u.postUtteranceDelay = seg == segmentos.count - 1 ? 0.02 : 0
        actual = u
        desfase = s.o
        if detener { detenerHabla() }
        DispatchQueue.main.async { [weak self] in
            guard let yo = self, yo.actual === u, yo.sonando else { return }
            yo.sint.speak(u)
        }
    }

    private func termino(_ u: AVSpeechUtterance) {
        guard u === actual, sonando else { return }
        if seg + 1 < segmentos.count {
            seg += 1
            decirSegmento(detener: false)
            return
        }
        if let p = pararEn, i >= p {
            pararEn = nil
            i = limitar(i + 1)
            actual = nil
            pausar()
            aviso?("oracion", ["i": i])
            aviso?("temporizador", ["fin": 0])
            return
        }
        i += 1
        guardar(forzar: false)
        if i >= oraciones.count { terminar(); return }
        hablarActual()
    }

    private func terminar() {
        i = max(oraciones.count - 1, 0)
        sonando = false
        actual = nil
        guardar(forzar: true)
        aviso?("estado", ["sonando": false, "i": i, "terminado": true])
        actualizarPantallaBloqueo()
    }

    private func avisarEstado() {
        aviso?("estado", ["sonando": sonando, "i": i])
    }

    private func activarAudio() {
        let s = AVAudioSession.sharedInstance()
        try? s.setCategory(.playback, mode: .spokenAudio, options: [])
        try? s.setActive(true)
    }

    // Posición guardada en el iPhone (por si la app se cierra mientras lee con la pantalla bloqueada)
    private func guardar(forzar: Bool) {
        guard !libro.isEmpty else { return }
        if !forzar && Date().timeIntervalSince(ultimoGuardado) < 3 { return }
        ultimoGuardado = Date()
        UserDefaults.standard.set(["i": i, "t": Date().timeIntervalSince1970 * 1000], forKey: "pos." + libro)
    }

    static func posicionGuardada(_ libro: String) -> (i: Int, t: Double)? {
        guard let d = UserDefaults.standard.dictionary(forKey: "pos." + libro),
              let i = d["i"] as? Int, let t = d["t"] as? Double else { return nil }
        return (i, t)
    }

    static func imagen(_ dataURL: String) -> UIImage? {
        guard !dataURL.isEmpty, let coma = dataURL.firstIndex(of: ",") else { return nil }
        let b64 = String(dataURL[dataURL.index(after: coma)...])
        guard let datos = Data(base64Encoded: b64) else { return nil }
        return UIImage(data: datos)
    }

    // MARK: - Pantalla de bloqueo y audífonos

    private func segundos(_ k: Int) -> Double {
        guard !acumulado.isEmpty else { return 0 }
        return Double(acumulado[min(max(k, 0), acumulado.count - 1)]) / (VozMotor.letrasPorSegundo * Double(vel))
    }

    private func indice(enSegundos s: Double) -> Int {
        let letras = Int(max(s, 0) * VozMotor.letrasPorSegundo * Double(vel))
        var lo = 0, hi = max(acumulado.count - 1, 0)
        while lo < hi {
            let mid = (lo + hi + 1) / 2
            if acumulado[mid] <= letras { lo = mid } else { hi = mid - 1 }
        }
        return lo
    }

    private func capituloActual() -> Int? {
        var r: Int? = nil
        for (k, c) in capitulos.enumerated() where c.inicio <= i { r = k }
        return r
    }

    private func actualizarPantallaBloqueo() {
        guard !oraciones.isEmpty else { return }
        var info: [String: Any] = [:]
        if let k = capituloActual() {
            info[MPMediaItemPropertyTitle] = capitulos[k].titulo
            info[MPMediaItemPropertyArtist] = titulo
        } else {
            info[MPMediaItemPropertyTitle] = titulo
            info[MPMediaItemPropertyArtist] = autor.isEmpty ? "Mi Lector" : autor
        }
        info[MPMediaItemPropertyAlbumTitle] = titulo
        info[MPMediaItemPropertyPlaybackDuration] = Double(total) / (VozMotor.letrasPorSegundo * Double(vel))
        info[MPNowPlayingInfoPropertyElapsedPlaybackTime] = segundos(i)
        info[MPNowPlayingInfoPropertyPlaybackRate] = sonando ? 1.0 : 0.0
        info[MPNowPlayingInfoPropertyDefaultPlaybackRate] = 1.0
        info[MPNowPlayingInfoPropertyMediaType] = MPNowPlayingInfoMediaType.audio.rawValue
        if let p = portada { info[MPMediaItemPropertyArtwork] = p }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
    }

    private func configurarComandos() {
        guard !comandosListos else { return }
        comandosListos = true
        let c = MPRemoteCommandCenter.shared()
        c.playCommand.addTarget { [weak self] _ in self?.continuar(); return .success }
        c.pauseCommand.addTarget { [weak self] _ in self?.pausar(); return .success }
        c.togglePlayPauseCommand.addTarget { [weak self] _ in
            guard let s = self else { return .commandFailed }
            if s.sonando { s.pausar() } else { s.continuar() }
            return .success
        }
        c.skipForwardCommand.preferredIntervals = [15]
        c.skipForwardCommand.addTarget { [weak self] e in
            guard let s = self else { return .commandFailed }
            let seg = (e as? MPSkipIntervalCommandEvent)?.interval ?? 15
            s.saltar(a: max(s.indice(enSegundos: s.segundos(s.i) + seg), s.i + 1))
            return .success
        }
        c.skipBackwardCommand.preferredIntervals = [15]
        c.skipBackwardCommand.addTarget { [weak self] e in
            guard let s = self else { return .commandFailed }
            let seg = (e as? MPSkipIntervalCommandEvent)?.interval ?? 15
            s.saltar(a: min(s.indice(enSegundos: s.segundos(s.i) - seg), max(s.i - 1, 0)))
            return .success
        }
        c.changePlaybackPositionCommand.addTarget { [weak self] e in
            guard let s = self, let ev = e as? MPChangePlaybackPositionCommandEvent else { return .commandFailed }
            s.saltar(a: s.indice(enSegundos: ev.positionTime))
            return .success
        }
        c.nextTrackCommand.addTarget { [weak self] _ in
            guard let s = self else { return .commandFailed }
            if let sig = s.capitulos.first(where: { $0.inicio > s.i }) { s.saltar(a: sig.inicio) }
            return .success
        }
        c.previousTrackCommand.addTarget { [weak self] _ in
            guard let s = self else { return .commandFailed }
            let k = s.capituloActual()
            if let k = k {
                // Si ya va avanzado en el capítulo, regresa a su inicio; si no, al anterior.
                let inicio = s.capitulos[k].inicio
                if s.i - inicio > 3 || k == 0 { s.saltar(a: inicio) } else { s.saltar(a: s.capitulos[k - 1].inicio) }
            } else { s.saltar(a: 0) }
            return .success
        }
    }

    @objc private func interrupcion(_ n: Notification) {
        guard let info = n.userInfo, let valor = info[AVAudioSessionInterruptionTypeKey] as? UInt,
              let tipo = AVAudioSession.InterruptionType(rawValue: valor) else { return }
        DispatchQueue.main.async {
            if tipo == .began {
                if self.sonando { self.pausar(); self.seguirTrasInterrupcion = true }
            } else {
                let op = (info[AVAudioSessionInterruptionOptionKey] as? UInt).map { AVAudioSession.InterruptionOptions(rawValue: $0) } ?? []
                if self.seguirTrasInterrupcion && op.contains(.shouldResume) { self.continuar() }
                self.seguirTrasInterrupcion = false
            }
        }
    }
    private var seguirTrasInterrupcion = false

    @objc private func cambioRuta(_ n: Notification) {
        guard let info = n.userInfo, let valor = info[AVAudioSessionRouteChangeReasonKey] as? UInt,
              let razon = AVAudioSession.RouteChangeReason(rawValue: valor) else { return }
        // Al quitarse los audífonos se pausa, como cualquier app de audio.
        if razon == .oldDeviceUnavailable { DispatchQueue.main.async { self.pausar() } }
    }

    // MARK: - AVSpeechSynthesizerDelegate

    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        guard synthesizer === sint else { return }
        DispatchQueue.main.async { [weak self] in self?.termino(utterance) }
    }

    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, willSpeakRangeOfSpeechString characterRange: NSRange, utterance: AVSpeechUtterance) {
        guard synthesizer === sint else { return }
        DispatchQueue.main.async { [weak self] in
            guard let s = self, utterance === s.actual else { return }
            s.aviso?("palabra", ["i": s.i, "ini": s.desfase + characterRange.location, "len": characterRange.length])
        }
    }
}
