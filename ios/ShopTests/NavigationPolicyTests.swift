import XCTest
@testable import AlmasSDM

/// The same rules as android/shop NavigationPolicyTest.kt.
final class NavigationPolicyTests: XCTestCase {
    private func internal(_ url: String) -> Bool { NavigationPolicy.isInternal(URL(string: url)) }

    func testInternalNavigationRequiresExactHttpsOrigin() {
        XCTAssertTrue(internal("https://app.almassdm.pro/customers"))
        XCTAssertTrue(internal("https://app.almassdm.pro:443/customers"))
        for url in ["http://app.almassdm.pro", "https://app.almassdm.pro.evil.test", "https://user@app.almassdm.pro",
                    "https://app.almassdm.pro:444", "javascript:alert(1)", "file:///data/local/a", "intent://app.almassdm.pro"] {
            XCTAssertFalse(internal(url), url)
        }
    }

    func testExternalLinksAreExplicitAndSafe() {
        XCTAssertTrue(NavigationPolicy.externalAllowed(URL(string: "tel:03211144477")))
        XCTAssertTrue(NavigationPolicy.externalAllowed(URL(string: "https://wa.me/923211144477")))
        XCTAssertFalse(NavigationPolicy.externalAllowed(URL(string: "javascript:alert(1)")))
        XCTAssertFalse(NavigationPolicy.externalAllowed(URL(string: "file:///private/file")))
        XCTAssertFalse(NavigationPolicy.externalAllowed(URL(string: "http://example.com")))
    }

    func testDownloadsCannotSupplyAPath() {
        XCTAssertEqual(NavigationPolicy.safeFileName("../../receipt.pdf"), "receipt.pdf")
        XCTAssertEqual(NavigationPolicy.safeFileName("C:\\private\\receipt.pdf"), "receipt.pdf")
        XCTAssertEqual(NavigationPolicy.safeFileName(""), "Almas-SDM-document.pdf")
    }

    func testHostedCheckoutStartsOnlyOnKnownHttpsGatewayOrigins() {
        XCTAssertTrue(NavigationPolicy.isGateway(URL(string: "https://payments.jazzcash.com.pk/CustomerPortal/transactionmanagement/merchantform/")))
        XCTAssertFalse(NavigationPolicy.isGateway(URL(string: "http://payments.jazzcash.com.pk/")))
        XCTAssertFalse(NavigationPolicy.isGateway(URL(string: "https://payments.jazzcash.com.pk.evil.test/")))
        XCTAssertFalse(internal("https://payments.jazzcash.com.pk/"))
    }

    func testSavedRoutesStayOnTheApplication() {
        XCTAssertEqual(NavigationPolicy.safeRoute(URL(string: "https://app.almassdm.pro/payments?token=secret")), "/payments")
        XCTAssertEqual(NavigationPolicy.safeRoute(URL(string: "https://app.almassdm.pro")), "/")
        XCTAssertNil(NavigationPolicy.safeRoute(URL(string: "https://evil.test/payments")))
        XCTAssertFalse(NavigationPolicy.rememberable("/api/customers"))
    }
}
