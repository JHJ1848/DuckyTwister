import AVFoundation
import UIKit
import WebKit

private enum DuckyTwisterWeb {
    static let scheme = "duckytwister"
    static let host = "localhost"
    static let entry = URL(string: "duckytwister://localhost/index.html?native=ios")!
}

private enum DuckyTwisterBuild {
    struct State {
        let mayLoadWeb: Bool
        let notice: String?
    }

    static func state() -> State {
        guard
            let url = Bundle.main.url(forResource: "build", withExtension: "json", subdirectory: "Web"),
            let data = try? Data(contentsOf: url),
            let value = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
            let version = value["version"] as? String,
            let channel = value["channel"] as? String,
            let origin = value["origin"] as? String,
            version == "0.4.0"
        else {
            return State(mayLoadWeb: false, notice: "离线包缺少有效的 0.4.0 构建配置，请从最终 dist 重新准备 iOS 工程。")
        }

        if channel == "preview" {
            guard origin.isEmpty else {
                return State(mayLoadWeb: false, notice: "此离线包的 preview 构建配置无效，请重新准备 iOS 工程。")
            }
            return State(
                mayLoadWeb: true,
                notice: "此预览包未配置安全 HTTPS 入口，请构建已配置 HTTPS 入口的 candidate 或 release 渠道后再登录。"
            )
        }

        guard ["candidate", "release"].contains(channel),
              let components = URLComponents(string: origin),
              components.scheme == "https",
              let host = components.host?.lowercased(),
              host.contains("."),
              host != "localhost.localdomain",
              !host.hasSuffix(".local"),
              host.range(of: #"^(?:\d{1,3}\.){3}\d{1,3}$"#, options: .regularExpression) == nil,
              components.user == nil,
              components.password == nil,
              components.port == nil,
              ["/ducky", "/ducky/"].contains(components.path),
              components.query == nil,
              components.fragment == nil
        else {
            return State(mayLoadWeb: false, notice: "此离线包没有有效的 HTTPS 登录入口，请重新构建 candidate 或 release 渠道。")
        }
        return State(mayLoadWeb: true, notice: nil)
    }
}

final class WebViewController: UIViewController, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, WKScriptMessageHandlerWithReply {
    private var webView: WKWebView!
    private let resourceHandler = BundleWebHandler()
    private var startupNotice: String?
    private var didPresentStartupNotice = false
    var onAppearanceChange: (Bool) -> Void

