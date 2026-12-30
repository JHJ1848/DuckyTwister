import AVFoundation
import PhotosUI
import UniformTypeIdentifiers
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
            value["build"] as? Int == 109,
            let track = value["track"] as? String, ["stable", "beta", "dev"].contains(track),
            version == "0.6.0"
        else {
            return State(mayLoadWeb: false, notice: "离线包缺少有效的 0.6.0 构建配置，请从最终 dist 重新准备 iOS 工程。")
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

final class WebViewController: UIViewController, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler, WKScriptMessageHandlerWithReply,
    PHPickerViewControllerDelegate, UIImagePickerControllerDelegate, UINavigationControllerDelegate, UIDocumentPickerDelegate {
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
        content.addScriptMessageHandler(self, contentWorld: .page, name: "duckyPhotos")
        content.add(self, name: "duckyFiles")
        content.addScriptMessageHandler(self, contentWorld: .page, name: "duckyVoice")
        content.add(self, contentWorld: .defaultClient, name: "duckyVoiceGesture")
        content.addUserScript(WKUserScript(
            source: """
            for (const eventName of ['pointerdown', 'click']) {
                window.addEventListener(eventName, event => {
                    if (!event.isTrusted || !(event.target instanceof Element)) return;
                    const button = event.target.closest('button[data-voice-start]:not([aria-expanded]), .voice-hold');
                    if (button) window.webkit.messageHandlers.duckyVoiceGesture.postMessage(true);
                }, true);
            }
            """,
            injectionTime: .atDocumentStart, forMainFrameOnly: true, in: .defaultClient
        ))
        for event in [UIApplication.didEnterBackgroundNotification, AVAudioSession.interruptionNotification] {
            NotificationCenter.default.addObserver(self, selector: #selector(interruptVoice), name: event, object: nil)
        }
        NotificationCenter.default.addObserver(self, selector: #selector(refreshVoicePermission),
                                               name: UIApplication.didBecomeActiveNotification, object: nil)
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

    private typealias Reply = (Any?, String?) -> Void
    private var photoReply: Reply?
    private var pickedFiles: [String: URL] = [:]
    private var exportURL: URL?
    private var exportStream: FileHandle?
    private var exportID: String?
    private var exportRemaining = 0

    private func clearPhotos() {
        for url in pickedFiles.values { try? FileManager.default.removeItem(at: url) }
        pickedFiles.removeAll()
    }

    private func resolvePhotos(_ items: [[String: Any]], error: String? = nil) {
        let reply = photoReply
        photoReply = nil
        if error != nil { clearPhotos() }
        reply?(items, error)
    }

    private func photoCommand(_ command: String, reply: @escaping Reply) {
        if command == "clear" { clearPhotos(); reply(true, nil); return }
        if command.hasPrefix("read:") {
            let fields = command.split(separator: ":")
            guard fields.count == 3, let file = pickedFiles[String(fields[1])],
                  let offset = UInt64(fields[2]), offset < 32 * 1024 * 1024 else {
                reply(nil, "invalid-photo")
                return
            }
            do {
                let stream = try FileHandle(forReadingFrom: file)
                defer { try? stream.close() }
                try stream.seek(toOffset: offset)
                guard let chunk = try stream.read(upToCount: 192 * 1024), !chunk.isEmpty else {
                    reply(nil, "empty-photo")
                    return
                }
                reply(chunk.base64EncodedString(), nil)
            } catch { reply(nil, "unreadable-photo") }
            return
        }
        guard photoReply == nil, presentedViewController == nil, UIApplication.shared.applicationState == .active else {
            reply(nil, "busy")
            return
        }
        clearPhotos()
        photoReply = reply
        if command == "pick" {
            var config = PHPickerConfiguration()
            config.filter = .images
            config.selectionLimit = 9
            config.selection = .ordered
            config.preferredAssetRepresentationMode = .current
            let picker = PHPickerViewController(configuration: config)
            picker.delegate = self
            present(picker, animated: true)
        } else if command == "camera" && UIImagePickerController.isSourceTypeAvailable(.camera) {
            AVCaptureDevice.requestAccess(for: .video) { [weak self] granted in
                DispatchQueue.main.async {
                    guard let self, self.photoReply != nil else { return }
                    guard granted, self.presentedViewController == nil, self.view.window != nil else {
                        self.resolvePhotos([], error: "camera-permission")
                        return
                    }
                    let camera = UIImagePickerController()
                    camera.sourceType = .camera
                    camera.mediaTypes = [UTType.image.identifier]
                    camera.delegate = self
                    self.present(camera, animated: true)
                }
            }
        } else { resolvePhotos([], error: "unavailable") }
    }

    func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        picker.dismiss(animated: true)
        loadPhotos(results, items: [])
    }

    // Provider URLs are only valid for the callback. Stage one file at a time and let the page
    // request bounded chunks, preserving order and the original encoded image representation.
    private func loadPhotos(_ results: [PHPickerResult], items: [[String: Any]]) {
        guard photoReply != nil else { return }
        guard items.count < results.count else { resolvePhotos(items); return }
        let provider = results[items.count].itemProvider
        guard let identifier = provider.registeredTypeIdentifiers.first(where: { UTType($0)?.conforms(to: .image) == true }),
              let type = UTType(identifier), let mime = type.preferredMIMEType else {
            resolvePhotos([], error: "unsupported-photo")
            return
        }
        let token = UUID().uuidString
        let target = FileManager.default.temporaryDirectory.appendingPathComponent(token)
        let name = (provider.suggestedName ?? token) as NSString
        let fileName = name.pathExtension.isEmpty ? "\(name).\(type.preferredFilenameExtension ?? "jpg")" : name.lastPathComponent
        provider.loadFileRepresentation(forTypeIdentifier: identifier) { [weak self] url, error in
            do {
                guard let url, let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize,
                      size > 0, size <= 32 * 1024 * 1024 else { throw CocoaError(.fileReadCorruptFile) }
                try FileManager.default.copyItem(at: url, to: target)
                DispatchQueue.main.async {
                    guard let self, self.photoReply != nil else {
                        try? FileManager.default.removeItem(at: target)
                        return
                    }
                    self.pickedFiles[token] = target
                    self.loadPhotos(results, items: items + [["token": token, "name": fileName, "type": mime, "size": size]])
                }
            } catch {
                try? FileManager.default.removeItem(at: target)
                DispatchQueue.main.async { self?.resolvePhotos([], error: "unreadable-photo") }
            }
        }
    }

    func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
        picker.dismiss(animated: true)
        resolvePhotos([])
    }

    func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
        picker.dismiss(animated: true)
        let token = UUID().uuidString
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(token)
        guard let image = info[.originalImage] as? UIImage, let data = image.jpegData(compressionQuality: 0.95),
              data.count <= 32 * 1024 * 1024, (try? data.write(to: url, options: .atomic)) != nil else {
            resolvePhotos([], error: "camera-image")
            return
        }
        pickedFiles[token] = url
        resolvePhotos([["token": token, "name": "camera.jpg", "type": "image/jpeg", "size": data.count]])
    }

    private func fileEvent(_ id: String, _ action: String, ok: Bool, cancelled: Bool = false) {
        let detail: [String: Any] = ["id": id, "action": action, "ok": ok, "cancelled": cancelled]
        guard let data = try? JSONSerialization.data(withJSONObject: detail),
              let json = String(data: data, encoding: .utf8), webView.url == DuckyTwisterWeb.entry else { return }
        webView.evaluateJavaScript("window.dispatchEvent(new CustomEvent('ducky-file',{detail:\(json)}))")
    }

    private func clearExport() {
        try? exportStream?.close()
        exportStream = nil
        if let url = exportURL { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
        exportURL = nil
        exportID = nil
    }

    private func fileCommand(_ body: [String: Any]) {
        guard let id = body["id"] as? String, let action = body["action"] as? String,
              id.range(of: #"^[a-zA-Z0-9_.:-]{1,100}$"#, options: .regularExpression) != nil else { return }
        do {
            switch action {
            case "start":
                guard exportID == nil, let name = body["name"] as? String,
                      !name.isEmpty, name != ".", name != "..", name.utf8.count <= 255,
                      !name.contains("/"), !name.contains("\\"), !name.contains(":"),
                      let size = body["size"] as? Int, (0...67108864).contains(size) else {
                    fileEvent(id, action, ok: false)
                    return
                }
                let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
                let url = folder.appendingPathComponent(name)
                exportID = id
                exportURL = url
                exportRemaining = size
                try Data().write(to: url, options: .withoutOverwriting)
                exportStream = try FileHandle(forWritingTo: url)
            case "chunk":
                guard id == exportID, let stream = exportStream, let encoded = body["data"] as? String,
                      encoded.count <= 175000, let data = Data(base64Encoded: encoded),
                      data.count <= min(131072, exportRemaining) else { throw CocoaError(.fileWriteUnknown) }
                try stream.write(contentsOf: data)
                exportRemaining -= data.count
            case "end":
                guard id == exportID, let url = exportURL, exportRemaining == 0,
                      exportStream != nil, presentedViewController == nil else { throw CocoaError(.fileWriteUnknown) }
                try exportStream?.close()
                exportStream = nil
                let picker = UIDocumentPickerViewController(forExporting: [url], asCopy: true)
                picker.delegate = self
                present(picker, animated: true)
                return
            case "cancel" where id == exportID:
                clearExport()
                fileEvent(id, action, ok: true, cancelled: true)
                return
            default:
                fileEvent(id, action, ok: false)
                return
            }
            fileEvent(id, action, ok: true)
        } catch {
            if id == exportID { clearExport() }
            fileEvent(id, action, ok: false)
        }
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        if let id = exportID { fileEvent(id, "end", ok: !urls.isEmpty) }
        clearExport()
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        if let id = exportID { fileEvent(id, "end", ok: false, cancelled: true) }
        clearExport()
    }

    private var gestureExpires = Date.distantPast
    private var permissionTicket: UUID?
    private var recorder: AVAudioRecorder?
    private var voiceTimer: Timer?
    private var completedVoice: Data?
    private var previousAudioCategory: AVAudioSession.Category?

    @objc private func interruptVoice() {
        if !Thread.isMainThread {
            DispatchQueue.main.async { [weak self] in self?.interruptVoice() }
            return
        }
        cancelVoice()
        if webView?.url == DuckyTwisterWeb.entry {
            webView.evaluateJavaScript("window.dispatchEvent(new Event('duckytwister-pause'))")
        }
    }

    @objc private func refreshVoicePermission() {
        if webView?.url == DuckyTwisterWeb.entry && AVAudioSession.sharedInstance().recordPermission == .granted {
            webView.evaluateJavaScript("window.dispatchEvent(new Event('duckytwister-microphone-granted'))")
        }
    }

    private func cancelVoice() {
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
        let session = AVAudioSession.sharedInstance()
        guard session.recordPermission == .granted, webView.url == DuckyTwisterWeb.entry,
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

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        if message.name == "duckyPhotos", message.frameInfo.isMainFrame, message.webView === webView,
           webView.url == DuckyTwisterWeb.entry, let command = message.body as? String {
            photoCommand(command, reply: replyHandler)
            return
        }
        guard message.name == "duckyVoice", message.frameInfo.isMainFrame, message.webView === webView,
              webView.url == DuckyTwisterWeb.entry, let command = message.body as? String else {
            replyHandler(nil, "录音请求无效")
            return
        }
        switch command {
        case "cancel":
            cancelVoice()
            replyHandler(true, nil)
        case "settings":
            guard Date() < gestureExpires, UIApplication.shared.applicationState == .active,
                  let url = URL(string: UIApplication.openSettingsURLString) else {
                replyHandler(false, nil)
                return
            }
            gestureExpires = .distantPast
            UIApplication.shared.open(url)
            replyHandler(true, nil)
        case "permission":
            guard Date() < gestureExpires, permissionTicket == nil, recorder == nil,
                  UIApplication.shared.applicationState == .active else {
                replyHandler(false, nil)
                return
            }
            gestureExpires = .distantPast
            let ticket = UUID()
            permissionTicket = ticket
            AVAudioSession.sharedInstance().requestRecordPermission { [weak self] granted in
                DispatchQueue.main.async {
                    guard let self, self.permissionTicket == ticket else { replyHandler(false, nil); return }
                    self.permissionTicket = nil
                    if granted { self.gestureExpires = Date().addingTimeInterval(2) }
                    replyHandler(granted, nil)
                }
            }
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
        resolvePhotos([], error: "cancelled")
        clearExport()
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: "duckyPhotos", contentWorld: .page)
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: "duckyFiles")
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
        if message.name == "duckyFiles", message.webView === webView, webView.url == DuckyTwisterWeb.entry,
           let body = message.body as? [String: Any] {
            fileCommand(body)
        } else if message.name == "duckyVoiceGesture", message.webView === webView,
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
