// swift-tools-version: 5.9
import PackageDescription

let package = Package(
  name: "EPGSGateway",
  platforms: [.iOS(.v15), .macOS(.v13)],
  products: [.library(name: "EPGSGateway", targets: ["EPGSGateway"])],
  targets: [
    .target(name: "EPGSGateway"),
    .testTarget(name: "EPGSGatewayTests", dependencies: ["EPGSGateway"]),
  ]
)
