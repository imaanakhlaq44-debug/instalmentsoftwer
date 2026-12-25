import UIKit

/// Splash, then either the welcome screen or the last app page the shop had open.
final class RootViewController: UIViewController {
    private var current: UIViewController?
    private let defaults = UserDefaults.standard
    static let lastRouteKey = "last_route"

    override var preferredStatusBarStyle: UIStatusBarStyle { .darkContent }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Theme.paper
        showSplash()
    }

    private func show(_ controller: UIViewController) {
        if let current {
            current.willMove(toParent: nil)
            current.view.removeFromSuperview()
            current.removeFromParent()
        }
        addChild(controller)
        controller.view.frame = view.bounds
        controller.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(controller.view)
        controller.didMove(toParent: self)
        current = controller
        setNeedsStatusBarAppearanceUpdate()
    }

    private func showSplash() {
        let splash = UIViewController()
        splash.view.backgroundColor = Theme.paper
        let mark = UIImageView(image: Theme.brandMark())
        mark.contentMode = .scaleAspectFit
        mark.isAccessibilityElement = true
        mark.accessibilityLabel = "ALMAS SDM"
        let title = Theme.label("ALMAS SDM", size: 30, color: Theme.navy, weight: .black)
        let tagline = Theme.label("Your business, in focus.", size: 15)
        let stack = UIStackView(arrangedSubviews: [mark, title, tagline])
        stack.axis = .vertical
        stack.alignment = .center
        stack.spacing = 14
        stack.translatesAutoresizingMaskIntoConstraints = false
        splash.view.addSubview(stack)
        NSLayoutConstraint.activate([
            mark.widthAnchor.constraint(equalToConstant: 110),
            mark.heightAnchor.constraint(equalToConstant: 110),
            stack.centerXAnchor.constraint(equalTo: splash.view.centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: splash.view.centerYAnchor),
        ])
        show(splash)
        let animate = !UIAccessibility.isReduceMotionEnabled
        if animate {
            mark.alpha = 0
            mark.transform = CGAffineTransform(scaleX: 0.82, y: 0.82)
            UIView.animate(withDuration: 0.6) { mark.alpha = 1; mark.transform = .identity }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + (animate ? 0.9 : 0)) { [weak self] in
            guard let self else { return }
            if let last = self.defaults.string(forKey: Self.lastRouteKey), !NavigationPolicy.welcomeRoutes.contains(last) {
                self.showWeb(last)
            } else {
                self.showWelcome()
            }
        }
    }

    func showWelcome() {
        show(WelcomeViewController(open: { [weak self] route in self?.showWeb(route) }))
    }

    func showWeb(_ route: String) {
        let web = WebViewController(route: route)
        web.onLeave = { [weak self] in self?.showWelcome() }
        show(web)
    }
}

/// The native first screen: what the app is, and the way in.
final class WelcomeViewController: UIViewController {
    private let open: (String) -> Void

    init(open: @escaping (String) -> Void) {
        self.open = open
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Theme.paper
        let scroll = UIScrollView()
        scroll.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(scroll)

        let logo = UIImageView(image: Theme.brandMark())
        logo.contentMode = .scaleAspectFit
        let brandName = Theme.label("ALMAS SDM", size: 20, color: Theme.navy, weight: .black)
        let brand = UIStackView(arrangedSubviews: [logo, brandName])
        brand.spacing = 12
        brand.alignment = .center

        let pill = Theme.label("  YOUR SHOP. ONE CLEAR SYSTEM.  ", size: 11, color: Theme.navy, weight: .heavy)
        pill.backgroundColor = Theme.sun
        pill.layer.cornerRadius = 10
        pill.layer.borderWidth = 2
        pill.layer.borderColor = Theme.ink.cgColor
        pill.clipsToBounds = true
        let pillRow = UIStackView(arrangedSubviews: [pill, UIView()])

        let headline = Theme.label("Your shop.\nClear control.", size: 37, color: Theme.navy, weight: .black)
        let intro = Theme.label("Customers, installments and payments — with your business wherever you go.", size: 15)

        let card = UIStackView()
        card.axis = .vertical
        card.spacing = 10
        card.isLayoutMarginsRelativeArrangement = true
        card.layoutMargins = UIEdgeInsets(top: 18, left: 18, bottom: 18, right: 18)
        card.backgroundColor = Theme.navy
        card.layer.cornerRadius = 16
        card.layer.borderWidth = 2
        card.layer.borderColor = Theme.ink.cgColor
        card.addArrangedSubview(Theme.label("YOUR BUSINESS", size: 11, color: Theme.sun, weight: .heavy))
        card.addArrangedSubview(Theme.label("All in one place.", size: 21, color: .white, weight: .bold))
        for item in ["Customers and their CNIC", "Installment plans", "Payments and receipts", "Reminders in Urdu or English"] {
            card.addArrangedSubview(Theme.label("✓  " + item, size: 15, color: .white))
        }

        let signIn = Theme.button("Sign in  →", background: Theme.sun) { [weak self] in self?.open("/login") }
        let create = Theme.button("Create your account", background: Theme.cream) { [weak self] in self?.open("/register") }
        let languages = Theme.label("English  ·  Roman Urdu  ·  اردو", size: 12, color: Theme.navy)
        languages.textAlignment = .center

        let links = UIStackView(arrangedSubviews: [
            link("Privacy") { [weak self] in self?.open("/privacy") },
            link("Delete account") { [weak self] in self?.open("/account-deletion") },
            link("Help") { UIApplication.shared.open(AppInfo.supportWhatsApp) },
        ])
        links.distribution = .equalCentering
        links.spacing = 8

        let body = UIStackView(arrangedSubviews: [brand, pillRow, headline, intro, card, signIn, create, languages, links])
        body.axis = .vertical
        body.spacing = 16
        body.setCustomSpacing(26, after: brand)
        body.setCustomSpacing(22, after: card)
        body.setCustomSpacing(8, after: signIn)
        body.translatesAutoresizingMaskIntoConstraints = false
        scroll.addSubview(body)
        let shortPage = scroll.contentLayoutGuide.heightAnchor.constraint(equalTo: scroll.frameLayoutGuide.heightAnchor)
        shortPage.priority = .defaultLow

        NSLayoutConstraint.activate([
            scroll.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            scroll.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            scroll.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            scroll.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            // The page is at least as tall as the screen, with the column in its middle; it scrolls when the text needs more.
            scroll.contentLayoutGuide.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor),
            scroll.contentLayoutGuide.heightAnchor.constraint(greaterThanOrEqualTo: scroll.frameLayoutGuide.heightAnchor),
            shortPage,
            body.centerYAnchor.constraint(equalTo: scroll.contentLayoutGuide.centerYAnchor),
            body.topAnchor.constraint(greaterThanOrEqualTo: scroll.contentLayoutGuide.topAnchor, constant: 24),
            logo.widthAnchor.constraint(equalToConstant: 44),
            logo.heightAnchor.constraint(equalToConstant: 44),
        ] + Theme.readableColumn(body, in: scroll.frameLayoutGuide, margin: 25))
    }

    private func link(_ title: String, action: @escaping () -> Void) -> UIButton {
        let button = UIButton(type: .system)
        button.setTitle(title, for: .normal)
        button.setTitleColor(Theme.ink, for: .normal)
        button.titleLabel?.font = .systemFont(ofSize: 13)
        button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
        button.addAction(UIAction { _ in action() }, for: .touchUpInside)
        return button
    }
}
