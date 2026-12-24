import { execFileSync } from "node:child_process";
import { chmodSync } from "node:fs";
import { join } from "node:path";

/** A certificate made for one test with the system's openssl, in the test's own temporary folder, for a name and loopback addresses that nobody else has. */
export function makeCertificate(folder: string, label = "host", names = "DNS:duncan.test,IP:127.0.0.1", days = 90): { certificateFile: string; keyFile: string } {
  const certificateFile = join(folder, `${label}.cert`);
  const keyFile = join(folder, `${label}.secret`);
  execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", keyFile, "-out", certificateFile, "-days", String(days), "-subj", `/CN=${label}`, "-addext", `subjectAltName=${names}`], { stdio: "pipe" });
  chmodSync(certificateFile, 0o600);
  chmodSync(keyFile, 0o600);
  return { certificateFile, keyFile };
}
