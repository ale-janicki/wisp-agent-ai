import XCTest

@testable import Wisp

final class TerminalLinkResolutionTests: XCTestCase {
    private let existing: Set<String> = [
        "/brain/projects/acme/ticket.md", "/usr/local/bin/notes.md", "/work/src/main.swift",
    ]

    private func resolve(_ link: String, shell: String? = "/work") -> URL? {
        WispTerminalView.resolveLocalLink(link, shellDirectory: shell, brainRoot: "/brain", fileExists: { existing.contains($0) })
    }

    func testVaultRelativeAbsoluteLookingPathResolvesUnderBrainRoot() {
        XCTAssertEqual(resolve("/projects/acme/ticket.md")?.path, "/brain/projects/acme/ticket.md")
    }

    func testRealAbsolutePathWinsAsIs() {
        XCTAssertEqual(resolve("/usr/local/bin/notes.md")?.path, "/usr/local/bin/notes.md")
    }

    func testRelativePathResolvesAgainstShellDirectory() {
        XCTAssertEqual(resolve("src/main.swift")?.path, "/work/src/main.swift")
    }

    func testLineAndColumnSuffixAreStripped() {
        XCTAssertEqual(resolve("src/main.swift:12")?.path, "/work/src/main.swift")
        XCTAssertEqual(resolve("/projects/acme/ticket.md:3:7")?.path, "/brain/projects/acme/ticket.md")
    }

    func testLinkWithSchemeIsLeftAlone() {
        XCTAssertNil(resolve("https://example.com/projects/acme/ticket.md"))
    }

    func testNonexistentPathIsNil() {
        XCTAssertNil(resolve("/projects/missing.md"))
    }

    func testBrainNoteInsideRootGivesRelativePathAndLine() {
        let note = WispTerminalView.brainNote(file: "/brain/notes/inbox/todo.md", link: "/brain/notes/inbox/todo.md:42:3", brainRoot: "/brain")
        XCTAssertEqual(note?.path, "notes/inbox/todo.md")
        XCTAssertEqual(note?.line, 42)
        XCTAssertNil(WispTerminalView.brainNote(file: "/brain/a.md", link: "/brain/a.md", brainRoot: "/brain")?.line)
    }

    func testExcalidrawMarkdownCountsAsNote() {
        XCTAssertEqual(WispTerminalView.brainNote(file: "/brain/d/x.excalidraw.md", link: "d/x.excalidraw.md", brainRoot: "/brain")?.path, "d/x.excalidraw.md")
    }

    func testNonMarkdownAndOutsideBrainAreNotNotes() {
        XCTAssertNil(WispTerminalView.brainNote(file: "/brain/a.png", link: "a.png", brainRoot: "/brain"))
        XCTAssertNil(WispTerminalView.brainNote(file: "/elsewhere/a.md", link: "/elsewhere/a.md", brainRoot: "/brain"))
        XCTAssertNil(WispTerminalView.brainNote(file: "/brain-other/a.md", link: "/brain-other/a.md", brainRoot: "/brain"))
    }

    func testSymlinkedRootMatchesRealPath() throws {
        let fm = FileManager.default
        let base = fm.temporaryDirectory.appendingPathComponent(UUID().uuidString).resolvingSymlinksInPath()
        let real = base.appendingPathComponent("icloud/brain")
        try fm.createDirectory(at: real.appendingPathComponent("p"), withIntermediateDirectories: true)
        try "x".write(to: real.appendingPathComponent("p/n.md"), atomically: true, encoding: .utf8)
        let link = base.appendingPathComponent("brain-link")
        try fm.createSymbolicLink(at: link, withDestinationURL: real)
        defer { try? fm.removeItem(at: base) }
        let viaReal = WispTerminalView.brainNote(file: real.appendingPathComponent("p/n.md").path, link: "n.md", brainRoot: link.path)
        let viaLink = WispTerminalView.brainNote(file: link.appendingPathComponent("p/n.md").path, link: "n.md", brainRoot: real.path)
        XCTAssertEqual(viaReal?.path, "p/n.md")
        XCTAssertEqual(viaLink?.path, "p/n.md")
    }
}
