import AppKit
import XCTest

@testable import Wisp

@MainActor
final class ComposerPasteTests: XCTestCase {
    private var board: NSPasteboard!

    override func setUp() {
        board = NSPasteboard(name: NSPasteboard.Name(UUID().uuidString))
        board.clearContents()
    }

    override func tearDown() { board.releaseGlobally() }

    private func pngData() throws -> Data {
        let rep = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 2, pixelsHigh: 2, bitsPerSample: 8,
                                                 samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                                                 colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
        return try XCTUnwrap(rep.representation(using: .png, properties: [:]))
    }

    private func makeView(withHandler: Bool = true) -> ComposerNSTextView {
        let view = ComposerNSTextView(frame: NSRect(x: 0, y: 0, width: 200, height: 40))
        view.isRichText = false
        view.pasteboard = board
        if withHandler { view.onPasteFiles = { _ in } }
        return view
    }

    private func pasteItem() -> NSMenuItem {
        NSMenuItem(title: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
    }

    func testImageOnlyClipboardEnablesPaste() throws {
        board.setData(try pngData(), forType: .png)
        XCTAssertTrue(makeView().validateUserInterfaceItem(pasteItem()))
    }

    func testImageOnlyClipboardWithoutHandlerStaysDisabled() throws {
        board.setData(try pngData(), forType: .png)
        XCTAssertFalse(makeView(withHandler: false).validateUserInterfaceItem(pasteItem()))
    }

    func testEmptyClipboardStaysDisabled() {
        XCTAssertFalse(makeView().validateUserInterfaceItem(pasteItem()))
    }

    func testPasteImageCallsOnPasteFiles() throws {
        board.setData(try pngData(), forType: .png)
        let view = makeView()
        let pasted = expectation(description: "onPasteFiles")
        var urls: [URL] = []
        view.onPasteFiles = { urls = $0; pasted.fulfill() }
        view.paste(nil)
        wait(for: [pasted], timeout: 5)
        XCTAssertEqual(urls.count, 1)
        XCTAssertEqual(urls.first?.pathExtension, "png")
    }

    func testPasteTextDoesNotAttach() {
        board.setString("oi", forType: .string)
        let view = makeView()
        view.onPasteFiles = { _ in XCTFail("text must not attach") }
        view.paste(nil)
    }
}
