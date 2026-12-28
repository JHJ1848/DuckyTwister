import UIKit
import WebKit

private enum DuckyTwisterWeb {
    static let scheme = "duckytwister"
    static let host = "localhost"
    static let entry = URL(string: "duckytwister://localhost/index.html?native=ios")!
}

final class WebViewController: UIViewController, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {
    private var webView: WKWebView!
    private let resourceHandler = BundleWebHandler()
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
        let content = WKUserContentController()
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

    func stop() {
        webView?.stopLoading()
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: "duckytwisterClipboard")
        webView?.configuration.userContentController.removeScriptMessageHandler(forName: "duckytwisterAppearance")
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame else { return }
        if message.name == "duckytwisterClipboard", let text = message.body as? String, text.count <= 100_000 {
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
        let alert = UIAlertController(title: "Ducky Twister", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "好", style: .default) { _ in completionHandler() })
        present(alert, animated: true)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = UIAlertController(title: "Ducky Twister", message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "取消", style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: "确定", style: .default) { _ in completionHandler(true) })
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
