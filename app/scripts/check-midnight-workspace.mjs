// Runs before `npm run test:midnight`. One of those tests (auctionProvider.test.ts) drives the real bidder service
// on the simulator, so it imports code from contracts/midnight: that folder must be installed and its contract
// compiled first. On a fresh clone it is not, and the test used to fail with a bare "Cannot find module".
// This check says what to run instead. It reads files only: no network, no keys.
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const midnight = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "contracts", "midnight");
const missing = [];
if (!existsSync(join(midnight, "node_modules", "@midnight-ntwrk", "compact-runtime"))) {
  missing.push("its packages are not installed (contracts/midnight/node_modules)");
}
if (!existsSync(join(midnight, "managed", "sealed_auction", "contract", "index.js"))) {
  missing.push("the contract is not compiled (contracts/midnight/managed/)");
}

if (missing.length > 0) {
  console.error(
    [
      "",
      "test:midnight needs the Midnight contract folder set up first:",
      ...missing.map((m) => `  - ${m}`),
      "",
      "Run once, from the repo root (needs the Compact toolchain 0.36.1, see contracts/midnight/README.md):",
      "  cd contracts/midnight && npm install && npm run compile:fast",
      "",
      "Then run `npm run test:midnight` in app/ again. compile:fast is enough for the tests; the full",
      "`npm run compile` (with proving keys) is only needed for real auctions on Midnight.",
      "",
    ].join("\n"),
  );
  process.exit(1);
}
