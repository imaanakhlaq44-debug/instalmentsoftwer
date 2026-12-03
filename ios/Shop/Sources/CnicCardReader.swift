import Foundation

/// One line of text the on-device OCR found, with where it sits on the photo (top-left origin).
struct OcrLine {
    let text: String
    let left: Int
    let top: Int
    let right: Int
    let bottom: Int
    var height: Int { max(bottom - top, 1) }
}

/// A calendar date as printed on the card (dd.MM.yyyy).
struct CardDate: Comparable, Hashable {
    let year: Int
    let month: Int
    let day: Int
    var iso: String { String(format: "%04d-%02d-%02d", year, month, day) }
    static func < (a: CardDate, b: CardDate) -> Bool { (a.year, a.month, a.day) < (b.year, b.month, b.day) }

    /// Nil for impossible dates such as 31.02.2020.
    init?(day: Int, month: Int, year: Int) {
        guard (1900...2100).contains(year), (1...12).contains(month), day >= 1 else { return nil }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        guard let date = calendar.date(from: DateComponents(year: year, month: month, day: day)),
              calendar.component(.day, from: date) == day, calendar.component(.month, from: date) == month else { return nil }
        self.year = year; self.month = month; self.day = day
    }
}

/// What could be read off the front of a Pakistani CNIC. Anything unread is nil.
struct CnicCard: Equatable {
    var cnic: String?
    var name: String?
    var fatherName: String?
    var dateOfBirth: CardDate?
    var dateOfExpiry: CardDate?
    var lifetime: Bool

    var json: String {
        let object: [String: Any] = [
            "ok": true,
            "cnic": cnic ?? NSNull(),
            "name": name ?? NSNull(),
            "fatherName": fatherName ?? NSNull(),
            "dateOfBirth": dateOfBirth?.iso ?? NSNull(),
            "dateOfExpiry": dateOfExpiry?.iso ?? NSNull(),
            "lifetime": lifetime,
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]) else { return #"{"ok":false,"reason":"unreadable"}"# }
        return String(decoding: data, as: UTF8.self)
    }
}

private extension NSRegularExpression {
    func groups(in text: String) -> [[String]] {
        matches(in: text, range: NSRange(text.startIndex..., in: text)).map { match in
            (0..<match.numberOfRanges).map { i in Range(match.range(at: i), in: text).map { String(text[$0]) } ?? "" }
        }
    }
    /// The groups of a match covering the whole of [text], like Kotlin's matchEntire.
    func entire(_ text: String) -> [String]? {
        let full = NSRange(text.startIndex..., in: text)
        guard let match = firstMatch(in: text, range: full), match.range == full else { return nil }
        return (0..<match.numberOfRanges).map { i in Range(match.range(at: i), in: text).map { String(text[$0]) } ?? "" }
    }
}

/// Reads the printed front of a CNIC. A port of android/shop CnicCardReader.kt:
/// nothing here guesses; a field whose label or shape is not found stays empty.
enum CnicCardReader {
    private static let dash = "[-–—.\\s]{0,3}"
    private static let digitish = "[0-9OoDIl|SsBZz]"
    private static let cnicPattern = try! NSRegularExpression(pattern: "(?<![0-9A-Za-z])(\(digitish){5})\(dash)(\(digitish){7})\(dash)(\(digitish))(?![0-9A-Za-z])")
    private static let datePattern = try! NSRegularExpression(pattern: "(?<!\\d)(\\d{2})\\s?[.\\-/,]\\s?(\\d{2})\\s?[.\\-/,]\\s?(\\d{4})(?!\\d)")
    private static let nameLabel = try! NSRegularExpression(pattern: "^\\s*name\\b\\s*:?\\s*(.*)$", options: [.caseInsensitive])
    private static let fatherLabel = try! NSRegularExpression(pattern: "^\\s*(?:father|husband)(?:'?s)?\\s*name\\b\\s*:?\\s*(.*)$", options: [.caseInsensitive])
    private static let nameShape = try! NSRegularExpression(pattern: "^[A-Za-z][A-Za-z .'-]{1,58}[A-Za-z.]$")
    /// Words printed on every card, which are never part of a person's name.
    private static let cardWords: Set<String> = [
        "PAKISTAN", "ISLAMIC", "REPUBLIC", "NATIONAL", "IDENTITY", "CARD", "NAME", "FATHER", "HUSBAND",
        "GENDER", "COUNTRY", "STAY", "DATE", "BIRTH", "ISSUE", "EXPIRY", "SIGNATURE", "HOLDER", "NUMBER",
        "LIFETIME", "NADRA", "OF", "THE",
    ]

    private static func collapse(_ s: String) -> String {
        s.components(separatedBy: .whitespacesAndNewlines).filter { !$0.isEmpty }.joined(separator: " ")
    }

