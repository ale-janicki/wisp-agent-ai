import XCTest
@testable import WispCore

final class DoubleTapDetectorTests: XCTestCase {
    private func down(_ d: inout DoubleTapDetector, _ t: TimeInterval, others: Bool = false) -> Bool {
        d.flagsChanged(control: true, others: others, at: t)
    }

    private func up(_ d: inout DoubleTapDetector, _ t: TimeInterval) -> Bool {
        d.flagsChanged(control: false, others: false, at: t)
    }

    func testDoubleTapFires() {
        var d = DoubleTapDetector()
        XCTAssertFalse(down(&d, 0)); XCTAssertFalse(up(&d, 0.05))
        XCTAssertFalse(down(&d, 0.15)); XCTAssertTrue(up(&d, 0.2))
    }

    func testSlowTapsDoNotFire() {
        var d = DoubleTapDetector()
        _ = down(&d, 0); _ = up(&d, 0.05)
        _ = down(&d, 0.6)
        XCTAssertFalse(up(&d, 0.65))
    }

    func testKeyBetweenDoesNotFire() {
        var d = DoubleTapDetector()
        _ = down(&d, 0); d.keyPressed(); _ = up(&d, 0.05)
        _ = down(&d, 0.1)
        XCTAssertFalse(up(&d, 0.15))
    }

    func testControlCInsideSecondTapDoesNotFire() {
        var d = DoubleTapDetector()
        _ = down(&d, 0); _ = up(&d, 0.05)
        _ = down(&d, 0.1); d.keyPressed()
        XCTAssertFalse(up(&d, 0.15))
    }

    func testControlShiftDoesNotFire() {
        var d = DoubleTapDetector()
        _ = down(&d, 0); _ = up(&d, 0.05)
        _ = down(&d, 0.1)
        _ = down(&d, 0.12, others: true)
        XCTAssertFalse(up(&d, 0.15))
    }

    func testHeldTooLongDoesNotFire() {
        var d = DoubleTapDetector()
        _ = down(&d, 0); _ = up(&d, 0.05)
        _ = down(&d, 0.1)
        XCTAssertFalse(up(&d, 0.6))
    }

    func testTripleTapFiresOnce() {
        var d = DoubleTapDetector()
        var fired = 0
        for i in 0..<3 {
            let t = Double(i) * 0.15
            _ = down(&d, t)
            if up(&d, t + 0.05) { fired += 1 }
        }
        XCTAssertEqual(fired, 1)
    }
}
