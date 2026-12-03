// Runs Aiken inside WSL when the machine blocks the Windows .exe (Application Control).
//
//   AIKEN_WSL_BIN='$HOME/aiken-v1.1.24/aiken-x86_64-unknown-linux-musl/aiken' npm run aiken:wsl -- check
//   ... -- fmt     formats the sources and copies the formatted lib/ and validators/ back
//   ... -- build   builds and copies the blueprint back as contracts/cardano/plutus.v2.json
//
// The contract is copied to a temporary folder inside WSL first, so a stray build/ folder never lands in
// the repository. Get the Linux build from the official release (aiken-lang/aiken v1.1.24) and verify its
// published SHA-256 before using it. Offline: no network, no keys.
import { spawnSync } from "node:child_process";
import path from "node:path";

const cmd = process.argv[2] ?? "check";
if (!["check", "fmt", "build"].includes(cmd)) { console.error("usage: aiken-wsl <check|fmt|build>"); process.exit(2); }
const bin = process.env.AIKEN_WSL_BIN;
if (!bin) { console.error("Set AIKEN_WSL_BIN to the Linux aiken binary inside WSL (it may use $HOME)."); process.exit(2); }

const dir = path.resolve(__dirname, "../../../contracts/cardano");
const wsl = dir.replace(/^([A-Za-z]):/, (_m, d: string) => `/mnt/${d.toLowerCase()}`).split("\\").join("/");
const steps: Record<string, string> = {
  check: `"$A" check 2>&1 | tail -4`,
  fmt: `"$A" fmt && cp -r lib/. "${wsl}/lib/" && cp -r validators/. "${wsl}/validators/" && echo "formatted sources copied back"`,
  build: `"$A" build 2>&1 | tail -3 && cp plutus.json "${wsl}/plutus.v2.json" && echo "wrote contracts/cardano/plutus.v2.json"`,
};
const script = `set -e\nA="${bin}"\nT=$(mktemp -d)\ncp -r "${wsl}/." "$T/"\nrm -rf "$T/build"\ncd "$T"\n${steps[cmd]}\n`;
const r = spawnSync("wsl.exe", ["-d", process.env.AIKEN_WSL_DISTRO ?? "Ubuntu-24.04", "--", "bash"], { input: script, encoding: "utf8" });
process.stdout.write(String(r.stdout ?? "").split(String.fromCharCode(0)).join(""));
process.stderr.write(String(r.stderr ?? "").split(String.fromCharCode(0)).join(""));
process.exit(r.status ?? 1);
