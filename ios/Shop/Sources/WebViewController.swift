import UIKit
import WebKit

/// The signed-in shop dashboard (https://app.almassdm.pro) with the native
/// pieces the Android app has: CNIC scan, print, save/share documents, copy,
/// an offline screen and an app menu. Behaviour follows android/shop MainActivity.kt.
final class WebViewController: UIViewController {
    var onLeave: (() -> Void)?

    private let route: String
    private var webView: WKWebView!
    private let progress = UIProgressView(progressViewStyle: .bar)
    private let toolbar = UIStackView()
    private let toolbarTitle = Theme.label("ALMAS SDM", size: 15, color: Theme.navy, weight: .bold)
    private var offline: UIView?
    private var currentURL: URL
    private var paymentFlow = false
    private var pendingBlobNonce: String?
    private var progressObservation: NSKeyValueObservation?
    private lazy var scanner = CnicScanner(presenter: self)
    private var downloads: [WKDownload: URL] = [:]

    init(route: String) {
        self.route = route.hasPrefix("/") && !route.hasPrefix("//") ? route : "/"
        self.currentURL = URL(string: self.route, relativeTo: NavigationPolicy.origin)?.absoluteURL ?? NavigationPolicy.origin
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    deinit {
        progressObservation?.invalidate()
        webView?.configuration.userContentController.removeAllScriptMessageHandlers()
    }

    // MARK: - Layout

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Theme.paper

        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        configuration.allowsInlineMediaPlayback = true
        configuration.mediaTypesRequiringUserActionForPlayback = .all
        configuration.applicationNameForUserAgent = AppInfo.userAgentSuffix
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = false
        let content = configuration.userContentController
        let proxy = MessageProxy(self)
        content.add(proxy, name: "almasDocument")
        content.add(proxy, name: "almasCnic")
        for (name, time) in [("ios_shim", WKUserScriptInjectionTime.atDocumentStart),
                             ("native_bridge", .atDocumentEnd), ("cnic_shim", .atDocumentEnd)] {
            // A missing script costs print/download help, never the whole app.
            guard let url = Bundle.main.url(forResource: name, withExtension: "js"),
                  let source = try? String(contentsOf: url, encoding: .utf8) else { continue }
            content.addUserScript(WKUserScript(source: source, injectionTime: time, forMainFrameOnly: true))
        }

        webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        webView.isOpaque = false
        webView.backgroundColor = Theme.paper
        webView.scrollView.backgroundColor = Theme.paper
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        let refresh = UIRefreshControl()
        refresh.addAction(UIAction { [weak self, weak refresh] _ in
            self?.webView.reload()
            refresh?.endRefreshing()
        }, for: .valueChanged)
        webView.scrollView.refreshControl = refresh

        // Native back/title bar, shown only on an outside payment page.
        let back = UIButton(type: .system)
        back.setTitle("‹", for: .normal)
        back.titleLabel?.font = .systemFont(ofSize: 32, weight: .bold)
        back.setTitleColor(Theme.ink, for: .normal)
        back.accessibilityLabel = "Go back"
        back.addAction(UIAction { [weak self] _ in self?.goBack() }, for: .touchUpInside)
        let menu = UIButton(type: .system)
        menu.setTitle("⋮", for: .normal)
        menu.titleLabel?.font = .systemFont(ofSize: 26, weight: .bold)
        menu.setTitleColor(Theme.ink, for: .normal)
        menu.accessibilityLabel = "App menu"
        menu.addAction(UIAction { [weak self, weak menu] _ in self?.showMenu(from: menu) }, for: .touchUpInside)
        toolbarTitle.numberOfLines = 1
        toolbar.addArrangedSubview(back)
        toolbar.addArrangedSubview(toolbarTitle)
        toolbar.addArrangedSubview(menu)
        toolbar.spacing = 6
        toolbar.alignment = .center
        toolbar.backgroundColor = Theme.cream
        toolbar.isLayoutMarginsRelativeArrangement = true
        toolbar.layoutMargins = UIEdgeInsets(top: 0, left: 8, bottom: 0, right: 8)
        toolbar.isHidden = true

        progress.progressTintColor = Theme.mint
        progress.trackTintColor = .clear

        let stack = UIStackView(arrangedSubviews: [toolbar, webView])
        stack.axis = .vertical
        stack.translatesAutoresizingMaskIntoConstraints = false
        progress.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        view.addSubview(progress)
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            stack.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
            stack.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            stack.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            toolbar.heightAnchor.constraint(equalToConstant: 48),
            back.widthAnchor.constraint(equalToConstant: 44),
            menu.widthAnchor.constraint(equalToConstant: 44),
            progress.topAnchor.constraint(equalTo: webView.topAnchor),
            progress.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            progress.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            progress.heightAnchor.constraint(equalToConstant: 3),
        ])
        progressObservation = webView.observe(\.estimatedProgress, options: [.new]) { [weak self] web, _ in
            DispatchQueue.main.async {
                self?.progress.setProgress(Float(web.estimatedProgress), animated: true)
                self?.progress.isHidden = web.estimatedProgress >= 1
            }
        }
        webView.load(URLRequest(url: currentURL))
    }

    // MARK: - Navigation helpers

    private func goBack() {
        let route = NavigationPolicy.safeRoute(webView.url)
        if route == "/login" || route == "/register" { onLeave?(); return }
        if webView.canGoBack { webView.goBack() } else { onLeave?() }
    }

    private func load(_ route: String) {
        if let url = URL(string: route, relativeTo: NavigationPolicy.origin)?.absoluteURL { webView.load(URLRequest(url: url)) }
    }

    private func rememberRoute(_ url: URL?) {
        guard let route = NavigationPolicy.safeRoute(url), NavigationPolicy.rememberable(route) else { return }
        UserDefaults.standard.set(route, forKey: RootViewController.lastRouteKey)
    }

    private func openExternal(_ url: URL) {
        guard NavigationPolicy.externalAllowed(url) else { return }
        UIApplication.shared.open(url) { [weak self] opened in
            if !opened { self?.message("No app is available to open this link.") }
        }
    }

    private func message(_ text: String) {
        let alert = UIAlertController(title: nil, message: text, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default))
        present(alert, animated: true)
    }

    private func showOffline() {
        progress.isHidden = true
        if let offline { offline.isHidden = false; return }
        let panel = UIView()
        panel.backgroundColor = Theme.paper
        panel.translatesAutoresizingMaskIntoConstraints = false
        let title = Theme.label("Let’s reconnect.", size: 27, color: Theme.navy, weight: .black)
        let body = Theme.label("Check Wi-Fi or mobile data, then try again.\nYour account stays signed in.", size: 15)
        title.textAlignment = .center
        body.textAlignment = .center
        let retry = Theme.button("Try again", background: Theme.sun) { [weak self] in
            guard let self else { return }
            self.offline?.isHidden = true
            self.webView.load(URLRequest(url: self.currentURL))
        }
        let welcome = Theme.button("Back to welcome", background: Theme.cream) { [weak self] in self?.onLeave?() }
        let stack = UIStackView(arrangedSubviews: [title, body, retry, welcome])
        stack.axis = .vertical
        stack.spacing = 14
        stack.setCustomSpacing(26, after: body)
        stack.translatesAutoresizingMaskIntoConstraints = false
        panel.addSubview(stack)
        view.addSubview(panel)
        NSLayoutConstraint.activate([
            panel.topAnchor.constraint(equalTo: view.topAnchor),
            panel.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            panel.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            panel.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            stack.centerYAnchor.constraint(equalTo: panel.centerYAnchor),
        ] + Theme.readableColumn(stack, in: panel.safeAreaLayoutGuide, margin: 32))
        offline = panel
    }

    private func showMenu(from source: UIView?) {
        let sheet = UIAlertController(title: "ALMAS SDM", message: nil, preferredStyle: .actionSheet)
        sheet.addAction(UIAlertAction(title: "Home", style: .default) { [weak self] _ in self?.load("/") })
        sheet.addAction(UIAlertAction(title: "Refresh page", style: .default) { [weak self] _ in
            let confirm = UIAlertController(title: "Refresh this page?", message: "Unsaved changes on this screen may be lost.", preferredStyle: .alert)
            confirm.addAction(UIAlertAction(title: "Cancel", style: .cancel))
            confirm.addAction(UIAlertAction(title: "Refresh", style: .default) { _ in self?.webView.reload() })
            self?.present(confirm, animated: true)
        })
        sheet.addAction(UIAlertAction(title: "Save / print page", style: .default) { [weak self] _ in self?.printPage() })
        sheet.addAction(UIAlertAction(title: "Privacy", style: .default) { [weak self] _ in self?.load("/privacy") })
        sheet.addAction(UIAlertAction(title: "Delete account", style: .default) { [weak self] _ in self?.load("/account-deletion") })
        sheet.addAction(UIAlertAction(title: "Cancel", style: .cancel))
        anchor(sheet, to: source)
        present(sheet, animated: true)
    }

    /// An iPad shows sheets as popovers and needs to know from where: the button,
    /// or the middle of the page when the page itself asked.
    private func anchor(_ sheet: UIViewController, to source: UIView?) {
        guard let popover = sheet.popoverPresentationController else { return }
        if let source, source.window != nil, !toolbar.isHidden {
            popover.sourceView = source
            popover.sourceRect = source.bounds
            return
        }
        popover.sourceView = view
        popover.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 0, height: 0)
        popover.permittedArrowDirections = []
    }

    private func printPage() {
        guard UIPrintInteractionController.isPrintingAvailable else {
            message("Printing is not available. Save the document instead.")
            return
        }
        let info = UIPrintInfo.printInfo()
        info.jobName = "Almas SDM document"
        info.outputType = .general
        let printer = UIPrintInteractionController.shared
        printer.printInfo = info
        printer.printFormatter = webView.viewPrintFormatter()
        if traitCollection.userInterfaceIdiom == .pad {
            printer.present(from: CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 0, height: 0), in: view, animated: true)
        } else {
            printer.present(animated: true)
        }
    }

    private func share(_ file: URL) {
        let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
        anchor(sheet, to: nil)
        sheet.completionWithItemsHandler = { _, _, _, _ in try? FileManager.default.removeItem(at: file) }
        present(sheet, animated: true)
    }

    private func reply(_ channel: String, _ json: String) {
        guard let data = try? JSONSerialization.data(withJSONObject: [json], options: []),
              let array = String(data: data, encoding: .utf8) else { return }
        // [json] → '["…"]': a safely quoted JS string literal for the payload.
        webView.evaluateJavaScript("window.__almasReply && window.__almasReply(\(String(reflecting: channel)), \(array)[0])")
    }

    // MARK: - Messages from the page (same protocol as Android receiveDocument)

    fileprivate func receive(_ message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame,
              NavigationPolicy.isInternal(message.frameInfo.securityOrigin.url),
              NavigationPolicy.isInternal(webView.url),
              let raw = message.body as? String else { return }
        if message.name == "almasCnic" {
            guard raw == "scan" || raw.hasPrefix("scan:") else { return }
            scanner.start { [weak self] json in self?.reply("AlmasCnic", json) }
            return
        }
        receiveDocument(raw)
    }

    private func receiveDocument(_ raw: String) {
        guard raw.utf8.count <= 29_000_000,
              let object = try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any] else { return }
        let action = object["action"] as? String
        switch action {
        case "vibrate":
            UINotificationFeedbackGenerator().notificationOccurred(.warning)
            return
        case "menu":
            showMenu(from: nil)
            return
        case "print":
            printPage()
            return
        case "copy":
            let requestId = String((object["requestId"] as? String ?? "").prefix(100))
            let text = object["text"] as? String ?? ""
            guard !requestId.isEmpty, text.count <= 100_000 else { return }
            // Kept on this phone only, and cleared after ten minutes: it may be a CNIC or phone number.
            UIPasteboard.general.setItems([["public.utf8-plain-text": text]],
                                          options: [.localOnly: true, .expirationDate: Date().addingTimeInterval(600)])
            reply("AlmasDocument", json(["requestId": requestId, "copied": true]))
            return
        case "requestDownload":
            let requestId = String((object["requestId"] as? String ?? "").prefix(100))
            guard !requestId.isEmpty else { return }
            if pendingBlobNonce != nil {
                reply("AlmasDocument", json(["requestId": requestId, "error": "Finish saving the current document first."]))
                return
            }
            let nonce = UUID().uuidString
            pendingBlobNonce = nonce
            reply("AlmasDocument", json(["requestId": requestId, "nonce": nonce]))
            DispatchQueue.main.asyncAfter(deadline: .now() + 30) { [weak self] in
                if self?.pendingBlobNonce == nonce {
                    self?.pendingBlobNonce = nil
                    self?.message("The download timed out. Try again.")
                }
            }
            return
        default:
            break
        }
        guard let nonce = object["nonce"] as? String, !nonce.isEmpty, nonce == pendingBlobNonce else { return }
        pendingBlobNonce = nil
        if let error = object["error"] as? String { message(error); return }
        guard let dataURL = object["data"] as? String, let comma = dataURL.range(of: "base64,"),
              let bytes = Data(base64Encoded: String(dataURL[comma.upperBound...]), options: .ignoreUnknownCharacters) else {
            message("Could not prepare this download. Try Save / print page.")
            return
        }
        guard bytes.count <= 20 * 1024 * 1024 else { message("This document is too large. Open it in your browser."); return }
        let name = NavigationPolicy.safeFileName(object["name"] as? String ?? "")
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            let file = folder.appendingPathComponent(name)
            try bytes.write(to: file, options: [.atomic, .completeFileProtection])
            share(file)
        } catch {
            message("Could not save this document. Try again.")
        }
    }

    private func json(_ object: [String: Any]) -> String {
        guard let data = try? JSONSerialization.data(withJSONObject: object) else { return "{}" }
        return String(decoding: data, as: UTF8.self)
    }
}

