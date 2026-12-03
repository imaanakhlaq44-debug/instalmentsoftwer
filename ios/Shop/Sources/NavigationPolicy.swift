import Foundation

/// Never let untrusted navigation reach the camera or the document bridge.
/// Same rules as android/shop NavigationPolicy.kt.
enum NavigationPolicy {
    static let origin = URL(string: "https://app.almassdm.pro")!
    static let gatewayHosts: Set<String> = ["sandbox.jazzcash.com.pk", "payments.jazzcash.com.pk"]

    private static func port(_ url: URL) -> Int {
        url.port ?? (url.scheme?.lowercased() == "https" ? 443 : 80)
    }

    static func isInternal(_ url: URL?, origin: URL = origin) -> Bool {
        guard let url, let scheme = url.scheme, let host = url.host,
              url.user == nil, url.password == nil,
              let expectedScheme = origin.scheme, let expectedHost = origin.host else { return false }
        return scheme.lowercased() == expectedScheme.lowercased()
            && host.lowercased() == expectedHost.lowercased()
            && port(url) == port(origin)
    }

    static func externalAllowed(_ url: URL?) -> Bool {
        guard let url, let scheme = url.scheme?.lowercased() else { return false }
        switch scheme {
        case "https":
            return !(url.host ?? "").isEmpty && url.user == nil && url.password == nil
        case "tel", "mailto":
            return url.absoluteString.count > scheme.count + 1
        default:
            return false
        }
    }

    static func isGateway(_ url: URL?) -> Bool {
        guard let url, url.scheme?.lowercased() == "https", url.user == nil,
              url.port == nil || url.port == 443, let host = url.host?.lowercased() else { return false }
        return gatewayHosts.contains(host)
    }

    static func isSecureWebPage(_ url: URL?) -> Bool {
        externalAllowed(url) && url?.scheme?.lowercased() == "https"
    }

    static func safeFileName(_ raw: String) -> String {
        let last = raw.split(whereSeparator: { $0 == "/" || $0 == "\\" }).last.map(String.init) ?? ""
        var cleaned = ""
        for scalar in last.unicodeScalars {
            let ok = CharacterSet.letters.contains(scalar) || CharacterSet.decimalDigits.contains(scalar)
                || scalar == "." || scalar == "_" || scalar == " " || scalar == "-"
            cleaned.unicodeScalars.append(ok ? scalar : "_")
        }
        let trimmed = String(cleaned.trimmingCharacters(in: .whitespaces).prefix(100))
        return trimmed.isEmpty ? "Almas-SDM-document.pdf" : trimmed
    }

    /// The path of an app page, e.g. "/customers", or nil for anything else.
    static func safeRoute(_ url: URL?, origin: URL = origin) -> String? {
        guard isInternal(url, origin: origin), let url,
              let components = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        let path = components.percentEncodedPath.isEmpty ? "/" : components.percentEncodedPath
        guard path.hasPrefix("/"), !path.hasPrefix("//") else { return nil }
        return path
    }

    /// Routes that are not worth reopening at the next launch.
    static func rememberable(_ route: String) -> Bool {
        !route.hasPrefix("/api/") && !route.hasPrefix("/downloads/") && !route.hasPrefix("/ocr/")
    }

    static let welcomeRoutes: Set<String> = ["/login", "/register", "/forgot-password", "/privacy", "/account-deletion"]
}
