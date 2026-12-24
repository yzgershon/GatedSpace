import { resolve } from "node:path";

// Use the real TopBar, brand, window controls and build popover. Only replace
// app routing/IPC and unrelated actions so this fixture never touches a session.
export function topBarPreviewMocks(desktop) {
	const mocks = new Map();
	const hooks = {
		"renderer/stores/theme/store":
			'export const useThemeStore=select=>select({activeTheme:{type:"dark"}});',
		"renderer/lib/trpc-client": `export const electronTrpcClient={
				window:{captureTabThumbnail:{query:async()=>null}},
				linkedDevices:{reconnect:{mutate:async()=>{document.body.dataset.retried="yes"}}}
			};`,
		"renderer/lib/session-names": "export const renameSessionTab=async()=>{};",
		"renderer/routes/_authenticated/_dashboard/v2-workspace/providers/WorkspaceProvider":
			'export const useWorkspace=()=>({workspace:{id:"preview"}});',
		"renderer/hooks/host-service/useV2NotificationStatus":
			"export const useV2SourcesNotificationStatus=()=>null;",
		"renderer/stores/v2-notifications":
			"export const getV2NotificationSourcesForTab=()=>[];",
		"renderer/components/StatusIndicator":
			'export const getStatusTooltip=()=>"Working";',
		"@tanstack/react-router": `export const useMatchRoute=()=>()=>({workspaceId:"preview"});
			export const useParams=()=>({workspaceId:"preview"});
			export const useNavigate=()=>async ({to})=>history.pushState(null,"",to);`,
		"renderer/hooks/useIsV2CloudEnabled":
			"export const useIsV2CloudEnabled=()=>true;",
		"renderer/hooks/useOnlineStatus":
			"export const useOnlineStatus=()=>!new URLSearchParams(location.search).has('offline');",
		"renderer/hooks/useSkinTokens":
			'export const useSkinTokens=()=>({accountPlacement:"sidebar",shellChrome:"topbar",topBarSurface:"floating"});',
		"renderer/hooks/useZoomFactor": "export const useZoomFactor=()=>1;",
		"renderer/commandPalette/ui/QuickOpen/quickOpenStore":
			"export const useQuickOpenStore=select=>select({openFor:()=>{}});",
		"renderer/stores/workspace-sidebar-state":
			"export const useWorkspaceSidebarStore=select=>select({isOpen:true,isCollapsed:()=>false});",
		"renderer/stores/session-activity": `export const getSessionWorkspaceEntries=()=>Array.from({length:window.updatePreview.busySessions},(_,i)=>[String(i),'preview']); export const getSessionActivity=()=>({status:'streaming'});`,
	};
	return {
		name: "topbar-preview-mocks",
		enforce: "pre",
		resolveId(source, importer = "") {
			if (source === "react" && importer.startsWith("\0topbar-preview:"))
				return this.resolve(
					source,
					resolve(desktop, "scripts/build-status/renderer.tsx"),
					{ skipSelf: true },
				);
			const normalized = source
				.replaceAll("\\", "/")
				.replace(
					`${resolve(desktop, "src/renderer").replaceAll("\\", "/")}/`,
					"renderer/",
				);
			if (normalized === "renderer/lib/electron-trpc")
				return resolve(desktop, "scripts/build-status/update-transport.mjs");
			let code = hooks[normalized];
			if (
				source === "../rename-actions" &&
				importer
					.replaceAll("\\", "/")
					.endsWith("/LinkedWorkspaceBar/LinkedWorkspaceBar.tsx")
			) {
				code =
					"export const requestSessionRename=key=>{ document.body.dataset.renameTarget=key; };";
			}
			if (
				source === "../store" &&
				importer
					.replaceAll("\\", "/")
					.endsWith("/LinkedWorkspaceBar/LinkedWorkspaceBar.tsx")
			) {
				code = `const params = new URLSearchParams(location.search);
					const mode = params.get("desktop");
					export const useDeviceLinks = () => ({
						desktop: {name: params.get("name") || "Studio", machineId:"desktop"},
						online: mode !== "offline",
						error: mode === "offline" ? "Waiting for a connection to the desktop" : null,
						catalog: {
							machineId: mode === "stale" ? "old" : "desktop",
							workspaceReady: mode !== "waiting",
							sessions: [
								{workspaceId:"preview", key:"pane-00000000-0000-4000-8000-000000000081", title:"Notes", provider:"codex", status:mode === "working" ? "working" : "idle"},
								{workspaceId:"other", key:"other", title:"Unrelated", provider:"claude", status:"working"}
							]
						}
					});`;
			}
			if (importer.replaceAll("\\", "/").endsWith("/TopBar/TopBar.tsx")) {
				const name = source.split("/").at(-1);
				if (
					[
						"NavigationControls",
						"OpenInMenuButton",
						"OrganizationDropdown",
						"ResourceConsumption",
						"V2WorkspaceOpenInButton",
						"V2WorkspaceTitle",
					].includes(name)
				)
					code = `export const ${name}=()=>null;`;
				if (name === "SidebarToggle")
					code = `import {createElement as h} from 'react'; export const SidebarToggle=()=>h('button',{type:'button','aria-label':'Toggle sidebar',className:'size-10 shrink-0'},'◫');`;
				if (name === "BuildStatus")
					code = `import {createElement as h,useEffect,useState} from 'react'; import {BuildStatusView} from ${JSON.stringify(resolve(desktop, "src/renderer/routes/_authenticated/_dashboard/components/TopBar/components/BuildStatus/BuildStatus.tsx"))}; export function BuildStatus(){const [jobs,setJobs]=useState([]);useEffect(()=>{const update=e=>setJobs(e.detail);window.addEventListener('preview-builds',update);return()=>window.removeEventListener('preview-builds',update)},[]);return h(BuildStatusView,{jobs,onDismiss:job=>window.dispatchEvent(new CustomEvent('preview-dismiss',{detail:job.id})),onOpen:url=>window.dispatchEvent(new CustomEvent('preview-open',{detail:url}))})}`;
			}
			if (!code) return;
			const id = `\0topbar-preview:${source}`;
			mocks.set(id, code);
			return id;
		},
		load(id) {
			return mocks.get(id);
		},
	};
}
