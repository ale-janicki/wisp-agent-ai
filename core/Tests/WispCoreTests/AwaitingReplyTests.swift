import XCTest
@testable import WispCore

final class AwaitingReplyTests: XCTestCase {
    private func event(_ attendees: [CalAttendee]) -> CalEvent {
        var e = makeEvent("ev1", stamp(2026, 11, 23, 15, 30), stamp(2026, 11, 23, 16, 30), title: "Sprint Review")
        e.attendees = attendees
        return e
    }

    func testPendingInviteeIsAwaitingReply() {
        XCTAssertTrue(event([CalAttendee(name: "Ana", isOrganizer: true), CalAttendee(name: "Eu", status: .pending, isMe: true)]).awaitingReply)
    }

    func testAnsweredInviteeIsNotAwaitingReply() {
        for status in [AttendeeStatus.accepted, .declined, .tentative] {
            XCTAssertFalse(event([CalAttendee(name: "Eu", status: status, isMe: true)]).awaitingReply, "\(status)")
        }
    }

    func testOrganizerIsNotAwaitingReply() {
        XCTAssertFalse(event([CalAttendee(name: "Eu", status: .pending, isOrganizer: true, isMe: true)]).awaitingReply)
    }

    func testOtherPendingGuestIsNotAwaitingReply() {
        XCTAssertFalse(event([CalAttendee(name: "Ana", status: .pending), CalAttendee(name: "Eu", status: .accepted, isMe: true)]).awaitingReply)
    }

    func testNoAttendeesIsNotAwaitingReply() {
        XCTAssertFalse(event([]).awaitingReply)
    }
}
