using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;
using System.Text.Json;

namespace EasyMusicNativeDrag;

internal static class Program
{
    private const int DragDropSDrop = 0x00040100;
    private const int DragDropSCancel = 0x00040101;
    private const int DragDropSUseDefaultCursors = 0x00040102;
    private const int SOk = 0;
    private const int SFalse = 1;
    private const int ENotImpl = unchecked((int)0x80004001);
    private const int DV_E_FORMATETC = unchecked((int)0x80040064);
    private const uint DROPEFFECT_COPY = 1;
    private const uint DROPEFFECT_MOVE = 2;
    private const uint MK_LBUTTON = 1;
    private const int CF_HDROP = 15;
    private const int CF_UNICODETEXT = 13;
    private const uint GMEM_MOVEABLE = 0x0002;
    private const uint GMEM_ZEROINIT = 0x0040;

    [STAThread]
    private static int Main(string[] args)
    {
        try
        {
            var oleHr = OleInitialize(IntPtr.Zero);
            if (oleHr < 0) Marshal.ThrowExceptionForHR(oleHr);
            try
            {
                if (args.Contains("--self-test", StringComparer.OrdinalIgnoreCase))
                {
                    var test = new OleDragDataObject(new[] { @"C:\EasyMusic\test.mp3" },
                        new[] { "https://www.youtube.com/watch?v=abcdefghijk" });
                    var formats = test.GetSupportedFormatNames();
                    if (!formats.Contains("CF_HDROP") ||
                        !formats.Contains("UniformResourceLocatorW") ||
                        !formats.Contains("CF_UNICODETEXT") ||
                        !formats.Contains("text/uri-list"))
                        throw new InvalidOperationException("Required OLE clipboard formats are missing.");
                    Console.WriteLine(JsonSerializer.Serialize(new { ok = true, formats }));
                    return 0;
                }

                var payloadArg = Array.FindIndex(args, value => value == "--payload");
                if (payloadArg < 0 || payloadArg + 1 >= args.Length)
                    throw new ArgumentException("Missing --payload argument.");
                var json = Encoding.UTF8.GetString(Convert.FromBase64String(args[payloadArg + 1]));
                var payload = JsonSerializer.Deserialize<DragPayload>(json) ?? new DragPayload();
                var files = (payload.Files ?? Array.Empty<string>())
                    .Where(File.Exists)
                    .Select(Path.GetFullPath)
                    .Distinct(StringComparer.OrdinalIgnoreCase)
                    .ToArray();
                var urls = (payload.Urls ?? Array.Empty<string>())
                    .Where(IsSupportedUrl)
                    .Distinct(StringComparer.OrdinalIgnoreCase)
                    .ToArray();
                if (files.Length == 0 && urls.Length == 0)
                    throw new InvalidOperationException("No valid MP3 files or supported URLs were supplied.");

                var data = new OleDragDataObject(files, urls);
                var hr = DoDragDrop(data, new IDropSourceImpl(), DROPEFFECT_COPY | DROPEFFECT_MOVE, out var effect);
                var dropped = hr == DragDropSDrop;
                var cancelled = hr == DragDropSCancel;
                var result = new
                {
                    ok = dropped,
                    result = dropped ? "drop" : cancelled ? "cancel" : "error",
                    hresult = hr,
                    effect,
                    files = files.Length,
                    urls = urls.Length,
                    requestedFormats = data.RequestedFormats
                };
                Console.WriteLine(JsonSerializer.Serialize(result));
                return dropped ? 0 : cancelled ? 2 : 1;
            }
            finally
            {
                OleUninitialize();
            }
        }
        catch (Exception ex)
        {
            Console.WriteLine(JsonSerializer.Serialize(new { ok = false, error = ex.Message, detail = ex.ToString() }));
            return 1;
        }
    }

    private static bool IsSupportedUrl(string value) =>
        Uri.TryCreate(value, UriKind.Absolute, out var uri) &&
        uri.Scheme == Uri.UriSchemeHttps &&
        uri.Host.Equals("www.youtube.com", StringComparison.OrdinalIgnoreCase) &&
        uri.AbsolutePath.Equals("/watch", StringComparison.OrdinalIgnoreCase) &&
        uri.Query.Contains("v=", StringComparison.Ordinal);

    [DllImport("ole32.dll", PreserveSig = true)]
    private static extern int OleInitialize(IntPtr reserved);
    [DllImport("ole32.dll")]
    private static extern void OleUninitialize();
    [DllImport("ole32.dll", PreserveSig = true)]
    private static extern int DoDragDrop(
        [MarshalAs(UnmanagedType.Interface)] System.Runtime.InteropServices.ComTypes.IDataObject dataObject,
        [MarshalAs(UnmanagedType.Interface)] IDropSource dropSource,
        uint allowedEffects,
        out uint performedEffect);
}

