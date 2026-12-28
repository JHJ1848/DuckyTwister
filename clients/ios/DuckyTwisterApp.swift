import SwiftUI

@main
struct DuckyTwisterApp: App {
    @State private var pageUsesDarkAppearance = true

    var body: some Scene {
        WindowGroup {
            DuckyTwisterRootView(onAppearanceChange: { isDark in
                if pageUsesDarkAppearance != isDark {
                    pageUsesDarkAppearance = isDark
                }
            })
                .preferredColorScheme(pageUsesDarkAppearance ? .dark : .light)
                .ignoresSafeArea()
        }
    }
}

private struct DuckyTwisterRootView: UIViewControllerRepresentable {
    let onAppearanceChange: (Bool) -> Void

    func makeUIViewController(context: Context) -> WebViewController {
        WebViewController(onAppearanceChange: onAppearanceChange)
    }

    func updateUIViewController(_ uiViewController: WebViewController, context: Context) {
        uiViewController.onAppearanceChange = onAppearanceChange
    }

    static func dismantleUIViewController(_ uiViewController: WebViewController, coordinator: ()) {
        uiViewController.stop()
    }
}