    init(onAppearanceChange: @escaping (Bool) -> Void) {
        self.onAppearanceChange = onAppearanceChange
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) is not supported")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        let buildState = DuckyTwisterBuild.state()
        guard buildState.mayLoadWeb else {
            let label = UILabel()
            label.text = buildState.notice
            label.textAlignment = .center
            label.numberOfLines = 0
            label.textColor = .secondaryLabel
            label.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(label)
            NSLayoutConstraint.activate([
                label.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 28),
                label.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -28),
                label.centerYAnchor.constraint(equalTo: view.centerYAnchor)
            ])
            return
        }
        startupNotice = buildState.notice

        let content = WKUserContentController()
        content.addScriptMessageHandler(self, contentWorld: .page, name: "duckyVoice")
        content.add(self, contentWorld: .defaultClient, name: "duckyVoiceGesture")
        content.addUserScript(WKUserScript(
            source: """
            for (const eventName of ['pointerdown', 'click']) {
                window.addEventListener(eventName, event => {
                    if (!event.isTrusted || !(event.target instanceof Element)) return;
                    const button = event.target.closest('button[data-voice-start], .voice-hold, button[aria-label="语音消息"], button[aria-label="重新录制"]');
                    if (button) window.webkit.messageHandlers.duckyVoiceGesture.postMessage(true);
                }, true);
            }
            """,
            injectionTime: .atDocumentStart, forMainFrameOnly: true, in: .defaultClient
        ))
        for event in [UIApplication.didEnterBackgroundNotification, AVAudioSession.interruptionNotification] {
            NotificationCenter.default.addObserver(self, selector: #selector(cancelVoice), name: event, object: nil)
        }
        content.add(self, name: "duckytwisterClipboard")
        content.add(self, name: "duckytwisterAppearance")
        content.addUserScript(WKUserScript(
            source: """
            (() => {
                const reportAppearance = () => {
                    const isDark = document.documentElement.dataset.theme !== "light";
                    window.webkit.messageHandlers.duckytwisterAppearance.postMessage(isDark);
                };
                new MutationObserver(reportAppearance).observe(document.documentElement, {
                    attributes: true,
                    attributeFilter: ["data-theme"]
                });
                reportAppearance();
            })();
            """,
            injectionTime: .atDocumentEnd,
            forMainFrameOnly: true
        ))

        let configuration = WKWebViewConfiguration()
        configuration.userContentController = content
        configuration.setURLSchemeHandler(resourceHandler, forURLScheme: DuckyTwisterWeb.scheme)
        configuration.defaultWebpagePreferences.allowsContentJavaScript = true

        webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = false
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(webView)
        NSLayoutConstraint.activate([
            webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            webView.topAnchor.constraint(equalTo: view.topAnchor),
            webView.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        ])
        webView.load(URLRequest(url: DuckyTwisterWeb.entry))
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard startupNotice != nil, !didPresentStartupNotice else { return }
        didPresentStartupNotice = true
        let alert = UIAlertController(title: NSLocalizedString("secure", comment: ""), message: NSLocalizedString("secure_detail", comment: ""), preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: NSLocalizedString("ok", comment: ""), style: .default))
        present(alert, animated: true)
    }

    private var gestureExpires = Date.distantPast
    private var permissionTicket: UUID?
    private var recorder: AVAudioRecorder?
    private var voiceTimer: Timer?
    private var completedVoice: Data?
    private var previousAudioCategory: AVAudioSession.Category?

    @objc private func cancelVoice() {
        gestureExpires = .distantPast
        permissionTicket = nil
        endRecording(keep: false)
    }

    private func endRecording(keep: Bool) {
        voiceTimer?.invalidate()
        voiceTimer = nil
        if !keep { completedVoice = nil }
        if let active = recorder {
            recorder = nil
            active.stop()
            if keep { completedVoice = try? Data(contentsOf: active.url) }
            try? FileManager.default.removeItem(at: active.url)
        }
        if let category = previousAudioCategory {
            let session = AVAudioSession.sharedInstance()
            try? session.setActive(false, options: .notifyOthersOnDeactivation)
            try? session.setCategory(category)
            previousAudioCategory = nil
        }
    }

    private func startVoice(_ reply: @escaping (Any?, String?) -> Void) {
        guard Date() < gestureExpires, permissionTicket == nil, recorder == nil else {
            reply(nil, "请按住说话按钮开始录音")
            return
        }
        gestureExpires = .distantPast
        completedVoice = nil
        let ticket = UUID()
        permissionTicket = ticket
        let session = AVAudioSession.sharedInstance()
        session.requestRecordPermission { [weak self] allowed in
            DispatchQueue.main.async {
                guard let self, self.permissionTicket == ticket else { reply(nil, "录音已取消"); return }
                self.permissionTicket = nil
                guard allowed, self.webView.url == DuckyTwisterWeb.entry,
                      UIApplication.shared.applicationState == .active else {
                    reply(nil, "请允许使用麦克风并保持应用在前台")
                    return
                }
                let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".m4a")
                do {
                    self.previousAudioCategory = session.category
                    try session.setCategory(.record, mode: .default)
                    try session.setActive(true)
                    let active = try AVAudioRecorder(url: url, settings: [
                        AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 24000,
                        AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 24000
                    ])
                    self.recorder = active
                    active.isMeteringEnabled = true
                    guard active.record(forDuration: 60) else {
                        self.cancelVoice()
                        reply(nil, "无法开始录音")
                        return
                    }
                    self.voiceTimer = Timer.scheduledTimer(withTimeInterval: 60, repeats: false) { [weak self] _ in
                        self?.endRecording(keep: true)
                    }
                    reply(true, nil)
                } catch {
                    self.cancelVoice()
                    try? FileManager.default.removeItem(at: url)
                    reply(nil, "麦克风不可用")
                }
            }
        }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.name == "duckyVoice", message.frameInfo.isMainFrame, message.webView === webView,
              webView.url == DuckyTwisterWeb.entry, let command = message.body as? String else {
            replyHandler(nil, "录音请求无效")
            return
        }
        switch command {
        case "cancel":
            cancelVoice()
            replyHandler(true, nil)
        case "start":
            startVoice(replyHandler)
        case "meter":
            if let active = recorder {
                active.updateMeters()
                replyHandler(pow(10.0, Double(active.averagePower(forChannel: 0)) / 20), nil)
            } else if completedVoice != nil {
                replyHandler(0, nil)
            } else {
                replyHandler(nil, "录音已中断")
            }
        case "stop":
            endRecording(keep: true)
            defer { completedVoice = nil }
            guard let data = completedVoice, !data.isEmpty, data.count <= 2 * 1024 * 1024 else {
                replyHandler(nil, "录音已中断")
                return
            }
            replyHandler([UInt8](data), nil)
        default:
            replyHandler(nil, "录音请求无效")
        }
    }

    // All audio capture is mediated by the dedicated, gesture-gated native bridge.
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                 decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        decisionHandler(.deny)
    }

    func stop() {
        cancelVoice()
        NotificationCenter.default.removeObserver(self)
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: "duckyVoice", contentWorld: .page)
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: "duckyVoiceGesture", contentWorld: .defaultClient)
        webView?.stopLoading()
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: "duckytwisterClipboard")
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: "duckytwisterAppearance")
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame else { return }
        if message.name == "duckyVoiceGesture", message.webView === webView,
           webView.url == DuckyTwisterWeb.entry, UIApplication.shared.applicationState == .active {
            gestureExpires = Date().addingTimeInterval(2)
        } else if message.name == "duckytwisterClipboard", let text = message.body as? String, text.count <= 100_000 {
            UIPasteboard.general.string = text
        } else if message.name == "duckytwisterAppearance", let isDark = message.body as? Bool {
            onAppearanceChange(isDark)
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else { decisionHandler(.cancel); return }
        if url.scheme == DuckyTwisterWeb.scheme && url.host == DuckyTwisterWeb.host {
            decisionHandler(.allow)
        } else if navigationAction.navigationType == .linkActivated, ["https", "http"].contains(url.scheme?.lowercased() ?? "") {
            UIApplication.shared.open(url)
            decisionHandler(.cancel)
        } else {
            decisionHandler(.cancel)
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        decisionHandler(navigationResponse.response.url?.scheme == DuckyTwisterWeb.scheme ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = UIAlertController(title: NSLocalizedString("brand", comment: ""), message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: NSLocalizedString("ok", comment: ""), style: .default) { _ in completionHandler() })
        present(alert, animated: true)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = UIAlertController(title: NSLocalizedString("brand", comment: ""), message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: NSLocalizedString("cancel", comment: ""), style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: NSLocalizedString("ok", comment: ""), style: .default) { _ in completionHandler(true) })
        present(alert, animated: true)
    }
}

