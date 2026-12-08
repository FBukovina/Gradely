// App Store Connect API helper for screenshots.
// Env: ASC_KEY_PATH (.p8), ASC_KEY_ID, ASC_ISSUER_ID.
//   swift asc.swift sets <localizationId>                 lists screenshot sets and their screenshots
//   swift asc.swift upload <localizationId> <displayType> <file>...   uploads files in order to that set
import CryptoKit
import Foundation

let env = ProcessInfo.processInfo.environment
guard let keyPath = env["ASC_KEY_PATH"], let keyID = env["ASC_KEY_ID"], let issuer = env["ASC_ISSUER_ID"] else {
    print("set ASC_KEY_PATH, ASC_KEY_ID, ASC_ISSUER_ID"); exit(2)
}

func b64url(_ data: Data) -> String {
    data.base64EncodedString().replacingOccurrences(of: "+", with: "-")
        .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
}

func token() throws -> String {
    let pem = try String(contentsOfFile: keyPath, encoding: .utf8)
    let key = try P256.Signing.PrivateKey(pemRepresentation: pem)
    let now = Int(Date().timeIntervalSince1970)
    let header = try JSONSerialization.data(withJSONObject: ["alg": "ES256", "kid": keyID, "typ": "JWT"])
    let payload = try JSONSerialization.data(withJSONObject: ["iss": issuer, "iat": now, "exp": now + 1100, "aud": "appstoreconnect-v1"])
    let input = b64url(header) + "." + b64url(payload)
    let sig = try key.signature(for: Data(input.utf8))
    return input + "." + b64url(sig.rawRepresentation)
}

let jwt = try token()

@discardableResult
func api(_ method: String, _ path: String, _ body: [String: Any]? = nil) throws -> [String: Any] {
    var req = URLRequest(url: URL(string: path.hasPrefix("http") ? path : "https://api.appstoreconnect.apple.com" + path)!)
    req.httpMethod = method
    req.setValue("Bearer \(jwt)", forHTTPHeaderField: "Authorization")
    if let body {
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try JSONSerialization.data(withJSONObject: body)
    }
    let sem = DispatchSemaphore(value: 0)
    var out: (Data?, URLResponse?, Error?)
    URLSession.shared.dataTask(with: req) { out = ($0, $1, $2); sem.signal() }.resume()
    sem.wait()
    if let e = out.2 { throw e }
    let status = (out.1 as? HTTPURLResponse)?.statusCode ?? 0
    let json = (out.0.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]) ?? [:]
    if status >= 300 {
        print("\(method) \(path) -> \(status): \(String(data: out.0 ?? Data(), encoding: .utf8)?.prefix(600) ?? "")")
        throw NSError(domain: "asc", code: status)
    }
    return json
}

func data(_ j: [String: Any]) -> [[String: Any]] { j["data"] as? [[String: Any]] ?? [] }
func attrs(_ d: [String: Any]) -> [String: Any] { d["attributes"] as? [String: Any] ?? [:] }

func sets(_ loc: String) throws -> [[String: Any]] {
    data(try api("GET", "/v1/appStoreVersionLocalizations/\(loc)/appScreenshotSets?limit=50"))
}

func screenshots(_ set: String) throws -> [[String: Any]] {
    data(try api("GET", "/v1/appScreenshotSets/\(set)/appScreenshots?limit=50"))
}

let args = CommandLine.arguments
switch args.count > 1 ? args[1] : "" {
case "sets":
    for s in try sets(args[2]) {
        let shots = try screenshots(s["id"] as! String)
        let states = shots.map { a -> String in
            let st = (attrs(a)["assetDeliveryState"] as? [String: Any])?["state"] as? String ?? "?"
            let sum = (attrs(a)["sourceFileChecksum"] as? String ?? "").prefix(8)
            return "\(attrs(a)["fileName"] ?? "?"):\(st):\(sum)"
        }
        print(attrs(s)["screenshotDisplayType"] ?? "?", s["id"] ?? "", shots.count, states.joined(separator: " "))
    }
case "upload":
    let loc = args[2], type = args[3], files = Array(args.dropFirst(4))
    var setID = try sets(loc).first { attrs($0)["screenshotDisplayType"] as? String == type }?["id"] as? String
    if setID == nil {
        let made = try api("POST", "/v1/appScreenshotSets", ["data": [
            "type": "appScreenshotSets",
            "attributes": ["screenshotDisplayType": type],
            "relationships": ["appStoreVersionLocalization": ["data": ["type": "appStoreVersionLocalizations", "id": loc]]],
        ]])
        setID = (made["data"] as? [String: Any])?["id"] as? String
        print("created set", type, setID ?? "?")
    }
    guard let setID else { print("no set"); exit(1) }
    for path in files {
        let file = try Data(contentsOf: URL(fileURLWithPath: path))
        let name = (path as NSString).lastPathComponent
        let made = try api("POST", "/v1/appScreenshots", ["data": [
            "type": "appScreenshots",
            "attributes": ["fileName": name, "fileSize": file.count],
            "relationships": ["appScreenshotSet": ["data": ["type": "appScreenshotSets", "id": setID]]],
        ]])
        let shot = made["data"] as! [String: Any]
        let shotID = shot["id"] as! String
        for op in attrs(shot)["uploadOperations"] as? [[String: Any]] ?? [] {
            var req = URLRequest(url: URL(string: op["url"] as! String)!)
            req.httpMethod = op["method"] as? String ?? "PUT"
            for h in op["requestHeaders"] as? [[String: Any]] ?? [] {
                req.setValue(h["value"] as? String, forHTTPHeaderField: h["name"] as! String)
            }
            let offset = op["offset"] as! Int, length = op["length"] as! Int
            let sem = DispatchSemaphore(value: 0)
            var status = 0
            URLSession.shared.uploadTask(with: req, from: file.subdata(in: offset..<(offset + length))) { _, r, _ in
                status = (r as? HTTPURLResponse)?.statusCode ?? 0; sem.signal()
            }.resume()
            sem.wait()
            if status >= 300 || status == 0 { print("chunk upload failed", name, status); exit(1) }
        }
        let md5 = Insecure.MD5.hash(data: file).map { String(format: "%02x", $0) }.joined()
        try api("PATCH", "/v1/appScreenshots/\(shotID)", ["data": [
            "type": "appScreenshots", "id": shotID,
            "attributes": ["uploaded": true, "sourceFileChecksum": md5],
        ]])
        print("uploaded", name, shotID)
    }
default:
    print("usage: sets <loc> | upload <loc> <displayType> <files...>")
}
