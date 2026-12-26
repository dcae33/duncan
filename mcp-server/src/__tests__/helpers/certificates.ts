import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** `openssl ca` writes its times so. */
const asTime = (milliseconds: number): string => new Date(milliseconds).toISOString().replace(/[-:T]|\.\d{3}/g, "");

/**
 * A certificate made for one test with the system's openssl, in the test's own temporary folder, for a name and loopback addresses that nobody else has.
 * It is valid from an hour before it is made: a machine's clock may be set back by seconds (under WSL it is), and one valid from its own second is then not valid yet.
 */
export function makeCertificate(folder: string, label = "host", names = "DNS:duncan.test,IP:127.0.0.1", days = 90): { certificateFile: string; keyFile: string } {
  const certificateFile = join(folder, `${label}.cert`);
  const keyFile = join(folder, `${label}.secret`);
  const work = mkdtempSync(join(folder, "making-"));
  const config = join(work, "ca.cnf");
  writeFileSync(join(work, "database"), "");
  writeFileSync(
    config,
    `[ca]\ndefault_ca=own\n[own]\ndatabase=${join(work, "database")}\nnew_certs_dir=${work}\nrand_serial=yes\npolicy=any\nx509_extensions=extensions\n[any]\ncommonName=supplied\n[extensions]\nbasicConstraints=critical,CA:TRUE\nsubjectAltName=${names}\n`,
  );
  const request = join(work, "request");
  execFileSync("openssl", ["req", "-new", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes", "-keyout", keyFile, "-out", request, "-subj", `/CN=${label}`], { stdio: "pipe" });
  const now = Date.now();
  execFileSync("openssl", ["ca", "-selfsign", "-batch", "-notext", "-md", "sha256", "-config", config, "-keyfile", keyFile, "-in", request, "-startdate", asTime(now - 3_600_000), "-enddate", asTime(now + days * 86_400_000), "-out", certificateFile], { stdio: "pipe" });
  rmSync(work, { recursive: true, force: true });
  chmodSync(certificateFile, 0o600);
  chmodSync(keyFile, 0o600);
  return { certificateFile, keyFile };
}