// MARK: - WKNavigationDelegate

extension WebViewController: WKNavigationDelegate {
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let url = action.request.url
        let mainFrame = action.targetFrame?.isMainFrame ?? true
        if #available(iOS 14.5, *), action.shouldPerformDownload, NavigationPolicy.isInternal(url) {
            decisionHandler(.download); return
        }
        if NavigationPolicy.isInternal(url) {
            if mainFrame { paymentFlow = false; toolbar.isHidden = true; if let url { currentURL = url } }
            decisionHandler(.allow); return
        }
        guard let url else { decisionHandler(.cancel); return }
        let scheme = url.scheme?.lowercased() ?? ""
        if !mainFrame && ["about", "blob", "data"].contains(scheme) { decisionHandler(.allow); return }
        if mainFrame && (NavigationPolicy.isGateway(url) || (paymentFlow && NavigationPolicy.isSecureWebPage(url))) {
            // A hosted payment page: keep it inside, with a native bar naming the site.
            paymentFlow = true
            currentURL = url
            toolbar.isHidden = false
            toolbarTitle.text = url.host
            toolbarTitle.accessibilityLabel = "Payment page: \(url.host ?? "")"
            decisionHandler(.allow); return
        }
        if mainFrame && action.navigationType == .linkActivated { openExternal(url) }
        else if ["tel", "mailto"].contains(scheme) { openExternal(url) }
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if #available(iOS 14.5, *), !response.canShowMIMEType, NavigationPolicy.isInternal(response.response.url) {
            decisionHandler(.download); return
        }
        if response.isForMainFrame, let http = response.response as? HTTPURLResponse, http.statusCode >= 500 {
            showOffline()
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        offline?.isHidden = true
        progress.isHidden = false
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        progress.isHidden = true
        rememberRoute(webView.url)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { failed(error) }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { failed(error) }

    private func failed(_ error: Error) {
        let nsError = error as NSError
        // A cancelled load or one handed to the download/external path is not "offline".
        if nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled { return }
        if nsError.domain == "WebKitErrorDomain" && (nsError.code == 102 || nsError.code == 204) { return }
        showOffline()
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        webView.load(URLRequest(url: currentURL))
    }

    func webView(_ webView: WKWebView, didReceive challenge: URLAuthenticationChallenge, completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        // Normal certificate checking only; never accept a bad certificate.
        completionHandler(.performDefaultHandling, nil)
    }

    @available(iOS 14.5, *)
    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }

    @available(iOS 14.5, *)
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { download.delegate = self }
}

