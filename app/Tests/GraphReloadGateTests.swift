import XCTest

@testable import Wisp

final class GraphReloadGateTests: XCTestCase {
    func testIdleRequestStartsAScan() {
        var gate = GraphReloadGate()
        XCTAssertTrue(gate.request())
    }

    func testRequestsDuringAScanCollapseIntoOneRerun() {
        var gate = GraphReloadGate()
        gate.begin()
        XCTAssertFalse(gate.request())
        XCTAssertFalse(gate.request())
        XCTAssertTrue(gate.finish())
        gate.begin()
        XCTAssertFalse(gate.finish(), "the re-run itself must not ask for another")
    }

    func testScanWithoutRequestsDoesNotRerun() {
        var gate = GraphReloadGate()
        gate.begin()
        XCTAssertFalse(gate.finish())
        XCTAssertTrue(gate.request())
    }

    func testWatcherOnlyReactsToNotesAndFolders() {
        XCTAssertTrue(BrainWatcher.touchesNotes(["/v/projects/acme/ticket-42.excalidraw.md"]))
        XCTAssertTrue(BrainWatcher.touchesNotes(["/v/a/NOTE.MD"]))
        XCTAssertTrue(BrainWatcher.touchesNotes(["/v/moved-folder"]))
        XCTAssertTrue(BrainWatcher.touchesNotes(["/v/img.png", "/v/b.md"]))
        XCTAssertFalse(BrainWatcher.touchesNotes(["/v/img.png", "/v/.DS_Store", "/v/x.canvas"]))
    }
}
