/**
 * Electron Builder Configuration
 * @see https://www.electron.build/configuration/configuration
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Configuration } from "electron-builder";
import pkg from "./package.json";
import {
	packagedDistFilter,
	packagedSourceResourceFilter,
	verifyPackagedResourceLayout,
} from "./packaging-layout";
import {
	crossPlatformBinaryExcludes,
	nodeModulesResidueExcludes,
	nonRuntimeArtifactExcludes,
	packagedAsarUnpackGlobs,
	packagedNodeModuleCopies,
	rendererBundledPackageExcludes,
} from "./runtime-dependencies";
import { verifyFlowBundle } from "./scripts/flow-bundle";

const currentYear = new Date().getFullYear();
const targetArch = process.env.TARGET_ARCH ?? process.arch;
const author = pkg.author?.name ?? pkg.author;
const productName = pkg.productName;

// Locally-built (developer) installers are cloud-mode and must NOT be confused
// with the public local-only release, which shares the productName + version.
// Set GATEDSPACE_PERSONAL=1 for a personal build and the installer gets a
// "-personal" filename. Use one stable download name for public releases.
const isPersonalBuild = process.env.GATEDSPACE_PERSONAL === "1";
const adHocMac = process.env.GATEDSPACE_MAC_ADHOC === "1";
const winArtifactBase = isPersonalBuild
	? `${productName}-personal-${pkg.version}`
	: process.env.NEXT_PUBLIC_RELEASE_BUILD === "1"
		? productName
		: `${productName}-${pkg.version}`;
const winArtifactName = `${winArtifactBase}-\${arch}.\${ext}`;
// Convert the same 1024px artwork used in the Dock. The inherited .icns
// contains Superset's logo and would make the app look different in Finder.
const macIconPath = join(pkg.resources, "build/icons/icon.png");
const linuxIconPath = join(pkg.resources, "build/icons");
const winIconPath = join(pkg.resources, "build/icons/icon.ico");
const dmgBackgroundPath = join(".cache", "mac-installer", "GatedSpace.tiff");

const config: Configuration = {
	appId: "com.gatedmind.gatedspace",
	productName,
	copyright: `Copyright © ${currentYear} — ${author}`,
	electronVersion: pkg.devDependencies.electron.replace(/^\^/, ""),

	// Generate update manifests for all channels (latest.yml, canary.yml, etc.)
	// This enables proper channel-based auto-updates following electron-builder conventions
	generateUpdatesFilesForAllChannels: true,

	// Auto-update points at the GatedSpace repo — never upstream, so an
	// upstream release can't replace this rebranded build. A 404 on check
	// (no release published yet) is harmless.
	publish: {
		provider: "github",
		owner: "yzgershon",
		repo: "GatedSpace",
	},

	// Directories
	directories: {
		output: "release",
		buildResources: join(pkg.resources, "build"),
	},

	// ASAR configuration for native modules and external resources
	asar: true,
	asarUnpack: [
		...packagedAsarUnpackGlobs,
		// Sound files must be unpacked so external audio players (afplay, paplay, etc.) can access them
		"**/resources/sounds/**/*",
		// Tray icon must be unpacked so Electron Tray can load it
		"**/resources/tray/**/*",
	],

	// Extra resources placed outside asar archive (accessible via process.resourcesPath)
	extraResources: [
		...(process.platform === "win32"
			? [
					{
						from: "dist/resources/flow-dictation",
						to: "resources/flow-dictation",
						filter: ["**/*"],
					},
				]
			: []),
		...(existsSync("dist/resources/git/cmd/git.exe")
			? [{ from: "dist/resources/git", to: "resources/git", filter: ["**/*"] }]
			: []),
		// Database migrations - must be outside asar for drizzle-orm to read
		{
			from: "dist/resources/migrations",
			to: "resources/migrations",
			filter: ["**/*"],
		},
		{
			from: "dist/resources/host-migrations",
			to: "resources/host-migrations",
			filter: ["**/*"],
		},
		{
			from: "dist/resources/bin",
			to: "resources/bin",
			filter: ["**/*"],
		},
	],

	files: [
		{ from: "dist", to: "dist", filter: packagedDistFilter },
		"package.json",
		{
			from: pkg.resources,
			to: "resources",
			filter: packagedSourceResourceFilter,
		},
		// Runtime modules that stay external to the main bundle.
		// bun creates symlinks for direct deps in workspace node_modules.
		// The copy:native-modules script replaces symlinks with real files
		// before building (required for Bun 1.3+ isolated installs).
		...packagedNodeModuleCopies,
		"!**/.DS_Store",
		// Applies to everything electron-builder pulls in automatically from
		// `dependencies`. The explicit dist and module copies above carry their
		// same excludes via their own `filter`, because a filter on a `from`/`to`
		// entry replaces these top-level patterns rather than combining with them.
		...nonRuntimeArtifactExcludes,
		// onnxruntime and koffi arrive transitively through mastracode, so they
		// have no entry in packagedNodeModuleCopies to hang a filter on.
		...crossPlatformBinaryExcludes(targetArch),
		...rendererBundledPackageExcludes,
		...nodeModulesResidueExcludes,
	],

	// Electron ships 55 locale .pak files, 45.4 MB, and the UI is English-only.
	// Pruned by app-builder-lib's removeUnusedLanguagesIfNeeded, which runs on
	// Windows too and deletes everything in `locales/` that is not listed here.
	electronLanguages:
		process.platform === "darwin" ? ["en", "en-US"] : ["en-US"],

	// A voice button must never ship without its matching offline engine and model.
	beforePack: async () => {
		if (process.platform === "win32")
			verifyFlowBundle("dist/resources/flow-dictation", targetArch);
	},
	afterPack: async (context) => {
		if (context.electronPlatformName === "darwin") {
			verifyPackagedResourceLayout(
				join(context.appOutDir, `${productName}.app/Contents`),
				context.packager.projectDir,
				"darwin",
			);
		}
		if (context.electronPlatformName === "win32") {
			verifyFlowBundle(
				join(context.appOutDir, "resources/resources/flow-dictation"),
				targetArch,
			);
			verifyPackagedResourceLayout(
				context.appOutDir,
				context.packager.projectDir,
			);
		}
	},
	// Rebuild native modules for Electron's Node.js version — only when building
	// for the host arch. Cross-arch node-gyp rebuilds can't run locally (winpty
	// et al fail); CI's native runners produce those binaries.
	npmRebuild: targetArch === process.arch,

	// macOS DMG installer
	dmg: {
		...(existsSync(dmgBackgroundPath) ? { background: dmgBackgroundPath } : {}),
		iconSize: 112,
		// Explicit size — dmgbuild's auto-calc under-allocates and silently truncates
		// the last large file above ~1.7GB of contents. `shrink: true` (default) keeps
		// the final artifact compact.
		size: "4g",
	},

	// macOS
	mac: {
		...(existsSync(macIconPath) ? { icon: macIconPath } : {}),
		category: "public.app-category.developer-tools",
		target: "dmg",
		artifactName: `${productName}-${pkg.version}-mac-\${arch}.\${ext}`,
		minimumSystemVersion: "15.0",
		...(adHocMac ? { identity: "-" } : {}),
		hardenedRuntime: true,
		gatekeeperAssess: false,
		notarize: !adHocMac,
		entitlements: join(pkg.resources, "build/entitlements.mac.plist"),
		entitlementsInherit: join(
			pkg.resources,
			"build/entitlements.mac.inherit.plist",
		),
		extendInfo: {
			CFBundleName: productName,
			CFBundleDisplayName: productName,
			// Required for macOS microphone permission prompt
			NSMicrophoneUsageDescription:
				"GatedSpace uses the microphone when you start recording audio.",
			// Required for macOS local network permission prompt
			NSLocalNetworkUsageDescription:
				"GatedSpace connects to linked computers and development servers on your network.",
			// Bonjour service types to browse for (triggers the permission prompt)
			NSBonjourServices: ["_http._tcp", "_https._tcp"],
			// Required for Apple Events / Automation permission prompt
			NSAppleEventsUsageDescription:
				"GatedSpace interacts with other applications to run terminal commands and development tools.",
		},
	},

	// Deep linking protocol
	protocols: {
		name: productName,
		schemes: ["gatedspace"],
	},

	// Linux
	linux: {
		...(existsSync(linuxIconPath) ? { icon: linuxIconPath } : {}),
		category: "Utility",
		synopsis: pkg.description,
		target: ["AppImage"],
		artifactName: `superset-\${version}-\${arch}.\${ext}`,
	},

	// Windows — arch follows TARGET_ARCH (CI builds each arch natively and
	// also passes --x64/--arm64; local cross-builds set TARGET_ARCH).
	win: {
		...(existsSync(winIconPath) ? { icon: winIconPath } : {}),
		target: [
			{
				target: "nsis",
				arch: [targetArch === "x64" ? "x64" : "arm64"],
			},
		],
		artifactName: winArtifactName,
	},

	// NSIS installer (Windows)
	nsis: {
		oneClick: false,
		allowToChangeInstallationDirectory: true,
	},
};

export default config;
