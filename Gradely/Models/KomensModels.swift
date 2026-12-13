import Foundation

// MARK: - Bakaláři payload

/// `POST api/3/komens/messages/received` and `…/noticeboard` both answer with this.
struct KomensResponse: Codable, Equatable {
    var messages: [KomensMessageDTO]

    enum CodingKeys: String, CodingKey {
        case messages = "Messages"
    }

    init(messages: [KomensMessageDTO]) {
        self.messages = messages
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        messages = try container.decodeIfPresent([KomensMessageDTO].self, forKey: .messages) ?? []
    }
}

struct KomensMessageDTO: Codable, Equatable {
    let id: String
    let title: String?
    /// HTML.
    let text: String?
    let sentDate: String?
    let sender: KomensSenderDTO?
    let relevantName: String?
    let attachments: [SchoolAttachmentDTO]
    var read: Bool
    /// Hidden by the student in the official app.
    let hidden: Bool

    enum CodingKeys: String, CodingKey {
        case id = "Id"
        case title = "Title"
        case text = "Text"
        case sentDate = "SentDate"
        case sender = "Sender"
        case relevantName = "RelevantName"
        case attachments = "Attachments"
        case read = "Read"
        case hidden = "Hidden"
    }

    init(
        id: String,
        title: String?,
        text: String?,
        sentDate: String?,
        sender: KomensSenderDTO?,
        relevantName: String? = nil,
        attachments: [SchoolAttachmentDTO] = [],
        read: Bool = true,
        hidden: Bool = false
    ) {
        self.id = id
        self.title = title
        self.text = text
        self.sentDate = sentDate
        self.sender = sender
        self.relevantName = relevantName
        self.attachments = attachments
        self.read = read
        self.hidden = hidden
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        title = try? container.decodeIfPresent(String.self, forKey: .title)
        text = try? container.decodeIfPresent(String.self, forKey: .text)
        sentDate = try? container.decodeIfPresent(String.self, forKey: .sentDate)
        sender = try? container.decodeIfPresent(KomensSenderDTO.self, forKey: .sender)
        relevantName = try? container.decodeIfPresent(String.self, forKey: .relevantName)
        attachments = (try? container.decodeIfPresent([SchoolAttachmentDTO].self, forKey: .attachments)) ?? []
        read = (try? container.decodeIfPresent(Bool.self, forKey: .read)) ?? true
        hidden = (try? container.decodeIfPresent(Bool.self, forKey: .hidden)) ?? false
    }
}

struct KomensSenderDTO: Codable, Equatable {
    let id: String?
    let type: String?
    let name: String?

    enum CodingKeys: String, CodingKey {
        case id = "Id"
        case type = "Type"
        case name = "Name"
    }
}

/// Both lists, cached together so the unread count is there after a relaunch.
struct KomensSnapshot: Codable, Equatable {
    static let cachePrefix = "komens-cache"

    var received: [KomensMessageDTO]
    var noticeboard: [KomensMessageDTO]

    mutating func markRead(id: String) {
        for index in received.indices where received[index].id == id { received[index].read = true }
        for index in noticeboard.indices where noticeboard[index].id == id { noticeboard[index].read = true }
    }
}

// MARK: - App model

enum KomensBox: String, CaseIterable, Identifiable, Sendable {
    case received
    case noticeboard

    var id: Self { self }
}

/// A Komens message from the school, read-only apart from being read.
struct KomensMessage: Identifiable, Equatable, Sendable {
    let messageID: String
    let box: KomensBox
    let title: String?
    let body: String
    let senderName: String?
    let sentAt: Date?
    var isRead: Bool
    let attachments: [SchoolAttachment]

    /// The same message can be both received and pinned to the noticeboard.
    var id: String { box.rawValue + "\u{1F}" + messageID }

    init(_ dto: KomensMessageDTO, box: KomensBox) {
        messageID = dto.id
        self.box = box
        title = Self.trimmed(dto.title.map { KomensText.decodeEntities($0) })
        body = KomensText.plainText(fromHTML: dto.text ?? "")
        senderName = Self.trimmed(dto.sender?.name) ?? Self.trimmed(dto.relevantName)
        sentAt = Homework.schoolDate(dto.sentDate)
        isRead = dto.read
        attachments = dto.attachments.map {
            SchoolAttachment(id: $0.id, name: Self.trimmed($0.name) ?? $0.id, size: $0.size.flatMap { $0 > 0 ? $0 : nil })
        }
    }

