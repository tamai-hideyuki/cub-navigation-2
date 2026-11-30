import CoreLocation
import ExpoModulesCore

// 画面を消している間も位置を受け取り続けるための、iOS 17 からの仕組み（CLBackgroundActivitySession）（設計書 3.4）。
// expo-location は古いやり方（allowsBackgroundLocationUpdates）しか使わないので、ここで足す。
// 2026-11-30 の帰りの走行で、画面を消すと約 50 秒で位置が止まり、5 分ごとにしか届かなかったため。
// - 新しく始められるのは、アプリが前に出ているときだけ
// - アプリが裏で起こし直されたときは、すぐに作り直すと続けられる（作り直さないと終わる）
public class BackgroundLocationSessionModule: Module {
  // iOS 16 には型が無いので、AnyObject で持つ
  private var session: AnyObject?
  // iOS が「止める・止めない」と判断した理由を読み続ける処理（iOS 18 から）
  private var diagnosticTask: Task<Void, Never>?

  public func definition() -> ModuleDefinition {
    Name("BackgroundLocationSession")

    // iOS が「止める・止めない」と判断したときに、その理由を JS に知らせる（iOS 18 から）
    Events("onDiagnostic")

    // 始める。返す値: "started"（始めた）・"already"（もう始めている）・"unavailable"（iOS 16 なので使えない）
    AsyncFunction("start") { () -> String in
      guard #available(iOS 17.0, *) else { return "unavailable" }
      if self.session != nil { return "already" }
      let session = CLBackgroundActivitySession()
      self.session = session
      if #available(iOS 18.0, *) {
        self.diagnosticTask = Task { [weak self] in
          do {
            for try await diagnostic in session.diagnostics {
              self?.sendEvent("onDiagnostic", [
                "authorizationDenied": diagnostic.authorizationDenied,
                "authorizationDeniedGlobally": diagnostic.authorizationDeniedGlobally,
                "authorizationRestricted": diagnostic.authorizationRestricted,
                "insufficientlyInUse": diagnostic.insufficientlyInUse,
                "serviceSessionRequired": diagnostic.serviceSessionRequired,
                "authorizationRequestInProgress": diagnostic.authorizationRequestInProgress,
              ])
            }
          } catch {
            // 宣言を終えると読み終わる。ほかの失敗も、理由が読めないだけなので無視する
          }
        }
      }
      return "started"
    }.runOnQueue(.main)

    // 終える。終えたら true
    AsyncFunction("stop") { () -> Bool in
      guard #available(iOS 17.0, *), let session = self.session as? CLBackgroundActivitySession else {
        return false
      }
      self.diagnosticTask?.cancel()
      self.diagnosticTask = nil
      session.invalidate()
      self.session = nil
      return true
    }.runOnQueue(.main)
  }
}
