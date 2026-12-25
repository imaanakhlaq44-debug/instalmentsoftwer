import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    var window: UIWindow?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        let window = UIWindow(frame: UIScreen.main.bounds)
        window.rootViewController = RootViewController()
        window.makeKeyAndVisible()
        self.window = window
        return true
    }
}

/// The ink / cream / sun palette of the Android app and the website.
enum Theme {
    static let paper = UIColor(red: 1, green: 248 / 255, blue: 232 / 255, alpha: 1)
    static let cream = UIColor(red: 1, green: 253 / 255, blue: 246 / 255, alpha: 1)
    static let ink = UIColor(red: 15 / 255, green: 20 / 255, blue: 25 / 255, alpha: 1)
    static let navy = UIColor(red: 18 / 255, green: 48 / 255, blue: 95 / 255, alpha: 1)
    static let sun = UIColor(red: 1, green: 200 / 255, blue: 61 / 255, alpha: 1)
    static let mint = UIColor(red: 29 / 255, green: 185 / 255, blue: 143 / 255, alpha: 1)

    static func label(_ text: String, size: CGFloat, color: UIColor = ink, weight: UIFont.Weight = .regular) -> UILabel {
        let label = UILabel()
        label.text = text
        label.textColor = color
        label.numberOfLines = 0
        label.font = UIFontMetrics(forTextStyle: .body).scaledFont(for: .systemFont(ofSize: size, weight: weight))
        label.adjustsFontForContentSizeCategory = true
        return label
    }

    static func button(_ title: String, background: UIColor, action: @escaping () -> Void) -> UIButton {
        let button = UIButton(type: .system)
        button.setTitle(title, for: .normal)
        button.setTitleColor(background == navy ? .white : ink, for: .normal)
        button.titleLabel?.font = .systemFont(ofSize: 17, weight: .bold)
        button.backgroundColor = background
        button.layer.cornerRadius = 16
        button.layer.borderWidth = 2
        button.layer.borderColor = ink.cgColor
        button.heightAnchor.constraint(greaterThanOrEqualToConstant: 56).isActive = true
        button.addAction(UIAction { _ in action() }, for: .touchUpInside)
        return button
    }

    /// Keeps a column of text and buttons readable on an iPad: as wide as the
    /// screen allows on an iPhone, never wider than 520 points, always centred.
    static func readableColumn(_ column: UIView, in guide: UILayoutGuide, margin: CGFloat) -> [NSLayoutConstraint] {
        let fill = column.widthAnchor.constraint(equalTo: guide.widthAnchor, constant: -2 * margin)
        fill.priority = .defaultHigh
        return [
            column.centerXAnchor.constraint(equalTo: guide.centerXAnchor),
            column.widthAnchor.constraint(lessThanOrEqualToConstant: 520),
            column.widthAnchor.constraint(lessThanOrEqualTo: guide.widthAnchor, constant: -2 * margin),
            fill,
        ]
    }

    static func brandMark() -> UIImage? { UIImage(named: "BrandMark") }
}

enum AppInfo {
    static var version: String { Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "1.0.0" }
    /// The website reads this to tell the App Store app apart (see client/src/utils/nativeApp.ts).
    static var userAgentSuffix: String { "AlmasSDMShop/\(version) (AppStore)" }
    static let supportWhatsApp = URL(string: "https://wa.me/923211144477")!
}
