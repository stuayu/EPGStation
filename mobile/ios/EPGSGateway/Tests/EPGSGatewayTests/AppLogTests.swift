import XCTest

@testable import EPGSGateway

final class AppLogTests: XCTestCase {
  func testRedactsSecrets() {
    XCTAssertEqual(AppLog.redact("Cookie: epgs_gw=abc; x=1"), "Cookie: ***")
    XCTAssertEqual(AppLog.redact("x-epgs-gateway-secret: dead"), "x-epgs-gateway-secret: ***")
    XCTAssertEqual(AppLog.redact("GET /api?token=abc&x=1"), "GET /api?token=***&x=1")
    XCTAssertEqual(
      AppLog.redact("begin GET /streamfiles/stream0v.m3u8"), "begin GET /streamfiles/stream0v.m3u8")
  }

  func testRingBufferKeepsNewestAndClears() {
    let log = AppLog()
    for index in 0..<(AppLog.capacity + 5) { log.add(.info, "t", "m\(index)") }
    let entries = log.snapshot()
    XCTAssertEqual(entries.count, AppLog.capacity)
    XCTAssertEqual(entries.first?["message"] as? String, "m5")
    XCTAssertEqual(entries.last?["message"] as? String, "m\(AppLog.capacity + 4)")
    log.clear()
    XCTAssertEqual(log.snapshot().count, 0)
  }

  func testTruncatesLongMessages() {
    let log = AppLog()
    log.add(.warn, "t", String(repeating: "a", count: AppLog.messageMax + 50))
    XCTAssertEqual((log.snapshot().first?["message"] as? String)?.count, AppLog.messageMax)
  }
}