    /// The title, or the first line for messages without one (excuse notes have none).
    var heading: String {
        if let title { return title }
        let firstLine = body.split(whereSeparator: \.isNewline).first.map(String.init) ?? ""
        return firstLine.isEmpty ? AppL10n.string("komens.untitled") : firstLine
    }

    /// The text under the heading in a list row.
    var preview: String {
        let lines = body.split(whereSeparator: \.isNewline).map(String.init)
        return (title == nil ? lines.dropFirst() : lines[...]).joined(separator: " ")
    }

    static func sorted(_ messages: [KomensMessage]) -> [KomensMessage] {
        messages.sorted {
            switch ($0.sentAt, $1.sentAt) {
            case let (left?, right?) where left != right: return left > right
            case (nil, _?): return false
            case (_?, nil): return true
            default: return $0.messageID > $1.messageID
            }
        }
    }

    private static func trimmed(_ value: String?) -> String? {
        guard let value = value?.trimmingCharacters(in: .whitespacesAndNewlines), !value.isEmpty else { return nil }
        return value
    }
}

// MARK: - HTML

/// Komens text arrives as HTML from the school's editor. Gradey shows it as
/// plain paragraphs and lists, with links kept tappable.
///
/// The HTML comes from whoever wrote the message, so the conversion is a single
/// pass over a length-capped input; it runs off the main thread and is cached.
nonisolated enum KomensText {
    /// Longer messages are cut here, ending with "…".
    static let maxHTMLLength = 64 * 1024

    private static let cacheLock = NSLock()
    nonisolated(unsafe) private static var cache: [String: String] = [:]

    static func plainText(fromHTML html: String) -> String {
        cacheLock.lock()
        let cached = cache[html]
        cacheLock.unlock()
        if let cached { return cached }

        let text = convert(html)
        cacheLock.lock()
        if cache.count >= 512 { cache.removeAll(keepingCapacity: true) }
        cache[html] = text
        cacheLock.unlock()
        return text
    }

    private static func convert(_ html: String) -> String {
        var html = html
        var isTruncated = false
        if html.unicodeScalars.count > maxHTMLLength {
            html = String(html.unicodeScalars.prefix(maxHTMLLength))
            isTruncated = true
        }
        let text: String
        if html.range(of: "<[a-zA-Z/!]", options: .regularExpression) == nil {
            text = tidy(decodeEntities(html))
        } else {
            // In HTML, line breaks in the source are just spaces.
            let collapsed = html.replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
            var scanner = HTMLScanner(collapsed)
            text = tidy(decodeEntities(scanner.run()))
        }
        return isTruncated ? text + "…" : text
    }

    static func decodeEntities(_ text: String) -> String {
        guard text.contains("&"),
              let regex = try? NSRegularExpression(pattern: "&(#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]{1,31});")
        else { return text }
        var result = ""
        result.reserveCapacity(text.utf8.count)
        var cursor = text.startIndex
        for match in regex.matches(in: text, range: NSRange(text.startIndex..., in: text)) {
            guard let range = Range(match.range, in: text), let nameRange = Range(match.range(at: 1), in: text) else { continue }
            let name = String(text[nameRange])
            let replacement: String?
            if name.hasPrefix("#x") || name.hasPrefix("#X") {
                replacement = UInt32(name.dropFirst(2), radix: 16).flatMap(Unicode.Scalar.init).map { String(Character($0)) }
            } else if name.hasPrefix("#") {
                replacement = UInt32(name.dropFirst()).flatMap(Unicode.Scalar.init).map { String(Character($0)) }
            } else {
                replacement = namedEntities[name]
            }
            guard let replacement else { continue }
            result += text[cursor..<range.lowerBound]
            result += replacement
            cursor = range.upperBound
        }
        result += text[cursor...]
        return result
    }

    /// `<a href="…">text</a>` keeps the address when the text doesn't show it.
    fileprivate static func linkText(label rawLabel: String, href: String) -> String {
        let address = decodeEntities(href).replacingOccurrences(of: "mailto:", with: "")
        let label = rawLabel.trimmingCharacters(in: .whitespaces)
        if label.isEmpty { return address }
        return decodeEntities(label).contains(address) ? label : "\(label) (\(address))"
    }

    /// Trims each line and keeps at most one empty line between paragraphs.
    private static func tidy(_ text: String) -> String {
        var lines: [String] = []
        for line in text.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n") {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if trimmed.isEmpty {
                if let last = lines.last, !last.isEmpty { lines.append("") }
            } else {
                lines.append(trimmed)
            }
        }
        return lines.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static let namedEntities: [String: String] = [
        "nbsp": " ", "amp": "&", "lt": "<", "gt": ">", "quot": "\"", "apos": "'",
        "ndash": "–", "mdash": "—", "hellip": "…", "bull": "•", "middot": "·",
        "bdquo": "„", "ldquo": "“", "rdquo": "”", "sbquo": "‚", "lsquo": "‘", "rsquo": "’",
        "laquo": "«", "raquo": "»", "euro": "€", "times": "×", "deg": "°", "copy": "©", "shy": "",
        "aacute": "á", "Aacute": "Á", "eacute": "é", "Eacute": "É", "iacute": "í", "Iacute": "Í",
        "oacute": "ó", "Oacute": "Ó", "uacute": "ú", "Uacute": "Ú", "yacute": "ý", "Yacute": "Ý",
        "ecaron": "ě", "Ecaron": "Ě", "scaron": "š", "Scaron": "Š", "ccaron": "č", "Ccaron": "Č",
        "rcaron": "ř", "Rcaron": "Ř", "zcaron": "ž", "Zcaron": "Ž", "dcaron": "ď", "Dcaron": "Ď",
        "tcaron": "ť", "Tcaron": "Ť", "ncaron": "ň", "Ncaron": "Ň", "uring": "ů", "Uring": "Ů",
        "auml": "ä", "ouml": "ö", "uuml": "ü", "Auml": "Ä", "Ouml": "Ö", "Uuml": "Ü", "szlig": "ß",
        "lcaron": "ľ", "Lcaron": "Ľ", "ocirc": "ô", "Ocirc": "Ô", "lacute": "ĺ", "racute": "ŕ"
    ]
}

