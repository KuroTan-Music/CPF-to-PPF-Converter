using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;

public static class DroppedCpfFiles
{
    private const int DescriptorNameOffset = 72;
    private const int FileSizeFlag = 0x40;
    private const int DirectoryAttribute = 0x10;

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern uint RegisterClipboardFormat(string name);

    [DllImport("kernel32.dll")]
    private static extern IntPtr GlobalLock(IntPtr handle);

    [DllImport("kernel32.dll")]
    private static extern bool GlobalUnlock(IntPtr handle);

    [DllImport("kernel32.dll")]
    private static extern UIntPtr GlobalSize(IntPtr handle);

    [DllImport("ole32.dll")]
    private static extern void ReleaseStgMedium(ref STGMEDIUM medium);

    public static string[] Extract(IDataObject source, string folder, bool unicode)
    {
        string descriptorName = unicode ? "FileGroupDescriptorW" : "FileGroupDescriptor";
        int descriptorSize = DescriptorNameOffset + (unicode ? 520 : 260);
        var files = new List<string>();
        FORMATETC format = Format(descriptorName, -1, TYMED.TYMED_HGLOBAL);
        STGMEDIUM descriptor;
        source.GetData(ref format, out descriptor);
        try
        {
            IntPtr data = GlobalLock(descriptor.unionmember);
            try
            {
                ulong length = GlobalSize(descriptor.unionmember).ToUInt64();
                if (data == IntPtr.Zero || length < 4) throw new IOException("Invalid dropped file list.");
                int count = Marshal.ReadInt32(data);
                if (count < 0 || (ulong)count > (length - 4) / (ulong)descriptorSize)
                    throw new IOException("Invalid dropped file list length.");
                for (int index = 0; index < count; index++)
                {
                    IntPtr entry = IntPtr.Add(data, checked(4 + index * descriptorSize));
                    if ((Marshal.ReadInt32(entry, 36) & DirectoryAttribute) != 0) continue;
                    IntPtr nameData = IntPtr.Add(entry, DescriptorNameOffset);
                    string name = (unicode ? Marshal.PtrToStringUni(nameData, 260) : Marshal.PtrToStringAnsi(nameData, 260)).Split('\0')[0];
                    string extension = Path.GetExtension(name);
                    if (name.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 ||
                        !(String.Equals(extension, ".cpf", StringComparison.OrdinalIgnoreCase) ||
                          String.Equals(extension, ".cpi", StringComparison.OrdinalIgnoreCase))) continue;
                    long size = (Marshal.ReadInt32(entry) & FileSizeFlag) == 0 ? -1 :
                        ((long)(uint)Marshal.ReadInt32(entry, 64) << 32) | (uint)Marshal.ReadInt32(entry, 68);
                    files.Add(ExtractFile(source, index, folder, name, size));
                }
            }
            finally { if (data != IntPtr.Zero) GlobalUnlock(descriptor.unionmember); }
        }
        catch
        {
            foreach (string file in files) DeleteImport(file);
            throw;
        }
        finally { ReleaseStgMedium(ref descriptor); }
        return files.ToArray();
    }

    private static FORMATETC Format(string name, int index, TYMED medium)
    {
        return new FORMATETC {
            cfFormat = unchecked((short)RegisterClipboardFormat(name)),
            dwAspect = DVASPECT.DVASPECT_CONTENT, lindex = index, tymed = medium
        };
    }

    private static string ExtractFile(IDataObject source, int index, string folder, string name, long size)
    {
        string destination = Path.Combine(folder, Guid.NewGuid().ToString("N"), name);
        FORMATETC format = Format("FileContents", index, TYMED.TYMED_ISTREAM | TYMED.TYMED_HGLOBAL);
        STGMEDIUM content;
        source.GetData(ref format, out content);
        try
        {
            Directory.CreateDirectory(Path.GetDirectoryName(destination));
            using (var output = new FileStream(destination, FileMode.CreateNew, FileAccess.Write))
            {
                if (content.tymed == TYMED.TYMED_ISTREAM) CopyStream(content.unionmember, output);
                else if (content.tymed == TYMED.TYMED_HGLOBAL) CopyMemory(content.unionmember, size, output);
                else throw new IOException("Unsupported dropped file data.");
                if (size >= 0 && output.Length != size) throw new IOException("Incomplete dropped file.");
            }
            return destination;
        }
        catch
        {
            DeleteImport(destination);
            throw;
        }
        finally { ReleaseStgMedium(ref content); }
    }

    private static void CopyStream(IntPtr pointer, Stream output)
    {
        var source = (IStream)Marshal.GetObjectForIUnknown(pointer);
        IntPtr count = Marshal.AllocCoTaskMem(sizeof(int));
        try
        {
            var buffer = new byte[65536];
            while (true)
            {
                source.Read(buffer, buffer.Length, count);
                int read = Marshal.ReadInt32(count);
                if (read == 0) break;
                output.Write(buffer, 0, read);
            }
        }
        finally
        {
            Marshal.FreeCoTaskMem(count);
            Marshal.ReleaseComObject(source);
        }
    }

    private static void CopyMemory(IntPtr handle, long size, Stream output)
    {
        long available = checked((long)GlobalSize(handle).ToUInt64());
        long length = size < 0 ? available : size;
        if (length > available) throw new IOException("Incomplete dropped file data.");
        IntPtr data = GlobalLock(handle);
        if (data == IntPtr.Zero && length != 0) throw new IOException("Unreadable dropped file data.");
        try
        {
            var buffer = new byte[65536];
            for (long offset = 0; offset < length; offset += buffer.Length)
            {
                int count = (int)Math.Min(buffer.Length, length - offset);
                Marshal.Copy(new IntPtr(data.ToInt64() + offset), buffer, 0, count);
                output.Write(buffer, 0, count);
            }
        }
        finally { if (data != IntPtr.Zero) GlobalUnlock(handle); }
    }

    private static void DeleteImport(string path)
    {
        try { File.Delete(path); Directory.Delete(Path.GetDirectoryName(path)); }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }
}
