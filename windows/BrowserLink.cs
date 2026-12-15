// The browser connection: a named pipe a paired browser uses to find, fill and save logins.
//
// Off unless the user turns it on in Settings. Only this Windows account can open the pipe and network connections are
// refused. Pairing shows the same six digits in both programs; after it every message is encrypted and authenticated
// with a key that is stored protected by Windows (DPAPI). This class never sees the database: it hands each request to
// the page, which answers from the open vault. See docs/browser-connection.md.
//
// Written for the C# 5 compiler that ships with Windows.
using System;
using System.IO;
using System.IO.Pipes;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Collections.Generic;

namespace Keystone
{
    class BrowserLink
    {
        const string PipeName = "Keystone.Browser.v1";
        const int MaxFrame = 1 << 16;
        const int Patience = 30000;    // ms to wait for the other side's next message

        readonly string keyPath;
        readonly Func<string, bool> confirmPairing;                                   // code -> the user's answer
        readonly Func<Dictionary<string, object>, Dictionary<string, object>> answer;  // request -> reply from the page
        readonly JavaScriptSerializer json = new JavaScriptSerializer();
        volatile bool stopped;
        NamedPipeServerStream pipe;

        public BrowserLink(string dataDir, Func<string, bool> confirmPairing, Func<Dictionary<string, object>, Dictionary<string, object>> answer)
        {
            keyPath = Path.Combine(dataDir, "browser.key");
            this.confirmPairing = confirmPairing;
            this.answer = answer;
            Thread t = new Thread(Serve);
            t.IsBackground = true;
            t.Start();
        }

        public void Stop()
        {
            stopped = true;
            NamedPipeServerStream p = pipe;
            if (p != null) p.Dispose();
        }

