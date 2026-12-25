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
        sleep(8) // The live sign-in page; the test does not depend on the network, the picture does.
        keep("sign-in-portrait")
        guard isPad else { return }
        XCUIDevice.shared.orientation = .landscapeLeft
        sleep(3)
        XCTAssertEqual(web.frame.width, app.windows.firstMatch.frame.width, accuracy: 1)
        keep("sign-in-landscape")
    }
}
