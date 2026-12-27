// The Mac for tests has a screen that is smaller than the window of a browser. No person has that.
import CoreGraphics

let screen = CGMainDisplayID()
let modes = (CGDisplayCopyAllDisplayModes(screen, nil) as? [CGDisplayMode] ?? []).filter { $0.isUsableForDesktopGUI() }
print("It has \(CGDisplayPixelsWide(screen))x\(CGDisplayPixelsHigh(screen)) and can have", modes.map { "\($0.width)x\($0.height)" }.joined(separator: " "))
let fitting = modes.filter { $0.width >= 1400 && $0.width <= 2000 }.max { $0.width * $0.height < $1.width * $1.height }
guard let fitting else { fatalError("None of them is large enough.") }
// Without "permanently" it is small again when this ends.
var change: CGDisplayConfigRef?
CGBeginDisplayConfiguration(&change)
CGConfigureDisplayWithDisplayMode(change, screen, fitting, nil)
let said = CGCompleteDisplayConfiguration(change, .permanently)
guard said == .success else { fatalError("It says \(said).") }
print("It gets \(fitting.width)x\(fitting.height)")
