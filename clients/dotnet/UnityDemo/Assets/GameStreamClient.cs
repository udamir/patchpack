#nullable enable
using System;
using System.Buffers.Binary;
using System.IO;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;
using PatchPack;

namespace PatchPackDemo
{
    internal static class GameStreamClient
    {
        private const int MaxFrame = 4 * 1024 * 1024;

        internal static async Task RunAsync(HttpClient client, Uri address, Action<object?, int> showState, CancellationToken token)
        {
            using var response = await client.GetAsync(address, HttpCompletionOption.ResponseHeadersRead, token);
            response.EnsureSuccessStatusCode();
            using var body = await response.Content.ReadAsStreamAsync();
            var size = new byte[4];
            var buffer = new byte[4096];
            var decoder = new PatchDecoder();
            var update = 0;
            while (await ReadExactlyAsync(body, size, size.Length, true, token))
            {
                var length = BinaryPrimitives.ReadUInt32LittleEndian(size);
                if (length > MaxFrame) throw new InvalidDataException("A game frame exceeds the demo's receive limit.");
                if (length > buffer.Length) buffer = new byte[Math.Max(buffer.Length * 2, (int)length)];
                await ReadExactlyAsync(body, buffer, (int)length, false, token);
                if (update == 0) decoder.BindState(buffer.AsSpan(0, (int)length));
                else decoder.ApplyBound(buffer.AsSpan(0, (int)length));
                showState(decoder.Replica, update++);
            }
            if (update == 0) throw new EndOfStreamException("The server closed before sending the initial snapshot.");
        }

        private static async Task<bool> ReadExactlyAsync(Stream stream, byte[] bytes, int length, bool allowEof,
            CancellationToken token)
        {
            var offset = 0;
            while (offset != length)
            {
                var received = await stream.ReadAsync(bytes, offset, length - offset, token);
                if (received == 0)
                {
                    if (allowEof && offset == 0) return false;
                    throw new EndOfStreamException("The connection ended inside a PatchPack frame.");
                }
                offset += received;
            }
            return true;
        }
    }
}
