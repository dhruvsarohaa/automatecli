import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";
import { runnerBinding, runnerSecret, type RunnerBinding } from "../server/protocol/runner";

export interface RunnerVault {
  read(key: string): Promise<string | undefined>;
  write(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export function runnerVaultKey(origin: string, bindingValue: RunnerBinding) {
  const binding = runnerBinding.parse(bindingValue);
  return createHash("sha256").update(JSON.stringify([origin, binding.workspaceId, binding.deviceId])).digest("hex");
}

function run(file: string, args: string[], input: string): Promise<{ code: number; stdout: string; hasError: boolean }> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "", hasError = false, stopped = false;
    const stop = () => { stopped = true; child.kill(); };
    const timer = setTimeout(stop, 20_000);
    child.stdout.on("data", (chunk: Buffer) => {
      if (stdout.length + chunk.length > 4096) { stop(); return; }
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", () => { hasError = true; });
    child.stdin.on("error", () => { /* The exit status reports helper failure. */ });
    child.on("error", () => { clearTimeout(timer); reject(new Error("The OS credential vault helper is unavailable.")); });
    child.on("close", code => {
      clearTimeout(timer);
      if (stopped || code === null) reject(new Error("The OS credential vault did not complete."));
      else resolve({ code, stdout, hasError });
    });
    child.stdin.end(input);
  });
}

type VaultAction = "read" | "write" | "remove";

export function systemRunnerVault(): RunnerVault {
  const keyName = (key: string) => runnerSecret.parse(key);
  const operate = async (action: VaultAction, key: string, value = "") => {
    if (process.platform === "win32") {
      const systemRoot = process.env.SystemRoot;
      if (!systemRoot || !path.isAbsolute(systemRoot)) throw new Error("Windows Credential Manager is unavailable.");
      const executable = path.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
      const result = await run(executable, ["-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(windowsHelper, "utf16le").toString("base64")],
        JSON.stringify({ action, key: `AutomateCLI/Runner/${keyName(key)}`, value }));
      if (result.code === 0) return result.stdout;
      throw new Error("Windows Credential Manager refused the operation.");
    }
    if (process.platform === "linux") {
      const args = ["application", "automatecli-runner", "binding", keyName(key)];
      const command = action === "read" ? ["lookup", ...args] : action === "remove" ? ["clear", ...args] : ["store", "--label=AutomateCLI runner", ...args];
      const result = await run("secret-tool", command, value);
      if (result.code === 0 || (result.code === 1 && !result.hasError && action !== "write")) return result.stdout;
      throw new Error("Linux Secret Service refused the operation.");
    }
    throw new Error("This OS has no configured runner credential vault.");
  };
  return {
    async read(key) { const value = (await operate("read", key)).trim(); return value ? runnerSecret.parse(value) : undefined; },
    async write(key, value) { await operate("write", key, runnerSecret.parse(value)); },
    async remove(key) { await operate("remove", key); },
  };
}

// The script is fixed. A single stdin message carries the operation and secret.
const windowsHelper = String.raw`
$ErrorActionPreference = 'Stop'
try {
  Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
public static class AutomateRunnerVault {
  const uint Generic = 1, LocalMachine = 2;
  const int NotFound = 1168;
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct Credential {
    public uint Flags, Type;
    public string TargetName, Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public uint CredentialBlobSize;
    public IntPtr CredentialBlob;
    public uint Persist, AttributeCount;
    public IntPtr Attributes;
    public string TargetAlias, UserName;
  }
  [DllImport("Advapi32.dll", CharSet=CharSet.Unicode, ExactSpelling=true, SetLastError=true)]
  static extern bool CredWriteW(ref Credential credential, uint flags);
  [DllImport("Advapi32.dll", CharSet=CharSet.Unicode, ExactSpelling=true, SetLastError=true)]
  static extern bool CredReadW(string target, uint type, uint flags, out IntPtr credential);
  [DllImport("Advapi32.dll", CharSet=CharSet.Unicode, ExactSpelling=true, SetLastError=true)]
  static extern bool CredDeleteW(string target, uint type, uint flags);
  [DllImport("Advapi32.dll", ExactSpelling=true)] static extern void CredFree(IntPtr credential);
  public static void Write(string key, string value) {
    byte[] bytes = Encoding.ASCII.GetBytes(value);
    IntPtr blob = Marshal.AllocHGlobal(bytes.Length);
    try {
      Marshal.Copy(bytes, 0, blob, bytes.Length);
      var credential = new Credential { Type=Generic, TargetName=key, CredentialBlob=blob,
        CredentialBlobSize=(uint)bytes.Length, Persist=LocalMachine, UserName="AutomateCLI" };
      if (!CredWriteW(ref credential, 0)) throw new Win32Exception(Marshal.GetLastWin32Error());
    } finally {
      Array.Clear(bytes, 0, bytes.Length);
      Marshal.Copy(bytes, 0, blob, bytes.Length);
      Marshal.FreeHGlobal(blob);
    }
  }
  public static string Read(string key) {
    IntPtr data;
    if (!CredReadW(key, Generic, 0, out data)) {
      int error = Marshal.GetLastWin32Error();
      if (error == NotFound) return "";
      throw new Win32Exception(error);
    }
    try {
      var credential = (Credential)Marshal.PtrToStructure(data, typeof(Credential));
      if (credential.CredentialBlobSize != 64) throw new InvalidOperationException();
      byte[] bytes = new byte[64];
      try { Marshal.Copy(credential.CredentialBlob, bytes, 0, bytes.Length); return Encoding.ASCII.GetString(bytes); }
      finally { Array.Clear(bytes, 0, bytes.Length); }
    } finally { CredFree(data); }
  }
  public static void Remove(string key) {
    if (!CredDeleteW(key, Generic, 0)) {
      int error = Marshal.GetLastWin32Error();
      if (error != NotFound) throw new Win32Exception(error);
    }
  }
}
'@
  $request = [Console]::In.ReadToEnd() | ConvertFrom-Json
  switch ($request.action) {
    'read' { [Console]::Write([AutomateRunnerVault]::Read($request.key)) }
    'write' { [AutomateRunnerVault]::Write($request.key, $request.value) }
    'remove' { [AutomateRunnerVault]::Remove($request.key) }
    default { exit 1 }
  }
} catch { exit 1 }
`;
