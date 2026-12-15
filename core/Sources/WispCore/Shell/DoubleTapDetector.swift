import Foundation

public struct DoubleTapDetector {
    public static let maxGap: TimeInterval = 0.35
    public static let maxHold: TimeInterval = 0.3

    private var downAt: TimeInterval?
    private var firstReleaseAt: TimeInterval?

    public init() {}

    public mutating func flagsChanged(control: Bool, others: Bool, at t: TimeInterval) -> Bool {
        if others {
            reset()
            return false
        }
        if control, downAt == nil {
            if let r = firstReleaseAt, t - r > Self.maxGap { firstReleaseAt = nil }
            downAt = t
            return false
        }
        guard !control, let down = downAt else { return false }
        downAt = nil
        guard t - down < Self.maxHold else {
            reset()
            return false
        }
        if firstReleaseAt != nil {
            reset()
            return true
        }
        firstReleaseAt = t
        return false
    }

    public mutating func keyPressed() {
        reset()
    }

    private mutating func reset() {
        downAt = nil
        firstReleaseAt = nil
    }
}
