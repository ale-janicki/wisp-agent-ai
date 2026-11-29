import Foundation

public enum ShellQuote {
    private static let plain = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_@%+=:,./-")

    public static func word(_ text: String) -> String {
        guard !text.isEmpty else { return "''" }
        if text.unicodeScalars.allSatisfy(plain.contains) { return text }
        return "'" + text.replacingOccurrences(of: "'", with: "'\\''") + "'"
    }

    public static func pathList(_ paths: [String]) -> String {
        paths.map(word).joined(separator: " ") + (paths.isEmpty ? "" : " ")
    }
}
