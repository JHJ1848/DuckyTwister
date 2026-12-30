using System.Security.Principal;

namespace DuckyTwister.Windows;

// A second launch can request activation even before the first form creates its handle.
internal sealed class InstanceGate : IDisposable
{
    private readonly EventWaitHandle signal;
    private readonly string name;
    private EventWaitHandle? shutdown;
    private RegisteredWaitHandle? listener, shutdownListener;
    internal bool IsOwner { get; }

    internal InstanceGate(string root, bool activate)
    {
        name = @"Local\DuckyTwister." + WindowsIdentity.GetCurrent().User.Value + "." + Instance.Id(root);
        signal = new EventWaitHandle(false, EventResetMode.AutoReset, name, out var created);
        IsOwner = created;
        if (!created && activate) signal.Set();
    }

    internal void Listen(Action callback)
    {
        listener = ThreadPool.RegisterWaitForSingleObject(signal, (_, _) => callback(), null, Timeout.Infinite, false);
    }

    internal void ListenForExit(Action callback)
    {
        if (!IsOwner || shutdown != null) throw new InvalidOperationException();
        shutdown = new EventWaitHandle(false, EventResetMode.AutoReset, name + ".Exit");
        shutdownListener = ThreadPool.RegisterWaitForSingleObject(shutdown, (_, _) => callback(), null, Timeout.Infinite, false);
    }

    internal bool RequestGracefulExit(Func<bool> confirm)
    {
        if (IsOwner || !EventWaitHandle.TryOpenExisting(name + ".Exit", out var request)) return false;
        using (request) return confirm() && request.Set();
    }

    public void Dispose()
    {
        shutdownListener?.Unregister(null);
        shutdown?.Dispose();
        listener?.Unregister(null);
        signal.Dispose();
    }
}
