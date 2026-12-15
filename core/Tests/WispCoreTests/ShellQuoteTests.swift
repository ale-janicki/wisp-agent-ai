import XCTest
@testable import WispCore

final class ShellQuoteTests: XCTestCase {
    func testPlainPathStaysUnquoted() {
        XCTAssertEqual(ShellQuote.word("/Users/dev/a-b_c.txt"), "/Users/dev/a-b_c.txt")
    }

    func testSpacesAreQuoted() {
        XCTAssertEqual(ShellQuote.word("/Users/dev/My File.txt"), "'/Users/dev/My File.txt'")
    }

    func testSingleQuoteIsClosedEscapedAndReopened() {
        XCTAssertEqual(ShellQuote.word("/tmp/it's"), "'/tmp/it'\\''s'")
    }

    func testDollarBacktickAndDoubleQuoteStayLiteral() {
        XCTAssertEqual(ShellQuote.word("/tmp/$HOME `x` \"y\""), "'/tmp/$HOME `x` \"y\"'")
    }

    func testUnicodeIsQuoted() {
        XCTAssertEqual(ShellQuote.word("/tmp/café 日本"), "'/tmp/café 日本'")
    }

    func testNewlineAndEmpty() {
        XCTAssertEqual(ShellQuote.word("/tmp/a\nb"), "'/tmp/a\nb'")
        XCTAssertEqual(ShellQuote.word(""), "''")
    }

    func testPathListJoinsWithTrailingSpace() {
        XCTAssertEqual(ShellQuote.pathList(["/a", "/b c"]), "/a '/b c' ")
        XCTAssertEqual(ShellQuote.pathList([]), "")
    }
}
