import XCTest
@testable import AlmasSDM

/// The same cases as android/shop CnicCardReaderTest.kt: both apps must read a card the same way.
final class CnicCardReaderTests: XCTestCase {
    private func line(_ text: String, _ left: Int, _ top: Int) -> OcrLine {
        OcrLine(text: text, left: left, top: top, right: left + text.count * 12, bottom: top + 24)
    }

    private lazy var smartCard: [OcrLine] = [
        line("PAKISTAN", 300, 20),
        line("National Identity Card", 300, 50),
        line("Name", 300, 110),
        line("Muhammad Aslam", 300, 140),
        line("Father Name", 300, 190),
        line("Muhammad Akram", 300, 220),
        line("Gender", 300, 270), line("Country of Stay", 450, 270),
        line("M", 300, 300), line("Pakistan", 450, 300),
        line("Identity Number", 300, 350), line("Date of Birth", 520, 350),
        line("35202-1234567-1", 300, 380), line("01.01.1990", 520, 380),
        line("Date of Issue", 300, 430), line("Date of Expiry", 520, 430),
        line("15.03.2020", 300, 460), line("15.03.2030", 520, 460),
        line("Holder's Signature", 600, 520),
    ]

    func testReadsEveryFieldOffASmartCard() {
        let card = CnicCardReader.read(smartCard)
        XCTAssertEqual(card.cnic, "35202-1234567-1")
        XCTAssertEqual(card.name, "Muhammad Aslam")
        XCTAssertEqual(card.fatherName, "Muhammad Akram")
        XCTAssertEqual(card.dateOfBirth?.iso, "1990-01-01")
        XCTAssertEqual(card.dateOfExpiry?.iso, "2030-03-15")
        XCTAssertFalse(card.lifetime)
    }

    func testReadsTheLinesInAnyOrder() {
        XCTAssertEqual(CnicCardReader.read(smartCard), CnicCardReader.read(Array(smartCard.reversed())))
        var generator = SeededGenerator(seed: 7)
        XCTAssertEqual(CnicCardReader.read(smartCard), CnicCardReader.read(smartCard.shuffled(using: &generator)))
    }

    func testPutsRightTheLettersOcrTakesForDigits() {
        XCTAssertEqual(CnicCardReader.cnic("352O2-l234567-1"), "35202-1234567-1")
        XCTAssertEqual(CnicCardReader.cnic("61101 8765432 O"), "61101-8765432-0")
        XCTAssertEqual(CnicCardReader.cnic("6110187654320"), "61101-8765432-0")
    }

    func testDoesNotTakeADateOrAWordForTheCnic() {
        XCTAssertNil(CnicCardReader.cnic("01.01.1990"))
        XCTAssertNil(CnicCardReader.cnic("Signature of Holder"))
        XCTAssertNil(CnicCardReader.cnic("35202-12345-1"))
    }

    func testReadsAHusbandNameAndANameOnTheLabelLine() {
        let card = CnicCardReader.read([
            line("Name: Ayesha Bibi", 300, 110),
            line("Husband Name", 300, 190),
            line("Imran Khan", 300, 220),
        ])
        XCTAssertEqual(card.name, "Ayesha Bibi")
        XCTAssertEqual(card.fatherName, "Imran Khan")
    }

    func testLeavesTheNameEmptyRatherThanGuessing() {
        let card = CnicCardReader.read([line("Name", 300, 110), line("Father Name", 300, 140), line("PAKISTAN", 300, 400)])
        XCTAssertNil(card.name)
        XCTAssertNil(card.fatherName)
    }

    func testALifetimeCardHasNoExpiry() {
        let card = CnicCardReader.read([
            line("Date of Birth", 520, 350), line("01.01.1950", 520, 380),
            line("Date of Issue", 300, 430), line("Date of Expiry", 520, 430),
            line("15.03.2020", 300, 460), line("Lifetime", 520, 460),
        ])
        XCTAssertTrue(card.lifetime)
        XCTAssertNil(card.dateOfExpiry)
        XCTAssertEqual(card.dateOfBirth?.iso, "1950-01-01")
    }

    func testAnIssueDateIsNotTakenForTheExpiryWhenTheExpiryIsUnread() {
        let card = CnicCardReader.read([
            line("Date of Birth", 520, 350), line("01.01.1990", 520, 380),
            line("Date of Issue Date of Expiry", 300, 430), line("15.03.2020", 300, 460),
        ])
        XCTAssertNil(card.dateOfExpiry)
        XCTAssertEqual(card.dateOfBirth?.iso, "1990-01-01")
    }

    func testRejectsImpossibleDates() {
        XCTAssertNil(CardDate(day: 31, month: 2, year: 2020))
        XCTAssertNotNil(CardDate(day: 29, month: 2, year: 2020))
    }

    func testAnswersInTheShapeTheSaleFormReads() throws {
        let data = Data(CnicCardReader.read(smartCard).json.utf8)
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        XCTAssertEqual(json["ok"] as? Bool, true)
        XCTAssertEqual(json["cnic"] as? String, "35202-1234567-1")
        XCTAssertEqual(json["dateOfBirth"] as? String, "1990-01-01")
        XCTAssertEqual(json["dateOfExpiry"] as? String, "2030-03-15")
    }
}

/// A small deterministic generator so the shuffle test is repeatable.
struct SeededGenerator: RandomNumberGenerator {
    private var state: UInt64
    init(seed: UInt64) { state = seed }
    mutating func next() -> UInt64 {
        state = state &* 6364136223846793005 &+ 1442695040888963407
        return state
    }
}
