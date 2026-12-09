// Puente entre la app (JavaScript) y el motor de voz del iPhone.
import Foundation
import Capacitor

@objc(VozPlugin)
public class VozPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "VozPlugin"
    public let jsName = "Voz"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "voces", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cargar", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "reproducir", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pausar", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "continuar", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "detener", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "saltar", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "config", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "temporizador", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "estado", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "posicion", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "probar", returnType: CAPPluginReturnPromise)
    ]

    override public func load() {
        VozMotor.shared.aviso = { [weak self] evento, datos in
            self?.notifyListeners(evento, data: datos)
        }
    }

    private func numero(_ x: Any?) -> Double? {
        if let n = x as? NSNumber { return n.doubleValue }
        if let d = x as? Double { return d }
        if let i = x as? Int { return Double(i) }
        return nil
    }

    @objc func voces(_ call: CAPPluginCall) {
        DispatchQueue.main.async { call.resolve(["voces": VozMotor.voces()]) }
    }

    @objc func cargar(_ call: CAPPluginCall) {
        let o = call.options ?? [:]
        let libro = o["libro"] as? String ?? ""
        let oraciones = (o["oraciones"] as? [Any] ?? []).map { ($0 as? String) ?? "" }
        let titulo = o["titulo"] as? String ?? ""
        let autor = o["autor"] as? String ?? ""
        let portada = o["portada"] as? String ?? ""
        var caps: [(String, Int)] = []
        for c in (o["capitulos"] as? [Any] ?? []) {
            if let d = c as? [String: Any], let t = d["t"] as? String, let i = numero(d["i"]) { caps.append((t, Int(i))) }
        }
        var partes: [Int: [(o: Int, n: Int, l: String)]] = [:]
        for x in (o["partes"] as? [Any] ?? []) {
            guard let d = x as? [String: Any], let k = numero(d["i"]) else { continue }
            var lista: [(o: Int, n: Int, l: String)] = []
            for y in (d["s"] as? [Any] ?? []) {
                if let a = y as? [Any], a.count >= 3, let po = numero(a[0]), let pn = numero(a[1]), let pl = a[2] as? String {
                    lista.append((o: Int(po), n: Int(pn), l: pl))
                }
            }
            if !lista.isEmpty { partes[Int(k)] = lista }
        }
        var dichos: [Int: String] = [:]
        for x in (o["dichos"] as? [Any] ?? []) {
            if let d = x as? [String: Any], let k = numero(d["i"]), let t = d["t"] as? String { dichos[Int(k)] = t }
        }
        DispatchQueue.main.async {
            VozMotor.shared.cargar(libro: libro, oraciones: oraciones, titulo: titulo, autor: autor, portada: portada, capitulos: caps, partes: partes, dichos: dichos)
            call.resolve(["i": VozMotor.shared.i])
        }
    }

    @objc func reproducir(_ call: CAPPluginCall) {
        let desde = numero((call.options ?? [:])["desde"]).map { Int($0) }
        DispatchQueue.main.async { VozMotor.shared.reproducir(desde: desde); call.resolve() }
    }

    @objc func pausar(_ call: CAPPluginCall) {
        DispatchQueue.main.async { VozMotor.shared.pausar(); call.resolve() }
    }

    @objc func continuar(_ call: CAPPluginCall) {
        DispatchQueue.main.async { VozMotor.shared.continuar(); call.resolve() }
    }

    @objc func detener(_ call: CAPPluginCall) {
        DispatchQueue.main.async { VozMotor.shared.detener(); call.resolve() }
    }

    @objc func saltar(_ call: CAPPluginCall) {
        let i = Int(numero((call.options ?? [:])["i"]) ?? 0)
        DispatchQueue.main.async { VozMotor.shared.saltar(a: i); call.resolve() }
    }

    @objc func config(_ call: CAPPluginCall) {
        let o = call.options ?? [:]
        let voz = o["voz"] as? String
        let vel = numero(o["vel"]).map { Float($0) }
        let tono = numero(o["tono"]).map { Float($0) }
        var otras: [String: String]? = nil
        if let d = o["otras"] as? [String: Any] {
            var r: [String: String] = [:]
            for (k, v) in d { if let id = v as? String { r[k] = id } }
            otras = r
        }
        DispatchQueue.main.async { VozMotor.shared.config(voz: voz, vel: vel, tono: tono, otras: otras); call.resolve() }
    }

    @objc func temporizador(_ call: CAPPluginCall) {
        let o = call.options ?? [:]
        let min = numero(o["min"]) ?? 0
        let fin = numero(o["finIndice"]).map { Int($0) }
        DispatchQueue.main.async {
            VozMotor.shared.temporizador(minutos: min, finIndice: fin)
            call.resolve(["fin": (VozMotor.shared.finTemporizador?.timeIntervalSince1970 ?? 0) * 1000])
        }
    }

    @objc func estado(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            let m = VozMotor.shared
            var r: [String: Any] = ["libro": m.libro, "i": m.i, "sonando": m.sonando,
                                    "fin": (m.finTemporizador?.timeIntervalSince1970 ?? 0) * 1000]
            if let p = m.pararEn { r["pararEn"] = p }
            call.resolve(r)
        }
    }

    @objc func posicion(_ call: CAPPluginCall) {
        let libro = (call.options ?? [:])["libro"] as? String ?? ""
        if let p = VozMotor.posicionGuardada(libro) { call.resolve(["i": p.i, "t": p.t]) } else { call.resolve([:]) }
    }

    @objc func probar(_ call: CAPPluginCall) {
        let o = call.options ?? [:]
        let voz = o["voz"] as? String ?? ""
        let texto = o["texto"] as? String ?? "Hola"
        let vel = Float(numero(o["vel"]) ?? 1)
        DispatchQueue.main.async { VozMotor.shared.probar(voz: voz, texto: texto, vel: vel); call.resolve() }
    }
}
