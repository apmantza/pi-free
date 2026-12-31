/**
 * Checks the Pi Roam plugin as an install gets it: the packed package beside a
 * Pi Roam, its own `plugin check`, the types, and `roam/test/`.
 *
 *   npm install --prefix <folder> --ignore-scripts @earendil-works/pi-roam@1.12.0
 *   npm run build && npm run test:roam -- <folder>
 *
 * `<folder>` lies outside this repository: Pi Roam's plugin build refuses its
 * own files when they are under the plugin's repository, and beside this
 * repository's older Pi packages it does not start. Needs Pi Roam's Node (26).
 */

import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

// NOSONAR below (jssecurity:S8701, S8705, S8707; javascript:S4036): the folder
// is what the developer or CI passes on the command line, and `npm` and `tar`
// are found on their own PATH. Nothing here takes input from anyone else.
const repository = fileURLToPath(new URL("../", import.meta.url));
const folder = process.argv[2] && resolve(process.argv[2]);
const piRoam =
	folder && join(folder, "node_modules/@earendil-works/pi-roam/package.json");
if (!piRoam || !existsSync(piRoam)) {
	// NOSONAR
	console.error("usage: npm run test:roam -- <folder Pi Roam is installed in>");
	process.exit(2);
}

const run = (command, args, cwd) =>
	execFileSync(command, args, { cwd, stdio: "inherit" }); // NOSONAR

const packed = join(folder, "pi-free");
rmSync(packed, { recursive: true, force: true }); // NOSONAR
mkdirSync(packed); // NOSONAR
const pack = ["pack", "--json", "--ignore-scripts", "--pack-destination"];
const options = { cwd: repository, encoding: "utf8" };
const packedAs = execFileSync("npm", [...pack, folder], options); // NOSONAR
const [{ filename }] = JSON.parse(packedAs);
run("tar", [
	"-xzf",
	join(folder, filename),
	"-C",
	packed,
	"--strip-components=1",
]);
rmSync(join(folder, filename)); // NOSONAR

run(
	join(folder, "node_modules/.bin/pi-roam"),
	["plugin", "check", packed],
	folder,
);

// The package leaves out what only this script reads.
for (const each of ["roam/test", "roam/tsconfig.json", "tests/fixtures"])
	cpSync(join(repository, each), join(packed, each), { recursive: true });
run(process.execPath, [
	join(repository, "node_modules/typescript/bin/tsc"),
	"-p",
	join(packed, "roam"),
]);
run(
	process.execPath,
	[
		"--disable-warning=ExperimentalWarning",
		"--import",
		"@earendil-works/pi-roam/v1/testing/register",
		"--test",
		"--test-timeout=120000",
		"roam/test/*.test.ts",
	],
	packed,
);