        static NamedPipeServerStream Create()
        {
            PipeSecurity rules = new PipeSecurity();
            // The browser refuses a pipe this account doesn't own; elevated, Administrators would own it by default.
            rules.SetOwner(WindowsIdentity.GetCurrent().User);
            rules.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.NetworkSid, null), PipeAccessRights.FullControl, AccessControlType.Deny));
            rules.AddAccessRule(new PipeAccessRule(WindowsIdentity.GetCurrent().User, PipeAccessRights.FullControl, AccessControlType.Allow));
            return new NamedPipeServerStream(PipeName, PipeDirection.InOut, 1, PipeTransmissionMode.Byte, PipeOptions.Asynchronous, 0, 0, rules);
        }

        void Serve()
        {
            while (!stopped)
            {
                try
                {
                    using (pipe = Create())
                    {
                        pipe.WaitForConnection();
                        Talk();
                        pipe.WaitForPipeDrain();
                    }
                }
                catch (Exception) { if (!stopped) Thread.Sleep(500); }   // a bad or vanished caller must not end the service
            }
        }

        // One connection is one question and one answer.
        void Talk()
        {
            Dictionary<string, object> hello = Parse(ReadFrame());
            if (Text(hello, "op") == "pair") { Pair(hello); return; }
            if (Text(hello, "op") != "hello") return;
            byte[] key = LoadKey();
            if (key == null) { Send(Map("error", "unpaired")); return; }
            byte[] theirs = Convert.FromBase64String(Text(hello, "nonce")), ours = Random(16);
            Send(Map("nonce", Convert.ToBase64String(ours)));
            byte[] nonces = Join(theirs, ours);
            byte[] enc = Hmac(key, Join(Ascii("enc"), nonces)), mac = Hmac(key, Join(Ascii("mac"), nonces));
            Dictionary<string, object> request = Parse(Open(ReadFrame(), enc, mac, 1));
            WriteFrame(Seal(Encoding.UTF8.GetBytes(json.Serialize(answer(request))), enc, mac, 2));
        }

        // The browser commits to its public key before seeing ours, so nobody in between can search for keys that
        // make both screens show the same code.
        void Pair(Dictionary<string, object> hello)
        {
            byte[] commit = Convert.FromBase64String(Text(hello, "commit"));
            using (ECDiffieHellmanCng ours = new ECDiffieHellmanCng(256))
            {
                ours.KeyDerivationFunction = ECDiffieHellmanKeyDerivationFunction.Hash;
                ours.HashAlgorithm = CngAlgorithm.Sha256;
                byte[] mine = ours.PublicKey.ToByteArray();
                Send(Map("pub", Convert.ToBase64String(mine)));
                byte[] theirs = Convert.FromBase64String(Text(Parse(ReadFrame()), "pub"));
                if (!Same(Sha(theirs), commit)) return;
                byte[] shared;
                using (CngKey their = CngKey.Import(theirs, CngKeyBlobFormat.EccPublicBlob)) shared = ours.DeriveKeyMaterial(their);
                byte[] key = Sha(Join(Ascii("keystone-browser-v1"), shared, theirs, mine));
                byte[] digits = Hmac(key, Ascii("code"));
                uint number = (uint)(digits[0] << 24 | digits[1] << 16 | digits[2] << 8 | digits[3]) % 1000000;
                bool yes = confirmPairing(number.ToString("D6"));
                if (yes) SaveKey(key);
                Send(Map("paired", yes));
            }
        }

        // ------------------------------------------------------------------ the stored key
        void SaveKey(byte[] key) { File.WriteAllBytes(keyPath, ProtectedData.Protect(key, null, DataProtectionScope.CurrentUser)); }
        byte[] LoadKey()
        {
            try { return ProtectedData.Unprotect(File.ReadAllBytes(keyPath), null, DataProtectionScope.CurrentUser); }
            catch (Exception) { return null; }
        }

        // ------------------------------------------------------------------ frames
        byte[] ReadExactly(int length)
        {
            byte[] buffer = new byte[length];
            int have = 0;
            while (have < length)
            {
                System.Threading.Tasks.Task<int> read = pipe.ReadAsync(buffer, have, length - have);
                if (!read.Wait(Patience) || read.Result <= 0) throw new IOException("The browser stopped talking.");
                have += read.Result;
            }
            return buffer;
        }
        byte[] ReadFrame()
        {
            int length = BitConverter.ToInt32(ReadExactly(4), 0);
            if (length < 1 || length > MaxFrame) throw new IOException("Bad message length.");
            return ReadExactly(length);
        }
        void WriteFrame(byte[] data)
        {
            pipe.Write(BitConverter.GetBytes(data.Length), 0, 4);
            pipe.Write(data, 0, data.Length);
            pipe.Flush();
        }
        void Send(Dictionary<string, object> m) { WriteFrame(Encoding.UTF8.GetBytes(json.Serialize(m))); }
        Dictionary<string, object> Parse(byte[] data)
        {
            Dictionary<string, object> m = json.DeserializeObject(Encoding.UTF8.GetString(data)) as Dictionary<string, object>;
            if (m == null) throw new IOException("Bad message.");
            return m;
        }

        // ------------------------------------------------------------------ encrypt, then authenticate
        // IV (16) | AES-256-CBC | HMAC-SHA-256 over direction, IV and ciphertext (32). Direction 1 is from the browser.
        static byte[] Seal(byte[] plain, byte[] enc, byte[] mac, byte direction)
        {
            byte[] iv = Random(16), body;
            using (Aes aes = Aes.Create())
            using (ICryptoTransform t = aes.CreateEncryptor(enc, iv)) body = Join(iv, t.TransformFinalBlock(plain, 0, plain.Length));
            return Join(body, Hmac(mac, Join(new[] { direction }, body)));
        }
        static byte[] Open(byte[] data, byte[] enc, byte[] mac, byte direction)
        {
            if (data.Length < 64) throw new IOException("Bad message.");
            byte[] body = new byte[data.Length - 32], tag = new byte[32], iv = new byte[16];
            Array.Copy(data, body, body.Length);
            Array.Copy(data, body.Length, tag, 0, 32);
            if (!Same(tag, Hmac(mac, Join(new[] { direction }, body)))) throw new IOException("The message did not verify.");
            Array.Copy(body, iv, 16);
            using (Aes aes = Aes.Create())
            using (ICryptoTransform t = aes.CreateDecryptor(enc, iv)) return t.TransformFinalBlock(body, 16, body.Length - 16);
        }

        // ------------------------------------------------------------------ small helpers
        static Dictionary<string, object> Map(string key, object value) { Dictionary<string, object> m = new Dictionary<string, object>(); m[key] = value; return m; }
        static string Text(Dictionary<string, object> m, string key) { object v; return m.TryGetValue(key, out v) ? v as string : null; }
        static byte[] Ascii(string s) { return Encoding.ASCII.GetBytes(s); }
        static byte[] Sha(byte[] data) { using (SHA256 s = SHA256.Create()) return s.ComputeHash(data); }
        static byte[] Hmac(byte[] key, byte[] data) { using (HMACSHA256 h = new HMACSHA256(key)) return h.ComputeHash(data); }
        static byte[] Random(int n) { byte[] b = new byte[n]; using (RandomNumberGenerator r = RandomNumberGenerator.Create()) r.GetBytes(b); return b; }
        static byte[] Join(params byte[][] parts)
        {
            MemoryStream m = new MemoryStream();
            foreach (byte[] p in parts) m.Write(p, 0, p.Length);
            return m.ToArray();
        }
        static bool Same(byte[] a, byte[] b)
        {
            if (a.Length != b.Length) return false;
            int diff = 0;
            for (int i = 0; i < a.Length; i++) diff |= a[i] ^ b[i];
            return diff == 0;
        }
    }
}