private final class BundleWebHandler: NSObject, WKURLSchemeHandler {
    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        guard let url = urlSchemeTask.request.url, url.scheme == DuckyTwisterWeb.scheme, url.host == DuckyTwisterWeb.host else {
            fail(urlSchemeTask, status: 403, message: "Forbidden"); return
        }
        let rawPath = url.path.isEmpty || url.path == "/" ? "/index.html" : url.path
        guard !rawPath.split(separator: "/").contains(".."), let root = Bundle.main.resourceURL?.appendingPathComponent("Web", isDirectory: true) else {
            fail(urlSchemeTask, status: 404, message: "Not found"); return
        }
        let fileURL = root.appendingPathComponent(String(rawPath.dropFirst())).standardizedFileURL
        guard fileURL.path.hasPrefix(root.standardizedFileURL.path + "/"),
              !fileURL.lastPathComponent.isEmpty,
              let data = try? Data(contentsOf: fileURL) else {
            fail(urlSchemeTask, status: 404, message: "Not found"); return
        }
        let response = HTTPURLResponse(
            url: url,
            statusCode: 200,
            httpVersion: "HTTP/1.1",
            headerFields: [
                "Content-Type": contentType(for: fileURL.pathExtension),
                "Content-Length": String(data.count),
                "Access-Control-Allow-Origin": "*",
                "X-Content-Type-Options": "nosniff"
            ]
        )!
        urlSchemeTask.didReceive(response)
        urlSchemeTask.didReceive(data)
        urlSchemeTask.didFinish()
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {}

    private func fail(_ task: WKURLSchemeTask, status: Int, message: String) {
        let body = Data(message.utf8)
        let response = HTTPURLResponse(url: task.request.url ?? DuckyTwisterWeb.entry, statusCode: status, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "text/plain; charset=utf-8"])!
        task.didReceive(response)
        task.didReceive(body)
        task.didFinish()
    }

    private func contentType(for extensionName: String) -> String {
        switch extensionName.lowercased() {
        case "html": return "text/html; charset=utf-8"
        case "js", "mjs": return "text/javascript; charset=utf-8"
        case "css": return "text/css; charset=utf-8"
        case "json", "webmanifest": return "application/json; charset=utf-8"
        case "svg": return "image/svg+xml"
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "webp": return "image/webp"
        case "gif": return "image/gif"
        case "woff": return "font/woff"
        case "woff2": return "font/woff2"
        case "ttf": return "font/ttf"
        case "ico": return "image/x-icon"
        case "wasm": return "application/wasm"
        default: return "application/octet-stream"
        }
    }
}