internal sealed class DragPayload
{
    public string[]? Files { get; set; }
    public string[]? Urls { get; set; }
}

[ComVisible(true)]
[ClassInterface(ClassInterfaceType.None)]
internal sealed class IDropSourceImpl : IDropSource
{
    public int QueryContinueDrag(bool escapePressed, uint keyState)
    {
        if (escapePressed) return ProgramConstants.DragDropSCancel;
        if ((keyState & ProgramConstants.MK_LBUTTON) == 0) return ProgramConstants.DragDropSDrop;
        return ProgramConstants.SOk;
    }

    public int GiveFeedback(uint effect) => ProgramConstants.DragDropSUseDefaultCursors;
}

internal static class ProgramConstants
{
    public const int DragDropSCancel = 0x00040101;
    public const int DragDropSDrop = 0x00040100;
    public const int DragDropSUseDefaultCursors = 0x00040102;
    public const int SOk = 0;
    public const uint MK_LBUTTON = 1;
}

[ComVisible(true)]
[Guid("00000121-0000-0000-C000-000000000046")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
internal interface IDropSource
{
    [PreserveSig] int QueryContinueDrag([MarshalAs(UnmanagedType.Bool)] bool escapePressed, uint keyState);
    [PreserveSig] int GiveFeedback(uint effect);
}

internal sealed class OleDragDataObject : System.Runtime.InteropServices.ComTypes.IDataObject
{
    private const int E_NOTIMPL = unchecked((int)0x80004001);
    private const int DV_E_FORMATETC = unchecked((int)0x80040064);
    private const int CF_HDROP = 15;
    private const int CF_UNICODETEXT = 13;
    private const uint GMEM_MOVEABLE = 0x0002;
    private const uint GMEM_ZEROINIT = 0x0040;
    private readonly string[] _files;
    private readonly string[] _urls;
    private readonly List<FormatEntry> _formats;
    private readonly HashSet<string> _requested = new(StringComparer.OrdinalIgnoreCase);

    private static readonly short UrlW = RegisterFormat("UniformResourceLocatorW");
    private static readonly short UriList = RegisterFormat("text/uri-list");

    public OleDragDataObject(string[] files, string[] urls)
    {
        _files = files;
        _urls = urls;
        _formats = new List<FormatEntry>();
        if (_files.Length > 0) _formats.Add(new FormatEntry(CF_HDROP, "CF_HDROP"));
        if (_urls.Length > 0)
        {
            _formats.Add(new FormatEntry(UrlW, "UniformResourceLocatorW"));
            _formats.Add(new FormatEntry(CF_UNICODETEXT, "CF_UNICODETEXT"));
            _formats.Add(new FormatEntry(UriList, "text/uri-list"));
        }
    }

    public string[] RequestedFormats => _requested.ToArray();
    public string[] GetSupportedFormatNames() => _formats.Select(x => x.Name).ToArray();

    public void GetData(ref FORMATETC format, out STGMEDIUM medium)
    {
        var entry = FindFormat(format.cfFormat);
        if (entry is null || (format.tymed & TYMED.TYMED_HGLOBAL) == 0)
            throw new COMException("Unsupported clipboard format.", DV_E_FORMATETC);

        _requested.Add(entry.Name);
        byte[] bytes = entry.FormatId switch
        {
            CF_HDROP => BuildDropFiles(),
            CF_UNICODETEXT => Encoding.Unicode.GetBytes(string.Join("\r\n", _urls) + "\0"),
            _ when entry.FormatId == UrlW => Encoding.Unicode.GetBytes(_urls[0] + "\0"),
            _ when entry.FormatId == UriList => Encoding.UTF8.GetBytes(string.Join("\r\n", _urls) + "\r\n"),
            _ => throw new COMException("Unsupported clipboard format.", DV_E_FORMATETC)
        };

        var handle = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, (UIntPtr)bytes.Length);
        if (handle == IntPtr.Zero) throw new OutOfMemoryException("GlobalAlloc failed for OLE drag data.");
        var pointer = GlobalLock(handle);
        if (pointer == IntPtr.Zero)
        {
            GlobalFree(handle);
            throw new OutOfMemoryException("GlobalLock failed for OLE drag data.");
        }
        try { Marshal.Copy(bytes, 0, pointer, bytes.Length); }
        finally { GlobalUnlock(handle); }

        medium = new STGMEDIUM
        {
            tymed = TYMED.TYMED_HGLOBAL,
            unionmember = handle,
            pUnkForRelease = null!
        };
    }

    public void GetDataHere(ref FORMATETC format, ref STGMEDIUM medium) =>
        throw new COMException("GetDataHere is not supported.", E_NOTIMPL);

    public int QueryGetData(ref FORMATETC format)
    {
        var entry = FindFormat(format.cfFormat);
        if (entry is null) return DV_E_FORMATETC;
        if ((format.tymed & TYMED.TYMED_HGLOBAL) == 0) return DV_E_FORMATETC;
        if (format.dwAspect != DVASPECT.DVASPECT_CONTENT) return DV_E_FORMATETC;
        _requested.Add(entry.Name);
        return 0;
    }

    public int GetCanonicalFormatEtc(ref FORMATETC input, out FORMATETC output)
    {
        output = input;
        output.ptd = IntPtr.Zero;
        return 0x00040130; // DATA_S_SAMEFORMATETC
    }

    public void SetData(ref FORMATETC format, ref STGMEDIUM medium, bool release) =>
        throw new COMException("SetData is not supported.", E_NOTIMPL);

    public IEnumFORMATETC EnumFormatEtc(DATADIR direction)
    {
        if (direction != DATADIR.DATADIR_GET)
            throw new COMException("Only DATADIR_GET is supported.", E_NOTIMPL);
        return new FormatEnumerator(_formats.Select(x => x.ToFormatEtc()).ToArray());
    }

    public int DAdvise(ref FORMATETC format, ADVF advf, IAdviseSink sink, out int connection)
    {
        connection = 0;
        throw new COMException("Advisory connections are not supported.", E_NOTIMPL);
    }

    public void DUnadvise(int connection) =>
        throw new COMException("Advisory connections are not supported.", E_NOTIMPL);

    public int EnumDAdvise(out IEnumSTATDATA enumAdvise)
    {
        enumAdvise = null!;
        return E_NOTIMPL;
    }

    private FormatEntry? FindFormat(short formatId) =>
        _formats.FirstOrDefault(entry => entry.FormatId == formatId);

    private byte[] BuildDropFiles()
    {
        var paths = Encoding.Unicode.GetBytes(string.Join("\0", _files) + "\0\0");
        var bytes = new byte[20 + paths.Length];
        BitConverter.GetBytes(20).CopyTo(bytes, 0); // DROPFILES.pFiles
        BitConverter.GetBytes(1).CopyTo(bytes, 16); // DROPFILES.fWide = TRUE
        Buffer.BlockCopy(paths, 0, bytes, 20, paths.Length);
        return bytes;
    }

    private static short RegisterFormat(string name)
    {
        var id = RegisterClipboardFormat(name);
        if (id == 0) throw new InvalidOperationException("Could not register clipboard format: " + name);
        return unchecked((short)id);
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern uint RegisterClipboardFormat(string format);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr GlobalAlloc(uint flags, UIntPtr bytes);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr GlobalLock(IntPtr handle);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GlobalUnlock(IntPtr handle);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr GlobalFree(IntPtr handle);

    private sealed record FormatEntry(short FormatId, string Name)
    {
        public FORMATETC ToFormatEtc() => new()
        {
            cfFormat = FormatId,
            ptd = IntPtr.Zero,
            dwAspect = DVASPECT.DVASPECT_CONTENT,
            lindex = -1,
            tymed = TYMED.TYMED_HGLOBAL
        };
    }

    [ComVisible(true)]
    [ClassInterface(ClassInterfaceType.None)]
    private sealed class FormatEnumerator : IEnumFORMATETC
    {
        private readonly FORMATETC[] _formats;
        private int _index;

        public FormatEnumerator(FORMATETC[] formats) => _formats = formats;
        public int Next(int count, FORMATETC[] elements, int[] fetched)
        {
            var copied = 0;
            while (copied < count && _index < _formats.Length)
                elements[copied++] = _formats[_index++];
            if (fetched is { Length: > 0 }) fetched[0] = copied;
            return copied == count ? 0 : 1;
        }
        public int Skip(int count)
        {
            _index = Math.Min(_formats.Length, _index + count);
            return _index < _formats.Length ? 0 : 1;
        }
        public int Reset() { _index = 0; return 0; }
        public void Clone(out IEnumFORMATETC newEnum)
        {
            var clone = new FormatEnumerator(_formats) { _index = _index };
            newEnum = clone;
        }
    }
}
