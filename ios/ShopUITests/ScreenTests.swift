import XCTest

/// The first screens on every device the app is offered for. App Review rejected
/// 1.0.0 because it did not fit an iPad, so each one is also kept as a picture.
final class ScreenTests: XCTestCase {
    private let app = XCUIApplication()

    override func setUp() {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
    }

    private var isPad: Bool { UIDevice.current.userInterfaceIdiom == .pad }

    private func keep(_ name: String) {
        let picture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        picture.name = name
        picture.lifetime = .keepAlways
        add(picture)
    }

    /// True when a share of the picture is dark: the logo, the text and the navy button.
    private func hasInk(_ image: UIImage) -> Bool {
        let side = 100
        var pixels = [UInt8](repeating: 255, count: side * side)
        guard let picture = image.cgImage,
              let context = CGContext(data: &pixels, width: side, height: side, bitsPerComponent: 8, bytesPerRow: side,
                                      space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue) else { return false }
        context.draw(picture, in: CGRect(x: 0, y: 0, width: side, height: side))
        return pixels.filter { $0 < 110 }.count > 30
    }

    private func checkWelcome() {
        let signIn = app.buttons["Sign in  →"]
        XCTAssertTrue(signIn.waitForExistence(timeout: 20))
        let window = app.windows.firstMatch.frame
        XCTAssertEqual(signIn.frame.midX, window.midX, accuracy: 2, "The column is centred")
        XCTAssertLessThanOrEqual(signIn.frame.width, 521, "Buttons stay a readable width")
    }

    func testWelcomeFitsTheScreen() {
        app.launch()
        checkWelcome()
        keep("welcome-portrait")
        guard isPad else { return }
        let portrait = app.windows.firstMatch.frame
        XCTAssertGreaterThan(portrait.width, 700, "The app fills an iPad instead of running in an iPhone window")
        XCUIDevice.shared.orientation = .landscapeLeft
        sleep(2)
        let landscape = app.windows.firstMatch.frame
        XCTAssertGreaterThan(landscape.width, landscape.height, "The app turns with an iPad")
        checkWelcome()
        keep("welcome-landscape")
    }

    func testSignInPageFillsTheScreen() {
        app.launch()
        checkWelcome()
        app.buttons["Sign in  →"].tap()
        let web = app.webViews.firstMatch
        XCTAssertTrue(web.waitForExistence(timeout: 20))
        XCTAssertEqual(web.frame.width, app.windows.firstMatch.frame.width, accuracy: 1)
        // The live sign-in page. An empty page here is what a reviewer would see, so it fails the test.
        let opened = Date()
        let password = web.secureTextFields.firstMatch
        let shown = password.waitForExistence(timeout: 90)
        print("SIGN-IN FORM shown=\(shown) after \(Int(Date().timeIntervalSince(opened))) s")
        XCTAssertTrue(shown, "The sign-in form is in the page")
        // Being in the page is not being on the screen: a slow simulator draws it later.
        var drawn = false
        while !drawn && Date().timeIntervalSince(opened) < 120 {
            drawn = hasInk(web.screenshot().image)
            if !drawn { usleep(500_000) }
        }
        print("SIGN-IN FORM drawn=\(drawn) after \(Int(Date().timeIntervalSince(opened))) s")
        if !drawn { keep("sign-in-empty") }
        XCTAssertTrue(drawn, "The sign-in form is on the screen")
        keep("sign-in-portrait")
        guard isPad else { return }
        XCUIDevice.shared.orientation = .landscapeLeft
        sleep(3)
        XCTAssertEqual(web.frame.width, app.windows.firstMatch.frame.width, accuracy: 1)
        keep("sign-in-landscape")
    }
}
