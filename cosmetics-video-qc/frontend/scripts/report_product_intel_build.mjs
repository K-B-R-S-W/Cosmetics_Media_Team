// Report the built size of every Product Intel route/function bundle and the
// total delta of .next/server against a clean build of origin/main.
import { readdirSync, statSync, existsSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(".next", "server");

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

function sizeOf(files) {
  return files.reduce((sum, file) => sum + statSync(file).size, 0);
}

const apiRoot = path.join(ROOT, "app", "api", "product-intel");
const apiFiles = walk(apiRoot).filter((file) => file.endsWith(".js"));
const byRoute = new Map();
for (const file of apiFiles) {
  const relative = path.relative(apiRoot, file);
  const route = relative.split(path.sep).slice(0, -1).join("/") || "(root)";
  byRoute.set(route, (byRoute.get(route) || 0) + statSync(file).size);
}

console.log("PRODUCT INTEL API ROUTE BUNDLES");
let apiTotal = 0;
for (const [route, bytes] of [...byRoute.entries()].sort((a, b) => b[1] - a[1])) {
  apiTotal += bytes;
  console.log(`  ${(bytes / 1024).toFixed(1).padStart(7)} KB  /api/product-intel/${route}`);
}
console.log(`  ${(apiTotal / 1024).toFixed(1).padStart(7)} KB  total API`);

const pageDir = path.join(ROOT, "app", "product-intel");
const pageFiles = walk(pageDir).filter((file) => file.endsWith(".js"));
const pageTotal = sizeOf(pageFiles);
console.log(`  ${(pageTotal / 1024).toFixed(1).padStart(7)} KB  /product-intel page (server)`);

// Client chunks that belong exclusively to Product Intel.
const staticRoot = path.resolve(".next", "static", "chunks");
const clientFiles = walk(staticRoot).filter(
  (file) => file.endsWith(".js") && /product-intel|productIntel/i.test(file),
);
const clientTotal = sizeOf(clientFiles);
console.log(`  ${(clientTotal / 1024).toFixed(1).padStart(7)} KB  Product Intel client chunks (${clientFiles.length} files)`);

const sharedApi = apiFiles.length;
console.log(`\nFILES api=${sharedApi} page=${pageFiles.length} client=${clientFiles.length}`);
const serverTotal = sizeOf(walk(ROOT));
console.log(`SERVER_TOTAL_BYTES ${serverTotal}`);
console.log(`PRODUCT_INTEL_BYTES ${apiTotal + pageTotal + clientTotal}`);