// MARK: - Downloads of server files (CSV/PDF exports)

@available(iOS 14.5, *)
extension WebViewController: WKDownloadDelegate {
    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let file = folder.appendingPathComponent(NavigationPolicy.safeFileName(suggestedFilename))
        downloads[download] = file
        completionHandler(file)
    }

    func downloadDidFinish(_ download: WKDownload) {
        if let file = downloads.removeValue(forKey: download) { share(file) }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        downloads.removeValue(forKey: download)
        message("Could not download this document. Try again.")
    }
}

// MARK: - WKUIDelegate: alerts, new windows, camera

extension WebViewController: WKUIDelegate {
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        // target=_blank: app pages open here, everything else outside the app.
        if let url = action.request.url {
            if NavigationPolicy.isInternal(url) { webView.load(action.request) } else { openExternal(url) }
        }
        return nil
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
        presentOr(alert) { completionHandler() }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
        presentOr(alert) { completionHandler(false) }
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        let alert = UIAlertController(title: nil, message: prompt, preferredStyle: .alert)
        alert.addTextField { $0.text = defaultText }
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(nil) })
        alert.addAction(UIAlertAction(title: "OK", style: .default) { [weak alert] _ in completionHandler(alert?.textFields?.first?.text) })
        presentOr(alert) { completionHandler(nil) }
    }

    /// WebKit requires every panel's handler to be called exactly once, even if it cannot be shown.
    private func presentOr(_ alert: UIAlertController, fallback: () -> Void) {
        if presentedViewController == nil && view.window != nil { present(alert, animated: true) } else { fallback() }
    }

    @available(iOS 15.0, *)
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        // Only the shop's own page, in the main frame, and only the camera (IMEI / CNIC scanning).
        let fromShop = NavigationPolicy.isInternal(origin.url)
        decisionHandler(fromShop && frame.isMainFrame && type == .camera && NavigationPolicy.isInternal(webView.url) ? .prompt : .deny)
    }
}

/// WKUserContentController keeps its handlers alive; this keeps the controller from being one of them.
private final class MessageProxy: NSObject, WKScriptMessageHandler {
    private weak var owner: WebViewController?
    init(_ owner: WebViewController) { self.owner = owner }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        owner?.receive(message)
    }
}

extension WKSecurityOrigin {
    /// scheme://host[:port], so a page on another port never counts as the shop's own.
    var url: URL? {
        var components = URLComponents()
        components.scheme = self.protocol
        components.host = host
        if port != 0 { components.port = port }
        return components.url
    }
}
