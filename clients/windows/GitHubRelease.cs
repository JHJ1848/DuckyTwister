using System.Globalization;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

namespace DuckyTwister.Windows;

internal sealed partial class DuckyTwisterForm
{
    // Never resolve a key or URL supplied by a web message. The build pins the key in the signed image.
    private static byte[] DecodeCanonical(string value)
    {
        var bytes = Convert.FromBase64String(value);
        if (bytes.Length == 0 || Convert.ToBase64String(bytes) != value) throw new CryptographicException();
        return bytes;
    }

    private static Dictionary<string, object> VerifyFeed(string envelope, string track, out int sequence, out long expires)
    {
        if (envelope.Length is 0 or > 48000) throw new CryptographicException();
        try
        {
            var json = new JavaScriptSerializer { MaxJsonLength = 48000, RecursionLimit = 12 };
            var wrapper = json.Deserialize<Dictionary<string, object>>(envelope);
            if (wrapper == null || wrapper.Count != 2) throw new CryptographicException();
            var payload = DecodeCanonical(Field(wrapper, "payload"));
            var signature = DecodeCanonical(Field(wrapper, "signature"));
            using var key = typeof(DuckyTwisterForm).Assembly.GetManifestResourceStream("update-public.json")
                ?? throw new CryptographicException();
            using var reader = new StreamReader(key, Encoding.UTF8);
            var pinned = json.Deserialize<Dictionary<string, object>>(reader.ReadToEnd());
            using var rsa = new RSACng();
            rsa.ImportParameters(new RSAParameters {
                Modulus = DecodeCanonical(Field(pinned, "n")), Exponent = DecodeCanonical(Field(pinned, "e"))
            });
            if (rsa.KeySize != 3072 || !rsa.VerifyData(payload, signature, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1))
                throw new CryptographicException();

            var feed = json.Deserialize<Dictionary<string, object>>(new UTF8Encoding(false, true).GetString(payload));
            sequence = Numeric(feed, "sequence");
            if (Numeric(feed, "schema") != 1 || sequence < 1 || Field(feed, "track") != track ||
                !feed.TryGetValue("expires", out var expiry) || expiry is not (int or long) ||
                (expires = Convert.ToInt64(expiry)) <= DateTimeOffset.UtcNow.ToUnixTimeSeconds() ||
                expires > DateTimeOffset.UtcNow.ToUnixTimeSeconds() + 90 * 86400L + 300 ||
                !feed.TryGetValue("updates", out var platforms) || platforms is not Dictionary<string, object>)
                throw new CryptographicException();
            return feed;
        }
        catch (Exception ex) when (ex is FormatException or ArgumentException or InvalidOperationException or OverflowException)
        { throw new CryptographicException("Invalid signed update feed.", ex); }
    }

    private static string AuthorizedService(Dictionary<string, object> feed, string requested)
    {
        if (!feed.TryGetValue("services", out var services) || services is not System.Collections.IList list ||
            list.Count is < 1 or > 2 || !list.Contains(requested) || requested.Length > 270 ||
            !Regex.IsMatch(requested, @"\Ahttps://(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}(?:/ducky)?\z") ||
            !Uri.TryCreate(requested, UriKind.Absolute, out var uri) || uri.IsLoopback ||
            uri.HostNameType != UriHostNameType.Dns || uri.Host.Length > 253 ||
            Regex.IsMatch(uri.Host, @"\.(?:localhost|local|internal|lan|home|onion)\z"))
            throw new CryptographicException();
        return requested;
    }

    private void RememberFeed(string track, int sequence, string envelope)
    {
        // Sequence is independent of the app build. Retrying the same valid feed is allowed.
        if (preferenceFile == null) throw new CryptographicException();
        var file = Path.Combine(Path.GetDirectoryName(preferenceFile)!, "update-sequence-" + track);
        using var hash = SHA256.Create();
        var digest = Convert.ToBase64String(hash.ComputeHash(Encoding.UTF8.GetBytes(envelope)));
        if (File.Exists(file))
        {
            var info = new FileInfo(file);
            if (info.Length > 64 || (info.Attributes & FileAttributes.ReparsePoint) != 0)
                throw new CryptographicException();
            var previous = File.ReadAllText(file).Split(':');
            if (previous.Length != 2 || !int.TryParse(previous[0], NumberStyles.None, CultureInfo.InvariantCulture, out var seen) ||
                seen < 1 || sequence < seen || (sequence == seen && previous[1] != digest)) throw new CryptographicException();
            if (sequence == seen) return;
        }
        var temp = file + "." + Guid.NewGuid().ToString("N");
        try
        {
            File.WriteAllText(temp, sequence.ToString(CultureInfo.InvariantCulture) + ":" + digest);
            if (File.Exists(file)) File.Replace(temp, file, null);
            else File.Move(temp, file);
        }
        finally { File.Delete(temp); }
    }

    private static bool IsGitHubAsset(Uri uri) =>
        uri.IsAbsoluteUri && uri.Scheme == Uri.UriSchemeHttps && uri.IsDefaultPort &&
        uri.UserInfo.Length == 0 && uri.Fragment.Length == 0 &&
        uri.Host is "release-assets.githubusercontent.com" or "objects.githubusercontent.com" &&
        Regex.IsMatch(uri.OriginalString, @"\Ahttps://(?:release-assets|objects)\.githubusercontent\.com(?::443)?/github-production-release-asset-[a-zA-Z0-9]+/[0-9]+/[a-zA-Z0-9_-]+(?:\?[^\\#\s]*)?\z");

    private static async Task<HttpResponseMessage> FetchInstaller(HttpClient http, string url, bool github, CancellationToken token)
    {
        for (int hop = 0; ; hop++)
        {
            var response = await http.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, token);
            if ((int)response.StatusCode == 200) return response;
            using (response)
            {
                if (!github || hop >= 2 || (int)response.StatusCode is not (301 or 302 or 303 or 307 or 308))
                    throw new HttpRequestException();
                var location = response.Headers.Location;
                if (location == null || !IsGitHubAsset(location)) throw new CryptographicException();
                url = location.AbsoluteUri;
            }
        }
    }
}