/// One left-to-right pass over the HTML bytes. Every search for a closing
/// marker remembers its answer, so text without one is never rescanned.
private nonisolated struct HTMLScanner {
    private let bytes: [UInt8]
    private let lower: [UInt8]
    private var output: [UInt8] = []
    private var commentEnd = Finder()
    private var tagEnd = Finder()
    private var scriptEnd = Finder()
    private var styleEnd = Finder()
    private var linkEnd = Finder()
    private var openLink: (start: Int, href: String)?

    init(_ html: String) {
        bytes = Array(html.utf8)
        lower = bytes.map { $0 >= 65 && $0 <= 90 ? $0 + 32 : $0 }
        output.reserveCapacity(bytes.count)
    }

    mutating func run() -> String {
        var index = 0
        while index < bytes.count {
            if bytes[index] == UInt8(ascii: "<"), let next = tag(at: index) {
                index = next
            } else {
                output.append(bytes[index])
                index += 1
            }
        }
        return String(decoding: output, as: UTF8.self)
    }

    /// Handles the markup starting at `start` and returns where the text resumes,
    /// or nil when the `<` is just text.
    private mutating func tag(at start: Int) -> Int? {
        if has("<!--", at: start) {
            let lower = self.lower
            if let end = commentEnd.next(from: start + 4, { Self.find(Array("-->".utf8), in: lower, from: $0) }) {
                return end + 3
            }
        }
        guard start + 1 < bytes.count, bytes[start + 1] != UInt8(ascii: ">") else { return nil }
        let lower = self.lower
        guard let close = tagEnd.next(from: start + 1, { lower[$0...].firstIndex(of: UInt8(ascii: ">")) }) else { return nil }

        let isClosing = lower[start + 1] == UInt8(ascii: "/")
        var nameEnd = start + (isClosing ? 2 : 1)
        while nameEnd < close, Self.isNameByte(lower[nameEnd]) { nameEnd += 1 }
        let name = String(decoding: lower[(start + (isClosing ? 2 : 1))..<nameEnd], as: UTF8.self)
        let rest = lower[nameEnd..<close]
        let restIsBlankOrSlash = rest.allSatisfy { $0 == UInt8(ascii: " ") || $0 == UInt8(ascii: "/") }
        let restIsBlank = rest.allSatisfy { $0 == UInt8(ascii: " ") }
        let restStartsWithSpace = rest.first.map { $0 == UInt8(ascii: " ") } ?? true

        switch (isClosing, name) {
        case (false, "script"), (false, "style"):
            let marker = Array("</\(name)".utf8)
            let ending: Int?
            if name == "script" {
                ending = scriptEnd.next(from: close + 1) { Self.findClosingTag(marker, in: lower, from: $0) }
            } else {
                ending = styleEnd.next(from: close + 1) { Self.findClosingTag(marker, in: lower, from: $0) }
            }
            return ending.map { $0 + 1 } ?? close + 1
        case (false, "a"):
            if openLink == nil, restStartsWithSpace, !rest.isEmpty, let href = Self.href(in: Array(bytes[nameEnd..<close])) {
                let marker = Array("</a".utf8)
                if linkEnd.next(from: close + 1, { Self.findClosingTag(marker, in: lower, from: $0) }) != nil {
                    openLink = (output.count, href)
                }
            }
        case (true, "a"):
            if restIsBlank, let link = openLink {
                let label = String(decoding: output[link.start...], as: UTF8.self)
                output.removeSubrange(link.start...)
                output += Array(KomensText.linkText(label: label, href: link.href).utf8)
                openLink = nil
            }
        case (false, "br"):
            if restIsBlankOrSlash && (rest.firstIndex(of: UInt8(ascii: "/")).map { $0 == rest.endIndex - 1 } ?? true) {
                appendIfOutsideLink("\n")
            }
        case (false, "li"):
            appendIfOutsideLink("\n• ")
        case (_, "p"), (_, "div"), (_, "ul"), (_, "ol"), (_, "table"), (_, "tr"),
             (_, "h1"), (_, "h2"), (_, "h3"), (_, "h4"), (_, "h5"), (_, "h6"),
             (_, "blockquote"), (_, "section"), (_, "article"):
            if restStartsWithSpace { appendIfOutsideLink("\n") }
        case (true, "td"), (true, "th"):
            if restIsBlank { output.append(UInt8(ascii: " ")) }
        default:
            break
        }
        return close + 1
    }

    /// Link labels are kept on one line.
    private mutating func appendIfOutsideLink(_ text: String) {
        guard openLink == nil else { return }
        output += Array(text.utf8)
    }

    private func has(_ prefix: String, at index: Int) -> Bool {
        let prefix = Array(prefix.utf8)
        return index + prefix.count <= lower.count && lower[index..<(index + prefix.count)].elementsEqual(prefix)
    }

    private static func isNameByte(_ byte: UInt8) -> Bool {
        (byte >= 97 && byte <= 122) || (byte >= 48 && byte <= 57)
    }

    private static func find(_ needle: [UInt8], in haystack: [UInt8], from start: Int) -> Int? {
        guard let first = needle.first, needle.count <= haystack.count else { return nil }
        var index = start
        let last = haystack.count - needle.count
        while index <= last {
            if haystack[index] == first, haystack[index..<(index + needle.count)].elementsEqual(needle) { return index }
            index += 1
        }
        return nil
    }

    /// Position of the `>` of the next `marker\s*>`.
    private static func findClosingTag(_ marker: [UInt8], in haystack: [UInt8], from start: Int) -> Int? {
        var index = start
        while let found = find(marker, in: haystack, from: index) {
            var end = found + marker.count
            while end < haystack.count, haystack[end] == UInt8(ascii: " ") { end += 1 }
            if end < haystack.count, haystack[end] == UInt8(ascii: ">") { return end }
            index = found + 1
        }
        return nil
    }

    /// The `href="…"` value of a tag's attributes.
    private static func href(in attributes: [UInt8]) -> String? {
        let lower = attributes.map { $0 >= 65 && $0 <= 90 ? $0 + 32 : $0 }
        let name = Array("href".utf8)
        var index = 0
        while let found = find(name, in: lower, from: index) {
            index = found + name.count
            var cursor = index
            while cursor < lower.count, lower[cursor] == UInt8(ascii: " ") { cursor += 1 }
            guard cursor < lower.count, lower[cursor] == UInt8(ascii: "=") else { continue }
            cursor += 1
            while cursor < lower.count, lower[cursor] == UInt8(ascii: " ") { cursor += 1 }
            guard cursor < lower.count, lower[cursor] == UInt8(ascii: "\"") || lower[cursor] == UInt8(ascii: "'") else { continue }
            let valueStart = cursor + 1
            var valueEnd = valueStart
            while valueEnd < lower.count, lower[valueEnd] != UInt8(ascii: "\""), lower[valueEnd] != UInt8(ascii: "'") { valueEnd += 1 }
            guard valueEnd < lower.count, valueEnd > valueStart else { continue }
            return String(decoding: attributes[valueStart..<valueEnd], as: UTF8.self)
        }
        return nil
    }

    /// Caches the last answer of a forward search. Callers only ask from
    /// positions that never go back, so each byte is searched at most once.
    private nonisolated struct Finder {
        private var searchedFrom: Int?
        private var result: Int?

        mutating func next(from start: Int, _ search: (Int) -> Int?) -> Int? {
            if let searchedFrom, searchedFrom <= start, result.map({ $0 >= start }) ?? true {
                return result
            }
            searchedFrom = start
            result = search(start)
            return result
        }
    }
}