    static func read(_ lines: [OcrLine]) -> CnicCard {
        let clean = lines.map { OcrLine(text: collapse($0.text), left: $0.left, top: $0.top, right: $0.right, bottom: $0.bottom) }
            .filter { !$0.text.isEmpty }
        let all = clean.map(\.text).joined(separator: "\n")
        var dated: [(index: Int, date: CardDate)] = []
        for (i, line) in clean.enumerated() {
            for g in datePattern.groups(in: line.text) { if let d = date(g) { dated.append((i, d)) } }
        }
        let lifetime = all.range(of: "lifetime", options: .caseInsensitive) != nil
        let dates = Array(Set(dated.map(\.date))).sorted()
        // Birth comes before issue, and issue before expiry, on every card.
        let birth = dates.count >= 2 ? dates.first : dateNear(clean, dated, word: "birth")
        let expiry: CardDate?
        if lifetime {
            expiry = nil
        } else if dates.count >= 3 {
            expiry = dates.last
        } else if let near = dateNear(clean, dated, word: "expiry", unless: "issue"), birth == nil || near > birth! {
            // With a date missing, only a label of its own says which one is the expiry.
            expiry = near
        } else {
            expiry = nil
        }
        return CnicCard(
            cnic: cnic(all),
            name: valueUnder(clean, label: nameLabel) { fatherLabel.entire($0) == nil },
            fatherName: valueUnder(clean, label: fatherLabel),
            dateOfBirth: birth,
            dateOfExpiry: expiry,
            lifetime: lifetime
        )
    }

    /// 12345-1234567-1, with the letters OCR mistakes for digits put right.
    static func cnic(_ text: String) -> String? {
        for g in cnicPattern.groups(in: text) {
            let raw = Array(g.dropFirst())
            // Mostly digits already; a token that is mostly letters is a word, not a number.
            if raw.joined().filter({ $0.isASCII && $0.isNumber }).count < 11 { continue }
            let parts = raw.map(digits)
            // The first digit is the province code, 1 (KP) to 7 (GB/AJK); anything else is a misread.
            guard parts.allSatisfy({ $0.allSatisfy { $0.isASCII && $0.isNumber } }),
                  let first = parts[0].first, ("1"..."7").contains(first) else { continue }
            return "\(parts[0])-\(parts[1])-\(parts[2])"
        }
        return nil
    }

    private static func digits(_ s: String) -> String {
        String(s.map { c -> Character in
            switch c {
            case "O", "o", "D": return "0"
            case "I", "l", "|": return "1"
            case "S", "s": return "5"
            case "B": return "8"
            case "Z", "z": return "2"
            default: return c
            }
        })
    }

    private static func date(_ g: [String]) -> CardDate? {
        guard g.count == 4, let d = Int(g[1]), let m = Int(g[2]), let y = Int(g[3]) else { return nil }
        return CardDate(day: d, month: m, year: y)
    }

    /// The date printed under (or beside) the label that contains [word].
    private static func dateNear(_ lines: [OcrLine], _ dated: [(index: Int, date: CardDate)], word: String, unless: String? = nil) -> CardDate? {
        guard let labelIndex = lines.firstIndex(where: { $0.text.range(of: word, options: .caseInsensitive) != nil }) else { return nil }
        let label = lines[labelIndex]
        if let unless, label.text.range(of: unless, options: .caseInsensitive) != nil { return nil }
        if let g = datePattern.groups(in: label.text).first, let d = date(g) { return d }
        return dated
            .filter { $0.index != labelIndex && lines[$0.index].top >= label.top && lines[$0.index].top - label.bottom <= label.height * 3 }
            .min { a, b in
                let la = lines[a.index], lb = lines[b.index]
                return (la.top - label.top) + abs(la.left - label.left) < (lb.top - label.top) + abs(lb.left - label.left)
            }?.date
    }

    /// The name printed on the label line itself, or on the nearest line under it.
    private static func valueUnder(_ lines: [OcrLine], label: NSRegularExpression, accept: (String) -> Bool = { _ in true }) -> String? {
        for (i, line) in lines.enumerated() {
            if !accept(line.text) { continue }
            guard let g = label.entire(line.text) else { continue }
            if let n = name(g.count > 1 ? g[1] : "") { return n }
            let below = lines.enumerated()
                .filter { $0.offset != i && $0.element.top > line.top && $0.element.top - line.bottom <= line.height * 3 }
                .filter { abs($0.element.left - line.left) <= line.height * 4 }
                .sorted { ($0.element.top, $0.offset) < ($1.element.top, $1.offset) }
                .map(\.element)
            for candidate in below {
                if nameLabel.entire(candidate.text) != nil || fatherLabel.entire(candidate.text) != nil { break }
                if let n = name(candidate.text) { return n }
            }
        }
        return nil
    }

    private static func name(_ text: String) -> String? {
        let t = collapse(text)
        guard nameShape.entire(t) != nil else { return nil }
        let words = t.uppercased().split(whereSeparator: { $0 == " " || $0 == "." }).map(String.init)
        if words.contains(where: { cardWords.contains($0) }) { return nil }
        if words.count == 1 && words[0].count < 3 { return nil }
        return t
    }
}
