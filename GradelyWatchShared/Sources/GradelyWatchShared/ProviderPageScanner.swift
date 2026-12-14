import Foundation

public enum ProviderResponseError: Error, Equatable, Sendable {
    case tooLarge
    case pageTooComplex
}

/// Reads school (EduPage) pages without trusting them; the Swift twin of
/// `supabase/functions/_shared/provider-response.ts`.
public enum ProviderResponse {
    /// Far above any real EduPage page.
    public static let maxBytes = 2_000_000

    /// Work allowed for one `firstJSONObject` call, far above what a real page
    /// needs: a page built to make every `{` rescan to the end of the text
    /// fails instead of freezing the app.
    public static let scanBudget = 100_000_000

    /// Finds the first balanced `{...}` in a page that parses as a JSON object
    /// with `key` and returns its bytes. EduPage pages hold several object literals.
    public static func firstJSONObjectData(
        in text: String,
        containingKey key: String,
        budget: Int = scanBudget
    ) throws -> Data? {
        try firstJSONObjectMatch(in: text, containingKey: key, budget: budget)?.data
    }

    public static func firstJSONObject(
        in text: String,
        containingKey key: String,
        budget: Int = scanBudget
    ) throws -> [String: Any]? {
        try firstJSONObjectMatch(in: text, containingKey: key, budget: budget)?.object
    }

    public static func jsonObject(from data: Data) -> [String: Any]? {
        guard data.count <= maxBytes else { return nil }
        var state = ScanState()
        do {
            for byte in data { try state.consume(byte) }
        } catch {
            return nil
        }
        return decodeScannedObject(data)
    }

    private static func decodeScannedObject(_ data: Data) -> [String: Any]? {
        // The scanner reads UTF-8. Reject raw NULs so Foundation cannot
        // autodetect another encoding and interpret different delimiters.
        guard !data.contains(0) else { return nil }
        return try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    }

    private static let openBrace = UInt8(ascii: "{")
    private static let closeBrace = UInt8(ascii: "}")
    private static let quote = UInt8(ascii: "\"")
    private static let backslash = UInt8(ascii: "\\")

    private static func firstJSONObjectMatch(
        in text: String,
        containingKey key: String,
        budget: Int
    ) throws -> (data: Data, object: [String: Any])? {
        // Braces, quotes and backslashes are ASCII, which never appears inside
        // a multi-byte UTF-8 sequence, so the scan can work on raw bytes.
        let bytes = Array(text.utf8)
        var steps = budget
        let keyPositions = try positions(of: Array("\"\(key)\"".utf8), in: bytes, steps: &steps)
        guard !keyPositions.isEmpty else { return nil }
        let keyLength = key.utf8.count + 2

        var nextKey = 0
        var index = 0
        while index < bytes.count {
            guard let start = bytes[index...].firstIndex(of: openBrace) else { return nil }
            try spend(start - index + 1, from: &steps)
            guard let end = try balancedObjectEnd(in: bytes, from: start, steps: &steps) else {
                // Nothing closes this brace; an object starting inside it may still.
                index = start + 1
                continue
            }
            while nextKey < keyPositions.count, keyPositions[nextKey] < start { nextKey += 1 }
            guard nextKey < keyPositions.count else { return nil }
            if keyPositions[nextKey] + keyLength > end + 1 {
                // The key is not in this object, so it is in none of its children either.
                index = end + 1
                continue
            }
            try spend(end - start + 1, from: &steps)
            let data = Data(bytes[start...end])
            if let object = decodeScannedObject(data), object[key] != nil {
                return (data, object)
            }
            // Not JSON (a script literal, say). Keep scanning inside it.
            index = start + 1
        }
        return nil
    }

    private static func positions(of needle: [UInt8], in bytes: [UInt8], steps: inout Int) throws -> [Int] {
        guard !needle.isEmpty, bytes.count >= needle.count else { return [] }
        var result: [Int] = []
        for index in 0...(bytes.count - needle.count) {
            try spend(1, from: &steps)
            guard bytes[index] == needle[0] else { continue }
            var offset = 1
            while offset < needle.count, bytes[index + offset] == needle[offset] { offset += 1 }
            try spend(offset, from: &steps)
            if offset == needle.count { result.append(index) }
        }
        return result
    }

    // Foundation decodes containers recursively. The page scan budget alone
    // can't bound stack usage on the first parse, especially on the Watch.
    private struct ScanState {
        private(set) var objects = 0
        private var arrays = 0
        private var inString = false
        private var escaped = false

        mutating func consume(_ byte: UInt8) throws {
            if inString {
                if escaped {
                    escaped = false
                } else if byte == backslash {
                    escaped = true
                } else if byte == quote {
                    inString = false
                }
                return
            }
            switch byte {
            case quote: inString = true
            case openBrace: objects += 1
            case closeBrace: objects = max(0, objects - 1)
            case UInt8(ascii: "["): arrays += 1
            case UInt8(ascii: "]"): arrays = max(0, arrays - 1)
            default: return
            }
            guard objects + arrays <= 64 else { throw ProviderResponseError.pageTooComplex }
        }
    }

    private static func balancedObjectEnd(in bytes: [UInt8], from start: Int, steps: inout Int) throws -> Int? {
        var state = ScanState()
        for index in start..<bytes.count {
            try spend(1, from: &steps)
            try state.consume(bytes[index])
            if state.objects == 0 { return index }
        }
        return nil
    }

    private static func spend(_ cost: Int, from steps: inout Int) throws {
        steps -= cost
        if steps < 0 { throw ProviderResponseError.pageTooComplex }
    }
}
