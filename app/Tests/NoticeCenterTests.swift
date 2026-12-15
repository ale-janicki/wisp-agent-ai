import WispCore
import XCTest

@testable import Wisp

@MainActor
final class NoticeCenterTests: XCTestCase {
    private func notice(_ sourceId: String, _ tone: Notice.Tone, kind: NoticeKind = .reply) -> Notice {
        Notice(sourceId: sourceId, kind: kind, title: "t", preview: "p", time: Date(), target: .conversation(UUID()), tone: tone)
    }

    func testApprovalNoticeDismissedBySourceIdClearsTheDot() {
        let center = NoticeCenter()
        center.post(notice("approval:a", .warning, kind: .approval))
        XCTAssertEqual(center.unseen, .warning)
        center.dismiss(sourceId: "approval:a")
        XCTAssertNil(center.unseen)
    }

    func testDismissingTheWarningLeavesTheQuieterToneOfWhatRemains() {
        let center = NoticeCenter()
        center.post(notice("approval:a", .warning, kind: .approval))
        center.post(notice("reply:b", .normal))
        XCTAssertEqual(center.unseen, .warning)
        center.dismiss(sourceId: "approval:a")
        XCTAssertEqual(center.unseen, .normal)
    }

    func testHoverOnAnEmptyQueueDoesNotReenterOnChange() {
        let center = NoticeCenter()
        var changes = 0
        center.onChange = {
            changes += 1
            guard changes < 50 else { return }
            center.hover(true)
        }
        center.hover(true)
        XCTAssertEqual(changes, 0)
    }
}
